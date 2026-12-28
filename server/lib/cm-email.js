// Cardmarket order (parsed by intake from the ship mail) → label decision; header helpers for the DHL paid-mail check.

import { parseAddress } from './european-address-parser.js';
import { prepareReceiver, pakLocker, NUMBER_REQUIRED } from './address-rules.js';
import { getCountryCode, EU_ISO3 } from './country-codes.js';

/** First (= added by the receiving server) instance of a header from a raw header block, unfolded. */
export function topHeader(raw, name) {
  const text = (raw?.toString() || '').replace(/\r?\n[ \t]+/g, ' ');
  return text.match(new RegExp(`^${name}:[ \\t]*(.*)$`, 'im'))?.[1] ?? null;
}

/** Authentication-Results shows DKIM pass for domainRe (a regex source) or a subdomain of it. */
export function dkimPasses(authResults, domainRe) {
  return new RegExp(`\\bdkim=pass\\b[^;]*\\bheader\\.d=(?:[\\w-]+\\.)*${domainRe}(?=[\\s;]|$)`, 'i').test(authResults);
}

const MAX_ITEM_LINES = 5;

const lineValue = i => i.qty * Number(i.price.replaceAll('.', '').replace(',', '.'));

/** Item lines as a Discord code block, highest line value (qty × unit price) first; top 5, then "+N more". '' if none parsed. */
export function itemBlock(items) {
  if (!items?.length) return '';
  const lines = items.toSorted((a, b) => lineValue(b) - lineValue(a)).slice(0, MAX_ITEM_LINES).map(i => `${i.qty}× ${(i.set ? `${i.name} (${i.set})` : i.name).replaceAll('`', "'")} ${i.price}`);
  if (items.length > MAX_ITEM_LINES) lines.push(`… +${items.length - MAX_ITEM_LINES} more`);
  return `\n\`\`\`\n${lines.join('\n')}\n\`\`\``;
}

/**
 * Checks one parsed email against all no-buy rules.
 * Returns { ok: true, product, priceCents, receiver, recipientAddress } (letter), { ok: true, paket: { productId, insurance }, receiver, recipientAddress }
 * (DHL Paket: no cap, paid by hand) or { ok: false, reason }.
 */
function decideWith({ subjectOrderId, orderId, addressLines, costEur }, { costTable, products, boughtToday, dailyCap }) {
  if (!orderId) return { ok: false, reason: 'order ID not found in body' };
  if (orderId !== subjectOrderId) return { ok: false, reason: `subject order ${subjectOrderId} ≠ body order ${orderId}` };
  if (!addressLines) return { ok: false, reason: 'address block not found' };
  if (!costEur) return { ok: false, reason: 'shipping cost not found' };

  // Paket entries are keyed per destination: the same CM cost can mean different products by country
  const letterCode = typeof costTable[costEur] === 'string' ? costTable[costEur] : undefined;
  const paketTable = costTable.paket || {};
  if (!letterCode && !Object.values(paketTable).some(t => t[costEur])) {
    return { ok: false, reason: `unknown shipping cost ${costEur.replace('.', ',')} EUR` };
  }

  const parsed = parseAddress(addressLines.join('\n'));
  const country = getCountryCode(parsed.country);
  if (!country) return { ok: false, reason: `unknown country "${parsed.country}"` };

  const paketCode = (paketTable[country] ?? (EU_ISO3.has(country) ? paketTable.EU : undefined))?.[costEur];
  let product, priceCents, paket;
  if (paketCode) {
    const [productId, insurance] = paketCode.split('.');
    paket = { productId, insurance: insurance || null };
  } else {
    if (!letterCode) return { ok: false, reason: `shipping cost ${costEur.replace('.', ',')} EUR has no Paket product for ${country}` };
    product = products.find(p => p.code === letterCode);
    if (!product) return { ok: false, reason: `product ${letterCode} missing from products.json` };
    priceCents = Math.round(product.cost * 100);
    if (boughtToday >= dailyCap) return { ok: false, reason: `daily cap of ${dailyCap} labels reached` };
    if (product.domestic !== (country === 'DEU')) {
      return { ok: false, reason: `${product.name} does not fit destination ${country}` };
    }
  }

  // Email path only (UI can override): catches a house number typed onto the postcode line
  if (!/\p{L}/u.test(parsed.city)) return { ok: false, reason: `city "${parsed.city}" has no letters` };
  // Only where addresses have numbers (DHL's list; Irish ones often don't)
  if (NUMBER_REQUIRED.has(country) && !/\d/.test(parsed.street)) return { ok: false, reason: `street "${parsed.street}" has no house number` };

  // Letter: buyLabel prepares (sanitize + swap) again; checked here too so dry runs report bad addresses.
  // Paket: the prepared receiver goes to DHL as is.
  const receiver = {
    name: parsed.name,
    additionalName: parsed.additionalName || undefined,
    addressLine1: parsed.street,
    addressLine2: parsed.addressLine2 || undefined,
    postalCode: parsed.zip,
    city: parsed.city,
    country
  };
  // Deutsche Post doesn't deliver letters to Packstation / Postfiliale
  const locker = !paket && pakLocker(receiver);
  if (locker) return { ok: false, reason: `letter to ${locker.kind ?? 'Packstation/Postfiliale'} — buy manually or ship as Paket` };

  const prepared = prepareReceiver(receiver, { paket: !!paket });
  if (prepared.errors.length) return { ok: false, reason: prepared.errors.join('; ') };

  return { ok: true, product, priceCents, paket, receiver: paket ? prepared.receiver : receiver, recipientAddress: addressLines.join('\n') };
}

/**
 * decideWith on the order day's fees, then on the other price period's: an order placed before a price switch can arrive after it,
 * and CM may switch its fees on another day than DHL. A fee in both tables is told apart by the destination check.
 */
export function decide(mail, { otherCostTable, ...limits }) {
  const first = decideWith(mail, limits);
  if (first.ok || !otherCostTable) return first;
  const other = decideWith(mail, { ...limits, costTable: otherCostTable });
  return other.ok ? other : first;
}
