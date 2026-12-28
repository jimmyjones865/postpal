import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { decide, itemBlock } from '../lib/cm-decide.js';
import { topHeader } from '../lib/dhl-mail.js';
import { prepareReceiver, sanitizeText, invalidChars } from '../lib/address-rules.js';

// What intake sends in POST /api/ship: its parseBody of the ship mail
const parsedMail = name => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const costTable = JSON.parse(fs.readFileSync(new URL('../cm-shipping.json', import.meta.url)));
// Repo: ../../public; Docker image: ../public
const products = JSON.parse(fs.readFileSync(['../../public/products.json', '../public/products.json'].map(p => new URL(p, import.meta.url)).find(fs.existsSync)));
const limits = { costTable, products, boughtToday: 0, dailyCap: 30 };

test('EN order → domestic Standardbrief', () => {
  const body = parsedMail('cm-en');
  const d = decide({ subjectOrderId: '1300000001', ...body }, limits);
  assert.equal(d.ok, true, d.reason);
  assert.equal(d.product.code, '1');
  assert.equal(d.priceCents, 95);
  assert.equal(d.receiver.country, 'DEU');
  assert.equal(d.receiver.name, 'Renée Strauß');
});

test('DE order → international, Polish letters sanitized', () => {
  const body = parsedMail('cm-de');
  const d = decide({ subjectOrderId: body.orderId, ...body }, limits);
  assert.equal(d.ok, true, d.reason);
  assert.equal(d.product.code, '10001');
  assert.equal(d.receiver.country, 'POL');
  const { receiver } = prepareReceiver(d.receiver);
  assert.equal(receiver.name, 'Lukasz Wisninski');
  assert.equal(receiver.addressLine1, 'Dluga 7B');
  assert.equal(receiver.city, 'Myszków');
});

test('no-buy rules', () => {
  const body = parsedMail('cm-en');
  const id = body.orderId;
  const reason = (b, l = limits) => decide({ subjectOrderId: id, ...body, ...b }, l).reason;
  assert.match(reason({ costEur: '9.99' }), /unknown shipping cost 9,99 EUR/);
  assert.match(reason({ orderId: '1' }), /≠/);
  assert.match(reason({ costEur: '1.55' }), /does not fit destination DEU/);
  assert.match(reason({}, { ...limits, boughtToday: 30 }), /daily cap/);
  assert.match(reason({ addressLines: ['A B', 'Musterallee', '81739 59', 'Germany'] }), /city "59" has no letters/);
  assert.match(reason({ addressLines: ['A B', 'Musterallee', '81739 München', 'Germany'] }), /street "Musterallee" has no house number/);
  assert.equal(decide({ subjectOrderId: id, ...body, costEur: '15.49', addressLines: ['A B', 'Balnagowan, Palmerston Park', 'Rathmines', 'D06 H992 Dublin 6', 'Ireland'] }, limits).ok, true, 'IRL Paket without number');
  assert.match(reason({ addressLines: ['Jan 王', 'Hauptstraße 1', '10115 Berlin', 'Germany'] }), /invalid characters: 王/);
});

test('Paket costs: per destination, insurance suffix, no cap', () => {
  const body = parsedMail('cm-en');
  const id = body.orderId;
  const d = (b, l = limits) => decide({ subjectOrderId: id, ...body, ...b }, l);
  assert.deepEqual(d({ costEur: '7.19' }).paket, { productId: 'PAK02', insurance: null });
  assert.deepEqual(d({ costEur: '15.68' }).paket, { productId: 'PAK05', insurance: 'VERSI' });
  assert.equal(d({ costEur: '5.19' }, { ...limits, boughtToday: 30 }).ok, true, 'Paket ignores the label cap');
  const nl = ['Jan de Vries', 'Kerkstraat 7', '1017 GC Amsterdam', 'Netherlands'];
  assert.deepEqual(d({ costEur: '11.49', addressLines: nl }).paket, { productId: 'PAECK', insurance: null }, 'EU table, not DE PAK10');
  assert.deepEqual(d({ costEur: '11.49' }).paket, { productId: 'PAK10', insurance: null });
  assert.deepEqual(d({ costEur: '32.49', addressLines: nl }).paket, { productId: 'PAK05', insurance: 'HVERSI1000' });
  assert.match(d({ costEur: '7.19', addressLines: nl }).reason, /7,19 EUR has no Paket product for NLD/);
  const ch = ['Hans Muster', 'Bahnhofstrasse 1', '8001 Zürich', 'Switzerland'];
  assert.match(d({ costEur: '15.49', addressLines: ch }).reason, /no Paket product for CHE/);
  assert.equal(d({ costEur: '1.25' }).paket, undefined);
  const pk = d({ costEur: '32.49', addressLines: ['Łukasz Nowak', 'Kerkstraat 7', '1017 GC Amsterdam', 'Netherlands'] });
  assert.equal(pk.receiver.name, 'Lukasz Nowak', 'Paket receiver sanitized');
  const name40 = ['x'.repeat(40), 'Kerkstraat 7', '1017 GC Amsterdam', 'Netherlands'];
  assert.match(d({ costEur: '32.49', addressLines: name40 }).reason, /name has 40 chars \(max 35\)/, 'DHL Paket limit, not the letter one');
});

test('decide: no letter to Packstation / Postfiliale', () => {
  const body = parsedMail('cm-en');
  const id = body.orderId;
  const d = lines => decide({ subjectOrderId: id, ...body, costEur: '1.25', addressLines: lines }, limits);
  assert.match(d(['Erika Muster', '12345678', 'Packstation 123', '53113 Bonn', 'Germany']).reason, /letter to Packstation/);
  assert.match(d(['Erika Muster', 'Postfiliale 502', '53113 Bonn', 'Germany']).reason, /letter to Packstation\/Postfiliale/);
  assert.equal(d(['Erika Muster', 'Hauptstr. 5', '53113 Bonn', 'Germany']).ok, true);
});

test('prepareReceiver paket: house number, Packstation needs Postnummer', () => {
  const r = x => prepareReceiver({ name: 'Erika Muster', postalCode: '53113', city: 'Bonn', country: 'DEU', ...x }, { paket: true }).errors;
  assert.deepEqual(r({ addressLine1: 'Straße des 17. Juni' }), ['street "Straße des 17. Juni" has no house number']);
  assert.deepEqual(r({ addressLine1: 'Packstation 123', additionalName: '12345678' }), []);
  assert.deepEqual(r({ addressLine1: 'Packstation 123' }), ['Packstation without Postnummer (6–10 digits)']);
  assert.deepEqual(r({ name: '12345678', addressLine1: 'Packstation 123' }), ['Packstation: recipient name missing']);
  assert.deepEqual(r({ addressLine1: '12 rue de la Paix', country: 'FRA' }), []);
  assert.deepEqual(r({ addressLine1: 'Balnagowan, Palmerston Park', country: 'IRL' }), [], 'IRL: DHL takes no number');
  assert.deepEqual(r({ addressLine1: 'Via Roma', country: 'ITA' }), ['street "Via Roma" has no house number']);
  assert.deepEqual(prepareReceiver({ name: 'A', addressLine1: 'Hauptstr.', postalCode: '1', city: 'B', country: 'DEU' }).errors, [], 'letters unchanged');
});

test('prepareReceiver: Straße → Str., Germany only', () => {
  const line = (addressLine1, country = 'DEU') => prepareReceiver({ name: 'A', addressLine1, postalCode: '1', city: 'B', country }).receiver.addressLine1;
  assert.equal(line('Hauptstraße 5'), 'Hauptstr. 5');
  assert.equal(line('Hauptstrasse 5a'), 'Hauptstr. 5a');
  assert.equal(line('Lange Straße 3'), 'Lange Str. 3');
  assert.equal(line('Straße des 17. Juni 1'), 'Straße des 17. Juni 1');
  assert.equal(line('Strasse der Pariser Kommune 5'), 'Strasse der Pariser Kommune 5');
  assert.equal(line('HAUPTSTRASSE 5'), 'HAUPTSTR. 5');
  assert.equal(line('Straßenbahnring 2'), 'Straßenbahnring 2');
  assert.equal(line('Hauptstr. 5'), 'Hauptstr. 5');
  assert.equal(line('Hauptstrasse 5', 'CHE'), 'Hauptstrasse 5');
});

test('prepareReceiver paket: no swap, DHL limits', () => {
  const ok = prepareReceiver({ name: 'A', additionalName: 'x'.repeat(35), addressLine1: 'X 1', postalCode: '1', city: 'B', country: 'DEU' }, { paket: true });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.receiver.name, 'A');
  const long = prepareReceiver({ name: 'A', additionalName: 'x'.repeat(36), addressLine1: 'y'.repeat(36) + ' 1', postalCode: '1', city: 'B', country: 'DEU' }, { paket: true });
  assert.deepEqual(long.errors, ['additionalName has 36 chars (max 35)', 'street has 36 chars (max 35)']);
  const de = prepareReceiver({ name: 'A', additionalName: 'x'.repeat(20), addressLine1: 'X 1', addressLine2: 'y'.repeat(14), postalCode: '1', city: 'B', country: 'DEU' }, { paket: true });
  assert.deepEqual(de.errors, ['additionalName + addressLine2 have 36 chars (max 35 together for DE Paket)']);
});

test('swap puts the first input line on top (DHL prints additionalName above name)', () => {
  const { receiver } = prepareReceiver({ name: 'Enrique Frias Ramis', additionalName: 'Palma de Mallorca', addressLine1: 'X 1', postalCode: '07110', city: 'Bunyola', country: 'ESP' });
  assert.equal(receiver.additionalName, 'Enrique Frias Ramis');
  assert.equal(receiver.name, 'Palma de Mallorca');
  const long = prepareReceiver({ name: 'x'.repeat(41), additionalName: 'Firma', addressLine1: 'X 1', postalCode: '1', city: 'B', country: 'DEU' });
  assert.match(long.errors.join(), /additionalName has 41 chars \(max 40\)/);
});

test('sanitize', () => {
  assert.equal(sanitizeText('Łódź – Søren’s ñ ç'), "Lódz - Søren's n c");
  assert.equal(sanitizeText('Calle Mayor 3° 2ª, Nº 5'), 'Calle Mayor 3. 2., N. 5');
  assert.equal(sanitizeText('a\u00a0b'), 'a b');
  assert.deepEqual(invalidChars('Müller ąę'), []);
  assert.deepEqual(invalidChars('東京'), ['東', '京']);
});

test('topHeader takes the first (receiving server) instance, unfolded', () => {
  const raw = Buffer.from('Authentication-Results: mx;\r\n\tdkim=pass header.d=cardmarket.com\r\nAuthentication-Results: forged; dkim=pass\r\n\r\n');
  assert.equal(topHeader(raw, 'authentication-results'), 'mx; dkim=pass header.d=cardmarket.com');
  assert.equal(topHeader(Buffer.from('\r\n'), 'authentication-results'), null);
  assert.equal(topHeader(undefined, 'authentication-results'), null);
});

test('item block caps at 5 lines', () => {
  const items = Array.from({ length: 7 }, (_, i) => ({ qty: 1, name: `Card \`${i}`, price: '0,10' }));
  const block = itemBlock(items);
  assert.equal(block.split('\n').length, 9); // leading newline, ```, 5 items, more, ```
  assert.match(block, /^\n```\n1× Card '0 0,10\n/);
  assert.match(itemBlock([{ qty: 2, name: 'Opt', set: 'Dominaria', price: '0,10' }]), /2× Opt \(Dominaria\) 0,10/);
  assert.match(block, /… \+2 more\n```$/);
  assert.equal(itemBlock([]), '');
});

test('item block sorts by line value desc', () => {
  const block = itemBlock([
    { qty: 1, name: 'A', price: '2,00' },
    { qty: 3, name: 'B', price: '1,00' },
    { qty: 1, name: 'C', price: '1.234,56' }
  ]);
  assert.match(block, /^\n```\n1× C 1\.234,56\n3× B 1,00\n1× A 2,00\n```$/);
});
