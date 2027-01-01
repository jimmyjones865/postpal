// DHL's "cart paid" confirmation mails, the only mail postpal reads: DHL offers no other signal that a Paket cart was paid.
// Cardmarket mails: intake.
import { ImapFlow } from 'imapflow';
import { logger } from './logger.js';
import { envNum } from './config.js';
import { notify } from './discord.js';

/** First (= added by the receiving server) instance of a header from a raw header block, unfolded. */
export function topHeader(raw, name) {
  const text = (raw?.toString() || '').replace(/\r?\n[ \t]+/g, ' ');
  return text.match(new RegExp(`^${name}:[ \\t]*(.*)$`, 'im'))?.[1] ?? null;
}

/** Authentication-Results shows DKIM pass for domainRe (a regex source) or a subdomain of it. */
export function dkimPasses(authResults, domainRe) {
  return new RegExp(`\\bdkim=pass\\b[^;]*\\bheader\\.d=(?:[\\w-]+\\.)*${domainRe}(?=[\\s;]|$)`, 'i').test(authResults);
}

/** Marks handled mails \Seen and moves them to the archive folder. Needs a writable lock on `folder`. Never throws. → false = failed */
export async function archiveMails(client, folder, uids, archiveFolder) {
  if (!archiveFolder || folder === archiveFolder || !uids.length) return true;
  try {
    await client.messageFlagsAdd(uids, ['\\Seen'], { uid: true });
    // refused = false, nothing thrown
    if (await client.messageMove(uids, archiveFolder, { uid: true }) === false) throw new Error('move refused');
    logger.info(`[Mail] Archived ${uids.length} mail(s) from ${folder}`);
    return true;
  } catch (err) {
    logger.warn(`[Mail] Archiving ${uids.length} mail(s) from ${folder} failed:`, err.message);
    return false;
  }
}

/** → poll() for the paid-cart mails, null without MAIL_*. The mailbox is opened only while one can come (paket.mailExpected). */
export function createDhlMailPoll(paket, createImap = opts => new ImapFlow(opts)) {
  const { MAIL_SERVER: host, MAIL_USERNAME: user, MAIL_PASSWORD: pass } = process.env;
  if (!host || !user || !pass) return null;
  const port = envNum('MAIL_PORT', 993);
  // Mail is moved to Archive quickly, so both are watched by default
  const folders = (process.env.MAIL_FOLDER || 'INBOX,Archive').split(',').map(f => f.trim()).filter(Boolean);
  const archiveFolder = (process.env.MAIL_ARCHIVE_FOLDER ?? 'Archive').trim();
  let failing = false;

  return async function poll() {
    if (!await paket.mailExpected()) return paket.remindUnpaid();
    const client = createImap({
      host,
      port,
      secure: port === 993,
      auth: { user, pass },
      logger: false
    });
    client.on('error', err => logger.warn('[Paket] IMAP error:', err.message));
    try {
      await client.connect();
      await paket.pollMails(client, folders, archiveFolder);
      await client.logout();
      await paket.remindUnpaid();
      if (failing) await notify('✅ DHL mail polling recovered.');
      failing = false;
    } catch (err) {
      logger.error('[Paket] Mail poll failed:', err.message);
      if (!failing) await notify(`⚠️ DHL mail polling failing: ${err.message}`);
      failing = true;
      client.close();
    }
  };
}
