import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notify } from '../lib/discord.js';

test('notify posts without pings, never throws', async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push([url, JSON.parse(init.body)]); return new Response('gone', { status: 404 }); };
  process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/1/tok?thread_id=9';
  try {
    await notify('x');
    assert.deepEqual(calls, [[process.env.DISCORD_WEBHOOK_URL, { content: 'x', allowed_mentions: { parse: [] } }]]);
    globalThis.fetch = async () => { throw new Error('offline'); };
    await notify('x');
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.DISCORD_WEBHOOK_URL;
  }
});
