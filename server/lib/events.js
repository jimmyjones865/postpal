// Order events → turbosales `POST /api/events` (SALES_URL; unset = off): shipped (label bought, tracking number) and
// delivered (DHL). Outbox `events-outbox.json` in the storage dir (outbox.js); never awaited by label buying.
// turbosales ignores a re-sent event.
import { createOutbox, postSales } from './outbox.js';

const outbox = createOutbox('events-outbox.json', async (list, progress) => {
  while (list.length) {
    const chunk = list.slice(0, 1000);
    const res = await postSales('/api/events', { events: chunk });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
    list = list.slice(chunk.length);
    await progress(list);
  }
  return list;
}, 'Events');

/** Starts the outbox in storagePath; → interval handle. */
export const initEvents = storagePath => outbox.init(storagePath);

/** Queues events ({ orderKey, kind, at, detail? }, source postpal added) and sends them in the background. */
export const pushEvents = events => outbox.add(events.map(e => ({ ...e, source: 'postpal' })));

/** Sends the outbox (chunks of 1000); → number sent. Never throws. */
export const flushEvents = () => outbox.flush();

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
