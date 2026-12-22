// One-off: shipped + delivered events for every stored label linked to a CM order → turbosales (SALES_URL).
// shipped = label createdAt, detail = tracking number for tracked products (Paket, letters `tracked` in products.json);
// delivered = tracking.json `statusCode` delivered, at = DHL `statusAt` verbatim. Labels without a cmOrderId
// (older letters, manual buys) are counted, never matched by address. Idempotent (turbosales ignores known events).
// Run: docker exec postpal node scripts/backfill-events.js [--dry]
import fs from 'fs/promises';
import path from 'path';
import { orderIdsOf, trackingOrders } from '../lib/events.js';

const dir = process.env.PDF_STORAGE_PATH || '/data/labels';
const dry = process.argv.includes('--dry');
const read = async f => JSON.parse(await fs.readFile(f, 'utf8'));
const products = await read(path.resolve(process.env.STATIC_PATH || 'public', 'products.json'));
const tracked = new Set(products.filter(p => p.tracked).map(p => p.code));
const labels = (await read(path.join(dir, 'labels.json'))).labels;
const tracking = await read(path.join(dir, 'tracking.json')).catch(() => ({ shipments: {} }));

const events = [];
const stats = { labels: labels.length, unlinked: 0, shipped: 0, tracked: 0, delivered: 0, deliveredUnlinked: 0 };
for (const l of labels) {
  const ids = orderIdsOf(l);
  if (!ids.length) { stats.unlinked++; continue; }
  const track = l.provider === 'dhl-paket' || tracked.has(l.productCode) ? l.trackId || l.voucherId : null;
  for (const id of ids) events.push({ orderKey: `cm:${id}`, kind: 'shipped', at: l.createdAt, source: 'postpal', ...(track && { detail: track }) });
  stats.shipped++;
  if (track) stats.tracked++;
}
const orders = trackingOrders(labels);
for (const [track, s] of Object.entries(tracking.shipments)) {
  if (s.statusCode !== 'delivered' || !s.statusAt) continue;
  const keys = orders.get(track);
  if (!keys) { stats.deliveredUnlinked++; continue; }
  for (const orderKey of keys) events.push({ orderKey, kind: 'delivered', at: s.statusAt, source: 'postpal', detail: track });
  stats.delivered++;
}
if (!dry) {
  const res = await fetch(new URL('/api/events', process.env.SALES_URL), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events }) });
  if (!res.ok) throw new Error(`turbosales ${res.status}: ${await res.text()}`);
  stats.added = (await res.json()).added;
}
console.log(JSON.stringify(stats));
