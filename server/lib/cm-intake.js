// Cardmarket order → label bought + printed. Orders arrive from intake (POST /api/ship: its parse of the ship mail, or a SOLD mail +
// typed address), are recorded `received` and processed here (cap, recovery; intake holds them outside its print window). IMAP only for DHL paid-cart mails.
// Order outcomes are notes on the order (GET /api/ship), not Discord posts: intake edits them into its one message per order.
// alert = needs a hand (intake posts it as a new message too). System messages (top-up, settings, mail polling) still post here.

import { logger } from './logger.js';
import { createCmBuyer } from './cm-buy.js';
import { decide } from './cm-decide.js';
import { createCmOrders } from './cm-orders.js';
import { envNum } from './config.js';
import { createDhlMailPoll } from './dhl-mail.js';
import { notify } from './discord.js';
import { loadTables, decideTables } from './postage.js';
import { missingSender } from './purchase.js';
import { pushAddress } from './sales.js';
import { MIN_TOPUP_CENTS, TOPUP_MAX_CENTS } from './topups.js';

// Accepted from intake, not processed yet: picked up by the next pass (mail data kept in the order)
const WAITING = new Set(['received', 'retry']);

let stopping = false;
let current = Promise.resolve();
let timer;

/** Stops polling; resolves once an in-flight poll has finished its current order. */
export function stopCmIntake() {
  stopping = true;
  clearInterval(timer);
  return current;
}

/** → { ship, fixAddress, editOrders, pollNow (tests) }. print(labelId). Without MAIL_* no DHL paid-mail polling; orders from intake still work. */
export function startCmIntake({ storage, dhlClient, getCredentials, topups, settings, storagePath, paket, print }) {
  stopping = false;
  const pollMs = envNum('MAIL_POLL_SECONDS', 120) * 1000;
  const cfg = { itemsList: process.env.DISCORD_MESSAGE_ITEMS_LIST !== 'false' };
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
  }
  applySettings();
  const pollDhlMails = paket ? createDhlMailPoll(paket) : null;
  if (!pollDhlMails) logger.info('[CM] No DHL paid-mail polling (MAIL_SERVER/MAIL_USERNAME/MAIL_PASSWORD)');

  const store = createCmOrders(storagePath);
  const { processOrder, recoverPending, orderFailed } = createCmBuyer({ store, cfg, storage, dhlClient, getCredentials, topups, settings, paket, print, isStopping: () => stopping });
  let running = false;
  let again = false;
  let failing = false;

  /** What live mode needs that is missing; checked once so a bad config can't top up and then fail every order. */
  function liveConfigProblems() {
    const c = getCredentials();
    return [
      ...['apiKey', 'apiSecret', 'portokasseLogin', 'portokassePassword'].filter(k => !c[k]).map(k => `DHL ${k}`),
      ...missingSender(settings).map(k => `sender ${k}`)
    ];
  }

  /** received / retry orders → processed from their stored mail data. intake sends them only inside its print window. */
  async function processWaiting(tables) {
    for (const [orderId, o] of Object.entries(store.orders)) {
      if (stopping) return;
      if (!WAITING.has(o.status)) continue;
      logger.info(`[CM] Processing order ${orderId}`);
      try {
        await processOrder(orderId, o.buyer, { subjectOrderId: orderId, ...o.mail }, decideTables(tables, o.receivedAt));
      } catch (err) {
        await orderFailed(orderId, o.buyer, err);
      }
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
    if (mail && !stopping) await pollDhlMails?.();
  }

  const eur = cents => (cents / 100).toFixed(2);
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
    const summary = `${cfg.dryRun ? 'DRY RUN' : 'LIVE'}, max ${cfg.dailyCap} labels/day, auto top-up ${cfg.topupCents ? `${eur(cfg.topupCents)} € when balance < label, max ${eur(cfg.topupDailyMaxCents)} €/day` : 'off'}`;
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
   * (SOLD mail + address typed from the CM order page): decide checked first so a typo can be fixed and resent (400),
   * 409 when the order is known. → { code, status } or { code, error }.
   */
  async function ship({ orderId, buyer, parsed, soldPosted, manual } = {}) {
    if (typeof orderId !== 'string' || !/^\d+$/.test(orderId)) return { code: 400, error: 'orderId = digits' };
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) return { code: 400, error: 'parsed mail required' };
    await ready;
    if (!store.state || stopping) return { code: 503, error: 'CM intake not running' };
    const r = await exclusive(async () => {
      const known = store.orders[orderId];
      if (known && manual) return { code: 409, error: `already handled (${known.status})` };
      if (known && !WAITING.has(known.status)) return { code: 200, status: known.status };
      if (known) return { code: 202, status: known.status };
      if (manual) {
        await refreshSettings();
        const check = decide({ subjectOrderId: orderId, ...parsed }, { ...decideTables(await loadTables()), boughtToday: store.boughtToday(), dailyCap: cfg.dailyCap });
        if (!check.ok) return { code: 400, error: check.reason };
      }
      await store.record(orderId, 'received', { buyer: typeof buyer === 'string' ? buyer : '', mail: parsed, soldPosted: Boolean(soldPosted), manual: Boolean(manual), receivedAt: new Date().toISOString() });
      logger.info(`[CM] Received order ${orderId}${manual ? ' (manual)' : ''}`);
      return { code: 202, status: 'received' };
    });
    if (r.status === 'received') poll({ mail: false });
    return r;
  }

  /**
   * Skipped order (address rule) → edited address lines, checked by decide first (400 = still bad, nothing changed), then processed
   * as a manual order: CM order id kept (Paket tracking mail to CM, shipped event + postage to turbosales).
   */
  async function fixAddress({ orderId, addressLines } = {}) {
    if (!Array.isArray(addressLines) || addressLines.length < 2 || addressLines.length > 8
      || addressLines.some(l => typeof l !== 'string' || l.length > 100)) return { code: 400, error: 'addressLines = 2–8 lines' };
    const lines = addressLines.map(l => l.trim()).filter(Boolean);
    await ready;
    if (!store.state || stopping) return { code: 503, error: 'CM intake not running' };
    const r = await exclusive(async () => {
      const known = store.orders[orderId];
      if (!known) return { code: 404, error: 'unknown order' };
      if (known.status !== 'skipped' || !known.mail) return { code: 409, error: `not fixable (${known.status})` };
      await refreshSettings();
      const mail = { ...known.mail, addressLines: lines };
      const check = decide({ subjectOrderId: orderId, ...mail }, { ...decideTables(await loadTables(), known.receivedAt), boughtToday: store.boughtToday(), dailyCap: cfg.dailyCap });
      if (!check.ok) return { code: 400, error: check.reason };
      await store.record(orderId, 'received', { mail, manual: true });
      logger.info(`[CM] Address fixed for order ${orderId}`);
      pushAddress(orderId, lines);
      return { code: 202, status: 'received' };
    });
    if (r.status === 'received') poll({ mail: false });
    return r;
  }

  const ready = store.load()
    .then(() => {
      logger.info(`[CM] Intake on (orders from intake), pass every ${pollMs / 1000}s${pollDhlMails ? ', DHL paid mails' : ''}`);
      poll();
      timer = setInterval(poll, pollMs);
    })
    .catch(err => {
      logger.error('[CM] Intake start failed:', err.message);
    });

  /** Order state for order-labels.js, serialized with purchase passes; fn({ orders, tell, save }). */
  async function editOrders(fn) {
    await ready;
    if (!store.state || stopping) throw new Error('CM intake not running');
    return exclusive(() => fn({ orders: store.orders, tell: store.tell, save: store.save }));
  }

  return { ship, fixAddress, editOrders, pollNow: () => poll() };
}
