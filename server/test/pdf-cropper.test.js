import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

// canvas has no build for the Alpine host: these run in the image only
const crop = await import('../lib/pdf-cropper.js').then((m) => m.cropPdfWithPaddingAndDimensions, () => null);
const skip = !crop && 'no canvas here';

const mm = (v) => (v / 25.4) * 72;
const near = (a, b) => assert.ok(Math.abs(a - b) <= 0.4, `${a} ≈ ${b}`);

test('crop: page cut to its ink plus padding, text and boxes both count', { skip }, async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([mm(100), mm(150)]);
  page.drawRectangle({ x: mm(20), y: mm(30), width: mm(50), height: mm(60), color: rgb(0, 0, 0) });
  page.drawText('EINSCHREIBEN', { x: mm(20), y: mm(100), size: 20, font: await doc.embedFont(StandardFonts.Helvetica) });
  const { buffer, dimensions, fallback } = await crop(Buffer.from(await doc.save()), 1, 2, 3, 4);
  assert.equal(fallback, false);
  assert.deepEqual(dimensions.original, { widthMm: 100, heightMm: 150 });
  assert.ok(dimensions.cropped.heightMm > 60 + 10 + 4, 'text above the box is inside');
  const box = (await PDFDocument.load(buffer)).getPage(0).getMediaBox();
  near(box.x / mm(1), 20 - 4);
  near(box.y / mm(1), 30 - 3);
});

test('crop: empty page keeps its size', { skip }, async () => {
  const doc = await PDFDocument.create();
  doc.addPage([mm(70), mm(100)]);
  const r = await crop(Buffer.from(await doc.save()));
  assert.equal(r.fallback, true);
  assert.equal(r.dimensions.cropped, null);
});
