// Postage, fixed addresses, fee-table changes → turbosales (SALES_URL) through `sales-outbox.json` (outbox.js):
// a push lost while turbosales is down left its order on the table estimate. Sales themselves come from intake.

import { createOutbox, postSales } from './outbox.js';
import { logger } from './logger.js';

// Each item on its own: a 404 (address before its sale) or 5xx stays for retry, any other 4xx won't heal and goes.
const outbox = createOutbox('sales-outbox.json', async (list, progress) => {
  const keep = [];
  for (let i = 0; i < list.length; i++) {
    const { path, body } = list[i];
    const res = await postSales(path, body);
    if (!res.ok) {
      const text = (await res.text()).slice(0, 200);
      if (res.status === 404 || res.status >= 500) keep.push(list[i]);
      else logger.warn('[Sales] Push rejected, dropped:', path, res.status, text);
    }
    await progress([...keep, ...list.slice(i + 1)]);
  }
  return keep;
}, 'Sales');

/** Starts the outbox in storagePath; → interval handle. */
export const initSales = storagePath => outbox.init(storagePath);
export const flushSales = () => outbox.flush();
const post = (path, body) => outbox.add([{ path, body }]);

export function pushPostage(shipmentId, postageEur, product) {
  if (!shipmentId || typeof postageEur !== 'number') return Promise.resolve();
  return post(`/api/sales/${encodeURIComponent(shipmentId)}/postage`, { postageEur, product: product || null });
}

/** Address fixed in the Intake tab → turbosales holds what the label shows. */
export function pushAddress(shipmentId, addressLines) {
  if (!shipmentId || !addressLines?.length) return Promise.resolve();
  return post(`/api/sales/${encodeURIComponent(shipmentId)}/address`, { addressLines });
}

/** Fee → product tables changed → turbosales re-prices its estimates. */
export const pushReprice = () => post('/api/postage/reprice', {});

/** Paket label → real postage. DHL bills a coupon-paid PAK02 as 0: cost = coupon price. null = 0 on another product (don't send). */
export function paketPostageEur(price, productCode, couponEur) {
  if (typeof price !== 'number') return null;
  if (price > 0) return price;
  return productCode === 'PAK02' ? couponEur : null;
}
