import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createOrderLabels, parseOrderIds } from '../lib/order-labels.js';
import { initSales, flushSales } from '../lib/sales.js';
import { initEvents, flushEvents } from '../lib/events.js';
import { createLabelsRouter } from '../routes/labels.js';
import { listShipments } from '../routes/tracked.js';

const TABLES = {
  costTable: {}, history: {}, next: null,
  products: [
    { code: '1', name: 'Standardbrief', cost: 0.95 },
    { code: '11', name: 'Kompaktbrief', cost: 1.1 },
    { code: '1002', name: 'Standard ESE', cost: 3.3, tracked: true },
    { code: '1012', name: 'Kompakt ESE', cost: 3.45, tracked: true },
  ],
};
const ADDR = 'Ada Muster\nWeg 1\n10115 Berlin\nGermany';
const T = h => `2026-12-22T${String(h).padStart(2, '0')}:00:00.000Z`;
const label = (id, code, h, more = {}) => ({ id, productCode: code, productName: TABLES.products.find(p => p.code === code).name, voucherId: `V${id}`, trackId: null, recipientAddress: ADDR, createdAt: T(h), ...more });

/** labels + orders in memory, turbosales as a real HTTP server; last(id) = what turbosales holds. */
async function setup(labels, orders) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'order-labels-'));
  const postage = {}, events = [], address = {};
  const app = express().use(express.json());
  app.get('/api/sales/:id', (req, res) => res.sendStatus(req.params.id === 'cm:999999' ? 404 : 200));
  app.post('/api/sales/:id/postage', (req, res) => { (postage[req.params.id] ??= []).push(req.body); res.json({}); });
  app.post('/api/sales/:id/address', (req, res) => { address[req.params.id] = req.body.addressLines; res.json({}); });
  app.post('/api/events', (req, res) => { events.push(...req.body.events); res.json({}); });
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  process.env.SALES_URL = `http://127.0.0.1:${server.address().port}`;
  const timers = [initSales(dir), initEvents(dir)];
  const storage = {
    getAllLabels: async () => labels,
    getLabel: async id => labels.find(l => l.id === id) ?? null,
    updateLabel: async (id, f) => Object.assign(labels.find(l => l.id === id), f),
    saveLabel: async (_b, info) => { const l = { id: 'NEW', ...info, createdAt: T(18) }; labels.unshift(l); return l; },
  };
  const tell = async (id, text, alert) => { (orders[id].notes ??= []).push({ text, alert }); };
  const ol = createOrderLabels({ storage, editOrders: fn => fn({ orders, tell, save: async () => {} }), tables: async () => TABLES });
  // Queued behind whatever was just added
  const settle = () => Promise.all([flushSales(), flushEvents()]);
  const close = async () => { timers.forEach(clearInterval); delete process.env.SALES_URL; await new Promise(r => server.close(r)); };
  return { ol, storage, postage, events, address, settle, close, dir };
}
const last = a => a?.at(-1);

test('parseOrderIds: comma / space list, unique, digits only', () => {
  assert.deepEqual(parseOrderIds('1321572540, 1320093051 1321572540'), ['1321572540', '1320093051']);
  assert.deepEqual(parseOrderIds(undefined), []);
  assert.equal(parseOrderIds('cm:1321572540'), null);
});

test('refunded label, bigger one linked: order, postage, number, note follow; second link adds nothing', async () => {
  const labels = [label('B', '1012', 18), label('A', '1002', 17, { cmOrderId: '100001', refund: { state: 'open' } })];
  const orders = { 100001: { status: 'bought', at: T(17), labelId: 'A', tracked: true, recipientAddress: ADDR } };
  const s = await setup(labels, orders);
  try {
    assert.equal(await s.ol.check(['100001'], ADDR), null);
    await s.ol.link(labels[0], ['100001']);
    await s.settle();
    assert.deepEqual(last(s.postage['100001']), { postageEur: 3.45, product: 'Kompakt ESE' });
    assert.deepEqual(s.events.map(e => [e.orderKey, e.kind, e.at, e.detail]), [['cm:100001', 'shipped', T(18), 'VB']]);
    assert.equal(orders[100001].labelId, 'B');
    assert.equal(orders[100001].at, T(17));
    assert.match(orders[100001].notes[0].text, /Kompakt ESE 3\.45 €[\s\S]*VB/);
    assert.deepEqual(s.address, {}, 'same address: not sent');
    await s.ol.link(labels[0], ['100001']);
    await s.settle();
    assert.equal(s.events.length, 1);

    await fs.writeFile(path.join(s.dir, 'cm-orders.json'), JSON.stringify({ orders }));
    const list = () => listShipments({ storagePath: s.dir, storage: s.storage, paket: { listOrders: async () => [] } });
    assert.deepEqual((await list()).map(x => x.tracking[0].id), ['VB']);
    labels[0].refund = {};
    assert.deepEqual(await list(), [], 'refunded label is not tracked');
  } finally { await s.close(); }
});

test('several orders in one letter: first carries the postage, others 0, all get the number', async () => {
  const labels = [label('B', '1012', 18), label('A1', '1', 9, { cmOrderId: '100001', refund: {} }), label('A2', '1', 9, { cmOrderId: '100002', refund: {} })];
  const orders = { 100001: { status: 'bought', labelId: 'A1' }, 100002: { status: 'bought', labelId: 'A2' } };
  const s = await setup(labels, orders);
  try {
    await s.ol.link(labels[0], ['100001', '100002']);
    await s.settle();
    assert.equal(last(s.postage['100001']).postageEur, 3.45);
    assert.equal(last(s.postage['100002']).postageEur, 0);
    assert.deepEqual(s.events.map(e => [e.orderKey, e.detail]), [['cm:100001', 'VB'], ['cm:100002', 'VB']]);
  } finally { await s.close(); }
});

test('refund only → 0 + note; DHL declines → cost back; with a replacement → both count', async () => {
  const labels = [label('A', '1002', 17, { cmOrderId: '100001', refund: {} })];
  const orders = { 100001: { status: 'bought', labelId: 'A' } };
  const s = await setup(labels, orders);
  try {
    await s.ol.refundChanged(labels[0], { note: true });
    await s.settle();
    assert.deepEqual(last(s.postage['100001']), { postageEur: 0, product: null });
    assert.match(orders[100001].notes[0].text, /refunded, no label now/);
    labels[0].refund.state = 'rejected';
    await s.ol.refundChanged(labels[0]);
    await s.settle();
    assert.equal(last(s.postage['100001']).postageEur, 3.3);
    labels.unshift(label('B', '1012', 18));
    await s.ol.link(labels[0], ['100001']);
    await s.settle();
    assert.equal(last(s.postage['100001']).postageEur, 6.75);
  } finally { await s.close(); }
});

test('label bought before the one it replaces: its number is still the newest; new address goes to turbosales with the old country', async () => {
  const labels = [label('A', '1002', 17, { cmOrderId: '100001', refund: {} }), label('B', '1012', 8, { recipientAddress: 'Ada Muster\nAllee 2\n20095 Hamburg' })];
  const s = await setup(labels, {});
  try {
    assert.equal(await s.ol.check(['100001'], labels[1].recipientAddress), null, 'same name = same buyer');
    await s.ol.link(labels[1], ['100001']);
    await s.settle();
    assert.equal(s.events[0].at, '2026-12-22T17:00:01.000Z');
    assert.deepEqual(s.address['100001'], ['Ada Muster', 'Allee 2', '20095 Hamburg', 'Germany']);
  } finally { await s.close(); }
});

test('check: other buyer, open purchase, Paket, unknown order refused', async () => {
  const labels = [label('A', '1', 9, { cmOrderId: '100001' }), { id: 'P', provider: 'dhl-paket', meta: { cmOrderId: '100003' } }];
  const s = await setup(labels, { 100001: { status: 'bought', labelId: 'A' }, 100002: { status: 'uncertain' } });
  try {
    const other = 'Bob Beispiel\nGasse 3\n50667 Köln';
    assert.match(await s.ol.check(['100001'], other), /goes to Ada Muster/);
    assert.equal(await s.ol.check(['100001'], other, labels[0]), null, 'upgrade: address may change');
    assert.match(await s.ol.check(['100002'], ADDR), /uncertain/);
    assert.match(await s.ol.check(['100003'], ADDR), /Paket/);
    assert.match(await s.ol.check(['999999'], ADDR), /unknown order/);
  } finally { await s.close(); }
});

test('upgrade over HTTP: bought first, then old refunded; failed buy refunds nothing; failed refund reported and both paid', async () => {
  const labels = [label('A', '1002', 17, { cmOrderId: '100001' })];
  const s = await setup(labels, { 100001: { status: 'bought', labelId: 'A' } });
  const calls = [];
  let buyOk = false, refundOk = false;
  const dhl = {
    getAccessToken: async () => ({ accessToken: 't' }), initShoppingCart: async () => 'SO', buildPurchasePayload: p => p,
    purchaseLabel: async () => { calls.push('buy'); return buyOk ? { success: true, pdfUrl: 'https://internetmarke.deutschepost.de/x.pdf', voucherId: 'VN', newBalance: 1 } : { success: false, status: 400, error: 'no' }; },
    refundVoucher: async (_t, l) => { calls.push(`refund ${l.id}`); return refundOk ? { success: true, shopRetoureId: '1', retoureTransactionId: '2' } : { success: false, status: 400, details: 'nope' }; },
  };
  const settings = { get: () => ({ senderAddress: { name: 'S', street: 'Weg 2', postalCode: '10115', city: 'Berlin', country: 'DE' }, printerConfig: {} }) };
  const server = http.createServer(express().use(express.json()).use('/labels', createLabelsRouter({ storage: s.storage, dhlClient: dhl, getCredentials: () => ({}), settings, orderLabels: s.ol, tables: async () => TABLES })));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const real = globalThis.fetch;
  mock.method(globalThis, 'fetch', (u, o) => String(u).includes('deutschepost') ? Promise.resolve(new Response('%PDF')) : real(u, o));
  const body = { receiver: { name: 'Ada Muster', addressLine1: 'Weg 1', postalCode: '10115', city: 'Berlin', country: 'DEU' }, productCode: '1012', recipientAddress: ADDR, orderIds: ['100001'], replaceLabelId: 'A' };
  const buy = b => real(`http://127.0.0.1:${server.address().port}/labels/purchase`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(async r => [r.status, await r.json()]);
  try {
    assert.equal((await buy({ ...body, orderIds: ['100009'] }))[0], 400);
    assert.equal((await buy({ ...body, productCode: '999' }))[0], 400);
    assert.deepEqual(calls, [], 'wrong order, unknown product: nothing bought');
    assert.equal((await buy(body))[0], 400);
    assert.deepEqual(calls, ['buy']);
    assert.equal(labels.length, 1);

    buyOk = true;
    const [, r] = await buy(body);
    assert.deepEqual(calls, ['buy', 'buy', 'refund A']);
    assert.match(r.refundError, /nope/);
    await s.settle();
    assert.equal(last(s.postage['100001']).postageEur, 6.75);

    labels.shift();
    delete labels[0].refund;
    refundOk = true;
    assert.equal((await buy(body))[1].refundError, undefined);
    await s.settle();
    assert.ok(labels[1].refund);
    assert.deepEqual(last(s.postage['100001']), { postageEur: 3.45, product: 'Kompakt ESE' });
  } finally {
    mock.restoreAll();
    await new Promise(r => server.close(r));
    await s.close();
  }
});
