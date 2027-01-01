// postpal.db in the storage dir: labels, DHL tracking, done marks, outbox. Order and money state (cm-orders,
// paket-orders, topups) stays in its own JSON files.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const open = new Map();

/** The storage dir's one connection. */
export function openDb(dir) {
  if (open.has(dir)) return open.get(dir);
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'postpal.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS labels (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, data TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS labels_created ON labels (created_at);
    CREATE TABLE IF NOT EXISTS tracking (id TEXT PRIMARY KEY, status_code TEXT, status TEXT, status_at TEXT, checked_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS tracking_calls (day TEXT PRIMARY KEY, calls INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS done (key TEXT PRIMARY KEY, at TEXT NOT NULL);
    -- A letter linked to another order after its delivery: delivered again for whoever asks since when (deliveredSince)
    CREATE TRIGGER IF NOT EXISTS labels_linked AFTER UPDATE OF data ON labels
      WHEN json_extract(NEW.data, '$.linkedAt') IS NOT json_extract(OLD.data, '$.linkedAt') BEGIN
      UPDATE tracking SET checked_at = json_extract(NEW.data, '$.linkedAt')
        WHERE status_code = 'delivered' AND id IN (json_extract(NEW.data, '$.trackId'), json_extract(NEW.data, '$.voucherId'));
    END;
    CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL, body TEXT NOT NULL);
  `);
  open.set(dir, db);
  return db;
}
