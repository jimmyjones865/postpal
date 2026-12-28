// What follows a stored label, whichever API sold it: turbosales told, printed, one outcome note.
import { pushEvents } from './events.js';
import { pushPostage } from './sales.js';

/** CM order shipped: event (detail = tracking number, if any) + postage (null = unknown, not sent) → turbosales. */
export function reportShipped(cmOrderId, { label, trackId, postageEur, productName }) {
  if (postageEur != null) pushPostage(cmOrderId, postageEur, productName);
  pushEvents([{ orderKey: `cm:${cmOrderId}`, kind: 'shipped', at: label.createdAt, ...(trackId && { detail: trackId }) }]);
}

/** Prints the label → { text: the ✅ note, printFailed }. print(labelId) as in print-label.js. */
export async function printAndDescribe(print, { label, head, trackId, trackUrl, recipientAddress }) {
  const p = await print(label.id).catch(err => ({ success: false, error: err.message }));
  const printed = p.skipped ? 'not printed (no printer set)' : p.success ? 'printed' : `print failed (${p.error}) — reprint from history`;
  const tracking = trackId ? `\n📦 **${trackId}** [Tracking](<${trackUrl}${encodeURIComponent(trackId)}>)` : '';
  const address = recipientAddress ? `\n\`\`\`\n${recipientAddress}\n\`\`\`` : '';
  return { text: `✅ ${head}, ${printed}${tracking}${address}`, printFailed: !p.success && !p.skipped };
}
