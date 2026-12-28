import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { estimatePostage, decideTables } from '../lib/postage.js';
import { decide } from '../lib/cm-decide.js';

const tables = {
  costTable: JSON.parse(readFileSync(new URL('../cm-shipping.json', import.meta.url))),
  // repo: public/ beside server/; image: server/ is the app root, public/ inside it
  products: JSON.parse(readFileSync(['../../public/products.json', '../public/products.json'].map(u => new URL(u, import.meta.url)).find(existsSync))),
  history: JSON.parse(readFileSync(new URL('../postage-history.json', import.meta.url))),
  next: JSON.parse(readFileSync(new URL('../postage-next.json', import.meta.url)))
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

test('next period from its Berlin day', () => {
  assert.deepEqual(est(125, '2026-12-31T22:59:00Z'), { cents: 95, product: 'Standardbrief' });
  assert.equal(est(125, '2026-12-31T23:00:00Z'), null);
  assert.deepEqual(est(145, '2026-12-31T23:00:00Z'), { cents: 115, product: 'Standardbrief' });
  assert.deepEqual(est(1249, '2027-02-01T10:00:00Z', 'DEU'), { cents: 1149, product: 'DHL Paket 10 kg' });
});

test('decideTables: fee by order day, price by today', () => {
  // 1.55 = Standardbrief Int. fee in 2026, Kompaktbrief fee in 2027
  const t = decideTables(tables, '2026-12-31T12:00:00Z', new Date('2027-01-02T10:00:00Z'));
  assert.equal(t.costTable['1.55'], '10001');
  assert.equal(t.products.find(p => p.code === '10001').cost, 1.45);
  assert.equal(decideTables(tables, undefined, new Date('2027-01-02T10:00:00Z')).costTable['1.55'], '11');
});

test('next tables: every mapped letter code is a product', () => {
  const { costTable, products } = tables.next;
  for (const [fee, code] of Object.entries(costTable)) if (typeof code === 'string') assert.ok(products.some(p => p.code === code), fee);
});

test('around the price switch old and new fees both give their product', () => {
  const DE = ['A B', 'Teststr. 1', '10115 Berlin', 'Deutschland'];
  const FR = ['A B', '12 rue de Test', '75001 Paris', 'France'];
  for (const day of ['2026-12-31T12:00:00Z', '2027-01-01T08:00:00Z']) {
    const t = decideTables(tables, day, new Date(day));
    for (const { costTable } of [tables, tables.next]) {
      const buy = (fee, addressLines) => decide({ subjectOrderId: '1', orderId: '1', costEur: fee, addressLines }, { ...t, boughtToday: 0, dailyCap: 9 });
      for (const [fee, code] of Object.entries(costTable)) {
        if (typeof code !== 'string') continue;
        const { domestic } = tables.products.find(p => p.code === code);
        assert.equal(buy(fee, domestic ? DE : FR).product?.code, code, `${day} ${fee}`);
      }
      for (const [zone, lines] of [['DEU', DE], ['EU', FR]]) for (const [fee, code] of Object.entries(costTable.paket[zone])) {
        const { paket } = buy(fee, lines);
        assert.equal([paket?.productId, paket?.insurance].filter(Boolean).join('.'), code, `${day} ${zone} ${fee}`);
      }
    }
  }
});
