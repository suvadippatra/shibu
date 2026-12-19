/* QP Maker State, Constants, Bengali Scientific Validator, and Fit Checker */
import { $, $$ } from '../shared/js/dom.js';
import { findUnmatchedMathTokens } from '../shared/js/math-pipeline.js';
import { getFontFamilyForSlot } from '../shared/js/site-prefs.js';

export const BN_L = ['ক', 'খ', 'গ', 'ঘ', 'ঙ', 'চ', 'ছ', 'জ', 'ঝ', 'ঞ'];
export const EN_L = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
export const BN_O = ['ক', 'খ', 'গ', 'ঘ'];
export const EN_O = ['a', 'b', 'c', 'd'];

export const HDGS_BN = [
  'সঠিক উত্তরটি নির্বাচন করো:',
  'সংক্ষিপ্ত উত্তর দাও:',
  'নীচের প্রশ্নগুলির উত্তর দাও:',
  'দীর্ঘ উত্তরধর্মী প্রশ্ন:'
];
export const HDGS_EN = [
  'Choose the correct answer:',
  'Give short answers:',
  'Answer the following questions:',
  'Long answer questions:'
];

export const TYPES = [
  { v: 'mcq', l: 'MCQ' },
  { v: 'short', l: 'Short Answer' },
  { v: 'descriptive', l: 'Descriptive' },
  { v: 'long', l: 'Long Answer' }
];

export const BUILTIN_PAPER_FONTS = {
  'builtin:tiro': { label: 'Tiro Bangla (Classic)', css: "'Tiro Bangla', 'Times New Roman', serif", odt: 'Tiro Bangla, serif' },
  'builtin:dm-serif': { label: 'DM Serif Text (Display)', css: "'DM Serif Text', 'Tiro Bangla', Georgia, serif", odt: 'DM Serif Text, Tiro Bangla, serif' },
  'builtin:times': { label: 'Times New Roman (Exam)', css: "'Times New Roman', 'Liberation Serif', Georgia, 'Tiro Bangla', serif", odt: 'Times New Roman, Liberation Serif, serif' },
  'builtin:jakarta': { label: 'Plus Jakarta Sans (Modern)', css: "'Plus Jakarta Sans', 'Tiro Bangla', system-ui, sans-serif", odt: 'Plus Jakarta Sans, Tiro Bangla, sans-serif' },
  'builtin:mono': { label: 'Monospace (Typewriter)', css: "'Cascadia Mono', 'SFMono-Regular', ui-monospace, 'Tiro Bangla', monospace", odt: 'Liberation Mono, monospace' }
};

export const S = {
  topTitle: '',
  klass: '',
  subject: '',
  time: 30,
  inst: '',
  fullMarks: 0,
  paperLang: 'full-bn',
  paperFont: 'auto',
  fontSize: 11,
  lineHeight: 1.45,
  margin: 1.0,
  divider: 'dotted',
  wmSrc: 'none',
  wmData: null,
  wmOpacity: 7,
  wmSize: 65,
  sections: [],
  zoom: 0.55,
  viewMode: 'double',
  autoFit: null,
  autoFitDirty: false,
  wmCustomData: null,
  wmTemplateData: null,
  wmTemplateName: '',
  wmDefaultData: null,
  orient: { mono: 'portrait', double: 'landscape', quad: 'landscape', flow: 'landscape' },
  orientOverride: 'auto',
  pageSize: 'a4',
  ansSpace: false,
  eiCollapsed: false,
  _libraryId: null
};

export const linkMode = { active: false, secId: null, sel: [] };

export const isBnLabels = () => S.paperLang !== 'full-en';
export const isBnDigits = () => S.paperLang === 'full-bn';

export const bn = (n) => {
  const num = Number(n);
  const clean = Number.isFinite(num) ? String(Number(num.toFixed(2))) : '0';
  return clean
    .split('')
    .map((c) => (isBnDigits() && c >= '0' && c <= '9' ? ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'][+c] : c))
    .join('');
};

export const sl = (i) => (S.paperLang === 'full-en' ? EN_L[i] || String(i + 1) : BN_L[i] || String(i + 1));

export function getPtrLbl(type, i) {
  if (type === 'A') return String.fromCharCode(65 + i);
  if (type === 'a') return String.fromCharCode(97 + i);
  if (type === 'i') return ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'][i] || i + 1;
  if (type === 'bn') return BN_L[i] || i + 1;
  return String(i + 1);
}

export function getHdgs() {
  return S.paperLang === 'full-en' ? HDGS_EN : HDGS_BN;
}

export function getDefaultHeading(type, mpq = 1, lang = S.paperLang) {
  const hdgs = lang === 'full-en' ? HDGS_EN : HDGS_BN;
  if (type === 'mcq') return hdgs[0];
  if (type === 'long') return hdgs[3];
  if (type === 'descriptive') return hdgs[2];
  return Number(mpq) >= 2 ? hdgs[2] : hdgs[1];
}

export function stripLeadingQNum(text) {
  if (!text && text !== 0) return '';
  // Require whitespace after '.' or ')' so leading decimals like "1.5 is a number" stay intact.
  return String(text).replace(/^\s*(?:Q\.?\s*)?(?:\d+|[০-৯]+)(?:\.(?:\d+|[০-৯]+))?[\.\)]\s+/i, '');
}

export const PAGE_SIZES = {
  a4: { w: 210, h: 297 },
  letter: { w: 215.9, h: 279.4 },
  legal: { w: 215.9, h: 355.6 }
};

export function getPageDims(isPortrait) {
  const dim = PAGE_SIZES[S.pageSize] || PAGE_SIZES.a4;
  return isPortrait ? { w: dim.w, h: dim.h } : { w: dim.h, h: dim.w };
}

export function getActiveOrient() {
  return S.orientOverride === 'auto' ? S.orient[S.viewMode] || 'landscape' : S.orientOverride;
}

export function getPrintPageRule() {
  const ori = getActiveOrient();
  const dims = getPageDims(ori === 'portrait');
  return `@page { size: ${dims.w}mm ${dims.h}mm; margin: 0; }`;
}

export function resolvePaperFontCss() {
  const pf = S.paperFont || 'auto';
  if (pf === 'auto') return null;
  if (BUILTIN_PAPER_FONTS[pf]) return BUILTIN_PAPER_FONTS[pf].css;
  if (pf.startsWith('uploaded:')) {
    const stack = getFontFamilyForSlot(pf.slice(9));
    return stack || null;
  }
  return null;
}

export function getEffectiveMeasFont() {
  return (
    resolvePaperFontCss() ||
    (S.paperLang === 'full-en' ? "'Times New Roman', 'Liberation Serif', Georgia, var(--font-bn)" : 'var(--font-bn)')
  );
}

export function applyVars() {
  const af = S.autoFit;
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--p-fsize', (af ? af.fontSize : S.fontSize) + 'pt');
  rootStyle.setProperty('--p-lh', af ? af.lineHeight : S.lineHeight);
  rootStyle.setProperty('--p-margin', (af ? af.margin : S.margin) + 'cm');
  const fontCss = resolvePaperFontCss();
  if (fontCss) {
    rootStyle.setProperty('--p-font', fontCss);
    rootStyle.setProperty('--p-tt-font', fontCss);
    rootStyle.setProperty('--p-en-font', fontCss);
  } else {
    rootStyle.removeProperty('--p-font');
    rootStyle.removeProperty('--p-tt-font');
    rootStyle.removeProperty('--p-en-font');
  }
}

/* Lightweight in-memory asset cache so undo snapshots stay tiny and Quad preview reuses decoded Blob URLs */
const _assetDataToId = new Map();
const _assetIdToData = new Map();
const _assetIdToBlob = new Map();
let _assetSeq = 0;

function dataUrlToBlobUrl(dataUrl) {
  try {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof atob !== 'function') return null;
    const m = String(dataUrl).match(/^data:([^;]+);base64,(.+)$/);
    if (!m) return null;
    const bin = atob(m[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: m[1] }));
  } catch (_) {
    return null;
  }
}

export function registerAsset(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) return dataUrl;
  const existing = _assetDataToId.get(dataUrl);
  if (existing) return existing;
  const id = `asset:${++_assetSeq}`;
  _assetDataToId.set(dataUrl, id);
  _assetIdToData.set(id, dataUrl);
  const blobUrl = dataUrlToBlobUrl(dataUrl);
  if (blobUrl) _assetIdToBlob.set(id, blobUrl);
  return id;
}

export function getDisplayAssetUrl(src) {
  if (!src || typeof src !== 'string') return '';
  if (src.startsWith('asset:')) {
    return _assetIdToBlob.get(src) || _assetIdToData.get(src) || '';
  }
  if (src.startsWith('data:')) {
    const id = registerAsset(src);
    return _assetIdToBlob.get(id) || src;
  }
  return src;
}

export function resolveAssetDataUrl(src) {
  if (!src || typeof src !== 'string') return src;
  if (src.startsWith('asset:')) return _assetIdToData.get(src) || null;
  return src;
}

export function resetAssets() {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    _assetIdToBlob.forEach((blobUrl) => {
      try { URL.revokeObjectURL(blobUrl); } catch (_) {}
    });
  }
  _assetDataToId.clear();
  _assetIdToData.clear();
  _assetIdToBlob.clear();
  _assetSeq = 0;
}

export function dehydrateSectionsForHistory(sections) {
  return (sections || []).map((sec) => ({
    ...sec,
    questions: (sec.questions || []).map((q) => ({
      ...q,
      options: Array.isArray(q.options) ? [...q.options] : ['', '', '', ''],
      img: q.img ? registerAsset(q.img) : null,
      extra: (q.extra || []).map((ex) => ({
        ...ex,
        rows: ex.rows ? ex.rows.map((r) => [...r]) : undefined,
        pointers: ex.pointers ? ex.pointers.map((p) => ({ ...p })) : undefined,
        data: ex.data ? registerAsset(ex.data) : ex.data,
        png: ex.png ? registerAsset(ex.png) : ex.png
      }))
    }))
  }));
}

export function rehydrateSectionsFromHistory(sections) {
  return (sections || []).map((sec) => ({
    ...sec,
    questions: (sec.questions || []).map((q) => ({
      ...q,
      options: Array.isArray(q.options) ? [...q.options] : ['', '', '', ''],
      img: q.img ? resolveAssetDataUrl(q.img) : null,
      extra: (q.extra || []).map((ex) => ({
        ...ex,
        rows: ex.rows ? ex.rows.map((r) => [...r]) : undefined,
        pointers: ex.pointers ? ex.pointers.map((p) => ({ ...p })) : undefined,
        data: ex.data ? resolveAssetDataUrl(ex.data) : ex.data,
        png: ex.png ? resolveAssetDataUrl(ex.png) : ex.png
      }))
    }))
  }));
}

export function buildQpSnapshot() {
  const sections = (S.sections || []).map((sec) => ({
    ...sec,
    questions: (sec.questions || []).map((q) => ({
      ...q,
      options: Array.isArray(q.options) ? [...q.options] : ['', '', '', ''],
      img: q.img ? resolveAssetDataUrl(q.img) : null,
      extra: (q.extra || []).map((ex) => ({
        ...ex,
        rows: ex.rows ? ex.rows.map((r) => [...r]) : undefined,
        pointers: ex.pointers ? ex.pointers.map((p) => ({ ...p })) : undefined,
        data: ex.data ? resolveAssetDataUrl(ex.data) : ex.data,
        png: ex.png ? resolveAssetDataUrl(ex.png) : ex.png
      }))
    }))
  }));
  return {
    topTitle: S.topTitle,
    klass: S.klass,
    subject: S.subject,
    time: S.time,
    inst: S.inst,
    paperLang: S.paperLang,
    paperFont: S.paperFont || 'auto',
    fontSize: S.fontSize,
    lineHeight: S.lineHeight,
    margin: S.margin,
    divider: S.divider,
    wmSrc: S.wmSrc === 'custom' ? 'custom' : S.wmSrc === 'template' ? 'template' : 'none',
    wmOpacity: S.wmOpacity,
    wmSize: S.wmSize,
    wmCustomData: S.wmSrc === 'custom' ? S.wmCustomData : null,
    wmTemplateData: S.wmSrc === 'template' ? S.wmTemplateData : null,
    viewMode: S.viewMode,
    orientOverride: S.orientOverride,
    pageSize: S.pageSize,
    ansSpace: S.ansSpace,
    sections
  };
}

export function applyQpSnapshot(snap, libId = null) {
  if (!snap || !Array.isArray(snap.sections)) return false;
  Object.assign(S, {
    ...snap,
    wmTemplateData: snap.wmTemplateData || S.wmTemplateData || null,
    wmTemplateName: snap.wmTemplateName || S.wmTemplateName || '',
    autoFit: null,
    _libraryId: libId || null,
    sections: rehydrateSectionsFromHistory(snap.sections)
  });
  return true;
}

export function exFname(ext) {
  const t = (S.topTitle || 'QuestionPaper').replace(/[/\\?%*:|"<>]/g, '').trim();
  const now = new Date();
  const hm = String(now.getHours()).padStart(2, '0') + '-' + String(now.getMinutes()).padStart(2, '0');
  return `${t} — ${hm}.${ext}`;
}

export function validateScientificExpression(text) {
  if (!text) return { valid: true };
  const warnings = [];
  if (/<§(?:_NUM|_TBL)?>/.test(String(text))) {
    warnings.push('⚠️ Illegible OCR/note token (<§>) detected — verify and replace with actual text.');
  }
  const bracketIssues = findUnmatchedMathTokens(text);
  if (bracketIssues.length) {
    warnings.push(`⚠️ ${bracketIssues.join('; ')}`);
  }
  const bengaliScientificPattern =
    /(বর্গ\s*(?:সেমি|মিটার|সেকেন্ড|একক)|ঘন\s*(?:সেমি|মিটার)|প্রতি\s*সেকেন্ড|আলফা|বিটা|গামা|ডেলটা|থিটা|ল্যাম্বডা|পাই|সিগমা|ওমেগা)/gi;
  if (bengaliScientificPattern.test(text)) {
    warnings.push(
      '⚠️ Bengali scientific/Greek words detected. Prefer LaTeX tokens: [EQ:s^2], [EQ:\\text{cm}^2], [EQ:\\alpha, \\theta, \\pi]'
    );
  }
  if (warnings.length) {
    return { valid: false, message: warnings.join('\n') };
  }
  return { valid: true };
}

export function renderFraction(numerator, denominator) {
  return `[EQ:\\frac{${numerator}}{${denominator}}]`;
}

export function recalc() {
  let statsStr = '';
  let totalQ = 0;

  S.fullMarks = S.sections.reduce((t, s, idx) => {
    let actualCount = 0;
    for (let i = 0; i < s.questions.length; i++) {
      actualCount++;
      if (s.questions[i].isOrNext) i++;
    }
    if (s.answerAny && s.answerAny > actualCount) s.answerAny = null;
    if (actualCount > 0) {
      statsStr += `[${sl(idx)}: ${bn(actualCount)}] `;
      totalQ += actualCount;
    }
    const countedQ = s.answerAny && s.answerAny <= actualCount ? s.answerAny : actualCount;
    return t + (s.mpq || 0) * countedQ;
  }, 0);

  const el = $('f-fm');
  if (el) el.value = S.fullMarks;

  const statEl = $('topbar-stats');
  if (statEl) {
    const bnLbl = isBnLabels();
    const fmLabel = bnLbl ? 'নম্বর' : 'Marks';
    const qLabel = bnLbl ? 'মোট প্রশ্ন' : 'Total Q';
    statEl.textContent = `${statsStr} | ${qLabel}: ${bn(totalQ)} | ${fmLabel}: ${bn(S.fullMarks)}`;
  }

  S.autoFitDirty = true;
  showAutoFitBtn();
}

export function showAutoFitBtn() {
  const btn = $('autofit-btn');
  if (!btn) return;
  if (S.autoFitDirty && S.sections.length > 0) btn.style.display = 'flex';
  if (S.autoFit) {
    btn.classList.add('active');
    btn.title = `Auto-fit Active (${S.autoFit.fontSize}pt · LH${S.autoFit.lineHeight.toFixed(2)} · ${S.autoFit.margin.toFixed(1)}cm)`;
  } else {
    btn.classList.remove('active');
    btn.title = 'Auto-fit content to page';
  }
}

export function clearAutoFit() {
  if (S.autoFit) {
    S.autoFit = null;
    showAutoFitBtn();
  }
}

export function checkFit(pageCount) {
  const badge = $('fit-badge');
  if (!badge) return;
  badge.className = '';
  if (!S.sections.length || pageCount <= 0) {
    badge.classList.add('ok');
    badge.textContent = '✓ Ready';
    return;
  }
  if (S.viewMode === 'flow') {
    if (pageCount === 1 || pageCount % 4 === 0) {
      badge.classList.add('ok');
      badge.textContent = `✓ ${pageCount}p Booklet`;
    } else {
      badge.classList.add('warn');
      badge.textContent = `⚠ ${pageCount}p (pads to ${Math.ceil(pageCount / 4) * 4}p)`;
    }
  } else if (pageCount === 1) {
    badge.classList.add('ok');
    badge.textContent = '✓ Fits 1 page';
  } else if (pageCount === 2) {
    badge.classList.add('warn');
    badge.textContent = '⚠ 2 pages';
  } else {
    badge.classList.add('over');
    badge.textContent = `⚠ ${pageCount} pages`;
  }
}

export function syncFields() {
  const set = (id, v) => {
    const e = $(id);
    if (e) e.value = v !== undefined && v !== null ? v : '';
  };
  set('f-tt', S.topTitle);
  set('f-tt-quick', S.topTitle);
  set('f-cls', S.klass);
  set('f-subj', S.subject);
  set('f-time', S.time);
  set('f-inst', S.inst);

  const eiBdy = $('ei-body');
  const eiHdr = $('ei-hdr');
  if (eiBdy && eiHdr) {
    eiBdy.classList.toggle('hide', S.eiCollapsed);
    eiHdr.classList.toggle('open', !S.eiCollapsed);
  }

  if ($('s-fs')) { $('s-fs').value = S.fontSize; $('s-fs-v').textContent = S.fontSize + ' pt'; }
  if ($('s-lh')) { $('s-lh').value = S.lineHeight; $('s-lh-v').textContent = S.lineHeight.toFixed(2); }
  if ($('s-mg')) { $('s-mg').value = S.margin * 10; $('s-mg-v').textContent = S.margin.toFixed(1) + ' cm'; }
  if ($('s-wmo')) { $('s-wmo').value = S.wmOpacity; $('s-wmo-v').textContent = S.wmOpacity + '%'; }
  if ($('s-wms')) { $('s-wms').value = S.wmSize; $('s-wms-v').textContent = S.wmSize + '%'; }
  const pfSel = $('s-pfont');
  if (pfSel) {
    const targetVal = S.paperFont || 'auto';
    const hasOpt = Array.from(pfSel.options).some((o) => o.value === targetVal);
    pfSel.value = hasOpt ? targetVal : 'auto';
    const selOpt = pfSel.options[pfSel.selectedIndex];
    if ($('pfont-badge')) {
      $('pfont-badge').textContent = pfSel.value === 'auto' ? 'Auto' : (selOpt ? selOpt.textContent.slice(0, 22) : 'Custom');
    }
  }
  const srcVal = S.wmSrc || 'none';
  if ($('s-wmsrc')) { $('s-wmsrc').value = srcVal; }
  const wmActive =
    (srcVal === 'custom' && !!S.wmCustomData) ||
    (srcVal === 'template' && !!S.wmTemplateData) ||
    (srcVal === 'default' && !!S.wmDefaultData);
  if ($('wm-op-wrap')) $('wm-op-wrap').style.display = wmActive ? '' : 'none';
  if ($('wm-sz-wrap')) $('wm-sz-wrap').style.display = wmActive ? '' : 'none';
  const hasTpl = !!S.wmTemplateData;
  if ($('wm-opt-tpl')) {
    $('wm-opt-tpl').textContent = hasTpl ? `Saved Template (${S.wmTemplateName || 'Cached'})` : 'Saved Template (None)';
  }
  if ($('wm-src-badge')) {
    $('wm-src-badge').textContent =
      srcVal === 'custom' && S.wmCustomData
        ? 'Custom Image'
        : srcVal === 'template' && S.wmTemplateData
        ? 'Cached Template'
        : srcVal === 'default' && S.wmDefaultData
        ? 'Default Unlocked'
        : 'None';
  }
  const showActions = wmActive || hasTpl;
  if ($('wm-actions')) $('wm-actions').style.display = showActions ? 'flex' : 'none';
  if ($('wm-change-btn')) $('wm-change-btn').style.display = srcVal === 'custom' ? '' : 'none';
  if ($('wm-save-tpl-btn')) $('wm-save-tpl-btn').style.display = srcVal === 'custom' && S.wmCustomData ? '' : 'none';
  if ($('wm-rm-btn')) $('wm-rm-btn').style.display = wmActive ? '' : 'none';
  if ($('wm-del-tpl-btn')) $('wm-del-tpl-btn').style.display = hasTpl ? '' : 'none';

  const toggleGroup = (selector, isActiveFn) => {
    $$(selector).forEach((el) => {
      const active = !!isActiveFn(el);
      el.classList.toggle('on', active);
      if (el.tagName === 'BUTTON') el.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  };
  toggleGroup('#s-orient .dopt', (o) => o.dataset.v === S.orientOverride);
  toggleGroup('#s-psize .dopt', (o) => o.dataset.v === (S.pageSize || 'a4'));
  toggleGroup('.dopt[data-d]', (o) => o.dataset.d === S.divider);
  toggleGroup('#s-plang .pill', (p) => p.dataset.v === S.paperLang);
  toggleGroup('#pv-mode .pill', (p) => p.dataset.m === S.viewMode);

  if ($('subj-warn')) $('subj-warn').style.display = (S.subject || '').length > 26 ? 'inline' : 'none';
  if ($('ans-space-btn')) {
    $('ans-space-btn').classList.toggle('active', S.ansSpace);
    $('ans-space-btn').setAttribute('aria-pressed', S.ansSpace ? 'true' : 'false');
    $('ans-space-btn').textContent = S.ansSpace ? 'Ans Space: ON' : 'Ans Space: OFF';
  }
  const addSecBtn = $('add-sec');
  if (addSecBtn) {
    addSecBtn.textContent = isBnLabels() ? '+ Add Section (বিভাগ)' : '+ Add Section';
  }
}
