import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAddress } from '../lib/european-address-parser.js';

const pick = (lines, ...keys) => { const r = parseAddress(lines.join('\n')); return keys.map(k => r[k]); };

test('four-digit postcode before a short word is not a Dutch one', () => {
  for (const [line, country, zip, city] of [
    ['7100 La Louvière', 'Belgium', '7100', 'La Louvière'], ['8660 De Panne', 'Belgium', '8660', 'De Panne'],
    ['9021 Győr', 'Hungary', '9021', 'Győr'], ['2400 Le Locle', 'Switzerland', '2400', 'Le Locle'],
    ['1234 AB Amsterdam', 'Netherlands', '1234 AB', 'Amsterdam'], ['1234ab Amsterdam', 'Netherlands', '1234AB', 'Amsterdam']
  ]) assert.deepEqual(pick(['A B', 'Test 5', line, country], 'zip', 'city'), [zip, city], line);
  assert.deepEqual(pick(['A B', 'Test 5', '1234 AB Amsterdam'], 'zip', 'country'), ['1234 AB', 'Niederlande']);
});

test('apartment line is not the street unless it is the only candidate', () => {
  for (const extra of ['Apt 4', 'Lgh 1102', 'Appt 12', 'Etage 3']) {
    assert.deepEqual(pick(['A B', extra, 'Hauptstr. 5', '10115 Berlin'], 'street', 'addressLine2'), ['Hauptstr. 5', extra]);
  }
  assert.deepEqual(pick(['A B', 'Stockholmer Str. 5', '10115 Berlin'], 'street', 'addressLine2'), ['Stockholmer Str. 5', '']);
  assert.deepEqual(pick(['A B', 'Postfach 123', '10115 Berlin'], 'street'), ['Postfach 123']);
});

test('every known country name comes back from its German display name', async () => {
  const { COUNTRY_CODES, getCountryCode, countryName } = await import('../lib/country-codes.js');
  for (const iso3 of new Set(Object.values(COUNTRY_CODES))) assert.equal(getCountryCode(countryName(iso3)), iso3, `${iso3} ${countryName(iso3)}`);
  for (const [name, iso3] of [['Deutschland', 'DEU'], ['de', 'DEU'], ['UK', 'GBR'], ['nl', 'NLD'], ['The Netherlands', 'NLD'], ['Atlantis', null]]) assert.equal(getCountryCode(name), iso3);
});
