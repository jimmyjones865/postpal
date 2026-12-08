// Postage + fixed addresses → turbosales (SALES_URL). Fire-and-forget: never throws, no retry. Sales themselves come from intake.

import { logger } from './logger.js';

/** → true if turbosales accepted it. */
async function post(urlPath, body) {
  const base = process.env.SALES_URL;
  if (!base) return false;
  try {
    const res = await fetch(new URL(urlPath, base), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5_000)
    });
    if (res.ok) return true;
    logger.warn('[Sales] Push failed:', urlPath, res.status, await res.text());
  } catch (err) {
    logger.warn('[Sales] Push error:', urlPath, err.message);
  }
  return false;
}

export function pushPostage(shipmentId, postageEur, product) {
  if (!shipmentId || typeof postageEur !== 'number') return Promise.resolve(false);
  return post(`/api/sales/${encodeURIComponent(shipmentId)}/postage`, { postageEur, product: product || null });
}

/** Address fixed in the Intake tab → turbosales holds what the label shows. A lost push: edit pencil there. */
export function pushAddress(shipmentId, addressLines) {
  if (!shipmentId || !addressLines?.length) return Promise.resolve(false);
  return post(`/api/sales/${encodeURIComponent(shipmentId)}/address`, { addressLines });
}

/** Paket label → real postage. DHL bills a coupon-paid PAK02 as 0: cost = coupon price. null = 0 on another product (don't send). */
export function paketPostageEur(price, productCode, couponEur) {
  if (typeof price !== 'number') return null;
  if (price > 0) return price;
  return productCode === 'PAK02' ? couponEur : null;
}
