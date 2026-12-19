// File-backed outbox to turbosales (SALES_URL; unset = off). Added items are saved first, sent in the background,
// removed once accepted; a failure keeps them for the next try (every 5 min). Never throws.
import fs from 'fs/promises';
import path from 'path';
import { logger } from './logger.js';

const RETRY_MS = 5 * 60_000;

/** send(list, progress(rest)) → the items still to keep (throw = keep what progress last saved, else all). → { init(storagePath) → interval, add(items), flush() → number sent }. */
export function createOutbox(fileName, send, tag) {
  let file = null;
  let queue = Promise.resolve();
  const serial = fn => (queue = queue.then(fn, fn));
  const on = () => file && process.env.SALES_URL;

  async function load() {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') logger.warn(`[${tag}] Outbox unreadable:`, err.message);
      return [];
    }
  }
  async function save(list) {
    await fs.writeFile(file + '.tmp', JSON.stringify(list));
    await fs.rename(file + '.tmp', file);
  }

  function flush() {
    if (!on()) return Promise.resolve(0);
    return serial(async () => {
      const list = await load();
      if (!list.length) return 0;
      let left = list;
      const progress = async rest => { left = rest; await save(rest); };
      try {
        await progress(await send(list, progress));
      } catch (err) {
        logger.warn(`[${tag}] Push failed, kept for retry:`, err.message);
      }
      return list.length - left.length;
    }).catch(() => 0);
  }

  return {
    init(storagePath) {
      file = path.join(storagePath, fileName);
      flush();
      return setInterval(flush, RETRY_MS).unref();
    },
    add(items) {
      if (!on() || !items.length) return Promise.resolve();
      return serial(async () => save([...(await load()), ...items])).then(flush).catch(err => logger.warn(`[${tag}] Queue error:`, err.message));
    },
    flush
  };
}

/** POST json to SALES_URL + urlPath → the Response; throws on network failure. */
export function postSales(urlPath, body) {
  return fetch(new URL(urlPath, process.env.SALES_URL), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000)
  });
}
