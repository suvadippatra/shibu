/* QP Maker Preview Pagination, Booklet Flow, Watermark, Divider, and Auto-fit Renderer */
import { $, esc, toast } from '../shared/js/dom.js';
import { renderTok as sharedRenderTok, stripMarkupLength } from '../shared/js/math-pipeline.js';
import { loadKatex, hasMathMarkup } from '../shared/js/lazy-loaders.js';
import { triggerPasteStageAnimation } from '../shared/js/site-prefs.js';
import {
  S, BN_O, EN_O, bn, sl, isBnLabels,
  getActiveOrient, getPageDims, getDisplayAssetUrl,
  applyVars, showAutoFitBtn, checkFit, stripLeadingQNum
} from './state.js';

const MM_TO_PX = 96 / 25.4; // 3.7795275591
const _tokCache = new Map();
const _decodedUrls = new Set();

export function renderTok(t) {
  const key = (globalThis.katex ? '1:' : '0:') + String(t || '');
  const hit = _tokCache.get(key);
  if (hit !== undefined) return hit;
  const res = sharedRenderTok(t, globalThis.katex, { preserveNewlines: true, allowDollar: true });
  if (_tokCache.size >= 600) _tokCache.clear();
  _tokCache.set(key, res);
  return res;
}

let _pvT = null;
let _pvRaf = 0;
let _lastRenderTs = 0;
let _pendingPasteReveal = false;
let _dirtyWhileHidden = false;
let _lastViewMode = S.viewMode;
let _lastZoom = S.zoom;
let _lastFlowWarnedLen = -1;
let _renderSeq = 0;

// Two-stage cache: reuse paginated pages when switching zoom/divider/watermark/double<->flow
const _pageCache = {
  key: null,
  pages: []
};

const _qBlockCache = new Map();
const Q_CACHE_MAX = 400;

export function invalidateRenderCache() {
  _pageCache.key = null;
  _pageCache.pages = [];
  _qBlockCache.clear();
}

export function requestPasteReveal() {
  _pendingPasteReveal = true;
}

function isPreviewHidden() {
  return (
    typeof window !== 'undefined' &&
    window.innerWidth <= 820 &&
    document.body &&
    document.body.getAttribute('data-qp-tab') === 'editor'
  );
}

export function flushPreviewIfDirty() {
  if (_dirtyWhileHidden || !($('preview-vp')?.querySelector('.qp-page'))) {
    _dirtyWhileHidden = false;
    render();
  }
}

export function renderNow() {
  clearTimeout(_pvT);
  if (_pvRaf) {
    cancelAnimationFrame(_pvRaf);
    _pvRaf = 0;
  }
  _lastRenderTs = performance.now();
  return render();
}

export function sched(d = 140) {
  clearTimeout(_pvT);
  if (isPreviewHidden()) {
    _dirtyWhileHidden = true;
    return;
  }
  if (d <= 0) {
    renderNow();
    return;
  }
  _pvT = setTimeout(() => {
    _lastRenderTs = performance.now();
    render();
  }, d);
}

function clearSpinner(vp) {
  vp?.querySelectorAll('.render-spinner').forEach((el) => el.remove());
}

export function wmHtmlGenerator() {
  const rawSrc =
    S.wmSrc === 'custom'
      ? S.wmCustomData
      : S.wmSrc === 'template'
      ? S.wmTemplateData
      : S.wmSrc === 'default'
      ? S.wmDefaultData
      : null;
  const wmSrc = rawSrc ? getDisplayAssetUrl(rawSrc) : '';
  if (!wmSrc) return '';
  const wmStyle = `opacity:${S.wmOpacity / 100};pointer-events:none;z-index:5;`;
  return `<div class="qp-wm" style="${wmStyle}"><img class="qp-wm-img" src="${esc(wmSrc)}" style="max-width:${S.wmSize}%;max-height:${S.wmSize}%"/></div>`;
}

function attachWatermarkErrorGuards(vp) {
  vp.querySelectorAll('.qp-wm-img').forEach((img) => {
    img.addEventListener('error', () => {
      img.style.display = 'none';
    }, { once: true });
  });
}

export function buildDivHTML(isPortrait = false) {
  const d = S.divider;
  if (d === 'solid') return `<div class="qp-div" style="width:.15cm;border-left:.5pt solid #bbb"></div>`;
  if (d === 'text') {
    return `<div class="qp-div" style="border-left: 1px dashed #999; position: relative; width: .25cm;"><div style="position:absolute; top:10%; left:-6px; font-size:14px; color:#666; transform: rotate(-90deg); display: inline-block;">✂</div><div style="position:absolute; top:50%; left:-6px; font-size:14px; color:#666; transform: rotate(-90deg); display: inline-block;">✂</div><div style="position:absolute; top:90%; left:-6px; font-size:14px; color:#666; transform: rotate(-90deg); display: inline-block;">✂</div></div>`;
  }
  const ch = d === 'dotted' ? '·' : d === 'dashed' ? '-' : '✂';
  const rowCount = isPortrait ? 52 : 36;
  const rows = Array.from({ length: rowCount }, () => `<div style="line-height:1">${ch}</div>`).join('');
  return `<div class="qp-div">${rows}</div>`;
}

function wrapPageNode(htmlString, zoomFactor, isPortrait) {
  const dims = getPageDims(isPortrait);
  const wPx = (dims.w * MM_TO_PX * zoomFactor).toFixed(1);
  const hPx = (dims.h * MM_TO_PX * zoomFactor).toFixed(1);
  return `<div class="pp-wrap" style="width:${wPx}px;height:${hPx}px;"><div class="pp" style="width:${dims.w}mm;height:${dims.h}mm;transform:scale(${zoomFactor});transform-origin:top left;">${htmlString}</div></div>`;
}

function pageCls(modeCls, isPortrait) {
  const oriCls = isPortrait ? 'ori-portrait' : 'ori-landscape';
  const langCls = S.paperLang === 'full-en' ? 'lang-en' : '';
  return `qp-page ${modeCls} ${oriCls} ${langCls}`.trim();
}

function buildMonoPageHTML(pages, isPortrait) {
  const mg = S.autoFit ? S.autoFit.margin : S.margin;
  const wmHTML = wmHtmlGenerator();
  const dims = getPageDims(isPortrait);
  const styleDims = `width:${dims.w}mm;min-height:${dims.h}mm;height:${dims.h}mm;`;
  const cls = pageCls('preview-mono', isPortrait);
  return pages
    .map((p) => {
      const h = `<div class="${cls}" style="${styleDims}"><div class="qp-set" style="padding:${mg}cm;color:#111;width:100%;">${wmHTML}<div style="position:relative;z-index:10;height:100%;">${p}</div></div></div>`;
      return wrapPageNode(h, S.zoom, isPortrait);
    })
    .join('');
}

function buildDoublePageHTML(pages, isPortrait) {
  const mg = S.autoFit ? S.autoFit.margin : S.margin;
  const wmHTML = wmHtmlGenerator();
  const divHTML = buildDivHTML(isPortrait);
  const dims = getPageDims(isPortrait);
  const styleDims = `width:${dims.w}mm;min-height:${dims.h}mm;height:${dims.h}mm;`;
  const cls = pageCls('preview-double', isPortrait);
  return pages
    .map((p) => {
      const setBlock = `<div class="qp-set" style="padding:${mg}cm;color:#111;">${wmHTML}<div style="position:relative;z-index:10;height:100%;">${p}</div></div>`;
      return wrapPageNode(`<div class="${cls}" style="${styleDims}">${setBlock}${divHTML}${setBlock}</div>`, S.zoom, isPortrait);
    })
    .join('');
}

function buildQuadPageHTML(pages, isPortrait) {
  const mg = S.autoFit ? S.autoFit.margin : S.margin;
  const wmHTML = wmHtmlGenerator();
  const dims = getPageDims(isPortrait);
  const styleDims = `width:${dims.w}mm;min-height:${dims.h}mm;height:${dims.h}mm;`;
  const cls = pageCls('preview-quad', isPortrait);
  return pages
    .map((p) => {
      const quads = [1, 2, 3, 4]
        .map((n) => `<div class="qp-set q-quad-${n}" style="padding:${mg}cm;color:#111;">${wmHTML}<div style="position:relative;z-index:10;height:100%;">${p}</div></div>`)
        .join('');
      return wrapPageNode(`<div class="${cls}" style="${styleDims}"><div class="qp-set-wrapper">${quads}</div></div>`, S.zoom, isPortrait);
    })
    .join('');
}

function buildFlowSheets(pages, isPortrait) {
  const mg = S.autoFit ? S.autoFit.margin : S.margin;
  const wmHTML = wmHtmlGenerator();
  const divHTML = buildDivHTML(isPortrait);
  const dims = getPageDims(isPortrait);
  const styleDims = `width:${dims.w}mm;min-height:${dims.h}mm;height:${dims.h}mm;`;
  const cls = pageCls('preview-flow', isPortrait);

  if (pages.length === 1) {
    _lastFlowWarnedLen = -1;
    const h = `<div class="${cls}" style="${styleDims}justify-content:flex-end;"><div class="qp-set" style="max-width:50%;padding:${mg}cm;color:#111;position:relative;">${wmHTML}<div style="position:relative;z-index:10;height:100%;">${pages[0]}</div></div></div>`;
    return wrapPageNode(h, S.zoom, isPortrait);
  }

  const paddedPages = [...pages];
  const originalLen = paddedPages.length;
  while (paddedPages.length % 4 !== 0) paddedPages.push('');
  if (originalLen > 4 && originalLen % 4 !== 0) {
    if (_lastFlowWarnedLen !== originalLen) {
      _lastFlowWarnedLen = originalLen;
      toast(`Added blank pages to complete booklet. Use 'Auto-fit' to reduce extra pages.`, 'warn', 4500);
    }
  } else {
    _lastFlowWarnedLen = -1;
  }

  const sheetCount = paddedPages.length / 2;
  const total = paddedPages.length;
  let res = '';
  for (let i = 0; i < sheetCount; i++) {
    const leftPage = i % 2 === 0 ? paddedPages[total - 1 - i] : paddedPages[i];
    const rightPage = i % 2 === 0 ? paddedPages[i] : paddedPages[total - 1 - i];
    const LBlock = `<div class="qp-set" style="padding:${mg}cm;color:#111;position:relative;">${wmHTML}<div style="position:relative;z-index:10;height:100%;">${leftPage}</div></div>`;
    const ptoHtml =
      i % 2 === 0 && total > 2
        ? `<div style="position:absolute;bottom:calc(${mg}cm - 16px);right:${mg}cm;font-size:var(--p-fsize);opacity:0.7;font-weight:normal;z-index:20;">P.T.O.</div>`
        : '';
    const RBlock = `<div class="qp-set" style="padding:${mg}cm;color:#111;position:relative;">${wmHTML}<div style="position:relative;z-index:10;height:100%;">${rightPage}</div>${ptoHtml}</div>`;
    res += wrapPageNode(`<div class="${cls}" style="${styleDims}">${LBlock}${divHTML}${RBlock}</div>`, S.zoom, isPortrait);
  }
  return res;
}

export function buildExtH(q) {
  let leftFloats = '';
  let rightFloats = '';
  let bottomH = '';

  (q.extra || []).forEach((ex) => {
    const align = ex.align || 'center';
    let style = '';
    let isFloat = false;

    if (ex.type === 'table') {
      isFloat = false;
    } else if (ex.type !== 'labeled') {
      if (align === 'right') { style = 'float:right;margin:2pt 0 4pt 8pt;max-width:55%;'; isFloat = true; }
      else if (align === 'left') { style = 'float:left;margin:2pt 8pt 4pt 0;max-width:55%;'; isFloat = true; }
      else { style = 'text-align:center;margin:4pt 0;clear:both;width:100%;display:block;'; }
    }

    let inner = '';
    const szPct = ex.size || 60;

    if (ex.type === 'image') {
      const src = getDisplayAssetUrl(ex.data);
      inner = `<img src="${esc(src)}" style="max-width:${szPct}%;max-height:36mm;object-fit:contain"/>`;
    } else if (ex.type === 'diagram' && ex.png) {
      const src = getDisplayAssetUrl(ex.png);
      inner = `<img src="${esc(src)}" style="max-width:${szPct}%;max-height:36mm;object-fit:contain"/>`;
    } else if (ex.type === 'table') {
      const alignStyle = align === 'left' ? 'margin-right:auto;' : align === 'right' ? 'margin-left:auto;' : 'margin:0 auto;';
      let t = `<table class="qp-itable" style="${alignStyle}width:${szPct}%;">`;
      ex.rows.forEach((row) => {
        t += `<tr>${row.map((c) => `<td>${renderTok(c)}</td>`).join('')}</tr>`;
      });
      t += `</table>`;
      inner = t;
    } else if (ex.type === 'labeled') {
      let pts = '';
      if (ex.pointers && ex.pointers.length > 0) {
        pts = `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(90px,1fr));gap:8px 12px;text-align:left;font-size:calc(var(--p-fsize) - 1pt);width:100%;align-content:start;">`;
        ex.pointers.forEach((p) => {
          const lbl = p.label ? esc(p.label) + ')' : '';
          pts += `<div style="display:flex;align-items:flex-end;gap:4px;white-space:nowrap;"><span>${lbl}</span><span style="flex:1;border-bottom:0.75pt solid #333;min-width:30px;display:inline-block;margin-bottom:3px;"></span></div>`;
        });
        pts += `</div>`;
      }
      const imgPart = ex.data ? `<img src="${esc(getDisplayAssetUrl(ex.data))}" style="width:100%;max-height:50mm;object-fit:contain;display:block;"/>` : '';
      if (align === 'left') {
        inner = `<div style="display:grid;grid-template-columns:${szPct}% 1fr;gap:16px;align-items:start;width:100%;margin-top:8px;"><div>${imgPart}</div><div style="padding-top:4px;">${pts}</div></div>`;
      } else if (align === 'right') {
        inner = `<div style="display:grid;grid-template-columns:1fr ${szPct}%;gap:16px;align-items:start;width:100%;margin-top:8px;"><div style="padding-top:4px;">${pts}</div><div>${imgPart}</div></div>`;
      } else {
        inner = `<div style="display:flex;flex-direction:column;gap:12px;align-items:center;width:100%;margin-top:8px;"><div style="width:${szPct}%;">${imgPart}</div><div style="width:100%;">${pts}</div></div>`;
      }
    }

    if (ex.type === 'labeled') {
      bottomH += inner;
    } else {
      const wrapper = isFloat ? `<div style="${style}">${inner}</div>` : `<div style="width:100%;margin-top:6pt;">${inner}</div>`;
      if (isFloat) {
        if (align === 'left') leftFloats += wrapper;
        else rightFloats += wrapper;
      } else {
        bottomH += wrapper;
      }
    }
  });

  return { leftFloats, rightFloats, bottom: bottomH };
}

function splitTrailingMarksBadge(rawText) {
  const s = String(rawText || '');
  const m = s.match(/^([\s\S]*?)([।?.:]|\r?\n)\s*[\(\[]([0-9০-৯]+(?:\s*\+\s*[0-9০-৯]+)*)[\)\]]\s*$/);
  if (!m) return { body: s, badge: '' };
  return {
    body: m[1] + m[2],
    badge: ` <span style="float:right;font-weight:normal;margin-left:10px;">(${esc(m[3])})</span>`
  };
}

export function buildSet(asBlocks = false) {
  const bnLbl = isBnLabels();

  const fmLabel = bnLbl ? 'পূর্ণমান' : 'Full Marks';
  const timeLabel = bnLbl ? 'সময়' : 'Time';
  const timeUnit = bnLbl ? 'মিনিট' : 'min';
  const classLabel = bnLbl ? 'শ্রেণি' : 'Class';
  const subjectLabel = bnLbl ? 'বিষয়' : 'Subject';

  const klass = esc(S.klass || '—');
  const subj = esc(S.subject || '—');
  const fm = S.fullMarks;

  const blocks = [];
  let h = `<div class="qp-title" style="font-size:14pt">${esc(S.topTitle || 'Question Paper')}</div>`;

  if ((S.subject || '').length > 26) {
    h += `<div class="qp-info" style="font-size:var(--p-fsize)"><span>${fmLabel}: ${bn(fm)}</span><span>${classLabel}: ${klass}</span><span>${timeLabel}: ${bn(S.time)} ${timeUnit}</span></div><div style="text-align:center;font-family:var(--font-tt);font-size:var(--p-fsize);padding-bottom:2pt;">${subjectLabel}: ${subj}</div>`;
  } else {
    h += `<div class="qp-info" style="font-size:var(--p-fsize)"><span>${fmLabel}: ${bn(fm)}</span><span>${classLabel}: ${klass} &nbsp;|&nbsp; ${subjectLabel}: ${subj}</span><span>${timeLabel}: ${bn(S.time)} ${timeUnit}</span></div>`;
  }

  if (S.inst) {
    h += `<div style="font-style:italic;font-size:calc(var(--p-fsize) - 0.5pt);padding-bottom:2pt;line-height:1.3">${esc(S.inst)}</div>`;
  }
  blocks.push(h);

  S.sections.forEach((sec, idx) => {
    const L = sl(idx);
    let actualCount = 0;
    for (let i = 0; i < sec.questions.length; i++) {
      actualCount++;
      if (sec.questions[i].isOrNext) i++;
    }
    const countedQ = sec.answerAny && sec.answerAny <= actualCount ? sec.answerAny : actualCount;
    const tot = (sec.mpq || 0) * countedQ;
    const mfNum = `${bn(sec.mpq)} × ${bn(countedQ)} = ${bn(tot)}`;
    const secPrefix = bnLbl ? `বিভাগ '${L}'` : `Section '${L}'`;
    const secNumPrefix = `${bn(idx + 1)}.`;
    const anyNote = sec.answerAny
      ? (bnLbl ? ` (যেকোনো ${bn(sec.answerAny)}টি)` : ` (any ${bn(sec.answerAny)})`)
      : '';

    blocks.push(
      `<div class="qp-sec-hdr" style="font-size:var(--p-fsize)">${secPrefix}</div><div class="qp-sec-row" style="font-size:var(--p-fsize)"><span>${secNumPrefix} ${esc(sec.heading)}${anyNote}</span><span>${mfNum}</span></div>`
    );

    if (!sec.questions.length) {
      blocks.push(`<div style="color:#aaa;font-size:8pt;line-height:var(--p-lh)">(no questions)</div>`);
      return;
    }

    let qCounter = 1;
    sec.questions.forEach((q, qi) => {
      const isOrChild = qi > 0 && sec.questions[qi - 1].isOrNext;
      const showOrAfter = !!(q.isOrNext && qi < sec.questions.length - 1);
      const hasTableOrLabeled = (q.extra || []).some((ex) => ex.type === 'table' || ex.type === 'labeled');
      const isSkipGap = sec.type === 'mcq' || hasTableOrLabeled;
      let gap = 0;
      if (S.ansSpace && !isSkipGap) {
        gap = sec.type === 'long' ? 80 : sec.type === 'descriptive' ? 40 : 20;
        if (sec.ansGap !== undefined && sec.ansGap !== null && sec.ansGap !== '') gap = parseInt(sec.ansGap, 10);
        if (q.ansGap !== undefined && q.ansGap !== null && q.ansGap !== '') gap = parseInt(q.ansGap, 10);
      }

      const extSig = (q.extra || []).map((ex) =>
        `${ex.type}:${ex.align || 'center'}:${ex.size || 60}:${ex.data ? getDisplayAssetUrl(ex.data) : ''}:${ex.png ? getDisplayAssetUrl(ex.png) : ''}:${ex.rows ? ex.rows.map((r) => r.join('\x02')).join('\x03') : ''}:${ex.pointers ? ex.pointers.map((p) => p.label).join('\x02') : ''}`
      ).join(',');
      const qCacheKey = [
        globalThis.katex ? 1 : 0,
        bnLbl ? 1 : 0,
        sec.type,
        sec.os || 'bn',
        qCounter,
        isOrChild ? 1 : 0,
        showOrAfter ? 1 : 0,
        gap,
        q.text || '',
        (q.options || []).join('\x01'),
        q.img ? getDisplayAssetUrl(q.img) : '',
        q.imgSize || 60,
        q.imgAlign || 'right',
        extSig
      ].join('\x00');

      let blockHtml = _qBlockCache.get(qCacheKey);
      if (blockHtml !== undefined) {
        _qBlockCache.delete(qCacheKey);
        _qBlockCache.set(qCacheKey, blockHtml);
      } else {
        const numStr = `${bn(qCounter)})`;
        const numH = `<div style="flex-shrink:0;font-weight:normal;margin-right:4pt;line-height:var(--p-lh);${isOrChild ? 'opacity:0;' : ''}">${numStr}</div>`;

        // Strip accidental duplicate leading numbers (decimals protected) and extract trailing marks BEFORE KaTeX HTML
        const stripped = stripLeadingQNum(q.text);
        const { body, badge } = splitTrailingMarksBadge(stripped);
        const renderedText = renderTok(body) + badge;

        const qTextHtml = `<div class="qp-q-text">${renderedText}</div>`;
        let oph = '', bottomHtml = '', leftHtml = '', rightHtml = '';

        if (sec.type === 'mcq') {
          const opts = (q.options || ['', '', '', '']).slice(0, 4);
          let maxVisualLen = 0;
          opts.forEach((o) => {
            const visLen = stripMarkupLength(o);
            if (visLen > maxVisualLen) maxVisualLen = visLen;
          });

          const ls = sec.os === 'en' ? EN_O : BN_O;
          const optsHtml = opts.map((opt, i) => `<span>(${ls[i]}) ${renderTok(opt)}</span>`).join('');

          if (maxVisualLen <= 13) oph = `<div class="qp-q-mcq-opts" style="margin-left:18pt;">${optsHtml}</div>`;
          else if (maxVisualLen <= 25) oph = `<div class="qp-q-mcq-opts g2" style="margin-left:18pt;">${optsHtml}</div>`;
          else oph = `<div class="qp-q-mcq-opts g1" style="margin-left:18pt;">${optsHtml}</div>`;

          if (q.img) {
            const iH = `<img src="${esc(getDisplayAssetUrl(q.img))}" style="max-width:100%;max-height:40mm;object-fit:contain;"/>`;
            if (q.imgAlign === 'left') leftHtml += `<div style="width:${q.imgSize || 60}%;">${iH}</div>`;
            else if (q.imgAlign === 'center') bottomHtml += `<div style="text-align:center;width:100%;margin-top:4pt;">${iH}</div>`;
            else rightHtml += `<div style="width:${q.imgSize || 60}%;text-align:right;">${iH}</div>`;
          }
        }

        const ext = buildExtH(q);
        leftHtml += ext.leftFloats;
        rightHtml += ext.rightFloats;
        bottomHtml += ext.bottom;

        let mainBlock = `<div style="display:flex;flex-direction:row;align-items:flex-start;width:100%;">${numH}<div style="flex:1;display:flex;flex-direction:row;gap:8pt;min-width:0;">`;
        if (leftHtml) mainBlock += `<div style="flex-shrink:0;max-width:55%;overflow:hidden;">${leftHtml}</div>`;
        mainBlock += qTextHtml;
        if (rightHtml) mainBlock += `<div style="flex-shrink:0;max-width:55%;overflow:hidden;">${rightHtml}</div>`;
        mainBlock += `</div></div>`;

        const spaceH = gap > 0 ? `<div style="height:${gap}mm;width:100%"></div>` : '';
        const qHTML = `<div class="qp-q">${mainBlock}${oph}${bottomHtml}${spaceH}</div>`;
        const orH = showOrAfter
          ? `<div style="text-align:center;font-weight:bold;margin:2pt 0;font-size:calc(var(--p-fsize) - 1pt)">${bnLbl ? 'অথবা' : 'OR'}</div>`
          : '';
        blockHtml = `<div style="font-size:var(--p-fsize);line-height:var(--p-lh)">${qHTML + orH}</div>`;
        if (_qBlockCache.size >= Q_CACHE_MAX) {
          const oldest = _qBlockCache.keys().next().value;
          _qBlockCache.delete(oldest);
        }
        _qBlockCache.set(qCacheKey, blockHtml);
      }

      blocks.push(blockHtml);

      if (!q.isOrNext) qCounter++;
    });
  });

  return asBlocks ? blocks : blocks.join('');
}

async function waitForUndecodedImages(el) {
  const imgs = Array.from(el.querySelectorAll('img')).filter((img) => {
    const src = img.getAttribute('src') || '';
    return src && !_decodedUrls.has(src);
  });
  if (!imgs.length) return false;
  await Promise.all(
    imgs.map((img) => {
      const src = img.getAttribute('src') || '';
      const mark = () => { if (src) _decodedUrls.add(src); };
      if (img.complete && img.naturalWidth > 0) {
        return img.decode ? img.decode().catch(() => {}).finally(mark) : Promise.resolve().finally(mark);
      }
      return new Promise((res) => {
        const done = () => { mark(); res(); };
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
        setTimeout(done, 400);
      });
    })
  );
  return true;
}

function getLayoutMetrics(isPortrait) {
  const curMg = S.autoFit ? S.autoFit.margin : S.margin;
  const pDims = getPageDims(isPortrait);
  let usableW, availH_PX;
  if (S.viewMode === 'mono') {
    usableW = `calc(${pDims.w}mm - ${curMg * 2}cm)`;
    availH_PX = Math.round(pDims.h * MM_TO_PX) - curMg * 37.795275591 * 2 - 14;
  } else if (S.viewMode === 'double' || S.viewMode === 'flow') {
    usableW = `calc((${pDims.w}mm - 1.2cm) / 2 - ${curMg * 2}cm)`;
    availH_PX = Math.round(pDims.h * MM_TO_PX) - curMg * 37.795275591 * 2 - 14;
  } else {
    // Quad mode uses a pure 50%×50% grid with NO 1.2cm divider
    usableW = `calc(${pDims.w}mm / 2 - ${curMg * 2}cm)`;
    availH_PX = Math.round((pDims.h / 2) * MM_TO_PX) - curMg * 37.795275591 * 2 - 14;
  }
  return { usableW, availH_PX, pDims, curMg };
}

function buildContentCacheKey(usableW, availH_PX, curFs, curLh, curMg, isPortrait) {
  // Fast signature without serializing raw base64 image data
  const secSig = S.sections.map((s) =>
    `${s.id}|${s.type}|${s.heading}|${s.mpq}|${s.os}|${s.answerAny}|${s.ansGap}|${s.questions.map((q) =>
      `${q.id}:${q.text}:${(q.options || []).join('\x01')}:${q.isOrNext ? 1 : 0}:${q.img ? getDisplayAssetUrl(q.img) : ''}:${q.imgSize}:${q.imgAlign}:${q.ansGap}:${(q.extra || []).map((ex) =>
        `${ex.type}:${ex.align}:${ex.size}:${ex.data ? getDisplayAssetUrl(ex.data) : ''}:${ex.png ? getDisplayAssetUrl(ex.png) : ''}:${ex.rows ? ex.rows.map((r) => r.join('\x02')).join('\x03') : ''}:${ex.pointers ? ex.pointers.map((p) => p.label).join('\x02') : ''}`
      ).join(',')}`
    ).join(';')}`
  ).join('#');
  return [
    S.topTitle, S.klass, S.subject, S.time, S.inst, S.fullMarks, S.paperLang, S.ansSpace ? 1 : 0,
    S.pageSize, isPortrait ? 'p' : 'l', usableW, Math.round(availH_PX), curFs, curLh, curMg, secSig
  ].join('||');
}

function packMeasuredBlocks(blocks, heights, availH_PX) {
  const logicalPages = [];
  let currentHTML = '';
  let currentH = 0;
  for (let i = 0; i < blocks.length; i++) {
    const isSecHdr = blocks[i].includes('qp-sec-hdr');
    const hasNextQ = isSecHdr && i + 1 < blocks.length && !blocks[i + 1].includes('qp-sec-hdr');
    const chunk = hasNextQ ? blocks[i] + blocks[i + 1] : blocks[i];
    const chunkH = hasNextQ ? (heights[i] || 0) + (heights[i + 1] || 0) : (heights[i] || 0);

    if (currentH + chunkH > availH_PX && currentHTML !== '') {
      logicalPages.push(currentHTML);
      currentHTML = chunk;
      currentH = chunkH;
    } else {
      currentHTML += chunk;
      currentH += chunkH;
    }
    if (hasNextQ) i++;
  }
  if (currentHTML) logicalPages.push(currentHTML);
  return logicalPages;
}

function paginateBlocksBatched(blocks, measDiv, availH_PX) {
  // Single batched DOM write + single batched height read (1 reflow instead of N reflows)
  measDiv.innerHTML = blocks.map((b) => `<div class="__mb" style="display:flow-root;">${b}</div>`).join('');
  const children = measDiv.children;
  const heights = new Array(children.length);
  for (let i = 0; i < children.length; i++) {
    heights[i] = children[i].getBoundingClientRect().height;
  }
  return packMeasuredBlocks(blocks, heights, availH_PX);
}

let _katexLoading = false;
function paperNeedsKatex() {
  for (const sec of S.sections || []) {
    for (const q of sec.questions || []) {
      if (hasMathMarkup(q.text)) return true;
      for (const opt of q.options || []) {
        if (hasMathMarkup(opt)) return true;
      }
      for (const ex of q.extra || []) {
        if (ex.rows) {
          for (const r of ex.rows) {
            for (const c of r) if (hasMathMarkup(c)) return true;
          }
        }
      }
    }
  }
  return false;
}

export async function render() {
  const seq = ++_renderSeq;
  const vp = $('preview-vp');
  if (!vp) return;
  if (!globalThis.katex && !_katexLoading && paperNeedsKatex()) {
    _katexLoading = true;
    loadKatex()
      .then(() => {
        _katexLoading = false;
        _tokCache.clear();
        invalidateRenderCache();
        renderNow();
      })
      .catch(() => { _katexLoading = false; });
  }
  try {
    const has = S.sections.length > 0 || S.subject || S.klass || (S.topTitle && S.topTitle.trim().length > 0);
    if (!has) {
      clearSpinner(vp);
      vp.innerHTML = `<div class="empty-ph" id="ph"><div class="ei">📄</div>Fill in exam info and add sections<br>to see the live preview here.</div>`;
      _pageCache.key = null;
      _pageCache.pages = [];
      checkFit(0);
      return;
    }

    const curFs = S.autoFit ? S.autoFit.fontSize : S.fontSize;
    const curLh = S.autoFit ? S.autoFit.lineHeight : S.lineHeight;
    const isPortrait = getActiveOrient() === 'portrait';
    const { usableW, availH_PX, curMg } = getLayoutMetrics(isPortrait);
    const cacheKey = buildContentCacheKey(usableW, availH_PX, curFs, curLh, curMg, isPortrait);

    let logicalPages = _pageCache.pages;
    if (_pageCache.key !== cacheKey) {
      let measDiv = document.getElementById('__meas__rv');
      if (!measDiv) {
        measDiv = document.createElement('div');
        measDiv.id = '__meas__rv';
        measDiv.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;top:-9999px;left:0;overflow:hidden;';
        document.body.appendChild(measDiv);
      }
      measDiv.style.width = usableW;
      measDiv.style.fontFamily = S.paperLang === 'full-en' ? "'Times New Roman', 'Liberation Serif', Georgia, var(--font-bn)" : 'var(--font-bn)';
      measDiv.style.fontSize = curFs + 'pt';
      measDiv.style.lineHeight = curLh;
      measDiv.style.padding = '0';

      const blocks = buildSet(true);
      const hasImages = blocks.some((b) => b.includes('<img'));
      if (hasImages) {
        measDiv.innerHTML = blocks.map((b) => `<div class="__mb" style="display:flow-root;">${b}</div>`).join('');
        const waited = await waitForUndecodedImages(measDiv);
        if (seq !== _renderSeq) {
          clearSpinner(vp);
          return;
        }
        if (!waited) {
          // Already decoded — measure immediately without rebuilding measDiv
          const children = measDiv.children;
          const heights = new Array(children.length);
          for (let i = 0; i < children.length; i++) heights[i] = children[i].getBoundingClientRect().height;
          logicalPages = packMeasuredBlocks(blocks, heights, availH_PX);
        } else {
          logicalPages = paginateBlocksBatched(blocks, measDiv, availH_PX);
        }
      } else {
        logicalPages = paginateBlocksBatched(blocks, measDiv, availH_PX);
      }

      if (seq !== _renderSeq) {
        clearSpinner(vp);
        return;
      }
      _pageCache.key = cacheKey;
      _pageCache.pages = logicalPages;
    }

    let renderedHTML = '';
    if (S.viewMode === 'mono') renderedHTML = buildMonoPageHTML(logicalPages, isPortrait);
    else if (S.viewMode === 'double') renderedHTML = buildDoublePageHTML(logicalPages, isPortrait);
    else if (S.viewMode === 'quad') renderedHTML = buildQuadPageHTML(logicalPages, isPortrait);
    else if (S.viewMode === 'flow') renderedHTML = buildFlowSheets(logicalPages, isPortrait);

    if (seq !== _renderSeq) {
      clearSpinner(vp);
      return;
    }

    vp.innerHTML = renderedHTML;
    attachWatermarkErrorGuards(vp);
    clearSpinner(vp);

    if (_pendingPasteReveal) {
      _pendingPasteReveal = false;
      triggerPasteStageAnimation(vp);
    }

    _lastViewMode = S.viewMode;
    _lastZoom = S.zoom;
    checkFit(logicalPages.length);
  } catch (error) {
    console.error('Rendering Error:', error);
    clearSpinner(vp);
    vp.innerHTML = `<div style="color:var(--red);padding:40px;font-family:monospace;">Render Error: ${esc(error.message)}</div>`;
  }
}

export async function runAutoFit() {
  let mDiv = document.getElementById('__meas');
  if (!mDiv) {
    mDiv = document.createElement('div');
    mDiv.id = '__meas';
    mDiv.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;top:-9999px;left:0;overflow:hidden;';
    document.body.appendChild(mDiv);
  }

  const isPortrait = getActiveOrient() === 'portrait';
  const pDims = getPageDims(isPortrait);
  const pageH_PX = pDims.h * MM_TO_PX;
  const maxAvailH = S.viewMode === 'quad' ? pageH_PX / 2 : pageH_PX;
  const baseFs = S.fontSize, baseLh = S.lineHeight, baseMg = S.margin;
  const fsMin = 7, fsMax = 15, lhMin = 0.8, lhMax = 1.75, mgMin = 0.0;

  mDiv.innerHTML = buildSet();
  await waitForUndecodedImages(mDiv);

  const measure = (f, l, m) => {
    const colW =
      S.viewMode === 'mono'
        ? `calc(${pDims.w}mm - ${m * 2}cm)`
        : S.viewMode === 'quad'
        ? `calc(${pDims.w}mm / 2 - ${m * 2}cm)`
        : `calc((${pDims.w}mm - 1.2cm) / 2 - ${m * 2}cm)`;
    mDiv.style.width = colW;
    mDiv.style.padding = '0';
    mDiv.style.fontFamily = S.paperLang === 'full-en' ? "'Times New Roman', 'Liberation Serif', Georgia, var(--font-bn)" : 'var(--font-bn)';
    mDiv.style.fontSize = f + 'pt';
    mDiv.style.lineHeight = l;
    mDiv.style.setProperty('--p-fsize', f + 'pt');
    mDiv.style.setProperty('--p-lh', String(l));
    const availH = maxAvailH - m * 37.795275591 * 2 - 14;
    return { h: mDiv.scrollHeight, fits: mDiv.scrollHeight <= availH, availH };
  };

  // Already fits at current settings
  if (measure(baseFs, baseLh, baseMg).fits) {
    applyAutoFit(baseFs, baseLh, baseMg);
    return;
  }

  // Step 1: Binary search line-height while keeping font size & margin
  let lo = Math.round(lhMin * 20), hi = Math.round(baseLh * 20), bestLh = null;
  if (measure(baseFs, lhMin, baseMg).fits) {
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const lh = +(mid / 20).toFixed(2);
      if (measure(baseFs, lh, baseMg).fits) { bestLh = lh; lo = mid + 1; }
      else hi = mid - 1;
    }
    applyAutoFit(baseFs, bestLh ?? lhMin, baseMg);
    return;
  }

  // Step 2: Binary search font size at minimum line-height
  let fLo = fsMin * 2, fHi = Math.round(baseFs * 2), bestFs = null;
  if (measure(fsMin, lhMin, baseMg).fits) {
    while (fLo <= fHi) {
      const mid = (fLo + fHi) >> 1;
      const fs = +(mid / 2).toFixed(1);
      if (measure(fs, lhMin, baseMg).fits) { bestFs = fs; fLo = mid + 1; }
      else fHi = mid - 1;
    }
    applyAutoFit(bestFs ?? fsMin, lhMin, baseMg);
    return;
  }

  // Step 3: Binary search margin at minimum font size & line-height
  let mLo = Math.round(mgMin * 10), mHi = Math.round(baseMg * 10), bestMg = null;
  if (measure(fsMin, lhMin, mgMin).fits) {
    while (mLo <= mHi) {
      const mid = (mLo + mHi) >> 1;
      const mg = +(mid / 10).toFixed(1);
      if (measure(fsMin, lhMin, mg).fits) { bestMg = mg; mLo = mid + 1; }
      else mHi = mid - 1;
    }
    applyAutoFit(fsMin, lhMin, bestMg ?? mgMin);
    return;
  }

  // Content genuinely exceeds 1 page: choose a readable fill factor
  const res = measure(fsMin, lhMin, mgMin);
  const approxPages = Math.max(2, Math.ceil(res.h / Math.max(1, res.availH)));
  const finalFs = Math.min(fsMax, Math.max(fsMin, baseFs));
  const finalLh = Math.min(lhMax, Math.max(lhMin, baseLh));
  applyAutoFit(finalFs, finalLh, baseMg, false);
  toast(`Content needs ~${approxPages} pages — keeping readable size.`, 'warn');
}

function applyAutoFit(fs, lh, mg, showSuccessToast = true) {
  S.autoFit = { fontSize: fs, lineHeight: lh, margin: mg };
  if ($('s-fs')) { $('s-fs').value = fs; $('s-fs-v').textContent = fs + ' pt'; }
  if ($('s-lh')) { $('s-lh').value = lh; $('s-lh-v').textContent = lh.toFixed(2); }
  if ($('s-mg')) { $('s-mg').value = mg * 10; $('s-mg-v').textContent = mg.toFixed(1) + ' cm'; }
  applyVars();
  showAutoFitBtn();
  renderNow();
  if (showSuccessToast) {
    toast(`Auto-fit: ${fs}pt · LH ${lh.toFixed(2)} · ${mg.toFixed(1)}cm`, 'success');
  }
}
