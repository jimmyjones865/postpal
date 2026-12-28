// Buys the label of a CM order: decide → top up → buy → print → outcome note; looks up unclear purchases.
import { decide, itemBlock } from './cm-decide.js';
import { berlinDay } from './config.js';
import { notify } from './discord.js';
import { printAndDescribe, reportShipped } from './label-outcome.js';
import { logger } from './logger.js';
import { pakProductName } from './paket.js';
import { plzCityWarning } from './plz-check.js';
import { buyLabel, letterSender, recoverLabel } from './purchase.js';
import { TOPUP_DAILY_MAX_CENTS, chargeErrorTitle } from './topups.js';
import { TRACK_URL, letterTrackId } from './tracking.js';

// Looked up by shopOrderId each pass until bought or confirmed not bought
const RECOVER = new Set(['uncertain', 'bought-unstored', 'interrupted', 'error']);
// Gives DHL time to finish a checkout whose response was lost before a 404 is trusted
const RECOVER_AFTER_MS = 60_000;

/** store = cm-orders.js; cfg = live settings of cm-intake.js (same object, re-read each pass); print(labelId). */
export function createCmBuyer({ store, cfg, storage, dhlClient, getCredentials, topups, settings, paket, print, isStopping }) {
  const eur = cents => (cents / 100).toFixed(2);

  /** Balance too low for this label? Returns { needed, balance, accessToken }. Unknown balance → not needed + unknown. */
  async function topupCheck(priceCents) {
    if (!cfg.topupCents) return { needed: false };
    // Forced refresh: the cached balance misses top-ups made on the Portokasse website
    const token = await dhlClient.getAccessToken(getCredentials(), true);
    const balance = token.walletBalance;
    if (typeof balance !== 'number') return { needed: false, unknown: true };
    return { needed: balance < priceCents, balance, accessToken: token.accessToken };
  }

  /** Tops up if needed. Never throws: a failed top-up must not block a label the balance still covers. */
  async function maybeTopUp(priceCents) {
    try {
      const { needed, unknown, balance, accessToken } = await topupCheck(priceCents);
      if (unknown) {
        await notify('⚠️ Auto top-up skipped: DHL did not report the balance.');
        return;
      }
      if (!needed) return;
      const auto = await topups.todayCents('auto');
      const all = await topups.todayCents();
      const capHit = auto + cfg.topupCents > cfg.topupDailyMaxCents ? `auto top-up daily cap ${eur(cfg.topupDailyMaxCents)} €`
        : all + cfg.topupCents > TOPUP_DAILY_MAX_CENTS ? `total top-up daily cap ${eur(TOPUP_DAILY_MAX_CENTS)} € (UI + auto)` : null;
      if (capHit) {
        if (store.state.topupCapNotified !== berlinDay()) {
          store.state.topupCapNotified = berlinDay();
          await store.save();
          await notify(`⚠️ Auto top-up: ${capHit} reached, balance ${eur(balance)} €. Labels fail until you top up manually.`);
        }
        return;
      }
      const result = await topups.charge(dhlClient, accessToken, cfg.topupCents, 'auto');
      if (!result.success) {
        await notify(`🛑 Auto top-up ${eur(cfg.topupCents)} € failed: ${chargeErrorTitle(result)} — balance ${eur(balance)} €.`);
        return;
      }
      const after = result.newBalance != null ? eur(result.newBalance) : '?';
      await notify(`💶 Auto top-up ${eur(cfg.topupCents)} € → balance ${after} € (${eur(await topups.todayCents('auto'))} € auto today)`);
    } catch (err) {
      await notify(`🛑 Auto top-up error: ${err.message} — if the charge was sent, check Portokasse (it counts toward the daily cap).`);
    }
  }

  /** parsed: intake's parse of the ship mail (or SOLD mail + typed address) + subjectOrderId. */
  async function processOrder(subjectOrderId, buyer, parsed, tables) {
    const n = parsed.itemCount ?? '?';
    const decision = decide(parsed, { ...tables, boughtToday: store.boughtToday(), dailyCap: cfg.dailyCap });
    const plzWarning = decision.ok ? await plzCityWarning(decision.receiver) : null;
    const summary = `${buyer}: ${n} item${n === 1 ? '' : 's'} @ ${parsed.totalEur ?? '?'} €${plzWarning ? `\n⚠️ ${plzWarning}` : ''}`;
    const itemList = cfg.itemsList ? itemBlock(parsed.items) : '';
    const soldPosted = Boolean(store.orders[subjectOrderId]?.soldPosted);
    const say = (line, alert) => store.tell(subjectOrderId, `${line}${plzWarning ? `\n⚠️ ${plzWarning}` : ''}`, alert);
    const rawAddress = parsed.addressLines?.join('\n') ?? '(none)';
    // Shown in the UI intake view
    const shown = { buyer, summary, itemList };

    if (!decision.ok) {
      await store.record(subjectOrderId, 'skipped', { reason: decision.reason, ...shown, recipientAddress: rawAddress });
      await say(`🛑 CM ${subjectOrderId}: no label — ${decision.reason}\n\`\`\`\n${rawAddress}\n\`\`\``, true);
      return;
    }

    const { product, priceCents, receiver, recipientAddress } = decision;
    if (decision.paket) {
      await paketOrder(subjectOrderId, { shown, buyer, summary, itemList, soldPosted, say, receiver, recipientAddress, ...decision.paket });
      return;
    }
    if (cfg.dryRun) {
      await store.record(subjectOrderId, 'dry-run', { productCode: product.code, productName: product.name, ...shown, recipientAddress });
      const t = await topupCheck(priceCents).catch(err => ({ error: err.message }));
      const topupNote = t.error ? `, top-up check failed: ${t.error}`
        : t.unknown ? ', balance unknown (no top-up)'
        : t.needed ? `, would top up ${eur(cfg.topupCents)} € (balance ${eur(t.balance)} €)` : '';
      await say(`🧪 CM ${subjectOrderId}: would buy ${product.name} (${product.cost} €)${topupNote}\n\`\`\`\n${recipientAddress}\n\`\`\``);
      return;
    }

    // Persisted before the DHL call; shopOrderId added once reserved, so a crash or lost response can be looked up
    const prev = store.orders[subjectOrderId];
    const base = { productCode: product.code, productName: product.name, postageEur: product.cost, tracked: !!product.tracked, recipientAddress, buyer, summary, itemList, attempts: prev?.attempts || 0 };
    let shopOrderId = prev?.status === 'retry' ? prev.shopOrderId : undefined;
    await store.record(subjectOrderId, 'processing', { ...base, shopOrderId });
    await maybeTopUp(priceCents);

    const result = await buyLabel({ storage, dhlClient, credentials: getCredentials() }, {
      ...letterSender(settings),
      shopOrderId,
      beforeCheckout: async id => {
        shopOrderId = id;
        await store.record(subjectOrderId, 'processing', { ...base, shopOrderId });
      },
      receiver,
      productCode: product.code,
      productName: product.name,
      priceInCents: priceCents,
      recipientAddress,
      meta: { cmOrderId: subjectOrderId }
    }).catch(err => ({ success: false, error: err.message })); // thrown = before checkout (auth, cart init)

    if (!result.success) {
      shopOrderId = result.shopOrderId || shopOrderId;
      const status = result.paid ? 'bought-unstored' : result.uncertain ? 'uncertain' : 'failed';
      const head = status === 'failed' ? 'purchase failed'
        : `label may be paid — looking up order ${shopOrderId} automatically, don't buy it manually`;
      await store.record(subjectOrderId, status, { ...base, shopOrderId, error: result.error });
      await say(`${status === 'failed' ? '🛑' : '⏳'} CM ${subjectOrderId}: ${head} — ${[result.error, result.details].filter(Boolean).join(' — ')}\n\`\`\`\n${recipientAddress}\n\`\`\``, true);
      return;
    }

    await finishBought(subjectOrderId, { ...base, shopOrderId: result.label.shopOrderId }, result, `${product.name} ${product.cost} €`);
  }

  /** DHL Paket: no purchase here — an order awaiting manual payment via the pay link. Nothing is spent, so no cap. */
  async function paketOrder(orderId, { shown, buyer, summary, itemList, soldPosted, say, receiver, recipientAddress, productId, insurance }) {
    const productName = pakProductName(productId, insurance);
    const price = await paket?.quote(productId, insurance, receiver.country);
    const what = `${productName}${price != null ? ` (${price.toFixed(2)} €)` : ''}`;
    if (!paket) {
      await store.record(orderId, 'skipped', { reason: 'DHL Paket not configured', ...shown, recipientAddress });
      await say(`🛑 CM ${orderId}: ${what} — DHL Paket not configured, buy it manually.`, true);
      return;
    }
    if (cfg.dryRun) {
      await store.record(orderId, 'dry-run', { paketProduct: productId, insurance, productName, ...shown, recipientAddress });
      await say(`🧪 CM ${orderId}: would create ${what} pay link\n\`\`\`\n${recipientAddress}\n\`\`\``);
      return;
    }
    const { order, existed, payMd, openCount, payAllMd } = await paket.addOrder({ id: orderId, source: 'cm', cmOrderId: orderId, productId, productName, insurance, receiver, recipientAddress, buyer, summary, itemList, soldPosted });
    await store.record(orderId, 'paket', { paketProduct: productId, insurance, productName, ...shown, recipientAddress });
    if (existed && order.status !== 'awaiting-pay') {
      await say(`💳 CM ${orderId}: Paket order already exists (${order.status}) — nothing new to pay.`);
      return;
    }
    const payAll = openCount > 1 ? `\n💳 All ${openCount} open in one payment: ${payAllMd}` : '';
    await say(`💳 CM ${orderId}: ${what} — pay: ${payMd}${payAll}\n\`\`\`\n${recipientAddress}\n\`\`\``);
  }

  /** Records a stored label, prints it, posts ✅. */
  async function finishBought(orderId, base, { label, newBalance }, what) {
    await store.record(orderId, 'bought', { ...base, labelId: label.id });
    const trackId = base.tracked && letterTrackId(label);
    reportShipped(orderId, { label, trackId, postageEur: base.postageEur, productName: base.productName });
    const balance = newBalance != null ? `, balance ${eur(newBalance)} €` : '';
    const { text, printFailed } = await printAndDescribe(print, { label, head: `CM ${orderId}: ${what}${balance}`, trackId, trackUrl: TRACK_URL, recipientAddress: base.recipientAddress });
    await store.tell(orderId, text, printFailed);
  }

  /**
   * Resolves orders whose purchase outcome is unclear by looking up their shopOrderId at DHL.
   * Found → stored + printed. 404 → not bought: one retry with the same shopOrderId (DHL refuses a second checkout).
   */
  async function recoverPending() {
    const ctx = { storage, dhlClient, credentials: getCredentials() };
    for (const [orderId, o] of Object.entries(store.orders)) {
      if (isStopping()) return;
      if (!RECOVER.has(o.status) || !o.productCode || Date.now() - Date.parse(o.at) < RECOVER_AFTER_MS) continue;
      const say = (line, alert) => store.tell(orderId, line, alert);
      const keep = { ...o };
      delete keep.status;
      delete keep.at;

      if (!o.shopOrderId) {
        // No checkout sent
        if (o.attempts < 1) {
          await store.record(orderId, 'retry', { ...keep, attempts: o.attempts + 1 });
          await say(`🔁 CM ${orderId}: nothing was sent to DHL, buying on the next poll.`);
        } else {
          await store.record(orderId, 'failed', { ...keep, error: 'stopped before checkout twice' });
          await say(`🛑 CM ${orderId}: stopped before checkout twice, nothing bought. Buy it manually.`, true);
        }
        continue;
      }
      const r = await recoverLabel(ctx, { shopOrderId: o.shopOrderId, recipientAddress: o.recipientAddress, productCode: o.productCode, productName: o.productName, meta: { cmOrderId: orderId } })
        .catch(err => ({ success: false, error: err.message }));

      if (r.success) {
        await finishBought(orderId, keep, r, `${o.productName} (recovered, order ${o.shopOrderId})`);
      } else if (r.notFound && o.status !== 'bought-unstored') {
        if (o.attempts < 1) {
          await store.record(orderId, 'retry', { ...keep, attempts: o.attempts + 1 });
          await say(`🔁 CM ${orderId}: not bought at DHL (order ${o.shopOrderId}), retrying on the next poll.`);
        } else {
          await store.record(orderId, 'failed', { ...keep, error: 'not bought after retry' });
          await say(`🛑 CM ${orderId}: not bought at DHL after a retry (order ${o.shopOrderId}). Buy it manually.\n\`\`\`\n${o.recipientAddress}\n\`\`\``, true);
        }
      } else if (!o.recoveryNotified) {
        o.recoveryNotified = true;
        await store.save();
        await say(`⚠️ CM ${orderId}: lookup of order ${o.shopOrderId} failed — ${[r.error, r.details].filter(Boolean).join(' — ')}. Retrying each poll.`, true);
      }
    }
  }

  /** Unexpected per-order error: recorded so one broken order can't block every later one, never retried. */
  async function orderFailed(orderId, buyer, err) {
    logger.error(`[CM] Order ${orderId} failed:`, err);
    const prev = store.orders[orderId];
    if (!prev || ['processing', 'received', 'retry'].includes(prev.status)) {
      // Purchase fields kept: an error mid-purchase may have been paid (cap, lookup by shopOrderId)
      const { status: _s, at: _a, ...keep } = prev || {};
      await store.record(orderId, 'error', { ...keep, error: err.message });
    }
    // A Paket order created before the error is still payable: point there instead of a manual buy
    const po = await paket?.getOrder(orderId).catch(() => null);
    if (po?.status === 'awaiting-pay') {
      const { status: _s, at: _a, ...rest } = store.orders[orderId] || {};
      await store.record(orderId, 'paket', { ...rest, error: err.message }).catch(e => logger.error('[CM] Record failed:', e.message));
      await store.tell(orderId, `⚠️ CM ${orderId}: error after the Paket order was created — ${err.message}. Don't buy manually; pay: ${po.payMd}`, true);
    } else {
      await store.tell(orderId, `🛑 CM ${orderId}: error — ${err.message}. Do it manually, no retry.`, true);
    }
  }

  return { processOrder, recoverPending, orderFailed };
}
