import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pushPostage, pushAddress, paketPostageEur } from '../lib/sales.js';

test('pushPostage: posts to SALES_URL, off when unset, nothing without a price, never throws when down', async () => {
  const got = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => { got.push({ url: req.url, body: JSON.parse(body) }); res.end('{}'); });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    delete process.env.SALES_URL;
    await pushPostage('1', 1.8, 'Standardbrief');
    assert.equal(got.length, 0);
    process.env.SALES_URL = `http://127.0.0.1:${server.address().port}`;
    await pushPostage('1', 1.8, 'Standardbrief');
    await pushPostage('1', null, 'x');
    await pushAddress('1', ['A', 'B']);
    await pushAddress('1', []);
    assert.deepEqual(got, [
      { url: '/api/sales/1/postage', body: { postageEur: 1.8, product: 'Standardbrief' } },
      { url: '/api/sales/1/address', body: { addressLines: ['A', 'B'] } }
    ]);
  } finally {
    await new Promise(r => server.close(r));
  }
  await pushPostage('1', 1.8, 'x');
  delete process.env.SALES_URL;
});

test('paketPostageEur: coupon price for a 0 € PAK02, null for 0 on anything else', () => {
  assert.equal(paketPostageEur(6.19, 'PAK02', 6.09), 6.19);
  assert.equal(paketPostageEur(0, 'PAK02', 6.09), 6.09);
  assert.equal(paketPostageEur(0, 'PAK05', 6.09), null);
  assert.equal(paketPostageEur(0, 'PAK02.VERSI', 6.09), null);
  assert.equal(paketPostageEur(undefined, 'PAK02', 6.09), null);
});
