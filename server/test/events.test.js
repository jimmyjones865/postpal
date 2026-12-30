import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { openDb } from '../lib/db.js';
import { pushEvents, trackingOrders } from '../lib/events.js';
import { flushOutbox, startOutbox } from '../lib/outbox.js';

test('events: saved first, sent in the background, kept while turbosales fails, removed once accepted', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'events-'));
  const got = [];
  let status = 503;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => { got.push({ url: req.url, body: JSON.parse(body) }); res.writeHead(status).end('{"added":1}'); });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  process.env.SALES_URL = `http://127.0.0.1:${server.address().port}`;
  const outbox = () => openDb(dir).prepare('SELECT body FROM outbox').all().flatMap(r => JSON.parse(r.body).events);
  try {
    clearInterval(startOutbox(dir));
    const ev = { orderKey: 'cm:1', kind: 'shipped', at: '2026-12-01T10:00:00.000Z', detail: 'RQ1DE' };
    await pushEvents([ev]);
    assert.deepEqual(outbox(), [{ ...ev, source: 'postpal' }]);
    assert.equal(got.at(-1).url, '/api/events');
    status = 200;
    assert.equal(await flushOutbox(), 1);
    assert.deepEqual(outbox(), []);
    assert.deepEqual(got.at(-1).body, { events: [{ ...ev, source: 'postpal' }] });
    assert.equal(await flushOutbox(), 0);
  } finally {
    delete process.env.SALES_URL;
    await new Promise(r => server.close(r));
  }
  await pushEvents([{ orderKey: 'cm:2', kind: 'shipped', at: '2026-12-01T10:00:00.000Z' }]); // off: nothing queued
  assert.deepEqual(outbox(), []);
});

test('trackingOrders: letter cmOrderId or Paket meta, by trackId else voucherId; one letter for several orders; unlinked labels left out', () => {
  const m = trackingOrders([
    { cmOrderId: '1', voucherId: 'V1' },
    { cmOrderId: '2', trackId: 'RQ2DE', voucherId: 'V2' },
    { meta: { cmOrderId: '3' }, trackId: '3580' },
    { cmOrderId: '4', cmOrderIds: ['4', '5'], voucherId: 'V4' },
    { trackId: 'X' },
  ]);
  assert.deepEqual([...m], [['V1', ['cm:1']], ['RQ2DE', ['cm:2']], ['3580', ['cm:3']], ['V4', ['cm:4', 'cm:5']]]);
});
