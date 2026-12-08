import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { estimatePostage } from '../lib/postage.js';

const tables = {
  costTable: JSON.parse(readFileSync(new URL('../cm-shipping.json', import.meta.url))),
  // repo: public/ beside server/; image: server/ is the app root, public/ inside it
  products: JSON.parse(readFileSync(['../../public/products.json', '../public/products.json'].map(u => new URL(u, import.meta.url)).find(existsSync))),
  history: JSON.parse(readFileSync(new URL('../postage-history.json', import.meta.url)))
};
const est = (feeCents, date, country = 'DEU') => estimatePostage({ feeCents, date, country }, tables);

test('history period by Berlin day', () => {
  assert.deepEqual(est(115, '2024-12-31T22:59:00Z'), { cents: 85, product: 'Standardbrief' });
  assert.equal(est(115, '2024-12-31T23:00:00Z'), null); // 2025-01-01 Berlin: 1.15 no longer a fee
  assert.deepEqual(est(140, '2024-06-01T10:00:00Z'), { cents: 110, product: 'Standardbrief Int.' });
  assert.equal(est(260, '2024-10-01T10:00:00Z'), null);
  assert.equal(est(115, '2021-12-01T10:00:00Z'), null);
});

test('current: letters from products.json, Paket = fee − 1.00 by zone', () => {
  assert.deepEqual(est(140, '2025-03-01T10:00:00Z'), { cents: 110, product: 'Kompaktbrief' });
  assert.deepEqual(est(590, '2025-03-01T10:00:00Z', 'FRA'), { cents: 550, product: 'Kompaktbrief Int. Einschreiben' });
  assert.deepEqual(est(1149, '2025-03-01T10:00:00Z', 'DEU'), { cents: 1049, product: 'DHL Paket 10 kg' });
  assert.deepEqual(est(1149, '2025-03-01T10:00:00Z', 'FRA'), { cents: 1049, product: 'DHL Päckchen M' });
  assert.deepEqual(est(1549, '2025-03-01T10:00:00Z', 'CHE'), { cents: 1449, product: 'DHL Paket 2 kg' }); // no zone: any
  assert.deepEqual(est(719, '2025-03-01T10:00:00Z', null), { cents: 619, product: 'DHL Paket 2 kg' });
  assert.equal(est(3149, '2025-03-01T10:00:00Z'), null);
});

test('bad input → null', () => {
  assert.equal(est(125, null), null);
  assert.equal(est(125, 'nope'), null);
  assert.equal(est(null, '2025-03-01T10:00:00Z'), null);
});
