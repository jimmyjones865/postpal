// CM order states (cm-orders.json): dedupe, purchase lookup and daily cap all read them.
import fs from 'node:fs/promises';
import path from 'node:path';
import { berlinDay } from './config.js';
import { writeJson } from './json-file.js';
import { logger } from './logger.js';

// Dedupe: intake can send an order again within its 7-day mail lookback; 14 leaves margin
const KEEP_MS = 14 * 86_400_000;
// Statuses where DHL definitely took no money; everything else with a product counts toward the cap
const NOT_SPENT = new Set(['dry-run', 'failed', 'retry']);
// Carried from one status to the next: a retry order is processed again from them
const KEEP = ['buyer', 'mail', 'soldPosted', 'manual', 'receivedAt', 'notes'];

export function createCmOrders(storagePath) {
  const statePath = path.join(storagePath, 'cm-orders.json');
  let state;

  async function save() {
    const cutoff = Date.now() - KEEP_MS;
    for (const [id, o] of Object.entries(state.orders)) if (Date.parse(o.at) < cutoff) delete state.orders[id];
    await writeJson(statePath, state);
  }

  /** Throws on an unreadable or unwritable file; state then stays unset and no order is accepted. */
  async function load() {
    try {
      state = await fs.readFile(statePath, 'utf8').then(JSON.parse, err => {
        if (err.code !== 'ENOENT') throw err;
        return { orders: {} };
      });
      for (const [id, order] of Object.entries(state.orders)) {
        if (order.status !== 'processing') continue;
        order.status = 'interrupted';
        await tell(id, `⚠️ CM ${id}: restart during purchase — checking DHL${order.shopOrderId ? ` (order ${order.shopOrderId})` : ''} on the next poll.`, true);
      }
      await save();
    } catch (err) {
      state = undefined;
      throw err;
    }
  }

  function boughtToday() {
    const today = berlinDay();
    return Object.values(state.orders)
      .filter(o => o.productCode && !NOT_SPENT.has(o.status) && berlinDay(o.at) === today).length;
  }

  /** Order outcome line for intake (newest 10 kept). Never logged: the text can hold the address. */
  async function tell(orderId, text, alert = false) {
    const o = state.orders[orderId];
    if (!o) return logger.warn(`[CM] Note for unknown order ${orderId} dropped`);
    o.notes = [...(o.notes || []), { at: new Date().toISOString(), text, alert }].slice(-10);
    await save();
  }

  async function record(orderId, status, detail) {
    const prev = state.orders[orderId] || {};
    const kept = Object.fromEntries(KEEP.filter(k => k in prev).map(k => [k, prev[k]]));
    state.orders[orderId] = { status, at: new Date().toISOString(), ...kept, ...detail };
    await save();
  }

  return { load, save, tell, record, boughtToday, get state() { return state; }, get orders() { return state.orders; } };
}
