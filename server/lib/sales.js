// Postage, fixed addresses, fee-table changes → turbosales (outbox.js). Sales themselves come from intake.
import { post } from './outbox.js';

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
