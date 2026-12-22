import express from 'express';
import { logger } from '../lib/logger.js';
import { createSettingsStore } from '../lib/settings.js';
import { parseAddress } from '../lib/european-address-parser.js';
import { createLabelStorage } from '../lib/label-storage.js';
import { createDhlClient } from '../lib/dhl-api.js';
import { createLabelsRouter } from './labels.js';
import { createWalletRouter } from './wallet.js';
import { startCmIntake } from '../lib/cm-intake.js';
import { createOrderLabels } from '../lib/order-labels.js';
import { createTopupLedger } from '../lib/topups.js';
import { createPakClient, pakConfigFromEnv } from '../lib/dhl-private-api.js';
import { createPaketService } from '../lib/paket.js';
import { createPaketRouter } from './paket.js';
import { createIntakeRouter, readCmOrders } from './intake.js';
import { createTrackedRouter, listShipments } from './tracked.js';
import { createTracker } from '../lib/tracking.js';
import { initEvents, pushEvents, trackingOrders } from '../lib/events.js';
import { notify } from '../lib/discord.js';
import { printWithSettings } from '../lib/print-label.js';
import { loadTables, estimatePostage, pingIfTablesChanged } from '../lib/postage.js';
import { initSales, pushReprice } from '../lib/sales.js';

/**
 * Creates the main API router with all sub-routes.
 * 
 * @returns {express.Router} Configured API router
 */
export function createApiRouter() {
  const router = express.Router();

  // Configuration from environment
  const PDF_STORAGE_PATH = process.env.PDF_STORAGE_PATH || '/data/labels';
  const RETENTION_DAYS = parseInt(process.env.RETENTION_DAYS || '60', 10);

  // Initialize shared services
  const storage = createLabelStorage(PDF_STORAGE_PATH);
  const dhlClient = createDhlClient();
  const topups = createTopupLedger(PDF_STORAGE_PATH);
  const settings = createSettingsStore(PDF_STORAGE_PATH);
  const print = labelId => printWithSettings(storage, settings, labelId);
  const paket = createPaketService({
    storage,
    settings,
    pakClient: createPakClient(pakConfigFromEnv()),
    storagePath: PDF_STORAGE_PATH,
    // Base for /pay links in Discord + the cart tag; must be the URL postpal is opened at
    publicUrl: (process.env.POSTPAL_URL || 'http://localhost:3001').replace(/\/$/, ''),
    localUrl: process.env.POSTPAL_LOCAL_URL?.replace(/\/$/, '') || undefined,
    confirmEmail: process.env.DHL_PAKET_EMAIL,
    notify,
    print
  });

  /**
   * Gets API credentials from environment variables.
   */
  function getCredentials() {
    return {
      apiKey: process.env.DHL_API_KEY,
      apiSecret: process.env.DHL_API_SECRET,
      portokasseLogin: process.env.DHL_PORTOKASSE_LOGIN,
      portokassePassword: process.env.DHL_PORTOKASSE_PASSWORD
    };
  }

  let cmIntake;

  /* ==================== Mount sub-routers ==================== */

  // Labels: CRUD + purchase
  const orderLabels = createOrderLabels({
    storage,
    editOrders: fn => { if (!cmIntake) throw new Error('CM intake starting'); return cmIntake.editOrders(fn); },
  });
  router.use('/labels', createLabelsRouter(storage, dhlClient, getCredentials, print, orderLabels));

  router.use('/paket', createPaketRouter(paket));
  // turbosales: { orders: [{ feeCents, date, country }] } → { estimates: [{ cents, product } | null] }, same order
  router.post('/postage/estimate', async (req, res) => {
    const orders = req.body?.orders;
    if (!Array.isArray(orders) || orders.length > 500) return res.status(400).json({ error: 'orders: array of at most 500' });
    const tables = await loadTables();
    res.json({ estimates: orders.map(o => estimatePostage(o ?? {}, tables)) });
  });
  // Tracking uses the Private Shipping prod key even in Paket sandbox mode (sandbox numbers just 404)
  initEvents(PDF_STORAGE_PATH);
  initSales(PDF_STORAGE_PATH);
  // Fee tables are edited without restart: a change re-prices turbosales' estimates (checked at start + every 10 min)
  if (process.env.SALES_URL) {
    const checkTables = () => pingIfTablesChanged(PDF_STORAGE_PATH, pushReprice)
      .then(sent => sent && logger.info('[Sales] Postage tables changed, re-price queued'))
      .catch(err => logger.warn('[Sales] Postage tables check failed:', err.message));
    checkTables();
    setInterval(checkTables, 10 * 60_000).unref();
  }
  const tracker = process.env.DHL_PAKET_API_KEY ? createTracker({
    storagePath: PDF_STORAGE_PATH,
    apiKey: process.env.DHL_PAKET_API_KEY,
    listIds: async () => (await listShipments({ storagePath: PDF_STORAGE_PATH, storage, paket })).flatMap(s => s.tracking.map(t => t.id)),
    onDelivered: async (id, s) => {
      const orderKeys = trackingOrders(await storage.getAllLabels()).get(id) ?? [];
      if (s.statusAt) pushEvents(orderKeys.map(orderKey => ({ orderKey, kind: 'delivered', at: s.statusAt, detail: id })));
    },
  }) : null;
  router.use('/intake', createIntakeRouter({ storagePath: PDF_STORAGE_PATH, storage, paket, settings, tracker }));
  // CM order from intake (ship mail, or manual: SOLD mail + typed address) → label path; contract in lib/cm-intake.js ship()
  // Label state per CM order id (cm-orders.json, 14 days): intake archives a ship mail once its order is bought / paket
  router.get('/ship', async (req, res) => {
    try {
      const orders = await readCmOrders(PDF_STORAGE_PATH);
      // notes: order outcomes for intake's message (cm-intake tell + Paket label after payment), oldest first
      const notes = Object.fromEntries(Object.entries(orders).filter(([, o]) => o.notes?.length).map(([id, o]) => [id, o.notes]));
      for (const [id, n] of Object.entries(await paket?.cmNotes() ?? {})) notes[id] = [...(notes[id] || []), ...n].sort((a, b) => a.at.localeCompare(b.at));
      res.json({ orders: Object.fromEntries(Object.entries(orders).map(([id, o]) => [id, o.status])), notes });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
  router.post('/ship', async (req, res) => {
    if (!cmIntake) return res.status(503).json({ error: 'CM intake starting' });
    try {
      const { code, ...body } = await cmIntake.ship(req.body);
      res.status(code).json(body);
    } catch (err) {
      logger.error('[CM] Ship request failed:', err);
      res.status(500).json({ error: err.message });
    }
  });
  // Skipped CM order → edited address → label path again (Intake tab)
  router.post('/ship/:orderId/address', async (req, res) => {
    if (!cmIntake) return res.status(503).json({ error: 'CM intake starting' });
    try {
      const { code, ...body } = await cmIntake.fixAddress({ orderId: req.params.orderId, addressLines: req.body?.addressLines });
      res.status(code).json(body);
    } catch (err) {
      logger.error('[CM] Address fix failed:', err.message);
      res.status(500).json({ error: err.message });
    }
  });
  router.use('/tracked', createTrackedRouter({ storagePath: PDF_STORAGE_PATH, storage, paket, tracker }));

  // Wallet: balance operations
  router.use('/wallet', createWalletRouter(dhlClient, getCredentials, topups));

  /* ==================== Simple routes (kept here) ==================== */

  /**
   * GET /health - Health check endpoint
   */
  router.get('/health', (req, res) => {
    res.json({ 
      status: 'ok', 
      storagePath: PDF_STORAGE_PATH, 
      retentionDays: RETENTION_DAYS 
    });
  });

  /**
   * GET /credentials/status - Check if API credentials are configured
   */
  router.get('/credentials/status', (req, res) => {
    const creds = getCredentials();
    const configured = Boolean(
      creds.apiKey && 
      creds.apiSecret && 
      creds.portokasseLogin && 
      creds.portokassePassword
    );
    res.json({ configured });
  });

  /**
   * GET /config - Frontend configuration (language, etc.)
   */
  router.get('/config', (req, res) => {
    res.json({ language: process.env.LANGUAGE || 'de' });
  });

  /**
   * GET /settings - effective settings, env/code defaults, and the stored overrides
   * PATCH /settings - { section: { key: value | null } }; null = back to env
   */
  const intakeEnabled = Boolean(process.env.MAIL_SERVER && process.env.MAIL_USERNAME && process.env.MAIL_PASSWORD);
  const settingsBody = () => ({ settings: settings.get(), defaults: settings.defaults(), stored: settings.stored(), intakeEnabled });
  router.get('/settings', (req, res) => res.json(settingsBody()));
  router.patch('/settings', async (req, res) => {
    try {
      await settings.update(req.body || {});
      res.json(settingsBody());
    } catch (err) {
      if (err.status !== 400) logger.error('[Settings] Save failed:', err);
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  /**
   * POST /parse-address - Parse a raw address string
   */
  router.post('/parse-address', (req, res) => {
    try {
      const { address } = req.body;
      if (!address || typeof address !== 'string') {
        return res.status(400).json({ error: 'Missing address field' });
      }

      logger.debug('[ParseAddress] Input:', address);
      const result = parseAddress(address);
      logger.debug('[ParseAddress] Parsed:', JSON.stringify(result));

      res.json(result);
    } catch (err) {
      logger.error('[ParseAddress] Error:', err);
      res.status(500).json({ error: 'Failed to parse address' });
    }
  });

  /* ==================== Initialize storage and cleanup ==================== */

  storage.ensureDir().then(() => {
    storage.cleanupOldLabels(RETENTION_DAYS);
    // Schedule daily cleanup
    setInterval(() => storage.cleanupOldLabels(RETENTION_DAYS), 24 * 60 * 60 * 1000);
    tracker?.start();
    cmIntake = startCmIntake({ storage, dhlClient, getCredentials, topups, settings, storagePath: PDF_STORAGE_PATH, paket });
  });

  return router;
}
