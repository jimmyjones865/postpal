import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { estimatePostage, decideTables, feeZones } from '../lib/postage.js';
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
  assert.deepEqual(est(260, '2024-10-01T10:00:00Z'), { cents: 210, product: 'Kompaktbrief Prio' });
  assert.equal(est(270, '2024-10-01T10:00:00Z'), null);
  assert.equal(est(115, '2021-12-01T10:00:00Z'), null);
});

test('current: letters from products.json, Paket = fee − 1.00 by zone', () => {
  assert.deepEqual(est(140, '2025-03-01T10:00:00Z'), { cents: 110, product: 'Kompaktbrief' });
  assert.deepEqual(est(590, '2025-03-01T10:00:00Z', 'FRA'), { cents: 550, product: 'Kompaktbrief Int. Einschreiben' });
  assert.deepEqual(est(1149, '2025-03-01T10:00:00Z', 'DEU'), { cents: 1049, product: 'DHL Paket 10 kg' });
  assert.deepEqual(est(1149, '2025-03-01T10:00:00Z', 'FRA'), { cents: 1049, product: 'DHL Päckchen M' });
  assert.deepEqual(est(1549, '2025-03-01T10:00:00Z', 'CHE'), { cents: 1449, product: 'DHL Paket 2 kg' }); // no zone: any
  assert.deepEqual(est(719, '2025-03-01T10:00:00Z', null), { cents: 619, product: 'DHL Paket 2 kg' });
  assert.deepEqual(est(3149, '2025-06-14T10:00:00Z', 'FRA'), { cents: 3049, product: 'DHL Paket 5 kg versichert 1.000 €' }); // fee before DHL's rise, 32.49 since
  assert.equal(est(3149, '2025-06-14T10:00:00Z', 'DEU')?.cents ?? null, 3049); // no own zone fee: any
  assert.equal(est(3150, '2025-03-01T10:00:00Z'), null);
});

test('bad input → null', () => {
  assert.equal(est(125, null), null);
  assert.equal(est(125, 'nope'), null);
  assert.equal(est(null, '2025-03-01T10:00:00Z'), null);
});

test('CM fees switch at feesFrom, Deutsche Post prices on the `from` day', () => {
  assert.deepEqual(est(125, '2026-12-29T12:59:54Z'), { cents: 95, product: 'Standardbrief' });
  assert.equal(est(145, '2026-12-29T12:59:54Z'), null);
  assert.deepEqual(est(145, '2026-12-29T15:30:23Z'), { cents: 95, product: 'Standardbrief' });
  assert.deepEqual(est(155, '2026-12-29T15:30:23Z'), { cents: 110, product: 'Kompaktbrief' });
  assert.deepEqual(est(145, '2026-12-31T22:59:00Z'), { cents: 95, product: 'Standardbrief' });
  assert.deepEqual(est(145, '2026-12-31T23:00:00Z'), { cents: 115, product: 'Standardbrief' });
  assert.deepEqual(est(1249, '2027-02-01T10:00:00Z', 'DEU'), { cents: 1149, product: 'DHL Paket 10 kg' });
});

// Cardmarket's list for Germany, 2026-12-29: fee, carrier price
test('next period: CM fee → carrier price as Cardmarket lists it', () => {
  for (const [fee, stamp, product, country] of [
    [145, 115, 'Standardbrief'], [155, 125, 'Kompaktbrief'], [285, 235, 'Großbrief'], [550, 500, 'Maxibrief'],
    [410, 360, 'Kompaktbrief Einschreiben Einwurf'], [520, 470, 'Großbrief Einschreiben Einwurf'],
    [619, 519, 'DHL Päckchen S'], [679, 579, 'DHL Päckchen M'], [719, 619, 'DHL Paket 2 kg'], [869, 769, 'DHL Paket 5 kg'], [1249, 1149, 'DHL Paket 10 kg'],
    [1518, 1418, 'DHL Paket 2 kg versichert 2.500 €'], [1668, 1568, 'DHL Paket 5 kg versichert 2.500 €'], [2048, 1948, 'DHL Paket 10 kg versichert 2.500 €'],
    // Carl's own shipping methods, not on CM's list
    [390, 350, 'Standardbrief Einschreiben Einwurf'],
    [640, 605, 'Kompaktbrief Int. Einschreiben', 'FRA'],
    [650, 605, 'Kompaktbrief Int. Einschreiben', 'FRA'],
    [175, 145, 'Standardbrief Int.', 'FRA'], [799, 699, 'DHL Päckchen XS', 'FRA'], [1149, 1049, 'DHL Päckchen M', 'FRA'],
    [1549, 1449, 'DHL Paket 2 kg', 'FRA'], [1849, 1749, 'DHL Paket 5 kg', 'FRA'], [2349, 2249, 'DHL Paket 10 kg', 'FRA'], [2949, 2849, 'DHL Paket 20 kg', 'FRA'],
    [3249, 3149, 'DHL Paket 5 kg versichert 1.000 €', 'FRA'], [3749, 3649, 'DHL Paket 10 kg versichert 1.000 €', 'FRA'], [4349, 4249, 'DHL Paket 20 kg versichert 1.000 €', 'FRA']
  ]) assert.deepEqual(est(fee, '2027-01-05T10:00:00Z', country), { cents: stamp, product }, String(fee));
});

test('decideTables: fee by order time, price by today', () => {
  // 1.55 = Standardbrief Int. fee before the switch, Kompaktbrief fee after it
  const t = decideTables(tables, '2026-12-29T12:00:00Z', new Date('2027-01-02T10:00:00Z'));
  assert.equal(t.costTable['1.55'], '10001');
  assert.equal(t.products.find(p => p.code === '10001').cost, 1.45);
  const u = decideTables(tables, undefined, new Date('2026-12-30T10:00:00Z'));
  assert.equal(u.costTable['1.55'], '11');
  assert.equal(u.products.find(p => p.code === '11').cost, 1.1);
});

test('old fee after the switch, bad address: the address is the reason, not the fee', () => {
  const t = decideTables(tables, '2026-12-30T12:00:00Z', new Date('2026-12-30T12:00:00Z'));
  const reason = (costEur, addressLines) => decide({ subjectOrderId: '1', orderId: '1', costEur, addressLines }, { ...t, boughtToday: 0, dailyCap: 9 }).reason;
  assert.match(reason('1.25', ['A B', 'Musterallee', '10115 Berlin', 'Deutschland']), /house number/);
  assert.match(reason('1.55', ['A B', 'Via Roma', '00100 Roma', 'Italy']), /house number/);
  assert.match(reason('9.99', ['A B', 'Teststr. 1', '10115 Berlin', 'Deutschland']), /unknown shipping cost/);
});

test('next tables: every mapped letter code is a product', () => {
  const { costTable, products } = tables.next;
  for (const [fee, code] of Object.entries(costTable)) if (typeof code === 'string') assert.ok(products.some(p => p.code === code), fee);
});

test('around the price switch old and new fees both give their product', () => {
  const DE = ['A B', 'Teststr. 1', '10115 Berlin', 'Deutschland'];
  const FR = ['A B', '12 rue de Test', '75001 Paris', 'France'];
  for (const day of ['2026-12-29T12:00:00Z', '2026-12-30T12:00:00Z', '2027-01-01T08:00:00Z']) {
    const t = decideTables(tables, day, new Date(day));
    // Same fee, same destination, two products (DEU 6.19 = Päckchen M before, S after): only the order time tells them apart
    const ambiguous = (zone, fee) => tables.costTable.paket[zone][fee] && tables.next.costTable.paket[zone][fee] && tables.costTable.paket[zone][fee] !== tables.next.costTable.paket[zone][fee];
    for (const { costTable } of [tables, tables.next]) {
      const buy = (fee, addressLines) => decide({ subjectOrderId: '1', orderId: '1', costEur: fee, addressLines }, { ...t, boughtToday: 0, dailyCap: 9 });
      for (const [fee, code] of Object.entries(costTable)) {
        if (typeof code !== 'string') continue;
        const { domestic } = tables.products.find(p => p.code === code);
        assert.equal(buy(fee, domestic ? DE : FR).product?.code, code, `${day} ${fee}`);
      }
      for (const [zone, lines] of [['DEU', DE], ['EU', FR]]) for (const [fee, code] of Object.entries(costTable.paket[zone])) {
        if (costTable !== t.costTable && ambiguous(zone, fee)) continue;
        const { paket } = buy(fee, lines);
        assert.equal([paket?.productId, paket?.insurance].filter(Boolean).join('.'), code, `${day} ${zone} ${fee}`);
      }
    }
  }
});

test('fee list: CM fees and letter prices each from their own moment; every fee estimates back to its product', () => {
  const at = (when, zone, code) => {
    const r = feeZones(tables, new Date(when)).find(z => z.zone === zone).rows.find(x => x.code === code);
    return [r.name, r.priceCents, r.feeCents];
  };
  assert.deepEqual(at('2026-12-29T13:59:00Z', 'Letter', '1'), ['Standardbrief', 95, 125]);
  assert.deepEqual(at('2026-12-29T14:00:00Z', 'Letter', '1'), ['Standardbrief', 95, 145]);
  assert.deepEqual(at('2027-01-01T00:00:00Z', 'Letter', '1'), ['Standardbrief', 115, 145]);
  assert.deepEqual(at('2027-01-01T00:00:00Z', 'DEU', 'PAK02'), ['DHL Paket 2 kg', 619, 719]);
  for (const when of ['2026-12-01T10:00:00Z', '2027-01-02T10:00:00Z'])
    for (const { zone, rows } of feeZones(tables, new Date(when)))
      for (const r of rows)
        assert.deepEqual(est(r.feeCents, when, { DEU: 'DEU', EU: 'FRA' }[zone]), { cents: r.priceCents, product: r.name });
});
