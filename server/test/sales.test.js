import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { openDb } from '../lib/db.js';
import { flushOutbox, startOutbox } from '../lib/outbox.js';
import { pushPostage, pushAddress, pushReprice, paketPostageEur } from '../lib/sales.js';
import { pingIfTablesChanged } from '../lib/postage.js';

test('sales outbox: saved first, kept while turbosales is down or answers 404/5xx, a bad request dropped', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sales-'));
  const got = [];
  let status = 503;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      got.push({ url: req.url, body: JSON.parse(body) });
      res.writeHead(req.url.endsWith('/address') ? 404 : req.url.includes('bad') ? 400 : status).end('{}');
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const outbox = () => openDb(dir).prepare('SELECT path, body FROM outbox ORDER BY id').all().map(r => ({ path: r.path, body: JSON.parse(r.body) }));
  try {
    delete process.env.SALES_URL;
    clearInterval(startOutbox(dir));
    await pushPostage('1', 1.8, 'Standardbrief');
    assert.equal(got.length, 0);
    process.env.SALES_URL = `http://127.0.0.1:${server.address().port}`;
    await pushPostage('1', 1.8, 'Standardbrief');
    await pushPostage('1', null, 'x');
    await pushAddress('1', ['A', 'B']);
    await pushAddress('1', []);
    await pushPostage('bad', 1, 'x');
    await pushReprice();
    const postage = { path: '/api/sales/1/postage', body: { postageEur: 1.8, product: 'Standardbrief' } };
    const address = { path: '/api/sales/1/address', body: { addressLines: ['A', 'B'] } };
    const reprice = { path: '/api/postage/reprice', body: {} };
    assert.deepEqual(outbox(), [postage, address, reprice]);
    status = 200;
    assert.equal(await flushOutbox(), 2);
    assert.deepEqual(outbox(), [address]);
    assert.deepEqual(got.slice(-3).map(g => [g.url, g.body]), [[postage.path, postage.body], [address.path, address.body], [reprice.path, reprice.body]]);
  } finally {
    delete process.env.SALES_URL;
    await new Promise(r => server.close(r));
  }
});

test('pingIfTablesChanged: pings once per tables hash', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tables-'));
  // repo: public/ beside server/; image: inside it
  process.env.STATIC_PATH = ['../../public', '../public'].map(p => new URL(p, import.meta.url).pathname).find(p => existsSync(path.join(p, 'products.json')));
  let pings = 0;
  const ping = async () => { pings++; };
  assert.equal(await pingIfTablesChanged(dir, ping), true);
  assert.equal(await pingIfTablesChanged(dir, ping), false);
  await fs.writeFile(path.join(dir, 'postage-tables.sha'), 'old');
  assert.equal(await pingIfTablesChanged(dir, ping), true);
  assert.equal(pings, 2);
  delete process.env.STATIC_PATH;
});

test('paketPostageEur: coupon price for a 0 € PAK02, null for 0 on anything else', () => {
  assert.equal(paketPostageEur(6.19, 'PAK02', 6.09), 6.19);
  assert.equal(paketPostageEur(0, 'PAK02', 6.09), 6.09);
  assert.equal(paketPostageEur(0, 'PAK05', 6.09), null);
  assert.equal(paketPostageEur(0, 'PAK02.VERSI', 6.09), null);
  assert.equal(paketPostageEur(undefined, 'PAK02', 6.09), null);
});
