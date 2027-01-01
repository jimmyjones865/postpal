import express from 'express';
import fs from 'fs/promises';
import path from 'path';
import { letterTracking, letterTrackId } from '../lib/tracking.js';
import { orderIdsOf } from '../lib/events.js';
import { paketTracking } from '../lib/paket.js';
import { unchanged } from './tracked.js';

// Discord item block ("\n```\n…\n```") → plain lines
const itemLines = block => (block || '').split('\n').filter(l => l && l !== '```');

async function readCmState(storagePath) {
  try {
    return JSON.parse(await fs.readFile(path.join(storagePath, 'cm-orders.json'), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
}

export const readCmOrders = async storagePath => (await readCmState(storagePath)).orders || {};

/** CM intake (cm-orders.json) + Paket orders for the UI, newest first. */
export function createIntakeRouter({ storagePath, storage, paket, settings, tracker }) {
  const router = express.Router();
  const priceOf = o => paket.quote(o.productId, o.insurance, o.receiver?.country);
  // what is still to pay shows DHL's price of now
  const same = unchanged(storagePath, async () => Promise.all((await paket.listOrders()).filter(o => o.status === 'awaiting-pay').map(priceOf)));

  router.get('/', async (req, res) => {
    if (await same(req, res)) return;
    const [state, paketOrders, labels] = await Promise.all([readCmState(storagePath), paket.listOrders(), storage.getAllLabels()]);
    const cm = state.orders || {};
    const labelById = new Map(labels.map(l => [l.id, l]));
    const paketById = new Map(paketOrders.map(o => [o.id, o]));

    const fromPaket = o => ({
      status: o.status,
      productName: o.productName,
      payUrl: o.status === 'awaiting-pay' ? o.payUrl : undefined,
      carts: o.carts.length,
      tracking: paketTracking(o),
      paket: { productId: o.productId, insurance: o.insurance, country: o.receiver?.country },
    });

    const orders = Object.entries(cm).map(([id, o]) => {
      const label = o.labelId && labelById.get(o.labelId);
      const trackId = o.tracked && label && !label.refund && letterTrackId(label);
      return {
        id, source: 'cm', at: o.at, status: o.status, buyer: o.buyer, summary: o.summary,
        productName: o.productName, recipientAddress: o.recipientAddress, items: itemLines(o.itemList),
        label: label && { id: label.id, orderIds: orderIdsOf(label), refunded: Boolean(label.refund) } || undefined,
        note: o.reason || o.error,
        fixable: o.status === 'skipped' && Boolean(o.mail) || undefined,
        tracking: trackId ? [letterTracking(trackId)] : [],
        ...(o.status === 'paket' && paketById.has(id) ? fromPaket(paketById.get(id)) : {}),
      };
    });
    for (const o of paketOrders) {
      if (o.source === 'cm' && cm[o.id]) continue;
      orders.push({ id: o.id, source: o.source, at: o.at, buyer: o.buyer, summary: o.summary, recipientAddress: o.recipientAddress, items: itemLines(o.itemList), ...fromPaket(o) });
    }
    orders.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    if (tracker) for (const o of orders) o.tracking = tracker.withStatus(o.tracking);

    // Price only for what's still to pay; catalog is cached
    await Promise.all(orders.filter(o => o.payUrl).map(async o => {
      o.price = await paket.quote(o.paket.productId, o.paket.insurance, o.paket.country);
    }));
    res.json({ dryRun: settings.get().intake.dryRun, orders });
  });

  return router;
}
