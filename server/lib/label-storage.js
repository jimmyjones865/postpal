// Label PDFs in the storage dir, their data in table `labels` (db.js).
import fs from 'node:fs/promises';
import path from 'node:path';
import { openDb } from './db.js';
import { logger } from './logger.js';

const DAY_MS = 86_400_000;

/** YYYYMMDD_hhmmss, local time */
const stamp = d => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '_');

/** First two words of the address, for the filename. */
const namePart = address => (address || '').split('\n')[0].trim().split(/\s+/).slice(0, 2)
  .map(w => w.toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean).join('-') || 'unknown';

export function createLabelStorage(storagePath) {
  const db = openDb(storagePath);
  const rows = sql => db.prepare(sql);
  const read = row => row ? JSON.parse(row.data) : null;
  const fileOf = name => path.join(storagePath, name);

  const getLabel = async id => read(rows('SELECT data FROM labels WHERE id = ?').get(id));
  /** Newest first. */
  const getAllLabels = async () => rows('SELECT data FROM labels ORDER BY created_at DESC, rowid DESC').all().map(read);
  const countLabels = () => rows('SELECT count(*) AS n FROM labels').get().n;
  const getLabelPdf = label => fs.readFile(fileOf(label.filename));

  /** PDF first: it can fail without leaving a label that has none. → the stored label */
  async function saveLabel(pdfBuffer, info) {
    const now = new Date();
    const id = `label_${now.getTime()}_${Math.random().toString(36).slice(2, 11)}`;
    const filename = `${stamp(now)}_${namePart(info.recipientAddress)}_${info.trackId || info.voucherId || 'noid'}.pdf`;
    await fs.writeFile(fileOf(filename), pdfBuffer);
    const label = { id, filename, ...info, createdAt: now.toISOString() };
    rows('INSERT INTO labels (id, created_at, data) VALUES (?, ?, ?)').run(id, label.createdAt, JSON.stringify(label));
    logger.info(`[Storage] Saved label: ${filename}`);
    return label;
  }

  /** Merges fields into a label. → the label, null if unknown */
  async function updateLabel(id, fields) {
    const label = read(rows('SELECT data FROM labels WHERE id = ?').get(id));
    if (!label) return null;
    Object.assign(label, fields);
    rows('UPDATE labels SET created_at = ?, data = ? WHERE id = ?').run(label.createdAt, JSON.stringify(label), id);
    return label;
  }

  const unlink = name => fs.unlink(fileOf(name)).then(
    () => logger.info(`[Storage] Deleted: ${name}`),
    err => logger.warn(`[Storage] Could not delete ${name}:`, err.message));

  /** → false if unknown */
  async function deleteLabel(id) {
    const label = read(rows('DELETE FROM labels WHERE id = ? RETURNING data').get(id));
    if (label) await unlink(label.filename);
    return Boolean(label);
  }

  /** Labels past the retention, and label files without a label (its save failed) by file age. */
  async function cleanupOldLabels(retentionDays) {
    const cutoff = Date.now() - retentionDays * DAY_MS;
    const old = rows('DELETE FROM labels WHERE created_at < ? RETURNING data').all(new Date(cutoff).toISOString()).map(r => read(r).filename);
    const known = new Set((await getAllLabels()).map(l => l.filename));
    const orphans = [];
    for (const name of await fs.readdir(storagePath)) {
      if (!/\.(pdf|png)$/.test(name) || known.has(name) || old.includes(name)) continue;
      if ((await fs.stat(fileOf(name))).mtimeMs < cutoff) orphans.push(name);
    }
    for (const name of [...old, ...orphans]) await unlink(name);
    logger.info(`[Storage] Cleanup: ${old.length} labels + ${orphans.length} files without one older than ${retentionDays} days, kept ${known.size}`);
    return { deleted: old.length + orphans.length, kept: known.size };
  }

  return { saveLabel, updateLabel, deleteLabel, getLabel, getAllLabels, countLabels, getLabelPdf, cleanupOldLabels };
}
