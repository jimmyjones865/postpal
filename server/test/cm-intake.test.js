import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

// cm-intake → print-label → pdfjs needs canvas, which doesn't build on the Alpine host
const canvas = await import('canvas').then(() => true, () => false);
const NO_CANVAS = !canvas && 'needs canvas: docker build -t postpal-test . && docker run --rm postpal-test npm test';
const publicDir = ['../../public', '../public'].map(p => new URL(p, import.meta.url).pathname).find(p => fs.existsSync(path.join(p, 'products.json')));

// What intake sends: its parse of the mail
const parsedMail = name => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const ADDRESS = ['Łukasz Wiśniński', 'Długa 7B', '42-300 Myszków', 'Polen'];

test('ship: manual checked first, received → processed, duplicates; print window queues; no sale sent', { skip: NO_CANVAS }, async () => {
  const { startCmIntake, stopCmIntake } = await import('../lib/cm-intake.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-intake-'));
  for (const k of ['MAIL_SERVER', 'MAIL_USERNAME', 'MAIL_PASSWORD', 'DISCORD_WEBHOOK_URL']) delete process.env[k];
  process.env.STATIC_PATH = publicDir;
  const posted = [];
  const sales = http.createServer((req, res) => {
    posted.push(req.url);
    req.resume().on('end', () => res.end('{}'));
  }).listen(0);
  await new Promise(r => sales.once('listening', r));
  process.env.SALES_URL = `http://127.0.0.1:${sales.address().port}`;
  // Berlin 00:00-00:01 = closed now (unless the test runs at midnight)
  const closed = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }).format(new Date()) === '00:00' ? '00:02-00:03' : '00:00-00:01';
  const intakeSettings = { dryRun: true, maxLabelsPerDay: 30, autoTopupEur: 0, autoTopupDailyMaxEur: 0, printWindowWeekday: '', printWindowWeekend: '' };
  const settings = { get: () => ({ intake: intakeSettings, senderAddress: {}, printerConfig: {} }) };
  const intake = startCmIntake({ settings, storagePath: dir, getCredentials: () => ({}) });
  const state = () => JSON.parse(fs.readFileSync(path.join(dir, 'cm-orders.json'), 'utf8'));
  const sold = parsedMail('cm-sold-en');
  try {
    assert.equal((await intake.ship({ orderId: 'x', parsed: sold })).code, 400);
    assert.equal((await intake.ship({ orderId: '1300000002' })).code, 400);
    const bad = await intake.ship({ orderId: '1300000002', buyer: 'b', parsed: { ...sold, addressLines: ['just one line'] }, manual: true });
    assert.equal(bad.code, 400);
    assert.equal(state().orders['1300000002'], undefined, 'rejected address records nothing');

    assert.deepEqual(await intake.ship({ orderId: '1300000002', buyer: 'b', parsed: { ...sold, addressLines: ADDRESS }, soldPosted: true, manual: true }), { code: 202, status: 'received' });
    await intake.pollNow();
    const first = state().orders['1300000002'];
    assert.equal(first.status, 'dry-run');
    assert.equal(first.recipientAddress, ADDRESS.join('\n'));
    assert.equal(first.soldPosted, true);
    assert.equal((await intake.ship({ orderId: '1300000002', parsed: sold, manual: true })).code, 409);
    assert.deepEqual(await intake.ship({ orderId: '1300000002', buyer: 'b', parsed: parsedMail('cm-de') }), { code: 200, status: 'dry-run' }, 'late ship mail = duplicate');
    assert.deepEqual(state().orders['1300000002'], first);

    intakeSettings.printWindowWeekday = intakeSettings.printWindowWeekend = closed;
    assert.equal((await intake.ship({ orderId: '1300000001', buyer: 'c', parsed: parsedMail('cm-en') })).code, 202);
    await intake.pollNow();
    assert.equal(state().orders['1300000001'].status, 'queued');
    assert.equal(state().orders['1300000001'].mail.orderId, '1300000001', 'mail data kept while queued');
    assert.deepEqual(await intake.ship({ orderId: '1300000001', parsed: parsedMail('cm-en') }), { code: 202, status: 'queued' });

    intakeSettings.printWindowWeekday = intakeSettings.printWindowWeekend = '';
    await intake.pollNow();
    assert.equal(state().orders['1300000001'].status, 'dry-run', 'processed once the window opens');
    assert.deepEqual(posted, [], 'no sale, no postage in dry run');
  } finally {
    sales.close();
    delete process.env.SALES_URL;
    await stopCmIntake();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fixAddress: skipped order → edited address checked, then processed with its CM id', { skip: NO_CANVAS }, async () => {
  const { startCmIntake, stopCmIntake } = await import('../lib/cm-intake.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-intake-'));
  for (const k of ['MAIL_SERVER', 'MAIL_USERNAME', 'MAIL_PASSWORD', 'DISCORD_WEBHOOK_URL', 'SALES_URL']) delete process.env[k];
  process.env.STATIC_PATH = publicDir;
  const intakeSettings = { dryRun: true, maxLabelsPerDay: 30, autoTopupEur: 0, autoTopupDailyMaxEur: 0, printWindowWeekday: '', printWindowWeekend: '' };
  const settings = { get: () => ({ intake: intakeSettings, senderAddress: {}, printerConfig: {} }) };
  const intake = startCmIntake({ settings, storagePath: dir, getCredentials: () => ({}) });
  const state = () => JSON.parse(fs.readFileSync(path.join(dir, 'cm-orders.json'), 'utf8'));
  const mail = parsedMail('cm-en');
  const id = mail.orderId;
  try {
    assert.equal((await intake.ship({ orderId: id, buyer: 'b', parsed: { ...mail, addressLines: ['Renée Strauß', 'Brühlstraße', '67069 Ludwigshafen', 'Germany'] } })).code, 202);
    await intake.pollNow();
    const skipped = state().orders[id];
    assert.equal(skipped.status, 'skipped');

    assert.equal((await intake.fixAddress({ orderId: '999', addressLines: mail.addressLines })).code, 404);
    assert.equal((await intake.fixAddress({ orderId: id, addressLines: 'x' })).code, 400);
    const bad = await intake.fixAddress({ orderId: id, addressLines: ['Renée Strauß', 'Brühlstraße', '67069 Ludwigshafen', 'Germany'] });
    assert.equal(bad.code, 400);
    assert.match(bad.error, /house number/);
    assert.deepEqual(state().orders[id], skipped, 'rejected fix changes nothing');

    assert.deepEqual(await intake.fixAddress({ orderId: id, addressLines: [...mail.addressLines, ' '] }), { code: 202, status: 'received' });
    await intake.pollNow();
    const fixed = state().orders[id];
    assert.equal(fixed.status, 'dry-run');
    assert.equal(fixed.recipientAddress, mail.addressLines.join('\n'));
    assert.deepEqual(fixed.mail.addressLines, mail.addressLines);
    assert.equal(fixed.mail.orderId, id);
    assert.equal((await intake.fixAddress({ orderId: id, addressLines: mail.addressLines })).code, 409);
  } finally {
    await stopCmIntake();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
