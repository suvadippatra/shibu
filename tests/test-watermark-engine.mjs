import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createWatermarkEngine, parseOps, mergeSpans, rebuildStream } from '../pdf/watermark-engine.js';

const require = createRequire(import.meta.url);
const L = require('../libs/pdf-lib.min.js');
const engine = createWatermarkEngine(L);

// 1x1 transparent-ish PNG
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

async function buildSamplePdf() {
  const doc = await L.PDFDocument.create();
  const font = await doc.embedFont(L.StandardFonts.Helvetica);
  const png = await doc.embedPng(Buffer.from(PNG_B64, 'base64'));

  const ocg = doc.context.register(doc.context.obj({ Type: 'OCG', Name: 'Draft Layer' }));
  doc.catalog.set(L.PDFName.of('OCProperties'), doc.context.obj({ OCGs: [ocg], D: { ON: [ocg] } }));

  const stamp = doc.context.register(
    doc.context.obj({
      Type: 'Annot',
      Subtype: 'Stamp',
      Rect: [300, 300, 500, 360],
      Contents: L.PDFString.of('DRAFT COPY'),
      F: 4,
    })
  );

  for (let i = 0; i < 5; i++) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Unique body paragraph for page ${i + 1}`, { x: 50, y: 700, size: 12, font });
    page.drawText('Page footer text', { x: 50, y: 20, size: 8, font });
    page.drawText('CONFIDENTIAL', {
      x: 120,
      y: 380,
      size: 72,
      font,
      rotate: L.degrees(45),
      color: L.rgb(0.8, 0.8, 0.8),
      opacity: 0.3,
    });
    page.drawImage(png, { x: 200, y: 200, width: 200, height: 200, rotate: L.degrees(30), opacity: 0.2 });

    if (i < 4) {
      // Optional-content layer present on the first four pages only
      const res = page.node.Resources();
      res.set(L.PDFName.of('Properties'), doc.context.obj({ oc1: ocg }));
      page.pushOperators(L.PDFOperator.of('BDC', [L.PDFName.of('OC'), L.PDFName.of('oc1')]));
      page.drawRectangle({ x: 60, y: 120, width: 120, height: 30, color: L.rgb(0.9, 0.9, 0.9) });
      page.pushOperators(L.PDFOperator.of('EMC', []));
    }

    page.node.set(L.PDFName.of('Annots'), doc.context.obj([stamp]));
  }
  return doc;
}

test('parseOps tokenizes strings, arrays, dicts, inline images and nesting', () => {
  const s = 'q 1 0 0 1 10 20 cm BT /F1 12 Tf (a\\)b\\101) Tj [(He) -20 <6c6f>] TJ ET Q\nBI /W 1 /H 1 ID \x00\x01 EI\n0 g';
  const ops = parseOps(s);
  const names = ops.map((o) => o.op);
  assert.deepEqual(names, ['q', 'cm', 'BT', 'Tf', 'Tj', 'TJ', 'ET', 'Q', 'INLINE_IMAGE', 'g']);
  const tj = ops[4];
  assert.equal(tj.operands[0].value, 'a)bA', 'escapes decoded');
  const tjArr = ops[5];
  assert.equal(tjArr.operands[0].items.filter((t) => t.type === 'str').map((t) => t.value).join(''), 'Helo');
  assert.ok(s.slice(ops[0].start, ops[0].end).startsWith('q'), 'span starts at first token');
  assert.ok(s.slice(ops[7].start, ops[7].end).endsWith('Q'));
});

test('mergeSpans and rebuildStream remove exact byte ranges', () => {
  const merged = mergeSpans([[5, 10], [0, 3], [8, 12]]);
  assert.deepEqual(merged, [[0, 3], [5, 12]]);
  assert.equal(rebuildStream('abcdefghijklmno', merged), 'demno');
});

test('detects repeated text watermark, image, layer and annotation; keeps body and footer', async () => {
  const doc = await buildSamplePdf();
  const a = engine.analyzeDocument(doc);
  assert.equal(a.N, 5);

  const find = (pred) => a.clusters.find(pred);
  const wm = find((c) => c.kind === 'text' && c.sample === 'CONFIDENTIAL');
  assert.ok(wm, 'watermark text cluster found');
  assert.equal(wm.pageCount, 5);
  assert.equal(wm.category, 'watermark');
  assert.equal(wm.preselect, true);
  assert.ok(wm.angle > 30 && wm.angle < 60, 'rotated ~45°');

  const footer = find((c) => c.kind === 'text' && c.sample === 'Page footer text');
  assert.ok(footer, 'footer cluster found');
  assert.equal(footer.category, 'header-footer');
  assert.equal(footer.preselect, false);

  const img = find((c) => c.kind === 'image');
  assert.ok(img, 'image watermark cluster found');
  assert.equal(img.category, 'watermark');

  const annot = find((c) => c.kind === 'annot' && c.sample === 'DRAFT COPY');
  assert.ok(annot, 'stamp annotation cluster found');
  assert.equal(annot.pageCount, 5);

  const body = a.clusters.filter((c) => c.kind === 'text' && c.sample.startsWith('Unique body'));
  assert.equal(body.length, 0, 'unique body text is not reported as repeated');

  const layer = a.layers.find((l) => l.name === 'Draft Layer');
  assert.ok(layer, 'layer found');
  assert.equal(layer.pageCount, 4);
  assert.equal(layer.hidden, false);
  assert.equal(layer.preselect, true);
});

test('removal deletes watermark content, annotation and layer; re-analysis confirms', async () => {
  const doc = await buildSamplePdf();
  const a = engine.analyzeDocument(doc);
  const ids = [];
  for (const c of a.clusters) if (c.preselect) ids.push(...c.items);
  for (const l of a.layers) if (l.preselect) ids.push(...l.items);
  const layerRefs = a.layers.filter((l) => l.preselect).map((l) => l.ocgRef);

  const report = engine.applyRemoval(doc, a, { itemIds: ids, layerRefs });
  assert.ok(report.pagesChanged >= 5, 'content rewritten on every page');
  assert.equal(report.annotsRemoved, 5, 'stamp removed from each page');
  assert.equal(report.layersHidden, 1, 'layer hidden');

  const bytes = await doc.save();
  const out = await L.PDFDocument.load(bytes);
  const b = engine.analyzeDocument(out);

  // Check remaining text by decoded show-operator samples (pdf-lib writes hex strings)
  const shown = b.perPage.flatMap((p) => p.items.filter((i) => i.kind === 'text').map((i) => i.sample));
  assert.ok(!shown.includes('CONFIDENTIAL'), 'watermark text gone');
  assert.ok(shown.includes('Page footer text'), 'footer text kept');
  assert.ok(shown.includes('Unique body paragraph for page 3'), 'body text kept');
  assert.equal(b.perPage.reduce((n, p) => n + p.items.filter((i) => i.kind === 'image').length, 0), 0, 'image watermark drawing removed');

  assert.equal(b.clusters.filter((c) => c.category === 'watermark').length, 0, 'no watermark clusters left');
  assert.ok(b.clusters.find((c) => c.sample === 'Page footer text'), 'footer still reported as header-footer');
  assert.equal(b.perPage.reduce((n, p) => n + p.annots.length, 0), 0, 'annotations removed');
  assert.ok(!b.layers.some((l) => l.preselect), 'no active watermark layer');
});

test('hide-only layer removal marks layer as hidden and not preselected on re-analysis', async () => {
  const doc = await buildSamplePdf();
  const a = engine.analyzeDocument(doc);
  const layer = a.layers.find((l) => l.name === 'Draft Layer');
  assert.ok(layer && layer.preselect);

  const report = engine.applyRemoval(doc, a, { itemIds: [], layerRefs: [layer.ocgRef] });
  assert.equal(report.layersHidden, 1);

  const bytes = await doc.save();
  const out = await L.PDFDocument.load(bytes);
  const b = engine.analyzeDocument(out);
  const after = b.layers.find((l) => l.name === 'Draft Layer');
  assert.ok(after, 'layer entry still present when content was kept');
  assert.equal(after.hidden, true, 'layer detected as /OFF');
  assert.equal(after.category, 'hidden-layer');
  assert.equal(after.preselect, false, 'hidden layer is no longer flagged as active watermark');
});

test('resolves indirect ExtGState /ca opacity references without throwing', async () => {
  const doc = await L.PDFDocument.create();
  const font = await doc.embedFont(L.StandardFonts.Helvetica);
  const alphaRef = doc.context.register(doc.context.obj(0.25));
  const gsRef = doc.context.register(doc.context.obj({ Type: 'ExtGState', ca: alphaRef }));

  for (let i = 0; i < 2; i++) {
    const page = doc.addPage([595, 842]);
    page.drawText('INDIRECT ALPHA', { x: 200, y: 400, size: 36, font, rotate: L.degrees(45) });
    const res = page.node.Resources();
    res.set(L.PDFName.of('ExtGState'), doc.context.obj({ GS1: gsRef }));
    const gsStream = doc.context.register(doc.context.flateStream('/GS1 gs\n'));
    const existing = page.node.get(L.PDFName.of('Contents'));
    const existingArr = doc.context.lookup(existing);
    const parts = existingArr instanceof L.PDFArray ? existingArr.asArray() : [existing];
    page.node.set(L.PDFName.of('Contents'), doc.context.obj([gsStream, ...parts]));
  }

  const saved = await doc.save();
  const loaded = await L.PDFDocument.load(saved);
  const a = engine.analyzeDocument(loaded);
  const wm = a.clusters.find((c) => c.kind === 'text' && c.sample === 'INDIRECT ALPHA');
  assert.ok(wm, 'text cluster detected');
  assert.equal(wm.alpha, 0.25, 'indirect /ca opacity resolved');
});

test('single-page PDF produces zero repeated candidates', async () => {
  const doc = await L.PDFDocument.create();
  const font = await doc.embedFont(L.StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText('Only one page', { x: 100, y: 400, size: 24, font });

  const a = engine.analyzeDocument(doc);
  assert.equal(a.N, 1);
  assert.equal(a.clusters.length, 0);
  assert.equal(a.layers.length, 0);
});

test('attaches read-only bounds and quads on text, image, path and annotation items', async () => {
  const doc = await buildSamplePdf();
  const a = engine.analyzeDocument(doc);
  const p0 = a.perPage[0];
  const wmText = p0.items.find((it) => it.kind === 'text' && it.sample === 'CONFIDENTIAL');
  const wmImg = p0.items.find((it) => it.kind === 'image');
  const rectPath = p0.items.find((it) => it.kind === 'path');
  const annot = p0.annots[0];

  assert.ok(wmText && wmText.bounds && wmText.quad?.length === 4, 'text has bounds and quad');
  assert.ok(wmImg && wmImg.bounds && wmImg.quad?.length === 4, 'image has bounds and quad');
  assert.ok(rectPath && rectPath.bounds?.length === 4, 'path has bounds');
  assert.deepEqual(annot.bounds, [300, 300, 500, 360], 'annotation preserves exact Rect bounds');
});

test('buildIsolatedPagePdf isolates text watermark, annotation, and hidden /OFF layer without mutating source', async () => {
  const doc = await buildSamplePdf();
  const initAnalysis = engine.analyzeDocument(doc);
  const draftLayer = initAnalysis.layers.find((l) => l.name === 'Draft Layer');
  // Hide the layer before saving so we verify preview forces it ON in the clone
  engine.hideLayers(doc, [draftLayer.ocgRef]);
  const sourceBytes = await doc.save();

  const reloaded = await L.PDFDocument.load(sourceBytes);
  const a = engine.analyzeDocument(reloaded);
  const wm = a.clusters.find((c) => c.kind === 'text' && c.sample === 'CONFIDENTIAL');
  const p0WmIds = a.perPage[0].items.filter((it) => wm.items.includes(it.id)).map((it) => it.id);

  // Isolate rotated text watermark on page 0
  const isoText = await engine.buildIsolatedPagePdf(sourceBytes, { pageIndex: 0, itemIds: p0WmIds });
  assert.equal(isoText.hasVisibleInk, true);
  assert.equal(isoText.keptCount, 1);
  const isoDoc = await L.PDFDocument.load(isoText.bytes);
  assert.equal(isoDoc.getPages().length, 1, 'isolated PDF is a single page');
  const isoA = engine.analyzeDocument(isoDoc);
  const shown = isoA.perPage[0].items.filter((i) => i.kind === 'text').map((i) => i.sample);
  assert.deepEqual(shown, ['CONFIDENTIAL'], 'only watermark text remains');
  assert.equal(isoA.perPage[0].items.filter((i) => i.kind === 'image').length, 0, 'images stripped');
  assert.equal(isoA.perPage[0].annots.length, 0, 'annotations stripped');

  // Isolate annotation stamp on page 0
  const annot = a.clusters.find((c) => c.kind === 'annot' && c.sample === 'DRAFT COPY');
  const p0AnnotIds = a.perPage[0].annots.filter((an) => annot.items.includes(an.id)).map((an) => an.id);
  const isoAnnot = await engine.buildIsolatedPagePdf(sourceBytes, { pageIndex: 0, itemIds: p0AnnotIds });
  const isoAnnotDoc = await L.PDFDocument.load(isoAnnot.bytes);
  const isoAnnotA = engine.analyzeDocument(isoAnnotDoc);
  assert.equal(isoAnnotA.perPage[0].items.filter((i) => i.kind === 'text').length, 0, 'text stripped');
  assert.equal(isoAnnotA.perPage[0].annots.length, 1, 'stamp annotation kept');

  // Isolate hidden /OFF layer -> temporarily turned ON in clone
  const hiddenLayer = a.layers.find((l) => l.name === 'Draft Layer');
  assert.equal(hiddenLayer.hidden, true);
  const isoLayer = await engine.buildIsolatedPagePdf(sourceBytes, { pageIndex: 0, layerOcgRef: hiddenLayer.ocgRef });
  assert.equal(isoLayer.hasVisibleInk, true);
  const isoLayerDoc = await L.PDFDocument.load(isoLayer.bytes);
  const isoLayerA = engine.analyzeDocument(isoLayerDoc);
  assert.equal(isoLayerA.perPage[0].items.filter((i) => i.kind === 'text').length, 0, 'non-layer text stripped');
  assert.equal(isoLayerA.offRefs.has(hiddenLayer.ocgRef), false, 'layer temporarily un-hidden in preview clone');

  // Original sourceBytes untouched
  const verifySrc = await L.PDFDocument.load(sourceBytes);
  const verifyA = engine.analyzeDocument(verifySrc);
  assert.equal(verifyA.N, 5, 'original PDF still has 5 pages');
  assert.equal(verifyA.offRefs.has(hiddenLayer.ocgRef), true, 'original layer remains hidden');
});

test('buildIsolatedPagePdf reports hasVisibleInk false for invisible Tr 3 text', async () => {
  const doc = await L.PDFDocument.create();
  const font = await doc.embedFont(L.StandardFonts.Helvetica);
  for (let i = 0; i < 2; i++) {
    const page = doc.addPage([595, 842]);
    page.drawText('OCR HIDDEN', { x: 100, y: 500, size: 12, font });
    const trStream = doc.context.register(doc.context.flateStream('3 Tr\n'));
    const existing = page.node.get(L.PDFName.of('Contents'));
    const existingArr = doc.context.lookup(existing);
    const parts = existingArr instanceof L.PDFArray ? existingArr.asArray() : [existing];
    page.node.set(L.PDFName.of('Contents'), doc.context.obj([trStream, ...parts]));
  }
  const bytes = await doc.save();
  const a = engine.analyzeDocument(await L.PDFDocument.load(bytes));
  const ocrItem = a.perPage[0].items.find((it) => it.kind === 'text' && it.sample === 'OCR HIDDEN');
  assert.ok(ocrItem && ocrItem.invisible === true);
  const iso = await engine.buildIsolatedPagePdf(bytes, { pageIndex: 0, itemIds: [ocrItem.id] });
  assert.equal(iso.hasVisibleInk, false, 'invisible OCR item flagged as no visible ink');
});
