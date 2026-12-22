// Which label is on which CM order. A label bought by hand (bigger letter, new address, several orders in one letter) is
// linked here: order state, tracking, turbosales' postage + shipped event follow it. Letters only (Paket has no refund).
import { berlinDay } from './config.js';
import { getCountryCode } from './country-codes.js';
import { orderIdsOf, pushEvents } from './events.js';
import { logger } from './logger.js';
import { loadTables, tablesOn } from './postage.js';
import { pushAddress, pushPostage } from './sales.js';
import { letterTrackId, TRACK_URL } from './tracking.js';

// States where no purchase is open or unclear: anything else could still get (or already have) a second paid label
const LINKABLE = new Set(['bought', 'skipped', 'failed', 'dry-run', 'check-manually']);
const isLetter = l => l.provider !== 'dhl-paket';
// Money gone: never refunded, or DHL declined
const isSpent = l => !l.refund || l.refund.state === 'rejected';
const linkTime = l => l.linkedAt ?? l.createdAt;

const lines = text => (text || '').split('\n').map(l => l.trim()).filter(Boolean);
/** Address lines without a trailing country line (labels bought by hand often lack it). */
function splitCountry(text) {
  const all = lines(text);
  const country = all.length > 2 && getCountryCode(all.at(-1)) ? all.pop() : null;
  return { address: all, country };
}
const same = (a, b) => a.join('\n').toLowerCase() === b.join('\n').toLowerCase();

/** "123, 456" or ["123"] → unique ids, or null when one isn't a CM order number. */
export function parseOrderIds(v) {
  const ids = [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[\s,;]+/)).map(s => String(s).trim()).filter(Boolean))];
  return ids.length <= 20 && ids.every(id => /^\d{6,15}$/.test(id)) ? ids : null;
}

/** editOrders(fn({ orders, tell, save })) = cm-intake's order state, no purchase pass running meanwhile. */
export function createOrderLabels({ storage, editOrders, tables = loadTables }) {
  const costOf = (label, t) => label.postageEur
    ?? tablesOn(t, berlinDay(label.createdAt)).products.find(p => p.code === label.productCode)?.cost ?? null;

  /** Reason these orders can't take a label to this address, or null. Before any money moves. replaces = label of an upgrade: address may change freely. */
  async function check(ids, recipientAddress, replaces) {
    const labels = await storage.getAllLabels();
    const { address } = splitCountry(recipientAddress);
    return editOrders(async ({ orders }) => {
      for (const id of ids) {
        const o = orders[id];
        if (o && !LINKABLE.has(o.status)) return `CM ${id}: order is "${o.status}", label not linkable now`;
        const own = labels.filter(l => orderIdsOf(l).includes(id));
        if (own.some(l => !isLetter(l))) return `CM ${id}: has a DHL Paket label`;
        if (!o && !own.length && process.env.SALES_URL) {
          const res = await salesCheck(id);
          if (res) return res;
        }
        if (replaces && orderIdsOf(replaces).includes(id)) continue;
        // A typo in the order number would overwrite another buyer's address
        const known = splitCountry(own[0]?.recipientAddress ?? o?.recipientAddress).address;
        if (known.length && known[0].toLowerCase() !== address[0]?.toLowerCase() && known.at(-1).toLowerCase() !== address.at(-1)?.toLowerCase())
          return `CM ${id}: goes to ${known[0]}, not ${address[0]}`;
      }
      return null;
    });
  }

  async function salesCheck(id) {
    try {
      const res = await fetch(new URL(`/api/sales/cm:${id}`, process.env.SALES_URL), { signal: AbortSignal.timeout(10_000) });
      return res.ok ? null : `CM ${id}: ${res.status === 404 ? 'unknown order' : `turbosales ${res.status}`}`;
    } catch (err) {
      return `CM ${id}: can't be checked, turbosales unreachable (${err.message})`;
    }
  }

  /** Order's postage at turbosales = its letters DHL kept the money for; a shared letter counts for its first order. */
  async function sync(ids) {
    const [labels, t] = await Promise.all([storage.getAllLabels(), tables()]);
    for (const id of ids) {
      const own = labels.filter(l => isLetter(l) && orderIdsOf(l).includes(id));
      if (!own.length) continue;
      const spent = own.filter(isSpent).sort((a, b) => linkTime(b).localeCompare(linkTime(a)));
      const costs = spent.filter(l => orderIdsOf(l)[0] === id).map(l => costOf(l, t));
      if (costs.includes(null)) {
        logger.warn(`[Orders] CM ${id}: no price for a label, postage not sent`);
        continue;
      }
      pushPostage(id, Math.round(costs.reduce((s, c) => s + c * 100, 0)) / 100, spent[0]?.productName);
    }
  }

  /** Label → these orders (replaces its earlier link). refundOld() runs before turbosales gets the postage; → { error } when DHL refused. */
  async function link(label, ids, { refundOld } = {}) {
    const t = await tables();
    const product = tablesOn(t, berlinDay(label.createdAt)).products.find(p => p.code === label.productCode);
    const trackId = product?.tracked ? letterTrackId(label) : null;
    const others = (await storage.getAllLabels()).filter(l => l.id !== label.id && isLetter(l));
    const before = orderIdsOf(label);
    const fresh = [];

    const stored = await editOrders(async ({ orders, save }) => {
      for (const id of ids) {
        if (!(before.includes(id) && (label.linkedAt || orders[id]?.labelId === label.id))) fresh.push(id);
        if (orders[id]) Object.assign(orders[id], {
          status: 'bought', productCode: label.productCode, productName: label.productName, postageEur: costOf(label, t),
          tracked: Boolean(trackId), recipientAddress: label.recipientAddress, labelId: label.id,
        });
      }
      for (const id of before) if (!ids.includes(id) && orders[id]?.labelId === label.id) delete orders[id].labelId;
      await save();
      return storage.updateLabel(label.id, { cmOrderId: ids[0], cmOrderIds: ids, linkedAt: new Date().toISOString() });
    });

    const refund = await refundOld?.();
    await sync([...new Set([...before, ...ids])]);

    for (const id of fresh) {
      const old = others.filter(l => orderIdsOf(l).includes(id)).sort((a, b) => linkTime(b).localeCompare(linkTime(a)))[0];
      // turbosales shows the newest shipped event's number: a label bought before the one it replaces still has to win
      const at = old && old.createdAt >= label.createdAt ? new Date(Date.parse(old.createdAt) + 1000).toISOString() : label.createdAt;
      pushEvents([{ orderKey: `cm:${id}`, kind: 'shipped', at, ...(trackId && { detail: trackId }) }]);
      if (old) {
        const was = splitCountry(old.recipientAddress);
        const now = splitCountry(label.recipientAddress);
        if (!same(was.address, now.address)) pushAddress(id, [...now.address, now.country ?? was.country].filter(Boolean));
      }
    }
    await editOrders(async ({ orders, tell }) => {
      for (const id of fresh) {
        if (!orders[id]) continue;
        const shared = ids.length > 1 ? `, one letter with CM ${ids.filter(i => i !== id).join(', ')}` : '';
        const refunded = refund?.error ? `\n⚠️ Old label not refunded: ${refund.error}` : '';
        const tracking = trackId ? `\n📦 **${trackId}** [Tracking](<${TRACK_URL}${encodeURIComponent(trackId)}>)` : '';
        await tell(id, `🔁 CM ${id}: label is now ${label.productName} ${costOf(label, t) ?? '?'} €${shared}${refunded}${tracking}\n\`\`\`\n${label.recipientAddress}\n\`\`\``, Boolean(refund?.error));
      }
    });
    return { label: stored, refund };
  }

  /** After a refund or its state check: postage follows; an order left without a letter gets a note. */
  async function refundChanged(label, { note = false } = {}) {
    const ids = orderIdsOf(label);
    if (!ids.length || !isLetter(label)) return;
    await sync(ids);
    if (!note) return;
    const labels = await storage.getAllLabels();
    await editOrders(async ({ orders, tell }) => {
      for (const id of ids) {
        if (orders[id] && !labels.some(l => orderIdsOf(l).includes(id) && isSpent(l)))
          await tell(id, `↩️ CM ${id}: ${label.productName} refunded, no label now`);
      }
    });
  }

  return { check, link, refundChanged };
}
