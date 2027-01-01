// Nothing changed → nothing asked, read or sent: mailbox, catalog, lists, deliveries.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createPakClient } from '../lib/dhl-private-api.js';
import { createDhlMailPoll } from '../lib/dhl-mail.js';
import { createLabelStorage } from '../lib/label-storage.js';
import { createPaketService } from '../lib/paket.js';
import { createTracker } from '../lib/tracking.js';
import { openDb } from '../lib/db.js';
import { createTrackedRouter, deliveredOrders } from '../routes/tracked.js';
import { createIntakeRouter } from '../routes/intake.js';

const dir = () => fs.mkdtemp(path.join(os.tmpdir(), 'changes-'));

test('catalog: everyone asking at once shares one download, later ones its result, a failed one is asked again', async () => {
  let calls = 0;
  let ok = false;
  const client = createPakClient({ apiKey: 'k', fetchFn: async () => (calls++, ok ? { ok, json: async () => ({ products: {} }) } : { ok, status: 503, text: async () => '' }) });
  const all = () => Promise.allSettled(Array.from({ length: 27 }, () => client.getCatalog()));
  assert.ok((await all()).every(r => r.status === 'rejected'));
  assert.equal(calls, 1);
  ok = true;
  await all();
  await client.getCatalog();
  assert.equal(calls, 2);
});

const paketOrder = { id: 'o1', source: 'ui', productId: 'PAK02', productName: 'DHL Paket 2 kg', insurance: null, receiver: { name: 'A B', addressLine1: 'Weg 1', postalCode: '10115', city: 'Berlin', country: 'DEU' }, recipientAddress: 'A B\nWeg 1\n10115 Berlin' };
async function paketService(storagePath, cart = () => null) {
  const storage = createLabelStorage(storagePath);
  const pakClient = {
    getCatalog: async () => ({ products: {} }), createCart: async () => ({ entryUrl: 'https://dhl/x' }),
    getCart: async () => cart(), getLabel: async () => Buffer.from('pdf'),
  };
  const settings = { get: () => ({ senderAddress: { name: 'S', street: 'Weg 2', postalCode: '10115', city: 'Berlin', country: 'DE' }, printerConfig: {}, intake: { paketCouponEur: 6 } }) };
  return createPaketService({ storage, settings, pakClient, storagePath, publicUrl: 'http://p', confirmEmail: 'x@example.org', notify: async () => {}, print: async () => ({ success: true }) });
}

test('mailbox: opened only while a paid-cart mail can come or waits for the archive; the reminder runs either way', async t => {
  Object.assign(process.env, { MAIL_SERVER: 'h', MAIL_USERNAME: 'u', MAIL_PASSWORD: 'p' });
  t.after(() => { for (const k of ['MAIL_SERVER', 'MAIL_USERNAME', 'MAIL_PASSWORD']) delete process.env[k]; });
  const paid = { state: 'PAYED', notifyUrl: 'http://p/dhl-paid?order=o1&cart=1', items: [{ state: 'PAYED', productId: 'PAK02', pakId: 'P1', shipmentNumber: '0034', position: 0, price: 6 }] };
  const svc = await paketService(await dir(), () => paid);
  let reminders = 0;
  const mails = [];
  let opened = 0;
  const mail = uid => ({ uid, internalDate: new Date(), envelope: { subject: 'Online Frankierung CART00000001', from: [{ address: 'n@dhl.com' }] }, headers: Buffer.from('') });
  const poll = createDhlMailPoll({ ...svc, remindUnpaid: async () => { reminders++; } }, () => (opened++, {
    on() {}, connect: async () => {}, logout: async () => {}, close() {},
    getMailboxLock: async () => ({ release() {} }), search: async () => mails.map(m => m.uid),
    fetch: async function* () { yield* mails; }, messageFlagsAdd: async () => {}, messageMove: async () => { mails.length = 0; },
  }));
  const looks = async () => { const before = opened; await poll(); return opened - before; };
  assert.equal(await looks(), 0, 'no orders');
  await svc.addOrder(paketOrder);
  assert.equal(await looks(), 0, 'nothing opened yet');
  await svc.startPayment('o1');
  assert.equal(await looks(), 1, 'cart opened, not paid');
  mails.push(mail(7));
  assert.equal(await looks(), 1, 'the mail: label fetched');
  assert.equal((await svc.getOrder('o1')).status, 'done');
  assert.equal(await looks(), 1, 'its mail goes to the archive');
  assert.equal(mails.length, 0);
  assert.equal(await looks(), 0);
  assert.equal(reminders, 6);
});

test('mailbox: a second opened cart of a paid order is watched for a week', async () => {
  const svc = await paketService(await dir(), () => ({ state: 'PAYED', notifyUrl: 'http://p/dhl-paid?order=o1&cart=1', items: [{ state: 'PAYED', productId: 'PAK02', pakId: 'P1', shipmentNumber: '0034', position: 0, price: 6 }] }));
  await svc.addOrder(paketOrder);
  await svc.startPayment('o1');
  await svc.startPayment('o1', { force: true });
  await svc.handlePaidCart('CART00000001');
  assert.equal(await svc.mailExpected(), true);
  assert.equal(await svc.mailExpected(Date.now() + 8 * 86_400_000), false);
});

async function world() {
  const storagePath = await dir();
  const storage = createLabelStorage(storagePath);
  const paket = await paketService(storagePath);
  const answers = {};
  const label = await storage.saveLabel(Buffer.from('x'), { voucherId: 'V1', recipientAddress: 'A\nWeg 1\n10115 Berlin' });
  const order = labelId => ({ status: 'bought', tracked: true, labelId, at: new Date().toISOString(), buyer: 'b', recipientAddress: 'A' });
  const save = orders => fs.writeFile(path.join(storagePath, 'cm-orders.json'), JSON.stringify({ orders }));
  await save({ 11: order(label.id) });
  const db = openDb(storagePath);
  let clock = Date.parse('2027-01-01T10:00:00Z');
  const tracker = createTracker({ storagePath, apiKey: 'k', listIds: async () => ['V1'], sleep: async () => {}, now: () => new Date(clock += 7 * 3600_000), fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ shipments: [{ status: answers.V1 }] }) }) });
  return { storagePath, storage, paket, tracker, answers, label, order, save, db };
}

test('deliveries: only orders delivered since the last answer; a letter linked later comes once more', async () => {
  const w = await world();
  const ask = at => deliveredOrders(w, at);
  w.answers.V1 = { statusCode: 'transit', timestamp: '2027-01-01T09:00:00' };
  await w.tracker.poll();
  assert.deepEqual(await ask(''), { at: '', orders: [] });
  w.answers.V1 = { statusCode: 'delivered', timestamp: '2027-01-01T12:00:00' };
  await w.tracker.poll();
  const first = await ask('');
  assert.deepEqual(first.orders.map(o => [o.id, o.tracking[0].statusAt]), [['11', '2027-01-01T12:00:00']]);
  let read = 0;
  const all = w.storage.getAllLabels;
  w.storage.getAllLabels = () => (read++, all());
  assert.deepEqual(await ask(first.at), { at: first.at, orders: [] });
  assert.equal(read, 0, 'no label read');
  await w.save({ 11: w.order(w.label.id), 12: w.order(w.label.id) });
  await w.storage.updateLabel(w.label.id, { cmOrderIds: ['11', '12'], linkedAt: '2027-02-01T10:00:00.000Z' });
  assert.deepEqual((await ask(first.at)).orders.map(o => o.id), ['11', '12']);
});

test('lists: unchanged → 304, a change of order file, label, tracking or mark → new list', async t => {
  const w = await world();
  const settings = { get: () => ({ intake: { dryRun: false } }) };
  const app = express().use(express.json()).use('/tracked', createTrackedRouter(w)).use('/intake', createIntakeRouter({ ...w, settings }));
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise(r => server.once('listening', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  for (const list of ['/tracked', '/intake']) {
    let tag;
    const look = async () => {
      const r = await fetch(url + list, { headers: tag ? { 'If-None-Match': tag } : {} });
      tag = r.headers.get('etag') ?? tag;
      await r.text();
      return r.status;
    };
    assert.equal(await look(), 200);
    assert.equal(await look(), 304);
    await w.storage.updateLabel(w.label.id, { linkedAt: new Date().toISOString() });
    assert.equal(await look(), 200, 'label');
    w.answers.V1 = { statusCode: 'transit', timestamp: '2027-01-01T09:00:00' };
    await w.tracker.poll();
    assert.equal(await look(), 200, 'tracking');
    await w.save({ 11: w.order(w.label.id), 13: w.order(null) });
    assert.equal(await look(), 200, 'orders');
    assert.equal(await look(), 304);
  }
  let price = 10;
  w.paket.listOrders = async () => [{ id: 'p1', source: 'manual', at: new Date().toISOString(), status: 'awaiting-pay', payUrl: '/pay', productId: 'PAK02', carts: [], labels: [], receiver: { country: 'DEU' } }];
  w.paket.quote = async () => price;
  const first = await fetch(`${url}/intake`);
  const ask = async () => { const r = await fetch(`${url}/intake`, { headers: { 'If-None-Match': first.headers.get('etag') } }); await r.text(); return r.status; };
  assert.equal((await first.json()).orders.find(o => o.id === 'p1').price, 10);
  assert.equal(await ask(), 304);
  price = 12;
  assert.equal(await ask(), 200, "DHL's price");
  w.paket.listOrders = async () => [];
  assert.equal((await fetch(`${url}/tracked/cm:11/done`, { method: 'POST' })).status, 200);
  assert.deepEqual(await (await fetch(`${url}/tracked`)).json(), { shipments: [] });
});
