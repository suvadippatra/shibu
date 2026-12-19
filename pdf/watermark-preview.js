/* On-demand PDF.js preview renderer for PDF Watermark Cleaner.
 * Supports:
 *   - "page" mode: full PDF page with spotlight scrim + padded highlight box(es)
 *   - "isolated" mode: non-mutating single-page pdf-lib clone showing only the target item/layer
 *
 * Uses local ./libs/pdf.min.mjs and ./libs/pdf.worker.min.mjs (zero external CDN calls).
 */

const LRU_MAX = 12;

export function createWatermarkPreviewer(engine) {
  let pdfjsPromise = null;
  let sourceBytes = null;
  let mainDocPromise = null;
  let mainDoc = null;
  const cache = new Map(); // cacheKey -> result object
  const activeTasks = new Map(); // slot -> PDF.js RenderTask

  function cancelTask(slot) {
    const t = activeTasks.get(slot);
    if (t && typeof t.cancel === 'function') {
      try { t.cancel(); } catch (_) {}
    }
    activeTasks.delete(slot);
  }

  function cancelAllTasks() {
    for (const slot of Array.from(activeTasks.keys())) cancelTask(slot);
  }

  async function getPdfJs() {
    if (!pdfjsPromise) {
      pdfjsPromise = import('../libs/pdf.min.mjs').then((mod) => {
        if (mod.GlobalWorkerOptions) {
          mod.GlobalWorkerOptions.workerSrc = new URL('../libs/pdf.worker.min.mjs', import.meta.url).toString();
        }
        return mod;
      });
    }
    return pdfjsPromise;
  }

  async function getMainDoc() {
    if (!sourceBytes) throw new Error('No PDF loaded for preview.');
    if (!mainDocPromise) {
      mainDocPromise = (async () => {
        const pdfjs = await getPdfJs();
        // Copy bytes before passing to PDF.js because the worker transfers/detaches the buffer
        const doc = await pdfjs.getDocument({
          data: sourceBytes.slice(),
          useSystemFonts: true,
        }).promise;
        mainDoc = doc;
        return doc;
      })();
    }
    return mainDocPromise;
  }

  function cacheGet(k) {
    if (!cache.has(k)) return null;
    const val = cache.get(k);
    cache.delete(k);
    cache.set(k, val);
    return val;
  }

  function cacheSet(k, val) {
    if (cache.has(k)) cache.delete(k);
    cache.set(k, val);
    while (cache.size > LRU_MAX) {
      const oldest = cache.keys().next().value;
      cache.delete(oldest);
    }
  }

  function destroyMainDoc() {
    const doc = mainDoc;
    mainDoc = null;
    mainDocPromise = null;
    if (doc && typeof doc.destroy === 'function') {
      try { doc.destroy(); } catch (_) {}
    }
  }

  function setSource(bytes) {
    cancelAllTasks();
    destroyMainDoc();
    cache.clear();
    sourceBytes = bytes ? new Uint8Array(bytes) : null;
  }

  function clear() {
    cancelAllTasks();
    destroyMainDoc();
    cache.clear();
    sourceBytes = null;
  }

  function padRect(x, y, w, h, minDim = 12, pad = 4) {
    let rx = x - pad;
    let ry = y - pad;
    let rw = w + pad * 2;
    let rh = h + pad * 2;
    if (rw < minDim) {
      rx -= (minDim - rw) / 2;
      rw = minDim;
    }
    if (rh < minDim) {
      ry -= (minDim - rh) / 2;
      rh = minDim;
    }
    return [rx, ry, rw, rh];
  }

  function shapesForItems(items, viewport, dpr) {
    const shapes = [];
    for (const it of items) {
      if (it.quad && it.quad.length === 4) {
        const pts = it.quad.map(([px, py]) => {
          const [vx, vy] = viewport.convertToViewportPoint(px, py);
          return [vx * dpr, vy * dpr];
        });
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const [x, y] of pts) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
        const pad = 4 * dpr;
        if (maxX - minX < 10 * dpr || maxY - minY < 10 * dpr) {
          const [rx, ry, rw, rh] = padRect(minX, minY, maxX - minX, maxY - minY, 14 * dpr, pad);
          shapes.push({ type: 'rect', x: rx, y: ry, w: rw, h: rh });
        } else {
          // Slightly expand quad away from its centroid so text/image borders stay visible
          const cx = pts.reduce((s, p) => s + p[0], 0) / 4;
          const cy = pts.reduce((s, p) => s + p[1], 0) / 4;
          const exp = pts.map(([x, y]) => {
            const dx = x - cx;
            const dy = y - cy;
            const len = Math.hypot(dx, dy) || 1;
            return [x + (dx / len) * pad, y + (dy / len) * pad];
          });
          shapes.push({ type: 'poly', pts: exp });
        }
      } else if (it.bounds && it.bounds.length === 4) {
        const r = viewport.convertToViewportRectangle(it.bounds);
        const minX = Math.min(r[0], r[2]) * dpr;
        const maxX = Math.max(r[0], r[2]) * dpr;
        const minY = Math.min(r[1], r[3]) * dpr;
        const maxY = Math.max(r[1], r[3]) * dpr;
        const [rx, ry, rw, rh] = padRect(minX, minY, maxX - minX, maxY - minY, 14 * dpr, 4 * dpr);
        shapes.push({ type: 'rect', x: rx, y: ry, w: rw, h: rh });
      }
    }
    return shapes;
  }

  function traceShape(ctx, sh) {
    if (sh.type === 'rect') {
      ctx.rect(sh.x, sh.y, sh.w, sh.h);
    } else if (sh.type === 'poly' && sh.pts.length) {
      ctx.moveTo(sh.pts[0][0], sh.pts[0][1]);
      for (let i = 1; i < sh.pts.length; i++) ctx.lineTo(sh.pts[i][0], sh.pts[i][1]);
      ctx.closePath();
    }
  }

  function drawSpotlightOverlay(ctx, width, height, shapes, dpr) {
    if (!shapes.length) return;
    // Soft scrim everywhere except the target cutout(s)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    for (const sh of shapes) traceShape(ctx, sh);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.30)';
    ctx.fill('evenodd');
    ctx.restore();

    // High-contrast double stroke (light halo + amber core) so marks pop on white & dark PDFs
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const sh of shapes) {
      ctx.beginPath();
      traceShape(ctx, sh);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = 4.5 * dpr;
      ctx.stroke();
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2.2 * dpr;
      ctx.stroke();
    }
    ctx.restore();
  }

  async function renderOnPage(pageIndex, items, targetWidth, slot = 'page') {
    cancelTask(slot);
    const doc = await getMainDoc();
    const page = await doc.getPage(pageIndex + 1);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const baseVp = page.getViewport({ scale: 1 });
    const cssW = Math.min(Math.max(targetWidth || 560, 260), 760);
    const scale = cssW / baseVp.width;
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width * dpr));
    canvas.height = Math.max(1, Math.round(viewport.height * dpr));
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const task = page.render({
      canvasContext: ctx,
      viewport,
      annotationMode: 2, // ENABLE: show stamp/note annotations
    });
    activeTasks.set(slot, task);
    try {
      await task.promise;
    } finally {
      if (activeTasks.get(slot) === task) activeTasks.delete(slot);
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const shapes = shapesForItems(items, viewport, dpr);
    drawSpotlightOverlay(ctx, canvas.width, canvas.height, shapes, dpr);

    return {
      dataUrl: canvas.toDataURL('image/png'),
      width: Math.round(viewport.width),
      height: Math.round(viewport.height),
      hasVisibleInk: items.some((it) => !it.invisible),
      boxCount: shapes.length,
      pageSizePt: { w: Math.round(baseVp.width), h: Math.round(baseVp.height) },
    };
  }

  async function renderIsolated(pageIndex, itemIds, layerOcgRef, targetWidth, slot = 'isolated') {
    if (!sourceBytes) throw new Error('No PDF loaded for preview.');
    cancelTask(slot);
    const pdfjs = await getPdfJs();
    const iso = await engine.buildIsolatedPagePdf(sourceBytes, {
      pageIndex,
      itemIds,
      layerOcgRef,
    });

    let isoDoc = null;
    try {
      isoDoc = await pdfjs.getDocument({
        data: iso.bytes.slice(),
        useSystemFonts: true,
      }).promise;
      const page = await isoDoc.getPage(1);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const baseVp = page.getViewport({ scale: 1 });
      const cssW = Math.min(Math.max(targetWidth || 560, 260), 760);
      const scale = cssW / baseVp.width;
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width * dpr));
      canvas.height = Math.max(1, Math.round(viewport.height * dpr));
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const task = page.render({
        canvasContext: ctx,
        viewport,
        background: 'rgba(0,0,0,0)',
        annotationMode: 2,
      });
      activeTasks.set(slot, task);
      try {
        await task.promise;
      } finally {
        if (activeTasks.get(slot) === task) activeTasks.delete(slot);
      }

      return {
        dataUrl: canvas.toDataURL('image/png'),
        width: Math.round(viewport.width),
        height: Math.round(viewport.height),
        hasVisibleInk: iso.hasVisibleInk,
        boxCount: iso.keptCount,
        pageSizePt: { w: Math.round(baseVp.width), h: Math.round(baseVp.height) },
      };
    } finally {
      if (isoDoc && typeof isoDoc.destroy === 'function') {
        try { isoDoc.destroy(); } catch (_) {}
      }
    }
  }

  async function renderPreview({ key, pageIndex, mode = 'page', items = [], itemIds = [], layerOcgRef = '', targetWidth = 560 }) {
    const bucket = Math.round((targetWidth || 560) / 80) * 80;
    const ck = `${key}|${pageIndex}|${mode}|${bucket}`;
    const hit = cacheGet(ck);
    if (hit) return hit;

    const slot = mode === 'isolated' ? 'isolated' : 'page';
    const result =
      mode === 'isolated'
        ? await renderIsolated(pageIndex, itemIds, layerOcgRef, bucket, slot)
        : await renderOnPage(pageIndex, items, bucket, slot);
    cacheSet(ck, result);
    return result;
  }

  return {
    setSource,
    clear,
    renderPreview,
  };
}
