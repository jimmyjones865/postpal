import { logger } from './logger.js';
import { prepareReceiver } from './address-rules.js';
import { getCountryCode } from './country-codes.js';

// Checkout links come from internetmarke.deutschepost.de; the spec's retrieve example uses pcf-next.tcb.deutschepost.de
const DHL_PDF_HOST = /(^|\.)deutschepost\.de$/;

async function fetchDhlPdf(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error(`Unexpected PDF URL: ${url}`); }
  if (u.protocol !== 'https:' || !DHL_PDF_HOST.test(u.hostname)) {
    throw new Error(`Unexpected PDF URL: ${url}`);
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    throw new Error(`PDF download failed: HTTP ${response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

/** Sender fields still missing in the settings. */
export function missingSender(settings) {
  const s = settings.get().senderAddress;
  const missing = ['name', 'street', 'postalCode', 'city'].filter(k => !s[k]);
  return getCountryCode(s.country) ? missing : [...missing, `country "${s.country ?? ''}"`];
}

/** buyLabel's sender + page format from the settings. */
export function letterSender(settings) {
  const { senderAddress: s, printerConfig } = settings.get();
  return {
    sender: { name: s.name, additionalName: s.company, addressLine1: s.street, postalCode: s.postalCode, city: s.city, country: getCountryCode(s.country) },
    pageFormatId: printerConfig.paperFormatId || undefined
  };
}

/** Paid cart → stored label. On failure the label stays retrievable via shopOrderId. */
async function storeLabel(storage, cart, shopOrderId, { recipientAddress, productCode, productName, priceInCents, meta = {} }) {
  try {
    const label = await storage.saveLabel(await fetchDhlPdf(cart.pdfUrl), {
      recipientAddress,
      productCode,
      productName: productName || productCode,
      voucherId: cart.voucherId,
      trackId: cart.trackId,
      shopOrderId,
      ...(typeof priceInCents === 'number' && { postageEur: priceInCents / 100 }),
      ...meta
    });
    return { success: true, label, newBalance: cart.newBalance };
  } catch (err) {
    logger.error('[Purchase] Purchased but could not store PDF:', err.message, cart.pdfUrl);
    return {
      success: false,
      status: 502,
      error: `Label purchased, but the PDF could not be stored — retrieve order ${shopOrderId}, don't buy again`,
      details: `${err.message}. PDF: ${cart.pdfUrl}`,
      paid: true,
      shopOrderId,
      newBalance: cart.newBalance
    };
  }
}

/**
 * Fetches and stores the label of an earlier checkout by shopOrderId.
 * Returns buyLabel-style results; { success: false, notFound: true } = DHL has no such order (not bought).
 */
export async function recoverLabel({ storage, dhlClient, credentials }, { shopOrderId, recipientAddress, productCode, productName, priceInCents, meta }) {
  const existing = (await storage.getAllLabels()).find(l => l.shopOrderId === shopOrderId);
  if (existing) return { success: true, label: existing };

  const tokenData = await dhlClient.getAccessToken(credentials);
  const cart = await dhlClient.retrieveShoppingCart(tokenData.accessToken, shopOrderId);
  if (cart.notFound) {
    return { success: false, status: 404, notFound: true, shopOrderId, error: `Order ${shopOrderId} not found at DHL — not bought` };
  }
  if (!cart.success) {
    return { success: false, status: cart.status || 502, shopOrderId, error: `Lookup of order ${shopOrderId} failed`, details: cart.details };
  }
  logger.info(`[Purchase] Recovered order ${shopOrderId}`);
  return storeLabel(storage, cart, shopOrderId, { recipientAddress, productCode, productName, priceInCents, meta });
}

/**
 * Buys one label and stores its PDF. Shared by the UI route and the email intake.
 * A shopOrderId is reserved first (or reused, for a retry): DHL takes one checkout per id, so a retry can't double-buy and an
 * unclear outcome can be looked up. beforeCheckout(shopOrderId) runs right before the paid call: persist it there.
 * Returns { success: true, label, newBalance } or { success: false, status, error, details, shopOrderId?, paid?, uncertain? }.
 * paid: DHL charged but the PDF could not be stored. uncertain: may be charged, lookup didn't confirm yet.
 */
export async function buyLabel(ctx, { sender, receiver, productCode, productName, priceInCents, pageFormatId, recipientAddress, meta = {}, shopOrderId, beforeCheckout }) {
  const { dhlClient, credentials } = ctx;
  const prepared = prepareReceiver(receiver);
  if (prepared.errors.length) {
    return { success: false, status: 400, error: 'Invalid recipient address', details: prepared.errors.join('; ') };
  }

  const tokenData = await dhlClient.getAccessToken(credentials);
  const id = shopOrderId || await dhlClient.initShoppingCart(tokenData.accessToken);
  await beforeCheckout?.(id);
  const payload = dhlClient.buildPurchasePayload({
    shopOrderId: id,
    sender,
    receiver: prepared.receiver,
    productCode,
    priceInCents,
    pageFormatId
  });
  const info = { recipientAddress, productCode, productName, priceInCents, meta };

  let result;
  try {
    result = await dhlClient.purchaseLabel(tokenData.accessToken, payload);
  } catch (err) {
    // Request may have reached DHL before the connection dropped or timed out
    result = { success: false, uncertain: true, details: err.message };
  }
  if (result.success && !result.pdfUrl) {
    result = { success: false, uncertain: true, details: 'DHL returned no label link' };
  }
  if (result.success) return storeLabel(ctx.storage, result, result.shopOrderId || id, info);

  const duplicate = result.status === 400 && /invalidShopOrderID|duplicat/i.test(result.details || '');
  if (result.uncertain || duplicate) {
    const recovered = await recoverLabel(ctx, { shopOrderId: id, ...info }).catch(err => ({ success: false, details: err.message }));
    if (recovered.success || recovered.paid) return recovered;
    // 404 right after a timeout may just mean DHL is still processing
    return {
      success: false,
      status: 504,
      uncertain: true,
      shopOrderId: id,
      error: `Purchase outcome unknown — retrieve order ${id} before buying again`,
      details: [result.details, recovered.error, recovered.details].filter(Boolean).join(' — ')
    };
  }
  return { success: false, status: result.status || 500, error: result.error, details: result.details, shopOrderId: id };
}
