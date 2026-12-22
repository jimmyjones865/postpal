import express from 'express';
import { logger } from '../lib/logger.js';
import { cropPdfWithPadding } from '../lib/pdf-cropper.js';
import { buyLabel, recoverLabel } from '../lib/purchase.js';
import { parseOrderIds } from '../lib/order-labels.js';
import { orderIdsOf } from '../lib/events.js';

/**
 * Creates the labels router for CRUD and purchase operations.
 * 
 * @param {Object} storage - Label storage instance
 * @param {Object} dhlClient - DHL API client instance
 * @param {Function} getCredentials - Function to get API credentials
 * @param {Function} print - Prints a stored label
 * @param {Object} orderLabels - CM order ↔ label links (lib/order-labels.js)
 * @returns {express.Router} Labels router
 */
export function createLabelsRouter(storage, dhlClient, getCredentials, print, orderLabels) {
  const router = express.Router();

  /** DHL refund, stored on the label. → { label } or { error, status, details }. */
  async function refund(label) {
    const tokenData = await dhlClient.getAccessToken(getCredentials());
    const result = await dhlClient.refundVoucher(tokenData.accessToken, label);
    if (!result.success) {
      logger.warn('[Labels] Refund rejected:', result.status, result.details);
      return { error: 'Refund failed', status: result.status || 500, details: result.details };
    }
    logger.info(`[Labels] Refund requested for ${label.voucherId}: retoure ${result.retoureTransactionId}`);
    return {
      label: await storage.updateLabel(label.id, {
        refund: {
          shopRetoureId: result.shopRetoureId,
          retoureTransactionId: result.retoureTransactionId,
          requestedAt: new Date().toISOString()
        }
      })
    };
  }

  /** Body { orderIds?, replaceLabelId? } → { ids, old } or { error }. Checked before money moves. */
  async function orderLink({ orderIds, replaceLabelId, recipientAddress }, { paid = false } = {}) {
    const ids = parseOrderIds(orderIds);
    if (!ids) return { error: 'CM order numbers: digits, comma between several' };
    const old = replaceLabelId ? await storage.getLabel(replaceLabelId) : null;
    if (replaceLabelId && !paid && (!old || !orderIdsOf(old).some(id => ids.includes(id)))) return { error: 'Label to replace not found on this order' };
    const error = ids.length && !paid ? await orderLabels.check(ids, recipientAddress, old) : null;
    return error ? { error } : { ids, old };
  }

  /** Paid label → its orders, then the replaced one is refunded. Never throws: the label is bought either way. */
  async function linkBought(result, { ids, old, error }) {
    if (error) return { ...result, linkError: error };
    if (!ids.length) return result;
    try {
      const refundOld = old?.voucherId && !old.refund && old.id !== result.label.id
        ? () => refund(old).then(r => r.error ? { error: [r.error, r.details].filter(Boolean).join(' — ') } : {}, err => ({ error: err.message }))
        : undefined;
      const linked = await orderLabels.link(result.label, ids, { refundOld });
      return { ...result, label: linked.label, refundError: linked.refund?.error };
    } catch (err) {
      logger.error('[Labels] Link failed:', err);
      return { ...result, linkError: err.message };
    }
  }

  /**
   * GET /labels - List all labels
   */
  router.get('/', async (req, res) => {
    try {
      const labels = await storage.getAllLabels();
      res.json(labels);
    } catch (err) {
      logger.error('[Labels] Get error:', err);
      res.status(500).json({ error: 'Failed to get labels' });
    }
  });

  /**
   * GET /labels/:id/pdf - Download a label PDF (with optional 4-direction cropping)
   */
  router.get('/:id/pdf', async (req, res) => {
    try {
      const { print, cropTop, cropRight, cropBottom, cropLeft } = req.query;
      
      const label = await storage.getLabel(req.params.id);
      if (!label) {
        return res.status(404).json({ error: 'Label not found' });
      }

      let pdfBuffer = await storage.getLabelPdf(label);

      // Apply 4-direction cropping for print mode
      if (print === '1') {
        try {
          const parseMargin = v => { const n = parseFloat(v); return isNaN(n) ? 5 : n; };
          pdfBuffer = await cropPdfWithPadding(
            pdfBuffer,
            parseMargin(cropTop),
            parseMargin(cropRight),
            parseMargin(cropBottom),
            parseMargin(cropLeft)
          );
          logger.info('[Labels] PDF cropped for printing');
        } catch (err) {
          logger.error('[Labels] Crop failed, sending original:', err.message);
        }
      }

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${label.filename}"`);
      res.send(pdfBuffer);
    } catch (err) {
      logger.error('[Labels] PDF error:', err);
      res.status(500).json({ error: 'Failed to get PDF' });
    }
  });

  /**
   * DELETE /labels/:id - Delete a label
   */
  router.delete('/:id', async (req, res) => {
    try {
      const deleted = await storage.deleteLabel(req.params.id);
      if (!deleted) {
        return res.status(404).json({ error: 'Label not found' });
      }
      res.json({ success: true });
    } catch (err) {
      logger.error('[Labels] Delete error:', err);
      res.status(500).json({ error: 'Failed to delete label' });
    }
  });

  // CUPS print with the saved printer settings (settings.json)
  router.post('/:id/print', async (req, res) => {
    try {
      const result = await print(req.params.id);
      if (result.skipped) return res.status(400).json({ error: 'Direct print not configured (CUPS URL, printer name)' });
      if (!result.success) return res.status(result.status || 500).json({ error: result.error });
      res.json(result);
    } catch (err) {
      logger.error('[Print] Error:', err);
      res.status(500).json({ error: err.message || 'Print failed' });
    }
  });

  /**
   * POST /labels/:id/refund - Request a DHL refund for the label's voucher
   */
  router.post('/:id/refund', async (req, res) => {
    try {
      const label = await storage.getLabel(req.params.id);
      if (!label) {
        return res.status(404).json({ error: 'Label not found' });
      }
      if (!label.voucherId) {
        return res.status(400).json({ error: 'Label has no voucher ID' });
      }
      if (label.refund) {
        return res.status(409).json({ error: 'Refund already requested', label });
      }

      const result = await refund(label);
      if (result.error) return res.status(result.status).json({ error: result.error, details: result.details });
      await orderLabels.refundChanged(result.label, { note: true }).catch(err => logger.error('[Labels] Refund not passed on:', err));
      res.json({ success: true, label: result.label });
    } catch (err) {
      logger.error('[Labels] Refund error:', err);
      res.status(500).json({ error: err.message || 'Failed to request refund' });
    }
  });

  /**
   * POST /labels/:id/refund/check - Read the refund's booking state from DHL and store it
   */
  router.post('/:id/refund/check', async (req, res) => {
    try {
      const label = await storage.getLabel(req.params.id);
      if (!label) return res.status(404).json({ error: 'Label not found' });
      if (!label.refund) return res.status(400).json({ error: 'No refund requested' });
      if (label.refund.state && label.refund.state !== 'open') return res.json({ success: true, label });

      const tokenData = await dhlClient.getAccessToken(getCredentials());
      const result = await dhlClient.getRefundState(tokenData.accessToken, {
        shopRetoureId: label.refund.shopRetoureId,
        voucherId: label.voucherId
      });
      if (!result.success) {
        logger.warn('[Labels] Refund check failed:', result.status, result.details);
        return res.status(result.status || 500).json({ error: 'Refund check failed', details: result.details });
      }

      logger.info(`[Labels] Refund ${label.refund.shopRetoureId} for ${label.voucherId}: ${result.state}`);
      const updated = await storage.updateLabel(label.id, {
        refund: { ...label.refund, state: result.state, checkedAt: new Date().toISOString() }
      });
      await orderLabels.refundChanged(updated).catch(err => logger.error('[Labels] Refund state not passed on:', err));
      res.json({ success: true, label: updated });
    } catch (err) {
      logger.error('[Labels] Refund check error:', err);
      res.status(500).json({ error: err.message || 'Failed to check refund' });
    }
  });

  /**
   * POST /labels/:id/orders { orderIds } - Stored letter → the CM orders it is for
   */
  router.post('/:id/orders', async (req, res) => {
    try {
      const label = await storage.getLabel(req.params.id);
      if (!label) return res.status(404).json({ error: 'Label not found' });
      if (label.provider === 'dhl-paket') return res.status(400).json({ error: 'Letters only' });
      if (label.refund && label.refund.state !== 'rejected') return res.status(409).json({ error: 'Label is refunded' });
      const { ids, error } = await orderLink({ orderIds: req.body?.orderIds, recipientAddress: label.recipientAddress });
      if (error || !ids.length) return res.status(400).json({ error: error || 'CM order number missing' });
      res.json({ success: true, label: (await orderLabels.link(label, ids)).label });
    } catch (err) {
      logger.error('[Labels] Link error:', err);
      res.status(500).json({ error: err.message || 'Failed to link label' });
    }
  });

  /**
   * POST /labels/purchase - Purchase a label from DHL, download its PDF and store it
   */
  router.post('/purchase', async (req, res) => {
    try {
      const { sender, receiver, productCode, productName, priceInCents, pageFormatId, recipientAddress } = req.body;
      if (!sender || !receiver || !productCode || priceInCents === undefined || !recipientAddress) {
        return res.status(400).json({ error: 'Missing required fields' });
      }

      const link = await orderLink(req.body);
      if (link.error) return res.status(400).json({ error: link.error });
      const meta = link.ids.length ? { cmOrderId: link.ids[0], cmOrderIds: link.ids } : {};

      const result = await buyLabel({ storage, dhlClient, credentials: getCredentials() },
        { sender, receiver, productCode, productName, priceInCents, pageFormatId, recipientAddress, meta });
      if (!result.success) {
        const { status, ...body } = result;
        return res.status(status).json({ ...body, status });
      }
      res.json(await linkBought(result, link));
    } catch (err) {
      logger.error('[Labels] Purchase error:', err);
      res.status(500).json({ error: err.message || 'Failed to purchase label' });
    }
  });

  /**
   * POST /labels/recover - Fetch and store the label of an earlier checkout by shopOrderId
   */
  router.post('/recover', async (req, res) => {
    try {
      const { shopOrderId, productCode, productName, recipientAddress } = req.body;
      if (!shopOrderId || !productCode || !recipientAddress) {
        return res.status(400).json({ error: 'Missing required fields' });
      }
      const result = await recoverLabel({ storage, dhlClient, credentials: getCredentials() },
        { shopOrderId: String(shopOrderId), productCode, productName, priceInCents: req.body.priceInCents, recipientAddress });
      if (!result.success) {
        const { status, ...body } = result;
        return res.status(status).json({ ...body, status });
      }
      res.json(await linkBought(result, await orderLink(req.body, { paid: true })));
    } catch (err) {
      logger.error('[Labels] Recover error:', err);
      res.status(500).json({ error: err.message || 'Failed to retrieve label' });
    }
  });

  return router;
}
