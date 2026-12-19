import { $, initTheme, toast, safeDownload, esc } from '../shared/js/dom.js';
import { createWatermarkEngine } from './watermark-engine.js';
import { createWatermarkPreviewer } from './watermark-preview.js';

initTheme({ storageKey: 'qpm-theme' });

const PDFLib = window.PDFLib;
const engine = PDFLib ? createWatermarkEngine(PDFLib) : null;
const previewer = engine ? createWatermarkPreviewer(engine) : null;

const DESKTOP_MQ = window.matchMedia('(min-width: 901px)');

const state = {
  file: null,
  sourceBytes: null, // immutable copy of uploaded PDF bytes for non-mutating previews
  doc: null,
  analysis: null,
  clusterOn: new Map(), // cluster key -> boolean
  layerOn: new Map(), // ocg ref -> boolean
  outUrl: null,
  activePreview: null, // { kind: 'cluster'|'layer', id, pagePos, mode: 'page'|'isolated' }
  previewSeq: 0,
};

let previewPanelEl = null;

const CATEGORY = {
  watermark: { label: 'Likely watermark', cls: 'b-watermark' },
  repeated: { label: 'Repeated, review', cls: 'b-repeated' },
  'header-footer': { label: 'Header / footer', cls: 'b-header-footer' },
  'hidden-text': { label: 'Hidden OCR text', cls: 'b-hidden-text' },
};
const KIND = { text: 'Text', image: 'Image', form: 'Form XObject', path: 'Vector shape', annot: 'Annotation' };

function printable(s) {
  return s && /^[\x20-\x7e\u0980-\u09ff\s]+$/.test(s);
}

function describeCluster(c) {
  if (c.kind === 'text') return printable(c.sample) ? `“${c.sample}”` : 'Text (glyph-encoded)';
  if (c.kind === 'annot') return `Annotation “${c.sample}”`;
  return KIND[c.kind] || c.kind;
}

function isDiagonal(angle) {
  const a = Math.abs(((angle % 90) + 90) % 90);
  return a > 8 && a < 82;
}

function setStatus(msg) {
  const el = $('report');
  if (el) el.textContent = msg;
}

/* ---------------------------------- scan ---------------------------------- */

async function loadDoc(bytes) {
  return PDFLib.PDFDocument.load(bytes, { ignoreEncryption: false });
}

async function runScan() {
  if (!state.file || !engine) return;
  const btn = $('scan-btn');
  btn.disabled = true;
  btn.textContent = '⏳ Scanning…';
  closePreview();
  try {
    const bytes = new Uint8Array(await state.file.arrayBuffer());
    state.sourceBytes = bytes.slice();
    previewer?.setSource(state.sourceBytes);
    state.doc = await loadDoc(bytes);
    await new Promise((r) => setTimeout(r, 20)); // let the spinner paint
    state.analysis = engine.analyzeDocument(state.doc);
    buildSelectionDefaults();
    renderAll();
    toast(`Scan complete: ${state.analysis.clusters.length} repeated group(s).`, 'success');
  } catch (err) {
    console.error(err);
    toast(`Could not scan this PDF: ${err.message || err}`, 'error', 6000);
  } finally {
    btn.disabled = false;
    btn.textContent = '🔍 Scan again';
  }
}

function buildSelectionDefaults() {
  state.clusterOn.clear();
  state.layerOn.clear();
  for (const c of state.analysis.clusters) state.clusterOn.set(c.key, !!c.preselect);
  for (const l of state.analysis.layers) state.layerOn.set(l.ocgRef, !!l.preselect);
}

/* -------------------------------- rendering ------------------------------- */

function visibleClusters() {
  const showAll = $('opt-show-ignored').checked;
  return state.analysis.clusters.filter((c) => c.category !== 'ignore' || showAll);
}

function isRowPreviewing(kind, id) {
  return Boolean(state.activePreview && state.activePreview.kind === kind && state.activePreview.id === id);
}

function renderCandidates() {
  const list = $('cands');
  const rows = visibleClusters();
  if (!rows.length) {
    list.innerHTML = '<div class="section-empty">No repeated drawing found on enough pages.</div>';
    return;
  }
  list.innerHTML = rows
    .map((c) => {
      const cat = CATEGORY[c.category] || { label: 'Repeated', cls: 'b-repeated' };
      const on = state.clusterOn.get(c.key) ? 'checked' : '';
      const pct = Math.round(c.score * 100);
      const active = isRowPreviewing('cluster', c.key);
      return `
        <div class="wm-row-wrap${active ? ' is-previewing' : ''}" data-wrap-kind="cluster" data-wrap-id="${esc(c.key)}">
          <div class="wm-row">
            <label class="wm-row-check">
              <input type="checkbox" data-kind="cluster" data-key="${esc(c.key)}" ${on}/>
              <div class="wm-main">
                <div class="wm-title"><span class="wm-badge ${cat.cls}">${cat.label}</span>${esc(describeCluster(c))}</div>
                <div class="wm-meta">
                  On ${c.pageCount} of ${state.analysis.N} pages ·
                  ${isDiagonal(c.angle) ? `rotated ${Math.round(c.angle)}°` : 'horizontal'} ·
                  size ${Math.round(c.size)} · ${KIND[c.kind] || c.kind}
                </div>
                <div class="score-bar" title="Watermark score ${pct}%"><span style="width:${pct}%"></span></div>
              </div>
            </label>
            <button type="button" class="btn btn-ghost btn-sm wm-prev-btn${active ? ' active' : ''}" data-preview-kind="cluster" data-preview-id="${esc(c.key)}" aria-expanded="${active}">${active ? 'Hide' : 'Preview'}</button>
          </div>
          <div class="wm-inline-slot"></div>
        </div>`;
    })
    .join('');

  if (state.activePreview && state.activePreview.kind === 'cluster') {
    const stillVisible = rows.some((c) => c.key === state.activePreview.id);
    if (!stillVisible) closePreview();
    else mountPreviewPanel();
  }
}

function renderLayers() {
  const list = $('layers');
  if (!state.analysis.layers.length) {
    list.innerHTML = '<div class="section-empty">No Optional Content layers in this file.</div>';
    return;
  }
  list.innerHTML = state.analysis.layers
    .map((l) => {
      const on = state.layerOn.get(l.ocgRef) ? 'checked' : '';
      const cls = l.hidden ? 'b-hidden-layer' : l.preselect ? 'b-watermark-layer' : 'b-layer';
      const label = l.hidden ? 'Hidden layer' : l.preselect ? 'Repeating layer' : 'Layer';
      const active = isRowPreviewing('layer', l.ocgRef);
      return `
        <div class="wm-row-wrap${active ? ' is-previewing' : ''}" data-wrap-kind="layer" data-wrap-id="${esc(l.ocgRef)}">
          <div class="wm-row">
            <label class="wm-row-check">
              <input type="checkbox" data-kind="layer" data-ref="${esc(l.ocgRef)}" ${on}/>
              <div class="wm-main">
                <div class="wm-title"><span class="wm-badge ${cls}">${label}</span>${esc(l.name)}</div>
                <div class="wm-meta">Contains ${l.items.length} drawing(s) on ${l.pageCount} of ${state.analysis.N} pages${l.hidden ? ' · currently hidden (/OFF)' : ''}</div>
              </div>
            </label>
            <button type="button" class="btn btn-ghost btn-sm wm-prev-btn${active ? ' active' : ''}" data-preview-kind="layer" data-preview-id="${esc(l.ocgRef)}" aria-expanded="${active}">${active ? 'Hide' : 'Preview'}</button>
          </div>
          <div class="wm-inline-slot"></div>
        </div>`;
    })
    .join('');

  if (state.activePreview && state.activePreview.kind === 'layer') {
    mountPreviewPanel();
  }
}

function renderAll() {
  const a = state.analysis;
  $('stats').hidden = false;
  $('options-card').hidden = false;
  $('candidates-card').hidden = false;
  $('st-pages').textContent = a.N;
  $('st-groups').textContent = a.clusters.length;
  $('st-wm').textContent = a.clusters.filter((c) => c.category === 'watermark').length + a.layers.filter((l) => l.preselect).length;
  $('st-layers').textContent = a.layers.length;
  renderCandidates();
  renderLayers();
  $('apply-btn').disabled = false;
}

/* --------------------------------- preview -------------------------------- */

function findPreviewTarget(kind, id) {
  if (!state.analysis) return null;
  if (kind === 'cluster') {
    const c = state.analysis.clusters.find((x) => x.key === id);
    if (!c) return null;
    const pages = [...c.pages].sort((a, b) => a - b);
    return { kind, id, title: describeCluster(c), pages, cluster: c };
  }
  const l = state.analysis.layers.find((x) => x.ocgRef === id);
  if (!l) return null;
  const pages = [...l.pages].sort((a, b) => a - b);
  return { kind, id, title: l.name, pages, layer: l };
}

function itemsForPage(target, pageIndex) {
  const pa = state.analysis.perPage[pageIndex];
  if (!pa) return { items: [], itemIds: [], layerOcgRef: '' };
  if (target.kind === 'layer') {
    const idSet = new Set(target.layer.items);
    const items = pa.items.filter((it) => idSet.has(it.id));
    return { items, itemIds: items.map((it) => it.id), layerOcgRef: target.layer.ocgRef };
  }
  const idSet = new Set(target.cluster.items);
  const items = [
    ...pa.items.filter((it) => idSet.has(it.id)),
    ...pa.annots.filter((an) => idSet.has(an.id)),
  ];
  return { items, itemIds: items.map((it) => it.id), layerOcgRef: '' };
}

function findRowWrap(kind, id) {
  const wraps = document.querySelectorAll('.wm-row-wrap');
  for (const w of wraps) {
    if (w.dataset.wrapKind === kind && w.dataset.wrapId === id) return w;
  }
  return null;
}

function syncRowHighlight() {
  document.querySelectorAll('.wm-row-wrap').forEach((w) => {
    const active = isRowPreviewing(w.dataset.wrapKind, w.dataset.wrapId);
    w.classList.toggle('is-previewing', active);
    const btn = w.querySelector('.wm-prev-btn');
    if (btn) {
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-expanded', String(active));
      btn.textContent = active ? 'Hide' : 'Preview';
    }
  });
}

function ensurePreviewPanel() {
  if (previewPanelEl) return previewPanelEl;
  const el = document.createElement('div');
  el.className = 'pv-panel';
  el.id = 'preview-panel';
  el.innerHTML = `
    <div class="pv-head">
      <div class="pv-title-wrap">
        <div class="pv-title" id="pv-title"></div>
        <div class="pv-sub" id="pv-sub"></div>
      </div>
      <button type="button" class="btn btn-ghost btn-sm pv-close" id="pv-close" aria-label="Close preview" title="Close preview">✕</button>
    </div>
    <div class="pv-toolbar">
      <div class="pv-seg" role="group" aria-label="Preview mode">
        <button type="button" data-pv-mode="page" aria-pressed="true" class="active">On page</button>
        <button type="button" data-pv-mode="isolated" aria-pressed="false">Isolated</button>
      </div>
      <div class="pv-step" id="pv-step">
        <button type="button" class="btn btn-ghost btn-sm" id="pv-prev" aria-label="Previous page">←</button>
        <span id="pv-page-label">Page 1 of 1</span>
        <button type="button" class="btn btn-ghost btn-sm" id="pv-next" aria-label="Next page">→</button>
      </div>
    </div>
    <div class="pv-stage" id="pv-stage">
      <div class="pv-status">Rendering preview…</div>
    </div>
    <div class="pv-note" id="pv-note" hidden></div>
  `;
  el.querySelector('#pv-close').addEventListener('click', closePreview);
  el.querySelector('#pv-prev').addEventListener('click', () => stepPreviewPage(-1));
  el.querySelector('#pv-next').addEventListener('click', () => stepPreviewPage(1));
  el.querySelectorAll('[data-pv-mode]').forEach((b) => {
    b.addEventListener('click', () => setPreviewMode(b.dataset.pvMode));
  });
  previewPanelEl = el;
  return el;
}

function mountPreviewPanel() {
  const empty = $('pv-empty');
  if (!state.activePreview) {
    if (previewPanelEl) previewPanelEl.remove();
    if (empty) empty.hidden = false;
    return;
  }
  const panel = ensurePreviewPanel();
  if (DESKTOP_MQ.matches) {
    const host = $('preview-host-desktop');
    if (empty) empty.hidden = true;
    if (host && panel.parentElement !== host) host.appendChild(panel);
  } else {
    const wrap = findRowWrap(state.activePreview.kind, state.activePreview.id);
    const slot = wrap ? wrap.querySelector('.wm-inline-slot') : null;
    if (slot && panel.parentElement !== slot) slot.appendChild(panel);
    if (empty) empty.hidden = false;
  }
}

function closePreview() {
  state.previewSeq++;
  state.activePreview = null;
  if (previewPanelEl) previewPanelEl.remove();
  const empty = $('pv-empty');
  if (empty) empty.hidden = false;
  syncRowHighlight();
}

function togglePreview(kind, id) {
  if (!state.analysis || !state.sourceBytes || !previewer) return;
  if (isRowPreviewing(kind, id)) {
    closePreview();
    return;
  }
  state.activePreview = {
    kind,
    id,
    pagePos: 0,
    mode: state.activePreview?.mode || 'page',
  };
  syncRowHighlight();
  mountPreviewPanel();
  void drawActivePreview();
}

function setPreviewMode(mode) {
  if (!state.activePreview || state.activePreview.mode === mode) return;
  state.activePreview.mode = mode;
  void drawActivePreview();
}

function stepPreviewPage(delta) {
  if (!state.activePreview) return;
  const target = findPreviewTarget(state.activePreview.kind, state.activePreview.id);
  if (!target || target.pages.length <= 1) return;
  const len = target.pages.length;
  state.activePreview.pagePos = (state.activePreview.pagePos + delta + len) % len;
  void drawActivePreview();
}

async function drawActivePreview() {
  const ap = state.activePreview;
  if (!ap || !previewer) return;
  const target = findPreviewTarget(ap.kind, ap.id);
  if (!target || !target.pages.length) return;

  const panel = ensurePreviewPanel();
  const stage = panel.querySelector('#pv-stage');
  const note = panel.querySelector('#pv-note');
  const titleEl = panel.querySelector('#pv-title');
  const subEl = panel.querySelector('#pv-sub');
  const pageLabel = panel.querySelector('#pv-page-label');
  const stepWrap = panel.querySelector('#pv-step');

  const pagePos = Math.min(ap.pagePos, target.pages.length - 1);
  ap.pagePos = pagePos;
  const pageIndex = target.pages[pagePos];

  titleEl.textContent = target.title;
  subEl.textContent = `Showing page ${pageIndex + 1} of ${state.analysis.N} (${target.pages.length} match${target.pages.length === 1 ? '' : 'es'})`;
  pageLabel.textContent = `${pagePos + 1} / ${target.pages.length}`;
  stepWrap.hidden = target.pages.length <= 1;

  panel.querySelectorAll('[data-pv-mode]').forEach((b) => {
    const on = b.dataset.pvMode === ap.mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });

  stage.classList.toggle('is-isolated', ap.mode === 'isolated');
  note.hidden = true;
  note.textContent = '';

  const seq = ++state.previewSeq;
  stage.innerHTML = '<div class="pv-status">Rendering preview…</div>';

  try {
    const { items, itemIds, layerOcgRef } = itemsForPage(target, pageIndex);
    const stageWidth = stage.clientWidth ? Math.max(260, stage.clientWidth - 24) : 560;
    const res = await previewer.renderPreview({
      key: `${target.kind}:${target.id}`,
      pageIndex,
      mode: ap.mode,
      items,
      itemIds,
      layerOcgRef,
      targetWidth: stageWidth,
    });
    if (seq !== state.previewSeq) return; // stale request discarded

    const img = document.createElement('img');
    img.className = 'pv-img';
    img.alt = `${target.title} — page ${pageIndex + 1} (${ap.mode === 'isolated' ? 'isolated' : 'highlighted on page'})`;
    img.src = res.dataUrl;
    stage.innerHTML = '';
    stage.appendChild(img);

    if (ap.mode === 'isolated' && !res.hasVisibleInk) {
      note.textContent = 'This item has no visible ink (invisible OCR text or clipping-only path). Switch to On page to see where it sits.';
      note.hidden = false;
    } else if (ap.mode === 'page' && res.boxCount === 0) {
      note.textContent = 'Exact highlight bounds could not be computed for this item, so the full page is shown.';
      note.hidden = false;
    }
    if (res.pageSizePt) {
      subEl.textContent = `Page ${pageIndex + 1} of ${state.analysis.N} · ${res.pageSizePt.w}×${res.pageSizePt.h} pt`;
    }
  } catch (err) {
    if (seq !== state.previewSeq || err?.name === 'RenderingCancelledException') return;
    console.error('Preview render failed:', err);
    stage.innerHTML = `
      <div class="pv-error">
        <span>Could not render this preview: ${esc(err.message || String(err))}</span>
        <button type="button" class="btn btn-ghost btn-sm" id="pv-retry">Retry</button>
      </div>`;
    stage.querySelector('#pv-retry')?.addEventListener('click', () => void drawActivePreview());
  }
}

/* --------------------------------- removal -------------------------------- */

function collectSelection() {
  const a = state.analysis;
  const wantContent = $('opt-content').checked;
  const wantAnnots = $('opt-annots').checked;
  const wantLayers = $('opt-layers').checked;

  const itemIds = new Set();
  for (const c of a.clusters) {
    if (!state.clusterOn.get(c.key)) continue;
    const isAnnot = c.kind === 'annot';
    if ((isAnnot && !wantAnnots) || (!isAnnot && !wantContent)) continue;
    c.items.forEach((id) => itemIds.add(id));
  }

  const layerRefs = [];
  for (const l of a.layers) {
    if (!state.layerOn.get(l.ocgRef)) continue;
    if (wantLayers) layerRefs.push(l.ocgRef);
    if (wantContent) l.items.forEach((id) => itemIds.add(id));
  }
  return { itemIds: [...itemIds], layerRefs };
}

async function runRemove() {
  if (!state.doc || !state.analysis) return;
  const btn = $('apply-btn');
  btn.disabled = true;
  btn.textContent = '⏳ Removing…';
  try {
    const sel = collectSelection();
    if (!sel.itemIds.length && !sel.layerRefs.length) {
      toast('Select at least one item to remove.', 'warn');
      return;
    }
    const report = engine.applyRemoval(state.doc, state.analysis, sel);
    const out = await state.doc.save();

    // Verify on the saved bytes: re-open and scan again
    const check = engine.analyzeDocument(await loadDoc(out));
    const left = check.clusters.filter((c) => c.category === 'watermark').length
      + check.layers.filter((l) => l.preselect).length;

    const blob = new Blob([out], { type: 'application/pdf' });
    if (state.outUrl) URL.revokeObjectURL(state.outUrl);
    state.outUrl = URL.createObjectURL(blob);
    $('pdf-preview').src = state.outUrl;
    $('result-section').classList.remove('hidden');
    $('download-btn').onclick = () => safeDownload(blob, `${baseName()}-clean.pdf`);
    $('open-browser-btn').onclick = () => window.open(state.outUrl, '_blank', 'noopener');

    setStatus(
      `Pages changed: ${report.pagesChanged} · annotations removed: ${report.annotsRemoved} · ` +
      `layers hidden: ${report.layersHidden} · watermark candidates left after verification: ${left}` +
      (left ? ' (run the cleaner again or review the list)' : '')
    );
    toast(left ? 'Cleaned, but some repeated content remains.' : 'Watermark removed and verified.', left ? 'warn' : 'success', 5000);
    // The document has been modified in place: require a fresh scan before another removal
    closePreview();
    previewer?.clear();
    state.sourceBytes = null;
    state.doc = null;
    state.analysis = null;
    $('cands').innerHTML = '<div class="section-empty">Removal applied. Choose the new file or scan again to start over.</div>';
    $('layers').innerHTML = '';
  } catch (err) {
    console.error(err);
    toast(`Removal failed: ${err.message || err}`, 'error', 6000);
  } finally {
    btn.disabled = !state.doc || !state.analysis;
    btn.textContent = '🧹 Remove selected';
  }
}

function baseName() {
  return (state.file?.name || 'document').replace(/\.pdf$/i, '');
}

/* --------------------------------- wiring --------------------------------- */

function setFile(file) {
  if (!file || (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf'))) {
    toast('Please choose a PDF file.', 'warn');
    return;
  }
  closePreview();
  previewer?.clear();
  state.file = file;
  state.sourceBytes = null;
  state.doc = null;
  state.analysis = null;
  $('apply-btn').disabled = true;
  $('file-name').textContent = `${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
  $('file-icon').textContent = '✅';
  $('scan-btn').disabled = !engine;
  if (!engine) toast('PDF library failed to load. Check your libs/ folder.', 'error', 6000);
  $('result-section').classList.add('hidden');
}

function wire() {
  const zone = $('drop-zone');
  const input = $('file-input');
  zone.addEventListener('click', () => input.click());
  zone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      input.click();
    }
  });
  zone.setAttribute('role', 'button');
  zone.setAttribute('tabindex', '0');
  input.addEventListener('change', (e) => setFile(e.target.files[0]));
  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    zone.classList.add('dragover');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('dragover');
    setFile(e.dataTransfer.files[0]);
  });

  $('scan-btn').addEventListener('click', runScan);
  $('apply-btn').addEventListener('click', runRemove);
  $('opt-show-ignored').addEventListener('change', renderCandidates);

  // Event delegation for checkboxes and Preview buttons in both lists
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement) || t.type !== 'checkbox') return;
    if (t.dataset.kind === 'cluster') state.clusterOn.set(t.dataset.key, t.checked);
    if (t.dataset.kind === 'layer') state.layerOn.set(t.dataset.ref, t.checked);
  });

  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('.wm-prev-btn') : null;
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    togglePreview(btn.dataset.previewKind, btn.dataset.previewId);
  });

  // Re-anchor the active preview cleanly when crossing the 900px desktop/mobile breakpoint
  DESKTOP_MQ.addEventListener('change', () => {
    if (state.activePreview) mountPreviewPanel();
  });

  if (!engine) {
    $('scan-btn').disabled = true;
    toast('PDF library not loaded.', 'error', 6000);
  }
}

wire();
