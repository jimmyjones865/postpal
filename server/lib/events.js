// Order events → turbosales `POST /api/events` (outbox.js): shipped (label bought, tracking number) and delivered (DHL).
// Never awaited by label buying; turbosales ignores a re-sent event.
import { post } from './outbox.js';

/** Events: { orderKey, kind, at, detail? }, source added here. */
export const pushEvents = async events => {
  if (events.length) await post('/api/events', { events: events.map(e => ({ ...e, source: 'postpal' })) });
};

/** CM order ids a label is for; several = one letter, the first carries the postage. */
export const orderIdsOf = l => l.cmOrderIds ?? [l.cmOrderId ?? l.meta?.cmOrderId].filter(Boolean);

/** Labels → Map tracking number → order keys, for labels of CM orders. */
export function trackingOrders(labels) {
  const map = new Map();
  for (const l of labels) {
    const ids = orderIdsOf(l);
    const track = l.trackId || l.voucherId;
    if (ids.length && track) map.set(track, ids.map(id => `cm:${id}`));
  }
  return map;
}
