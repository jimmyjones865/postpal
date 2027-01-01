// DHL Shipment Tracking – Unified: polls every open tracked shipment, keeps DHL's latest status per tracking number.
// Same key as Private Shipping. Quota 250 calls/day, 1 call/s.
import { berlinDay } from './config.js';
import { openDb } from './db.js';
import { logger } from './logger.js';

export const TRACK_URL = 'https://www.deutschepost.de/en/s/shipment-tracking.html?piececode=';
/** DHL sends trackId only for international Einschreiben; domestic ones are tracked by voucherId. */
export const letterTrackId = label => label.trackId || label.voucherId || null;
export const letterTracking = id => ({ id, url: TRACK_URL + encodeURIComponent(id) });

const URL = 'https://api-eu.dhl.com/track/shipments?trackingNumber=';
const TIMEOUT_MS = 30_000;
const GAP_MS = 1100;

/** Tables `tracking` (latest status per number) and `tracking_calls` (per Berlin day: the daily cap holds across restarts). */
export function createTracker({
  storagePath, apiKey, listIds, onDelivered = () => {},
  dailyCalls = 240, intervalMs = 6 * 3600_000,
  fetchFn = fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), now = () => new Date(),
}) {
  const db = openDb(storagePath);
  let running = null;

  async function check(id) {
    const res = await fetchFn(URL + encodeURIComponent(id), { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'DHL-API-Key': apiKey, accept: 'application/json' } });
    if (res.status === 404) return null;
    if (!res.ok) {
      const err = new Error(`DHL tracking ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const s = (await res.json()).shipments?.[0]?.status;
    if (!s?.statusCode) return null;
    // `status` is a short code (AE, ANNOUNCED); description is the readable text.
    // timestamp may lack a zone: DHL then means local time at the event, so keep the string as given.
    return { statusCode: s.statusCode, status: s.description || s.remark || s.status || null, statusAt: s.timestamp };
  }

  async function poll() {
    const ids = [...new Set(await listIds())];
    db.prepare('DELETE FROM tracking WHERE id NOT IN (SELECT value FROM json_each(?))').run(JSON.stringify(ids));
    const known = new Map(db.prepare('SELECT id, status_code, checked_at FROM tracking').all().map(r => [r.id, r]));

    const day = berlinDay(now());
    db.prepare('DELETE FROM tracking_calls WHERE day <> ?').run(day);
    let calls = db.prepare('SELECT calls FROM tracking_calls WHERE day = ?').get(day)?.calls ?? 0;
    const perRun = Math.floor(dailyCalls / Math.max(1, Math.round(86_400_000 / intervalMs)));
    const fresh = new Date(now().getTime() - intervalMs / 2).toISOString();
    const checkedAt = id => known.get(id)?.checked_at ?? '';

    const due = ids
      .filter(id => known.get(id)?.status_code !== 'delivered' && checkedAt(id) <= fresh)
      .sort((a, b) => checkedAt(a).localeCompare(checkedAt(b)))
      .slice(0, Math.max(0, Math.min(perRun, dailyCalls - calls)));

    let n = 0;
    for (const id of due) {
      if (n++) await sleep(GAP_MS);
      db.prepare('INSERT INTO tracking_calls VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET calls = excluded.calls').run(day, ++calls);
      try {
        const r = await check(id);
        // No answer yet or no more: the last status stays
        db.prepare(`INSERT INTO tracking (id, status_code, status, status_at, checked_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET checked_at = excluded.checked_at
          ${r ? ', status_code = excluded.status_code, status = excluded.status, status_at = excluded.status_at' : ''}`)
          .run(id, r?.statusCode ?? null, r?.status ?? null, r?.statusAt ?? null, now().toISOString());
        if (r?.statusCode === 'delivered')
          Promise.resolve().then(() => onDelivered(id, r)).catch(err => logger.warn(`[Tracking] ${id} delivered hook: ${err.message}`));
      } catch (err) {
        logger.warn(`[Tracking] ${id}: ${err.message}`);
        if (err.status === 429 || err.status === 401 || err.status === 403) break;
      }
    }
    if (due.length) logger.info(`[Tracking] checked ${n}/${ids.length}, ${calls}/${dailyCalls} calls today`);
  }

  // Never overlaps itself; errors only logged
  const run = () => (running ??= poll().catch(err => logger.error('[Tracking] Poll failed:', err)).finally(() => { running = null; }));

  return {
    poll: run,
    start() {
      run();
      return setInterval(run, intervalMs);
    },
    /** Numbers that turned delivered after `at` (ISO), oldest first; a delivered one is not checked again. → [{ id, at }] */
    deliveredSince: at => db.prepare("SELECT id, checked_at AS at FROM tracking WHERE status_code = 'delivered' AND checked_at > ? ORDER BY checked_at").all(at),
    /** tracking entries ({ id, … }) with DHL's statusCode, status, statusAt where seen */
    withStatus: entries => entries.map(t => ({
      ...t, ...db.prepare('SELECT status_code AS statusCode, status, status_at AS statusAt FROM tracking WHERE id = ? AND status_code IS NOT NULL').get(t.id),
    })),
  };
}
