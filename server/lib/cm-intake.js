// Cardmarket order → label bought + printed. Orders arrive from intake (POST /api/ship: its parse of the ship mail, or a SOLD mail +
// typed address), are recorded `received` and processed here (print window, cap, recovery). IMAP only for DHL paid-cart mails.

import fs from 'fs/promises';
import path from 'path';
import { ImapFlow } from 'imapflow';
import { logger } from './logger.js';
import { decide, itemBlock } from './cm-email.js';
import { getCountryCode } from './country-codes.js';
import { envNum, berlinDay } from './config.js';
import { buyLabel, recoverLabel } from './purchase.js';
import { printWithSettings } from './print-label.js';
import { notify } from './discord.js';
import { pushPostage, pushAddress } from './sales.js';
import { pushEvents } from './events.js';
import { plzCityWarning } from './plz-check.js';
import { archiveFolderFromEnv } from './mail-archive.js';
import { MIN_TOPUP_CENTS, TOPUP_MAX_CENTS, TOPUP_DAILY_MAX_CENTS, chargeErrorTitle } from './topups.js';
import { parseWindow, printWindowState, showWindow } from './print-window.js';
import { pakProductName } from './paket.js';

// Dedupe needs entries back to the 7-day lookback (IMAP SINCE is day-granular); 14 leaves margin
const KEEP_MS = 14 * 86_400_000;
// Statuses where DHL definitely took no money; everything else with a product counts toward the cap
const NOT_SPENT = new Set(['dry-run', 'failed', 'retry']);
// Looked up by shopOrderId each poll until bought or confirmed not bought
const RECOVER = new Set(['uncertain', 'bought-unstored', 'interrupted', 'error']);
// Gives DHL time to finish a checkout whose response was lost before a 404 is trusted
const RECOVER_AFTER_MS = 60_000;
// Accepted from intake, not processed yet: picked up by the next pass (mail data kept in the order)
const WAITING = new Set(['received', 'retry', 'queued']);
// Carried from one status to the next: a retry or queued order is processed again from them
const KEEP = ['buyer', 'mail', 'soldPosted', 'manual'];
export const TRACK_URL = 'https://www.deutschepost.de/en/s/shipment-tracking.html?piececode=';

let stopping = false;
let current = Promise.resolve();
let timer;

/** Stops polling; resolves once an in-flight poll has finished its current order. */
export function stopCmIntake() {
  stopping = true;
  clearInterval(timer);
  return current;
}

/** → { ship, pollNow }. Without MAIL_* no DHL paid-mail polling; orders from intake still work. */
export function startCmIntake({ storage, dhlClient, getCredentials, topups, settings, storagePath, paket, createImap = opts => new ImapFlow(opts) }) {
  stopping = false;
  const cfg = {
    host: process.env.MAIL_SERVER,
    port: envNum('MAIL_PORT', 993),
    user: process.env.MAIL_USERNAME,
    pass: process.env.MAIL_PASSWORD,
    // Mail is moved to Archive quickly, so both are watched by default
    folders: (process.env.MAIL_FOLDER || 'INBOX,Archive').split(',').map(f => f.trim()).filter(Boolean),
    archiveFolder: archiveFolderFromEnv(),
    itemsList: process.env.DISCORD_MESSAGE_ITEMS_LIST !== 'false',
    pollMs: envNum('MAIL_POLL_SECONDS', 120) * 1000
  };
  const warned = new Set();
  const warnOnce = msg => { if (!warned.has(msg)) { warned.add(msg); logger.warn(msg); } };

  /** UI-editable values (settings.json over env), re-read at the start of every poll. */
  function applySettings() {
    const s = settings.get().intake;
    cfg.dryRun = s.dryRun;
    cfg.dailyCap = s.maxLabelsPerDay;
    cfg.topupCents = Math.round(s.autoTopupEur * 100);
    cfg.topupDailyMaxCents = Math.round(s.autoTopupDailyMaxEur * 100);
    if (cfg.topupCents && (cfg.topupCents < MIN_TOPUP_CENTS || cfg.topupCents > TOPUP_MAX_CENTS)) {
      warnOnce(`[CM] auto top-up must be ${MIN_TOPUP_CENTS / 100}–${TOPUP_MAX_CENTS / 100} € (DHL min, TOPUP_MAX_EUR); auto top-up off`);
      cfg.topupCents = 0;
    }
    cfg.windows = {};
    for (const [key, name] of [['weekday', 'printWindowWeekday'], ['weekend', 'printWindowWeekend']]) {
      try {
        cfg.windows[key] = parseWindow(s[name]);
      } catch (err) {
        warnOnce(`[CM] ${name}: ${err.message}; printing around the clock`);
        cfg.windows[key] = null;
      }
    }
  }
  applySettings();
  const mailOn = Boolean(cfg.host && cfg.user && cfg.pass);
  if (!mailOn) logger.info('[CM] MAIL_SERVER/MAIL_USERNAME/MAIL_PASSWORD not set, no DHL paid-mail polling');

  const statePath = path.join(storagePath, 'cm-orders.json');
  const costTablePath = process.env.CM_SHIPPING_PATH || new URL('../cm-shipping.json', import.meta.url).pathname;
  const productsPath = path.join(process.env.STATIC_PATH || new URL('../public', import.meta.url).pathname, 'products.json');
  let state;
  let running = false;
  let again = false;
  let failing = false;
  let mailFailing = false;

  /** What live mode needs that is missing; checked once so a bad config can't top up and then fail every order. */
  function liveConfigProblems() {
    const c = getCredentials();
    const s = settings.get().senderAddress;
    const missing = [
      ...['apiKey', 'apiSecret', 'portokasseLogin', 'portokassePassword'].filter(k => !c[k]).map(k => `DHL ${k}`),
      ...['name', 'street', 'postalCode', 'city'].filter(k => !s[k]).map(k => `SENDER ${k}`)
    ];
    if (!getCountryCode(s.country)) missing.push(`SENDER_COUNTRY "${s.country ?? ''}"`);
    return missing;
  }

  async function saveState() {
    const cutoff = Date.now() - KEEP_MS;
    for (const [id, o] of Object.entries(state.orders)) if (Date.parse(o.at) < cutoff) delete state.orders[id];
    const tmp = `${statePath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(state, null, 2));
    await fs.rename(tmp, statePath);
  }

  async function loadState() {
    try {
      state = JSON.parse(await fs.readFile(statePath, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      // First start: only mail arriving from now on, never backfill
      state = { startedAt: new Date().toISOString(), orders: {} };
    }
    // SOLD notices + mail reading moved to intake
    for (const k of ['topups', 'foreign', 'sold', 'soldSince']) delete state[k];
    const interrupted = Object.entries(state.orders).filter(([, o]) => o.status === 'processing');
    for (const [id, order] of interrupted) {
      order.status = 'interrupted';
      await notify(`⚠️ CM ${id}: restart during purchase — checking DHL${order.shopOrderId ? ` (order ${order.shopOrderId})` : ''} on the next poll.`);
    }
    await saveState();
  }

  function boughtToday() {
    const today = berlinDay();
    return Object.values(state.orders)
      .filter(o => o.productCode && !NOT_SPENT.has(o.status) && berlinDay(o.at) === today).length;
  }

  async function record(orderId, status, detail) {
    const prev = state.orders[orderId] || {};
    const kept = Object.fromEntries(KEEP.filter(k => k in prev).map(k => [k, prev[k]]));
    state.orders[orderId] = { status, at: new Date().toISOString(), ...kept, ...detail };
    await saveState();
  }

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
        if (state.topupCapNotified !== berlinDay()) {
          state.topupCapNotified = berlinDay();
          await saveState();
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
  async function processOrder(subjectOrderId, buyer, parsed, { costTable, products }) {
    const n = parsed.itemCount ?? '?';
    const decision = decide(parsed, { costTable, products, boughtToday: boughtToday(), dailyCap: cfg.dailyCap });
    const plzWarning = decision.ok ? await plzCityWarning(decision.receiver) : null;
    const summary = `${buyer}: ${n} item${n === 1 ? '' : 's'} @ ${parsed.totalEur ?? '?'} €${plzWarning ? `\n⚠️ ${plzWarning}` : ''}`;
    const itemList = cfg.itemsList ? itemBlock(parsed.items) : '';
    // intake's SOLD message (edited to PAID) already shows the items
    const soldPosted = Boolean(state.orders[subjectOrderId]?.soldPosted);
    const say = line => notify(`${summary}\n${line}${soldPosted ? '' : itemList}`);
    const rawAddress = parsed.addressLines?.join('\n') ?? '(none)';
    // Shown in the UI intake view
    const shown = { buyer, summary, itemList };

    if (!decision.ok) {
      await record(subjectOrderId, 'skipped', { reason: decision.reason, ...shown, recipientAddress: rawAddress });
      await say(`🛑 CM ${subjectOrderId}: no label — ${decision.reason}\n\`\`\`\n${rawAddress}\n\`\`\``);
      return;
    }

    const { product, priceCents, receiver, recipientAddress } = decision;
    if (decision.paket) {
      await paketOrder(subjectOrderId, { shown, buyer, summary, itemList, soldPosted, say, receiver, recipientAddress, ...decision.paket });
      return;
    }
    if (cfg.dryRun) {
      await record(subjectOrderId, 'dry-run', { productCode: product.code, productName: product.name, ...shown, recipientAddress });
      const t = await topupCheck(priceCents).catch(err => ({ error: err.message }));
      const topupNote = t.error ? `, top-up check failed: ${t.error}`
        : t.unknown ? ', balance unknown (no top-up)'
        : t.needed ? `, would top up ${eur(cfg.topupCents)} € (balance ${eur(t.balance)} €)` : '';
      await say(`🧪 CM ${subjectOrderId}: would buy ${product.name} (${product.cost} €)${topupNote}\n\`\`\`\n${recipientAddress}\n\`\`\``);
      return;
    }

    // Persisted before the DHL call; shopOrderId added once reserved, so a crash or lost response can be looked up
    const prev = state.orders[subjectOrderId];
    const base = { productCode: product.code, productName: product.name, postageEur: product.cost, tracked: !!product.tracked, recipientAddress, buyer, summary, itemList, attempts: prev?.attempts || 0 };
    let shopOrderId = prev?.status === 'retry' ? prev.shopOrderId : undefined;
    await record(subjectOrderId, 'processing', { ...base, shopOrderId });
    await maybeTopUp(priceCents);

    const s = settings.get().senderAddress;
    const result = await buyLabel({ storage, dhlClient, credentials: getCredentials() }, {
      shopOrderId,
      beforeCheckout: async id => {
        shopOrderId = id;
        base.checkoutSent = true;
        await record(subjectOrderId, 'processing', { ...base, shopOrderId });
      },
      sender: {
        name: s.name,
        additionalName: s.company,
        addressLine1: s.street,
        postalCode: s.postalCode,
        city: s.city,
        country: getCountryCode(s.country)
      },
      receiver,
      productCode: product.code,
      productName: product.name,
      priceInCents: priceCents,
      pageFormatId: settings.get().printerConfig.paperFormatId || undefined,
      recipientAddress,
      meta: { cmOrderId: subjectOrderId }
    }).catch(err => ({ success: false, error: err.message })); // thrown = before checkout (auth, cart init)

    if (!result.success) {
      shopOrderId = result.shopOrderId || shopOrderId;
      const status = result.paid ? 'bought-unstored' : result.uncertain ? 'uncertain' : 'failed';
      const head = status === 'failed' ? 'purchase failed'
        : shopOrderId ? `label may be paid — looking up order ${shopOrderId} automatically, don't buy it manually`
        : 'label may be paid — check Portokasse/history before buying manually';
      await record(subjectOrderId, status, { ...base, shopOrderId, error: result.error });
      await say(`${status === 'failed' ? '🛑' : '⏳'} CM ${subjectOrderId}: ${head} — ${[result.error, result.details].filter(Boolean).join(' — ')}\n\`\`\`\n${recipientAddress}\n\`\`\``);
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
      await record(orderId, 'skipped', { reason: 'DHL Paket not configured', ...shown, recipientAddress });
      await say(`🛑 CM ${orderId}: ${what} — DHL Paket not configured, buy it manually.`);
      return;
    }
    if (cfg.dryRun) {
      await record(orderId, 'dry-run', { paketProduct: productId, insurance, productName, ...shown, recipientAddress });
      await say(`🧪 CM ${orderId}: would create ${what} pay link\n\`\`\`\n${recipientAddress}\n\`\`\``);
      return;
    }
    const { order, existed, payMd, openCount, payAllMd } = await paket.addOrder({ id: orderId, source: 'cm', cmOrderId: orderId, productId, productName, insurance, receiver, recipientAddress, buyer, summary, itemList, soldPosted });
    await record(orderId, 'paket', { paketProduct: productId, insurance, productName, ...shown, recipientAddress });
    if (existed && order.status !== 'awaiting-pay') {
      await say(`💳 CM ${orderId}: Paket order already exists (${order.status}) — nothing new to pay.`);
      return;
    }
    const payAll = openCount > 1 ? `\n💳 All ${openCount} open in one payment: ${payAllMd}` : '';
    await say(`💳 CM ${orderId}: ${what} — pay: ${payMd}${payAll}\n\`\`\`\n${recipientAddress}\n\`\`\``);
  }

  /** Records a stored label, prints it, posts ✅. */
  async function finishBought(orderId, base, { label, newBalance }, what) {
    await record(orderId, 'bought', { ...base, labelId: label.id });
    pushPostage(orderId, base.postageEur, base.productName);
    // DHL sends trackId only for international Einschreiben; domestic ones are tracked by voucherId
    const trackId = base.tracked && (label.trackId || label.voucherId);
    pushEvents([{ orderKey: `cm:${orderId}`, kind: 'shipped', at: label.createdAt, ...(trackId && { detail: trackId }) }]);
    const balance = newBalance != null ? `, balance ${(newBalance / 100).toFixed(2)} €` : '';
    const p = await printWithSettings(storage, settings, label.id).catch(err => ({ success: false, error: err.message }));
    const printNote = p.skipped ? 'not printed (direct print off)' : p.success ? 'printed' : `print failed (${p.error}) — reprint from history`;
    const tracking = trackId ? `\n📦 **${trackId}** [Tracking](<${TRACK_URL}${encodeURIComponent(trackId)}>)` : '';
    const address = base.recipientAddress ? `\n\`\`\`\n${base.recipientAddress}\n\`\`\`` : '';
    await notify(`${base.summary ?? base.buyer}\n✅ CM ${orderId}: ${what}${balance}, ${printNote}${tracking}${address}${state.orders[orderId]?.soldPosted ? '' : base.itemList ?? ''}`);
  }

  /**
   * Resolves orders whose purchase outcome is unclear by looking up their shopOrderId at DHL.
   * Found → stored + printed. 404 → not bought: one retry with the same shopOrderId (DHL refuses a second checkout).
   */
  async function recoverPending() {
    const ctx = { storage, dhlClient, credentials: getCredentials() };
    for (const [orderId, o] of Object.entries(state.orders)) {
      if (stopping) return;
      if (!RECOVER.has(o.status) || !o.productCode || Date.now() - Date.parse(o.at) < RECOVER_AFTER_MS) continue;
      const say = line => notify(`${o.summary ?? o.buyer}\n${line}`);
      const keep = { ...o };
      delete keep.status;
      delete keep.at;

      if (!o.shopOrderId && o.checkoutSent) {
        // Direct checkout with a lost response: may be paid, no id to look up
        await record(orderId, 'check-manually', keep);
        await say(`⚠️ CM ${orderId}: label may be paid but can't be looked up — check Portokasse/history, buy manually only if missing.\n\`\`\`\n${o.recipientAddress}\n\`\`\``);
        continue;
      }
      if (!o.shopOrderId) {
        // No checkout sent
        if (o.attempts < 1) {
          await record(orderId, 'retry', { ...keep, attempts: o.attempts + 1 });
          await say(`🔁 CM ${orderId}: nothing was sent to DHL, buying on the next poll.`);
        } else {
          await record(orderId, 'failed', { ...keep, error: 'stopped before checkout twice' });
          await say(`🛑 CM ${orderId}: stopped before checkout twice, nothing bought. Buy it manually.`);
        }
        continue;
      }
      const r = await recoverLabel(ctx, { shopOrderId: o.shopOrderId, recipientAddress: o.recipientAddress, productCode: o.productCode, productName: o.productName, meta: { cmOrderId: orderId } })
        .catch(err => ({ success: false, error: err.message }));

      if (r.success) {
        await finishBought(orderId, keep, r, `${o.productName} (recovered, order ${o.shopOrderId})`);
      } else if (r.notFound && o.status !== 'bought-unstored') {
        if (o.attempts < 1) {
          await record(orderId, 'retry', { ...keep, attempts: o.attempts + 1 });
          await say(`🔁 CM ${orderId}: not bought at DHL (order ${o.shopOrderId}), retrying on the next poll.`);
        } else {
          await record(orderId, 'failed', { ...keep, error: 'not bought after retry' });
          await say(`🛑 CM ${orderId}: not bought at DHL after a retry (order ${o.shopOrderId}). Buy it manually.\n\`\`\`\n${o.recipientAddress}\n\`\`\``);
        }
      } else if (!o.recoveryNotified) {
        o.recoveryNotified = true;
        await saveState();
        await say(`⚠️ CM ${orderId}: lookup of order ${o.shopOrderId} failed — ${[r.error, r.details].filter(Boolean).join(' — ')}. Retrying each poll.`);
      }
    }
  }

  const loadTables = async () => ({
    costTable: JSON.parse(await fs.readFile(costTablePath, 'utf8')),
    products: JSON.parse(await fs.readFile(productsPath, 'utf8'))
  });

  /** Unexpected per-order error: recorded so one broken order can't block every later one, never retried. */
  async function orderFailed(orderId, buyer, err) {
    logger.error(`[CM] Order ${orderId} failed:`, err);
    const prev = state.orders[orderId];
    if (!prev || ['processing', 'received', 'retry', 'queued'].includes(prev.status)) {
      // Purchase fields kept: an error mid-purchase may have been paid (cap, lookup by shopOrderId)
      const { status: _s, at: _a, ...keep } = prev || {};
      await record(orderId, 'error', { ...keep, error: err.message });
    }
    // A Paket order created before the error is still payable: point there instead of a manual buy
    const po = await paket?.getOrder(orderId).catch(() => null);
    if (po?.status === 'awaiting-pay') {
      const { status: _s, at: _a, ...rest } = state.orders[orderId] || {};
      await record(orderId, 'paket', { ...rest, error: err.message }).catch(e => logger.error('[CM] Record failed:', e.message));
      await notify(`${buyer}\n⚠️ CM ${orderId}: error after the Paket order was created — ${err.message}. Don't buy manually; pay: ${po.payMd}`);
    } else {
      await notify(`${buyer}\n🛑 CM ${orderId}: error — ${err.message}. Do it manually, no retry.`);
    }
  }

  /** received / queued / retry orders → processed from their stored mail data. Outside the print window a new order is queued (manual: no window). */
  async function processWaiting(tables) {
    for (const [orderId, o] of Object.entries(state.orders)) {
      if (stopping) return;
      if (!WAITING.has(o.status) || !o.mail) continue;
      if (!o.manual) {
        const win = printWindowState(cfg.windows);
        if (!win.open) {
          if (o.status === 'received') {
            await record(orderId, 'queued', { opens: win.opens });
            await notify(`${o.buyer}\n⏰ CM ${orderId}: queued until ${win.opens}`);
          }
          continue;
        }
      }
      logger.info(`[CM] Processing order ${orderId}`);
      try {
        await processOrder(orderId, o.buyer, { subjectOrderId: orderId, ...o.mail }, tables);
      } catch (err) {
        await orderFailed(orderId, o.buyer, err);
      }
    }
  }

  /** Paid DHL Paket carts arrive by mail: payment is manual, so handled in dry run too. */
  async function pollDhlMails() {
    const client = createImap({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.port === 993,
      auth: { user: cfg.user, pass: cfg.pass },
      logger: false
    });
    client.on('error', err => logger.warn('[Paket] IMAP error:', err.message));
    try {
      await client.connect();
      await paket.pollMails(client, cfg.folders, cfg.archiveFolder);
      await client.logout();
      if (mailFailing) await notify('✅ DHL mail polling recovered.');
      mailFailing = false;
    } catch (err) {
      logger.error('[Paket] Mail poll failed:', err.message);
      if (!mailFailing) await notify(`⚠️ DHL mail polling failing: ${err.message}`);
      mailFailing = true;
      client.close();
    }
  }

  async function pollOnce({ mail }) {
    try {
      const tables = await loadTables();
      if (!cfg.dryRun) await recoverPending();
      await processWaiting(tables);
      if (failing) await notify('✅ CM intake recovered.');
      failing = false;
    } catch (err) {
      logger.error('[CM] Pass failed:', err.message);
      if (!failing) await notify(`⚠️ CM intake failing: ${err.message}`);
      failing = true;
    }
    if (mail && mailOn && paket && !stopping) await pollDhlMails();
  }

  let lastSummary;
  let refusedFor;
  /** Re-reads settings; a change after startup is posted to Discord (arming, caps and top-up move money). */
  async function refreshSettings() {
    applySettings();
    const problems = cfg.dryRun ? [] : liveConfigProblems();
    if (problems.length) {
      cfg.dryRun = true;
      const missing = problems.join(', ');
      if (refusedFor !== missing) await notify(`🛑 CM intake: LIVE refused, running DRY RUN — missing ${missing}`);
      refusedFor = missing;
    } else {
      refusedFor = undefined;
    }
    const summary = `${cfg.dryRun ? 'DRY RUN' : 'LIVE'}, max ${cfg.dailyCap} labels/day, print window weekday ${showWindow(cfg.windows.weekday)} / weekend ${showWindow(cfg.windows.weekend)}, auto top-up ${cfg.topupCents ? `${eur(cfg.topupCents)} € when balance < label, max ${eur(cfg.topupDailyMaxCents)} €/day` : 'off'}`;
    if (summary === lastSummary) return;
    logger.info(`[CM] ${summary}`);
    if (lastSummary) await notify(`⚙️ CM intake settings changed: ${summary}`);
    lastSummary = summary;
  }

  /** One pass; mail: false = orders only (after a ship request). A request during a pass runs another one after it. */
  function poll({ mail = true } = {}) {
    if (stopping) return current;
    if (running) {
      again = true;
      return current;
    }
    running = true;
    current = refreshSettings().then(() => pollOnce({ mail }))
      .catch(err => logger.error('[CM] Poll failed:', err.message))
      .finally(() => {
        running = false;
        if (again) {
          again = false;
          poll({ mail: false });
        }
      });
    return current;
  }

  /** Runs fn after any in-flight poll and blocks new polls meanwhile: a ship mail can't race a manual order. */
  async function exclusive(fn) {
    while (running) await current;
    running = true;
    const run = fn();
    current = run.catch(() => {}).finally(() => { running = false; });
    return run;
  }

  /**
   * POST /api/ship from intake: { orderId, buyer, parsed, soldPosted, manual }. Recorded `received` (mail data kept) → 202, processed
   * right after. Known order: 200 (duplicate ship mail) or 202 while still waiting. manual = paid order whose ship mail never came
   * (SOLD mail + address typed from the CM order page): decide checked first so a typo can be fixed and resent (400), no print window,
   * 409 when the order is known. → { code, status } or { code, error }.
   */
  async function ship({ orderId, buyer, parsed, soldPosted, manual } = {}) {
    if (typeof orderId !== 'string' || !/^\d+$/.test(orderId)) return { code: 400, error: 'orderId = digits' };
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) return { code: 400, error: 'parsed mail required' };
    await ready;
    if (!state || stopping) return { code: 503, error: 'CM intake not running' };
    const r = await exclusive(async () => {
      const known = state.orders[orderId];
      if (known && manual) return { code: 409, error: `already handled (${known.status})` };
      if (known && !WAITING.has(known.status)) return { code: 200, status: known.status };
      if (known) {
        // Queued before orders came from intake: no mail data stored yet
        if (!known.mail) {
          Object.assign(known, { mail: parsed, buyer: known.buyer || buyer, soldPosted: Boolean(soldPosted) });
          await saveState();
          poll({ mail: false });
        }
        return { code: 202, status: known.status };
      }
      if (manual) {
        await refreshSettings();
        const check = decide({ subjectOrderId: orderId, ...parsed }, { ...await loadTables(), boughtToday: boughtToday(), dailyCap: cfg.dailyCap });
        if (!check.ok) return { code: 400, error: check.reason };
      }
      await record(orderId, 'received', { buyer: typeof buyer === 'string' ? buyer : '', mail: parsed, soldPosted: Boolean(soldPosted), manual: Boolean(manual) });
      logger.info(`[CM] Received order ${orderId}${manual ? ' (manual)' : ''}`);
      return { code: 202, status: 'received' };
    });
    if (r.status === 'received') poll({ mail: false });
    return r;
  }

  /**
   * Skipped order (address rule) → edited address lines, checked by decide first (400 = still bad, nothing changed), then processed
   * as a manual order: no print window, CM order id kept (Paket tracking mail to CM, shipped event + postage to turbosales).
   */
  async function fixAddress({ orderId, addressLines } = {}) {
    if (!Array.isArray(addressLines) || addressLines.length < 2 || addressLines.length > 8
      || addressLines.some(l => typeof l !== 'string' || l.length > 100)) return { code: 400, error: 'addressLines = 2–8 lines' };
    const lines = addressLines.map(l => l.trim()).filter(Boolean);
    await ready;
    if (!state || stopping) return { code: 503, error: 'CM intake not running' };
    const r = await exclusive(async () => {
      const known = state.orders[orderId];
      if (!known) return { code: 404, error: 'unknown order' };
      if (known.status !== 'skipped' || !known.mail) return { code: 409, error: `not fixable (${known.status})` };
      await refreshSettings();
      const mail = { ...known.mail, addressLines: lines };
      const check = decide({ subjectOrderId: orderId, ...mail }, { ...await loadTables(), boughtToday: boughtToday(), dailyCap: cfg.dailyCap });
      if (!check.ok) return { code: 400, error: check.reason };
      await record(orderId, 'received', { mail, manual: true });
      logger.info(`[CM] Address fixed for order ${orderId}`);
      pushAddress(orderId, lines);
      return { code: 202, status: 'received' };
    });
    if (r.status === 'received') poll({ mail: false });
    return r;
  }

  const ready = loadState()
    .then(() => {
      logger.info(`[CM] Intake on (orders from intake), pass every ${cfg.pollMs / 1000}s${mailOn ? `, DHL mails in ${cfg.folders.join(' + ')}` : ''}`);
      poll();
      timer = setInterval(poll, cfg.pollMs);
    })
    .catch(err => {
      state = undefined;
      logger.error('[CM] Intake start failed:', err.message);
    });

  // pollNow: tests
  return { ship, fixAddress, pollNow: () => poll() };
}
