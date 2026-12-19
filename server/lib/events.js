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

/** Labels → Map tracking number → order key, for labels bought for a CM order (letter: cmOrderId, Paket: meta). */
export function trackingOrders(labels) {
  const map = new Map();
  for (const l of labels) {
    const id = l.cmOrderId ?? l.meta?.cmOrderId;
    const track = l.trackId || l.voucherId;
    if (id && track) map.set(track, `cm:${id}`);
  }
  return map;
}
