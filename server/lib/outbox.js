// Outbox to turbosales (SALES_URL; unset = off), table `outbox`: saved first, sent in the background in order, removed
// once accepted, retried every 5 min. A 404 (address before its sale) or 5xx stays; any other 4xx won't heal and goes.
import { openDb } from './db.js';
import { logger } from './logger.js';

const RETRY_MS = 5 * 60_000;
let db = null;
let queue = Promise.resolve();

async function send() {
  let sent = 0;
  for (const { id, path, body } of db.prepare('SELECT * FROM outbox ORDER BY id').all()) {
    const res = await fetch(new URL(path, process.env.SALES_URL), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: AbortSignal.timeout(10_000)
    });
    if (res.status === 404 || res.status >= 500) continue;
    if (!res.ok) logger.error('[Sales] Push rejected, dropped:', path, res.status, (await res.text()).slice(0, 200));
    db.prepare('DELETE FROM outbox WHERE id = ?').run(id);
    sent++;
  }
  return sent;
}

/** Sends what waits, after any run under way; → number gone from the outbox. Never throws. */
export function flushOutbox() {
  if (!db || !process.env.SALES_URL) return Promise.resolve(0);
  return (queue = queue.then(send).catch(err => {
    logger.warn('[Sales] Push failed, kept for retry:', err.message);
    return 0;
  }));
}

/** → interval handle */
export function startOutbox(storagePath) {
  db = openDb(storagePath);
  flushOutbox();
  return setInterval(flushOutbox, RETRY_MS).unref();
}

/** Saves a POST and sends it in the background. Never throws. */
export async function post(path, body) {
  if (!db || !process.env.SALES_URL) return;
  try {
    db.prepare('INSERT INTO outbox (path, body) VALUES (?, ?)').run(path, JSON.stringify(body));
  } catch (err) {
    return logger.error('[Sales] Not saved for sending:', path, err.message);
  }
  await flushOutbox();
}
