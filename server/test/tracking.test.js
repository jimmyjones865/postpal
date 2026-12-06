import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTracker } from '../lib/tracking.js';

const dir = () => fs.mkdtemp(path.join(os.tmpdir(), 'tracking-'));
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
const shipment = (statusCode, extra = {}) => reply(200, { shipments: [{ status: { timestamp: '2026-12-04T10:18:00', statusCode, status: 'AE', description: 'Pick-up was successful.', ...extra } }] });

function setup({ ids, answers, onDelivered, dailyCalls = 240, intervalMs = 6 * 3600_000, clock = { t: Date.parse('2026-12-04T12:00:00Z') } }) {
  const calls = [];
  return {
    calls, clock,
    make: storagePath => createTracker({
      storagePath, apiKey: 'k', listIds: async () => ids, onDelivered, dailyCalls, intervalMs,
      fetchFn: async (url, opts) => {
        const id = decodeURIComponent(url.split('=')[1]);
        calls.push({ id, key: opts.headers['DHL-API-Key'] });
        return answers[id] ?? reply(404, {});
      },
      sleep: async () => {}, now: () => new Date(clock.t),
    }),
  };
}

test('stores statusCode, readable status and DHL timestamp per tracking number', async () => {
  const p = await dir();
  const s = setup({ ids: ['A', 'B', 'C'], answers: { A: shipment('transit'), B: shipment('delivered', { timestamp: '2026-12-03T14:00:00+01:00', description: 'Delivered.' }) } });
  const t = s.make(p);
  await t.poll();
  assert.deepEqual(t.get('A'), { statusCode: 'transit', status: 'Pick-up was successful.', statusAt: '2026-12-04T10:18:00' });
  assert.deepEqual(t.get('B'), { statusCode: 'delivered', status: 'Delivered.', statusAt: '2026-12-03T14:00:00+01:00' });
  assert.deepEqual(t.get('C'), {}, '404 = not known to DHL yet');
  assert.equal(s.calls[0].key, 'k');
});

test('delivered and recently checked shipments are skipped; state survives restart', async () => {
  const p = await dir();
  const s = setup({ ids: ['A', 'B'], answers: { A: shipment('transit'), B: shipment('delivered') } });
  await s.make(p).poll();
  assert.equal(s.calls.length, 2);

  const t2 = s.make(p);
  await t2.poll();
  assert.equal(s.calls.length, 2, 'restart right after: nothing due');
  assert.equal(t2.get('B').statusCode, 'delivered');

  s.clock.t += 6 * 3600_000;
  await t2.poll();
  assert.deepEqual(s.calls.slice(2).map(c => c.id), ['A'], 'delivered never polled again');
});

test('daily cap holds across restarts and resets on the next Berlin day', async () => {
  const p = await dir();
  const ids = Array.from({ length: 10 }, (_, i) => `S${i}`);
  const s6 = setup({ ids, answers: Object.fromEntries(ids.map(id => [id, shipment('transit')])), dailyCalls: 12 });
  await s6.make(p).poll();
  assert.equal(s6.calls.length, 3, '12/day over 4 runs = 3 per run');
  s6.clock.t += 6 * 3600_000;
  await s6.make(p).poll();
  assert.deepEqual(s6.calls.slice(3).map(c => c.id), ['S3', 'S4', 'S5'], 'never-checked first');

  s6.clock.t = Date.parse('2026-12-05T08:00:00Z');
  await s6.make(p).poll();
  assert.equal(s6.calls.length, 9, 'new day: fresh budget');
});

test('auth / rate errors stop the run; other errors skip one', async () => {
  const p = await dir();
  const s = setup({ ids: ['A', 'B', 'C'], answers: { A: reply(500, {}), B: reply(429, {}), C: shipment('transit') } });
  const t = s.make(p);
  await t.poll();
  assert.deepEqual(s.calls.map(c => c.id), ['A', 'B']);
  assert.deepEqual(t.get('C'), {});
});

test('shipments gone from the source list are dropped', async () => {
  const p = await dir();
  const ids = ['A', 'B'];
  const s = setup({ ids, answers: { A: shipment('transit'), B: shipment('transit') } });
  const t = s.make(p);
  await t.poll();
  ids.pop();
  await t.poll();
  const saved = JSON.parse(await fs.readFile(path.join(p, 'tracking.json'), 'utf8'));
  assert.deepEqual(Object.keys(saved.shipments), ['A']);
});

test('onDelivered: once, when a number turns delivered', async () => {
  const p = await dir();
  const seen = [];
  const clock = { t: Date.parse('2026-12-04T12:00:00Z') };
  const answers = { A: shipment('transit'), B: shipment('delivered', { timestamp: '2026-12-03T14:00:00+01:00' }) };
  const s = setup({ ids: ['A', 'B'], answers, clock, onDelivered: (id, r) => seen.push([id, r.statusAt]) });
  const t = s.make(p);
  await t.poll();
  answers.A = shipment('delivered', { timestamp: '2026-12-04T18:00:00+01:00' });
  clock.t += 7 * 3600_000;
  await t.poll();
  await new Promise(r => setImmediate(r));
  assert.deepEqual(seen, [['B', '2026-12-03T14:00:00+01:00'], ['A', '2026-12-04T18:00:00+01:00']]);
});
