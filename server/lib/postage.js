// CM shipping fee → label product + cost. The one mapping: label buying (cm-decide) and turbosales' postage
// estimate for CM orders without a label (POST /api/postage/estimate) both read it.

import fs from 'fs/promises';
import { createHash } from 'crypto';
import path from 'path';
import { berlinDay } from './config.js';
import { EU_ISO3 } from './country-codes.js';
import { pakProductName } from './paket.js';

const costTablePath = () => process.env.CM_SHIPPING_PATH || new URL('../cm-shipping.json', import.meta.url).pathname;
const productsPath = () => path.join(process.env.STATIC_PATH || new URL('../public', import.meta.url).pathname, 'products.json');
const historyPath = new URL('../postage-history.json', import.meta.url).pathname;
const nextPath = () => process.env.POSTAGE_NEXT_PATH || new URL('../postage-next.json', import.meta.url).pathname;
// CM fee = postage + CM's parcel packaging fee (help.cardmarket.com/en/ShippingCosts); letter fees map to products.json
const PAKET_FEE_CENTS = 100;

const readJson = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const readOptional = file => readJson(file).catch(err => { if (err.code === 'ENOENT') return null; throw err; });

/** Re-read on every call: cm-shipping.json, products.json, postage-next.json are volume-mounted and edited without restart. */
export const loadTables = async () => ({
  costTable: await readJson(costTablePath()),
  products: await readJson(productsPath()),
  history: await readJson(historyPath),
  next: await readOptional(nextPath())
});

/** Letter products + prices on a Berlin day: postage-next.json from its `from` day on, else products.json. */
export const productsOn = (tables, day) => (tables.next && day >= tables.next.from ? tables.next : tables).products;

/** CM fee table at a moment: postage-next.json from its `feesFrom` on, else cm-shipping.json. CM switches on its own date, not Deutsche Post's. */
const feesAt = (tables, date) => (tables.next && new Date(date) >= new Date(tables.next.feesFrom) ? tables.next : tables).costTable;

/** For a label bought now: fee → product by the order's time, product price by today's (what Internetmarke charges). otherCostTable = the other period's fees, null without postage-next.json. */
export function decideTables(tables, orderedAt, now = new Date()) {
  const costTable = feesAt(tables, orderedAt ?? now);
  const otherCostTable = !tables.next ? null : costTable === tables.costTable ? tables.next.costTable : tables.costTable;
  return { costTable, otherCostTable, products: productsOn(tables, berlinDay(now)) };
}

const cents = eur => Math.round(eur * 100);
const feeKey = feeCents => (feeCents / 100).toFixed(2);

/**
 * { feeCents, date (ISO, Berlin day decides the period), country (ISO3 | null) } → { cents, product } | null.
 * Before history.currentFrom: the period's own rates. From then: the fee table at `date`, letter prices of its day; a Paket fee for the order's zone
 * (DEU / EU), else any zone (no country, or one postpal can't ship Paket to).
 */
export function estimatePostage({ feeCents, date, country }, tables) {
  const { history } = tables;
  if (!Number.isInteger(feeCents) || Number.isNaN(Date.parse(date))) return null;
  const day = berlinDay(date);
  if (day < history.currentFrom) {
    const rate = history.periods.filter(p => p.from <= day).sort((a, b) => b.from.localeCompare(a.from))[0]?.rates[feeCents];
    return rate ? { cents: rate[0], product: rate[1] } : null;
  }
  const costTable = feesAt(tables, date);
  const products = productsOn(tables, day);
  const fee = feeKey(feeCents);
  const zones = costTable.paket || {};
  const own = zones[country] ?? (EU_ISO3.has(country) ? zones.EU : undefined);
  const paketCode = own?.[fee] ?? Object.values(zones).map(z => z[fee]).find(Boolean);
  if (paketCode) {
    const [productId, insurance] = paketCode.split('.');
    return { cents: feeCents - PAKET_FEE_CENTS, product: pakProductName(productId, insurance) };
  }
  const letter = typeof costTable[fee] === 'string' && products.find(p => p.code === costTable[fee]);
  return letter ? { cents: cents(letter.cost), product: letter.name } : null;
}

/** CM's fees at a moment, with that day's prices → [{ zone: 'Letter' | 'DEU' | 'EU', rows: [{ code, name, priceCents, feeCents }] }]. */
export function feeZones(tables, now = new Date()) {
  const { paket = {}, ...letters } = feesAt(tables, now);
  const products = productsOn(tables, berlinDay(now));
  // two fees of one product: the last one is in force
  const letterRows = [...new Map(Object.entries(letters).map(([fee, code]) => [code, fee]))].map(([code, fee]) => {
    const p = products.find(x => x.code === code);
    return { code, name: p?.name ?? null, priceCents: p ? cents(p.cost) : null, feeCents: cents(fee) };
  }).sort((a, b) => a.code - b.code);
  return [
    { zone: 'Letter', rows: letterRows },
    ...Object.entries(paket).map(([zone, list]) => ({
      zone,
      rows: Object.entries(list).map(([fee, code]) => ({ code, name: pakProductName(...code.split('.')), priceCents: cents(fee) - PAKET_FEE_CENTS, feeCents: cents(fee) }))
    }))
  ];
}

/** Tables' hash differs from the last one sent (`postage-tables.sha` in storagePath) → turbosales re-prices; → true if pinged. */
export async function pingIfTablesChanged(storagePath, ping) {
  const file = path.join(storagePath, 'postage-tables.sha');
  const hash = createHash('sha256').update(JSON.stringify(await loadTables())).digest('hex');
  const last = await fs.readFile(file, 'utf8').catch(() => null);
  if (hash === last) return false;
  await ping();
  await fs.writeFile(file, hash);
  return true;
}
