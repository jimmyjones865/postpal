import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { sendToCups } from '../lib/cups-printer.js';

test('print server that never answers → failure, not a hang', async () => {
  const sockets = [];
  const server = net.createServer(s => sockets.push(s)).listen(0);
  await new Promise(r => server.once('listening', r));
  try {
    const r = await sendToCups(Buffer.from('x'), `http://127.0.0.1:${server.address().port}`, 'p', { timeoutMs: 50 });
    assert.equal(r.success, false);
    assert.match(r.error, /did not answer/);
  } finally {
    sockets.forEach(s => s.destroy());
    server.close();
  }
});
