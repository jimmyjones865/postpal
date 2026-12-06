// Order events → turbosales `POST /api/events` (SALES_URL; unset = off): shipped (label bought, tracking number) and
// delivered (DHL). Outbox file `events-outbox.json` in the storage dir: added events are saved first, sent in the
// background, removed once turbosales accepts them; a failure keeps them for the next try (every 5 min). Never
// throws, never awaited by label buying. turbosales ignores a re-sent event.
import fs from 'fs/promises';
import path from 'path';
import { logger } from './logger.js';

const RETRY_MS = 5 * 60_000;
let file = null;
let queue = Promise.resolve();
const serial = fn => (queue = queue.then(fn, fn));

async function load() {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') logger.warn('[Events] Outbox unreadable:', err.message);
    return [];
  }
}
async function save(list) {
  await fs.writeFile(file + '.tmp', JSON.stringify(list));
  await fs.rename(file + '.tmp', file);
}

/** Starts the outbox in storagePath; → interval handle. */
export function initEvents(storagePath) {
  file = path.join(storagePath, 'events-outbox.json');
  flushEvents();
  return setInterval(flushEvents, RETRY_MS).unref();
}

/** Queues events ({ orderKey, kind, at, detail? }, source postpal added) and sends them in the background. */
export function pushEvents(events) {
  if (!file || !process.env.SALES_URL || !events.length) return Promise.resolve();
  const add = events.map(e => ({ ...e, source: 'postpal' }));
  return serial(async () => save([...(await load()), ...add])).then(flushEvents).catch(err => logger.warn('[Events] Queue error:', err.message));
}

/** Sends the outbox (chunks of 1000); → number sent. Never throws. */
export function flushEvents() {
  if (!file || !process.env.SALES_URL) return Promise.resolve(0);
  return serial(async () => {
    let list = await load();
    let sent = 0;
    try {
      while (list.length) {
        const chunk = list.slice(0, 1000);
        const res = await fetch(new URL('/api/events', process.env.SALES_URL), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ events: chunk }),
          signal: AbortSignal.timeout(10_000)
        });
        if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
        list = list.slice(chunk.length);
        sent += chunk.length;
        await save(list);
      }
    } catch (err) {
      logger.warn('[Events] Push failed, kept for retry:', err.message);
    }
    return sent;
  }).catch(() => 0);
}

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
