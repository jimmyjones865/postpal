// CM shipping fee → label product + cost. The one mapping: label buying (cm-email decide) and turbosales' postage
// estimate for CM orders without a label (POST /api/postage/estimate) both read it.

import fs from 'fs/promises';
import path from 'path';
import { berlinDay } from './config.js';
import { EU_ISO3 } from './country-codes.js';
import { pakProductName } from './paket.js';

const costTablePath = () => process.env.CM_SHIPPING_PATH || new URL('../cm-shipping.json', import.meta.url).pathname;
const productsPath = () => path.join(process.env.STATIC_PATH || new URL('../public', import.meta.url).pathname, 'products.json');
const historyPath = new URL('../postage-history.json', import.meta.url).pathname;
// CM fee = postage + CM's parcel packaging fee (help.cardmarket.com/en/ShippingCosts); letter fees map to products.json
const PAKET_FEE_CENTS = 100;

/** Re-read on every call: cm-shipping.json + products.json are volume-mounted and edited without restart. */
export const loadTables = async () => ({
  costTable: JSON.parse(await fs.readFile(costTablePath(), 'utf8')),
  products: JSON.parse(await fs.readFile(productsPath(), 'utf8')),
  history: JSON.parse(await fs.readFile(historyPath, 'utf8'))
});

const cents = eur => Math.round(eur * 100);
const feeKey = feeCents => (feeCents / 100).toFixed(2);

/**
 * { feeCents, date (ISO, Berlin day decides the period), country (ISO3 | null) } → { cents, product } | null.
 * Before history.currentFrom: the period's own rates. From then: cm-shipping.json; a Paket fee for the order's zone
 * (DEU / EU), else any zone (no country, or one postpal can't ship Paket to).
 */
export function estimatePostage({ feeCents, date, country }, { costTable, products, history }) {
  if (!Number.isInteger(feeCents) || Number.isNaN(Date.parse(date))) return null;
  const day = berlinDay(date);
  if (day < history.currentFrom) {
    const rate = history.periods.filter(p => p.from <= day).sort((a, b) => b.from.localeCompare(a.from))[0]?.rates[feeCents];
    return rate ? { cents: rate[0], product: rate[1] } : null;
  }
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
