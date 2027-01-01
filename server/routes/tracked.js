import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { letterTracking, letterTrackId } from '../lib/tracking.js';
import { paketTracking } from '../lib/paket.js';
import { readCmOrders } from './intake.js';
import { parseAddress } from '../lib/european-address-parser.js';
import { getCountryCode, countryFlag } from '../lib/country-codes.js';
import { openDb } from '../lib/db.js';
import { berlinDay } from '../lib/config.js';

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
      tracking: [letterTracking(trackId)],
    });
  }
  for (const o of paketOrders) {
    list.push({
      key: `paket:${o.id}`, orderKey: o.cmOrderId ? `cm:${o.cmOrderId}` : undefined, kind: 'parcel', at: o.at, buyer: o.buyer, recipient: firstLine(o.recipientAddress),
      flag: countryFlag(getCountryCode(o.receiver?.country)) || flagOf(o.recipientAddress),
      productName: o.productName, status: o.status,
      payUrl: o.status === 'awaiting-pay' ? o.payUrl : undefined,
      tracking: paketTracking(o),
    });
  }
  return list;
}

/** Orders with a number delivered since `at`, all their numbers with DHL's status; labels are read only when there is one. → { at, orders: [{ id, source, tracking }] } */
export async function deliveredOrders(deps, at) {
  const news = deps.tracker.deliveredSince(at);
  if (!news.length) return { at, orders: [] };
  const ids = new Set(news.map(n => n.id));
  const byOrder = Map.groupBy((await listShipments(deps)).filter(s => s.orderKey), s => s.orderKey);
  const orders = [...byOrder].filter(([, list]) => list.some(s => s.tracking.some(t => ids.has(t.id))))
    .map(([key, list]) => ({ id: key.slice(3), source: 'cm', tracking: deps.tracker.withStatus(list.flatMap(s => s.tracking)) }));
  return { at: news.at(-1).at, orders };
}

/** Lists built from cm-orders.json, paket-orders.json, settings and postpal.db (more = what else a list shows): unchanged since the client's copy → 304, nothing read or built. */
export function unchanged(storagePath, more = async () => []) {
  const db = openDb(storagePath);
  const boot = Date.now();
  const mtime = name => fs.stat(path.join(storagePath, name)).then(s => s.mtimeMs, () => 0);
  return async (req, res) => {
    const files = await Promise.all(['cm-orders.json', 'paket-orders.json', 'settings.json'].map(mtime));
    const tag = `"${[boot, berlinDay(), ...files, db.prepare('SELECT total_changes() AS n').get().n, ...await more()].join('.')}"`;
    res.set('ETag', tag);
    if (req.get('If-None-Match') !== tag) return false;
    res.status(304).end();
    return true;
  };
}

/** Tracked shipments (CM tracked letters + all Paket orders) until marked done: table `done` (db.js), key → at. */
export function createTrackedRouter({ storagePath, storage, paket, tracker }) {
  const router = express.Router();
  const db = openDb(storagePath);
  const shipments = () => listShipments({ storagePath, storage, paket });
  const same = unchanged(storagePath);
  const withStatus = entries => tracker ? tracker.withStatus(entries) : entries;

  router.get('/', async (req, res) => {
    if (await same(req, res)) return;
    const list = await shipments();
    const done = new Map(db.prepare('SELECT key, at FROM done').all().map(r => [r.key, r.at]));
    const open = list
      // A label linked after the mark = new number, not at CM yet
      .filter(s => !done.has(s.key) || s.linkedAt > done.get(s.key))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .map(s => ({ ...s, tracking: withStatus(s.tracking) }));
    res.json({ shipments: open });
  });

  // Tracking numbers of one order, done or not (CM shipping page userscript)
  router.get('/order/:orderKey', async (req, res) => {
    const tracking = (await shipments()).filter(s => s.orderKey === req.params.orderKey).flatMap(s => s.tracking);
    if (!tracking.length) return res.status(404).json({ error: 'No tracked shipment for this order' });
    res.json({ tracking: withStatus(tracking) });
  });

  // Marks shipments done; drops marks of vanished ones (source orders are pruned after 14 days)
  function markDone(list, keys) {
    const mark = db.prepare('INSERT OR REPLACE INTO done VALUES (?, ?)');
    for (const k of keys) mark.run(k, new Date().toISOString());
    db.prepare('DELETE FROM done WHERE key NOT IN (SELECT value FROM json_each(?))').run(JSON.stringify(list.map(s => s.key)));
  }

  // Every shipment of one order (CM shipping page userscript, after the tracking number went to CM)
  router.post('/order/:orderKey/done', async (req, res) => {
    const list = await shipments();
    const keys = list.filter(s => s.orderKey === req.params.orderKey).map(s => s.key);
    if (!keys.length) return res.status(404).json({ error: 'No tracked shipment for this order' });
    markDone(list, keys);
    res.json({ ok: true, keys });
  });

  router.post('/:key/done', async (req, res) => {
    const list = await shipments();
    if (!list.some(s => s.key === req.params.key)) return res.status(404).json({ error: 'Unknown shipment' });
    markDone(list, [req.params.key]);
    res.json({ ok: true });
  });

  return router;
}
