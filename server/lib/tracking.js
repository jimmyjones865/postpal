// DHL Shipment Tracking – Unified: polls every open tracked shipment, keeps DHL's latest status per tracking number.
// Same key as Private Shipping. Quota 250 calls/day, 1 call/s.
import fs from 'fs/promises';
import path from 'path';
import { logger } from './logger.js';
import { berlinDay } from './config.js';

export const TRACK_URL = 'https://www.deutschepost.de/en/s/shipment-tracking.html?piececode=';
/** DHL sends trackId only for international Einschreiben; domestic ones are tracked by voucherId. */
export const letterTrackId = label => label.trackId || label.voucherId || null;

const URL = 'https://api-eu.dhl.com/track/shipments?trackingNumber=';
const TIMEOUT_MS = 30_000;
const GAP_MS = 1100;

/**
 * State `tracking.json`: { day, calls, shipments: { id: { statusCode, status, statusAt, checkedAt } } }.
 * `calls` counts per Berlin day and survives restarts, so the daily cap holds across deploys.
 */
export function createTracker({
  storagePath, apiKey, listIds, onDelivered = () => {},
  dailyCalls = 240, intervalMs = 6 * 3600_000,
  fetchFn = fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), now = () => new Date(),
}) {
  const file = path.join(storagePath, 'tracking.json');
  let state = { day: null, calls: 0, shipments: {} };
  let loaded = false;
  let running = null;

  async function load() {
    try {
      state = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    loaded = true;
  }

  async function save() {
    await fs.writeFile(file + '.tmp', JSON.stringify(state, null, 2));
    await fs.rename(file + '.tmp', file);
  }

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
    if (!loaded) await load();
    const ids = new Set(await listIds());
    for (const id of Object.keys(state.shipments)) if (!ids.has(id)) delete state.shipments[id];

    const day = berlinDay(now());
    if (state.day !== day) Object.assign(state, { day, calls: 0 });
    const runs = Math.max(1, Math.round(86_400_000 / intervalMs));
    const perRun = Math.floor(dailyCalls / runs);
    const fresh = now().getTime() - intervalMs / 2;

    const due = [...ids]
      .filter(id => state.shipments[id]?.statusCode !== 'delivered')
      .filter(id => !(Date.parse(state.shipments[id]?.checkedAt) > fresh))
      .sort((a, b) => (Date.parse(state.shipments[a]?.checkedAt) || 0) - (Date.parse(state.shipments[b]?.checkedAt) || 0))
      .slice(0, Math.max(0, Math.min(perRun, dailyCalls - state.calls)));

    let n = 0;
    for (const id of due) {
      if (n++) await sleep(GAP_MS);
      state.calls++;
      try {
        const r = await check(id);
        const was = state.shipments[id]?.statusCode;
        state.shipments[id] = { ...state.shipments[id], ...r, checkedAt: now().toISOString() };
        if (r?.statusCode === 'delivered' && was !== 'delivered')
          Promise.resolve().then(() => onDelivered(id, r)).catch(err => logger.warn(`[Tracking] ${id} delivered hook: ${err.message}`));
      } catch (err) {
        logger.warn(`[Tracking] ${id}: ${err.message}`);
        if (err.status === 429 || err.status === 401 || err.status === 403) break;
      }
    }
    await save();
    if (due.length) logger.info(`[Tracking] checked ${n}/${ids.size}, ${state.calls}/${dailyCalls} calls today`);
  }

  // Never overlaps itself; errors only logged
  const run = () => (running ??= poll().catch(err => logger.error('[Tracking] Poll failed:', err)).finally(() => { running = null; }));

  return {
    poll: run,
    start() {
      run();
      return setInterval(run, intervalMs);
    },
    /** { statusCode, status, statusAt } for a tracking number, or {} if never seen */
    get(id) {
      const s = state.shipments[id];
      return s?.statusCode ? { statusCode: s.statusCode, status: s.status, statusAt: s.statusAt } : {};
    },
  };
}
