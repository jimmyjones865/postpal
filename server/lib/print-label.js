import { logger } from './logger.js';
import { cropPdfWithPaddingAndDimensions, rotatePdf } from './pdf-cropper.js';
import { sendToCups } from './cups-printer.js';

// DHL Paket (MOPS) labels need more room than letters at the same settings; added in printed orientation
const PAKET_EXTRA_MM = { top: 2, bottom: 3 };

/** Stored label cropped to the settings' margins, not rotated → PDF buffer. */
export async function croppedPdf(storage, settings, label) {
  const p = settings.get().printerConfig;
  return (await cropPdfWithPaddingAndDimensions(await storage.getLabelPdf(label), p.cropMarginTop, p.cropMarginRight, p.cropMarginBottom, p.cropMarginLeft)).buffer;
}

/**
 * Crops, rotates and sends a stored label to CUPS with the settings' printer; paper length = content (endless roll).
 * → { success, jobId } | { skipped } (no printer set) | { success: false, status, error }.
 */
export async function printWithSettings(storage, settings, labelId) {
  const p = settings.get().printerConfig;
  if (!p.cupsUrl || !p.printerName) return { skipped: true };
  const label = await storage.getLabel(labelId);
  if (!label) return { success: false, status: 404, error: 'Label not found' };

  const isPaket = label.provider === 'dhl-paket';
  // Orientation is a letter setting: Paket labels (~72x150 mm) only fit the roll portrait
  const isLandscape = p.orientation === 'landscape' && !isPaket;
  const top = p.cropMarginTop + (isPaket ? PAKET_EXTRA_MM.top : 0);
  const bottom = p.cropMarginBottom + (isPaket ? PAKET_EXTRA_MM.bottom : 0);
  const { cropMarginRight: right, cropMarginLeft: left } = p;
  // Margins are meant as printed. Landscape is rotated 90° CW after cropping: portrait left → top, top → right, right → bottom, bottom → left
  const margins = isLandscape ? [right, bottom, left, top] : [top, right, bottom, left];

  let pdf, size;
  try {
    const crop = await cropPdfWithPaddingAndDimensions(await storage.getLabelPdf(label), ...margins);
    // Nothing detected: whole page
    size = crop.dimensions.cropped ?? crop.dimensions.original;
    pdf = isLandscape ? await rotatePdf(crop.buffer, 90) : crop.buffer;
  } catch (err) {
    logger.error('[Print] Crop failed:', err.message);
    return { success: false, status: 500, error: `PDF cropping failed: ${err.message}` };
  }

  const mediaHeightMm = isLandscape ? size.widthMm : size.heightMm;
  logger.info(`[Print] ${isLandscape ? 'landscape' : 'portrait'} ${p.paperWidthMm}x${mediaHeightMm}mm`);
  const result = await sendToCups(pdf, p.cupsUrl, p.printerName, { jobName: `Label ${label.id}`, mediaWidthMm: p.paperWidthMm, mediaHeightMm });
  if (!result.success) return { success: false, status: 500, error: result.error || 'Failed to send print job' };
  logger.info(`[Print] Job sent to ${p.printerName}, job ID: ${result.jobId}`);
  return { success: true, jobId: result.jobId };
}
