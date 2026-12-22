import express from 'express';
import fs from 'fs/promises';
import path from 'path';
import { TRACK_URL as LETTER_TRACK_URL, letterTrackId } from '../lib/tracking.js';
import { TRACK_URL as PAKET_TRACK_URL } from '../lib/paket.js';
import { readCmOrders } from './intake.js';
import { parseAddress } from '../lib/european-address-parser.js';
import { getCountryCode, countryFlag } from '../lib/country-codes.js';

// First use starts the list this far back; older shipments count as done
const START_BACK_MS = 3 * 86_400_000;

const firstLine = text => (text || '').split('\n').find(l => l.trim())?.trim();
const flagOf = recipientAddress => countryFlag(getCountryCode(parseAddress(recipientAddress || '').country));

export async function listShipments({ storagePath, storage, paket }) {
  const [cm, paketOrders, labels] = await Promise.all([readCmOrders(storagePath), paket.listOrders(), storage.getAllLabels()]);
  const labelById = new Map(labels.map(l => [l.id, l]));
  const list = [];
  for (const [id, o] of Object.entries(cm)) {
    const label = o.status === 'bought' && o.tracked && o.labelId && labelById.get(o.labelId);
    const trackId = label && !label.refund && letterTrackId(label);
    if (!trackId) continue;
    list.push({
      key: `cm:${id}`, orderKey: `cm:${id}`, kind: 'letter', at: o.at, linkedAt: label.linkedAt, buyer: o.buyer, flag: flagOf(o.recipientAddress), recipient: firstLine(o.recipientAddress),
      productName: o.productName, status: o.status,
      tracking: [{ id: trackId, url: LETTER_TRACK_URL + encodeURIComponent(trackId) }],
    });
  }
  for (const o of paketOrders) {
    list.push({
      key: `paket:${o.id}`, orderKey: o.cmOrderId ? `cm:${o.cmOrderId}` : undefined, kind: 'parcel', at: o.at, buyer: o.buyer, recipient: firstLine(o.recipientAddress),
      flag: countryFlag(getCountryCode(o.receiver?.country)) || flagOf(o.recipientAddress),
      productName: o.productName, status: o.status,
      payUrl: o.status === 'awaiting-pay' ? o.payUrl : undefined,
      tracking: o.labels.map(l => ({ id: l.shipmentNumber, url: PAKET_TRACK_URL + encodeURIComponent(l.shipmentNumber) })),
    });
  }
  return list;
}

// A label linked after the mark = new number, not at CM yet
const isDone = (state, s) => state.done[s.key] && !(s.linkedAt > state.done[s.key]);

/** Tracked shipments (CM tracked letters + all Paket orders) until marked done. State: tracked-done.json { since, done: { key: at } }. */
export function createTrackedRouter({ storagePath, storage, paket, tracker }) {
  const router = express.Router();
  const file = path.join(storagePath, 'tracked-done.json');
  let queue = Promise.resolve();

  async function loadState() {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      const state = { since: new Date(Date.now() - START_BACK_MS).toISOString(), done: {} };
      await saveState(state);
      return state;
    }
  }

  async function saveState(state) {
    await fs.writeFile(file + '.tmp', JSON.stringify(state, null, 2));
    await fs.rename(file + '.tmp', file);
  }

  const serial = fn => (queue = queue.then(fn, fn));
  const shipments = () => listShipments({ storagePath, storage, paket });

  router.get('/', async (req, res) => {
    const [state, list] = await Promise.all([serial(loadState), shipments()]);
    const open = list
      .filter(s => !isDone(state, s) && Date.parse(s.at) >= Date.parse(state.since))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .map(s => ({ ...s, tracking: s.tracking.map(t => ({ ...t, ...tracker?.get(t.id) })) }));
    res.json({ shipments: open });
  });

  // Tracking numbers of one order, done or not (CM shipping page userscript)
  router.get('/order/:orderKey', async (req, res) => {
    const tracking = (await shipments()).filter(s => s.orderKey === req.params.orderKey).flatMap(s => s.tracking);
    if (!tracking.length) return res.status(404).json({ error: 'No tracked shipment for this order' });
    res.json({ tracking: tracking.map(t => ({ ...t, ...tracker?.get(t.id) })) });
  });

  // Marks shipments done; drops marks of vanished ones (source orders are pruned after 14 days)
  async function markDone(list, keys) {
    const live = new Set(list.map(s => s.key));
    await serial(async () => {
      const state = await loadState();
      const at = new Date().toISOString();
      for (const k of keys) state.done[k] = at;
      for (const k of Object.keys(state.done)) if (!live.has(k)) delete state.done[k];
      await saveState(state);
    });
  }

  // Every shipment of one order (CM shipping page userscript, after the tracking number went to CM)
  router.post('/order/:orderKey/done', async (req, res) => {
    const list = await shipments();
    const keys = list.filter(s => s.orderKey === req.params.orderKey).map(s => s.key);
    if (!keys.length) return res.status(404).json({ error: 'No tracked shipment for this order' });
    await markDone(list, keys);
    res.json({ ok: true, keys });
  });

  router.post('/:key/done', async (req, res) => {
    const list = await shipments();
    if (!list.some(s => s.key === req.params.key)) return res.status(404).json({ error: 'Unknown shipment' });
    await markDone(list, [req.params.key]);
    res.json({ ok: true });
  });

  return router;
}
