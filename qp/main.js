/* QP Maker Bootstrap Entry Point */
import { $, $$, initTheme, toast, uid } from '../shared/js/dom.js';
import { initSiteRuntime } from '../shared/js/site-prefs.js';
import { isLibraryEnabled, getLibraryItem } from '../shared/js/library-store.js';
import { getWatermarkTemplate } from '../shared/js/wm-template-store.js';
import { S, applyVars, getDefaultHeading, syncFields, applyQpSnapshot } from './state.js';
import { SAMPLE_BN_MATH_QPF } from './qpf-parser.js';
import { sched, renderNow, invalidateRenderCache } from './renderer.js';
import {
  applyQPFText, fitZoom, initSettings, initExamInfo, initImport,
  initZoom, initResize, initSliderButtons, initDiagramModal,
  initInfoAndExports, initMathQuickBar, initUndoRedo, rebuildSecs, refreshPaperFontDropdown
} from './editor-ui.js';

function initMobileTabs() {
  document.body.setAttribute('data-qp-tab', 'editor');
  $$('#qp-mobile-tabs .qp-mtab').forEach((btn) => {
    btn.setAttribute('aria-selected', btn.classList.contains('on') ? 'true' : 'false');
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      $$('#qp-mobile-tabs .qp-mtab').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('on', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      document.body.setAttribute('data-qp-tab', tab);
      if (tab === 'settings') {
        requestAnimationFrame(() => {
          fitZoom(false);
          renderNow();
        });
      }
    });
  });
}

function init() {
  try { localStorage.setItem('shibu_last_tool', 'qp/index.html'); } catch (_) {}
  initTheme({ btnId: 'theme-btn', darkIconId: 'theme-icon-dark', lightIconId: 'theme-icon-light' });
  const fontsReady = initSiteRuntime();
  applyVars();
  initSettings();
  fontsReady?.then((recs) => {
    refreshPaperFontDropdown();
    if (recs && recs.length > 0) {
      applyVars();
      invalidateRenderCache();
      renderNow();
    }
  }).catch(() => {});
  initExamInfo();
  initImport();
  initZoom();
  initResize();
  initSliderButtons();
  initDiagramModal();
  initInfoAndExports();
  initMathQuickBar();
  initMobileTabs();
  syncFields();
  fitZoom(false);

  document.querySelector('.logo')?.addEventListener('dblclick', (e) => {
    e.preventDefault();
    document.body.classList.toggle('glow-mode');
    toast('Hidden glow mode toggled!', 'success');
  });

  $('add-sec')?.addEventListener('click', () => {
    if (S.sections.length >= 10) { toast('Maximum 10 sections.', 'warn'); return; }
    const i = S.sections.length;
    const type = ['mcq', 'short', 'descriptive', 'long'][Math.min(i, 3)];
    const mpq = [1, 1, 2, 3][Math.min(i, 3)];
    S.sections.push({
      id: uid(),
      heading: getDefaultHeading(type, mpq, S.paperLang),
      type,
      mpq,
      os: S.paperLang === 'full-en' ? 'en' : 'bn',
      answerAny: null,
      isCollapsed: false,
      questions: []
    });
    rebuildSecs();
    sched();
  });

  if ($('menu-saved-lib') && isLibraryEnabled()) {
    $('menu-saved-lib').style.display = 'block';
  }

  getWatermarkTemplate().then((tpl) => {
    if (tpl && tpl.dataUrl) {
      S.wmTemplateData = tpl.dataUrl;
      S.wmTemplateName = tpl.name || 'Saved Template';
      syncFields();
      if (S.wmSrc === 'template') renderNow();
    }
  }).catch(() => {});

  // Check if launched from Saved Library, Landing Hub quick import, or sample
  let loadedFromExternal = false;
  try {
    const pendingLibId = sessionStorage.getItem('shibu_pending_qp_lib');
    if (pendingLibId) {
      sessionStorage.removeItem('shibu_pending_qp_lib');
      getLibraryItem(pendingLibId).then((rec) => {
        if (!rec || !rec.payload) return;
        if (rec.payload.snapshot && applyQpSnapshot(rec.payload.snapshot, rec.id)) {
          invalidateRenderCache();
          syncFields();
          rebuildSecs({ recordHistory: false });
          applyVars();
          fitZoom(false);
          renderNow();
          initUndoRedo();
          toast(`Loaded "${rec.title}" for editing.`, 'success');
        } else if (typeof rec.payload.qpf === 'string') {
          S._libraryId = rec.id;
          applyQPFText(rec.payload.qpf);
          toast(`Loaded "${rec.title}" for editing.`, 'success');
        }
      }).catch(() => {});
      loadedFromExternal = true;
    }
  } catch (_) {}

  try {
    const pendingQpf = sessionStorage.getItem('shibu_pending_qpf');
    if (!loadedFromExternal && pendingQpf) {
      sessionStorage.removeItem('shibu_pending_qpf');
      S._libraryId = null;
      applyQPFText(pendingQpf);
      toast('Loaded QPF file into editor!', 'success');
      loadedFromExternal = true;
    }
  } catch (err) {
    toast('Import error: ' + err.message, 'error');
  }

  const params = new URLSearchParams(window.location.search);
  if (!loadedFromExternal && params.get('sample') === 'bn-math') {
    try {
      S._libraryId = null;
      applyQPFText(SAMPLE_BN_MATH_QPF);
      toast('Sample Bengali Math paper loaded!', 'success');
      loadedFromExternal = true;
    } catch (err) {
      toast('Sample load error: ' + err.message, 'error');
    }
  }

  if (!loadedFromExternal) {
    S.sections.push({
      id: uid(),
      heading: getDefaultHeading('mcq', 1, S.paperLang),
      type: 'mcq',
      mpq: 1,
      os: S.paperLang === 'full-en' ? 'en' : 'bn',
      answerAny: null,
      isCollapsed: false,
      questions: []
    });
    rebuildSecs();
    sched(50);
  }
  initUndoRedo();

  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => fitZoom(true), 160);
  });
}

document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', init) : init();
