/* Site-wide preferences, custom font loader (IndexedDB), Manim-style animation helpers, and page transitions */

export const SUITE_LAST_UPDATED = 'December 19, 2026';
export const SUITE_VERSION = 'v17';

const PREFS_KEY = 'shibu_site_prefs';
const FONT_DB_NAME = 'shibu_fonts_db';
const FONT_STORE = 'fonts';

export function getSitePrefs() {
  const defaults = { animations: true, hasCustomFonts: false };
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return defaults;
    return { ...defaults, ...JSON.parse(raw) };
  } catch (_) {
    return defaults;
  }
}

export function saveSitePrefs(patch) {
  const next = { ...getSitePrefs(), ...patch };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch (_) {}
  applyAnimPref(next.animations);
  return next;
}

export function animationsEnabled() {
  if (typeof document === 'undefined') return false;
  if (document.documentElement.dataset.anim === 'off') return false;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  return true;
}

export function applyAnimPref(enabled) {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.anim = enabled ? 'on' : 'off';
}

/* IndexedDB helpers for custom uploaded fonts */
const PRIMARY_FONT_SLOTS = {
  bn: { family: 'ShibuCustomBN', cssVar: '--font-bn', fallback: "'Tiro Bangla', 'Times New Roman', serif" },
  tt: { family: 'ShibuCustomTT', cssVar: '--font-tt', fallback: "'DM Serif Text', Georgia, serif" },
  ui: { family: 'ShibuCustomUI', cssVar: '--font-ui', fallback: "'Plus Jakarta Sans', system-ui, sans-serif" }
};
const _loadedFontFaces = new Map();
const _loadedFontStacks = new Map();

function fontFamilyForSlot(slot) {
  if (PRIMARY_FONT_SLOTS[slot]) return PRIMARY_FONT_SLOTS[slot].family;
  return 'ShibuCustom_' + String(slot || 'paper').replace(/[^a-zA-Z0-9_]/g, '_');
}

function fontStackForSlot(slot) {
  const fam = fontFamilyForSlot(slot);
  if (PRIMARY_FONT_SLOTS[slot]) return `'${fam}', ${PRIMARY_FONT_SLOTS[slot].fallback}`;
  return `'${fam}', 'Tiro Bangla', 'Times New Roman', serif`;
}

function openFontDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
    const req = indexedDB.open(FONT_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(FONT_STORE)) db.createObjectStore(FONT_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getAllCustomFontRecords() {
  try {
    const db = await openFontDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(FONT_STORE, 'readonly');
      const store = tx.objectStore(FONT_STORE);
      const out = [];
      const req = store.openCursor();
      req.onsuccess = (e) => {
        const cur = e.target.result;
        if (!cur) return resolve(out);
        const val = cur.value || {};
        out.push({
          slot: String(cur.key),
          name: val.name || String(cur.key),
          buffer: val.buffer || null,
          updatedAt: Number(val.updatedAt) || 0
        });
        cur.continue();
      };
      req.onerror = () => resolve(out);
    });
  } catch (_) {
    return [];
  }
}

export async function listCustomFonts() {
  const records = await getAllCustomFontRecords();
  const order = { bn: 0, tt: 1, ui: 2 };
  return records
    .filter((r) => Boolean(r.buffer))
    .map((r) => ({
      slot: r.slot,
      name: r.name,
      family: fontFamilyForSlot(r.slot),
      cssStack: fontStackForSlot(r.slot),
      isPrimary: Boolean(PRIMARY_FONT_SLOTS[r.slot]),
      updatedAt: r.updatedAt
    }))
    .sort((a, b) => {
      const oa = order[a.slot] ?? 99;
      const ob = order[b.slot] ?? 99;
      if (oa !== ob) return oa - ob;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
}

export function getFontFamilyForSlot(slot) {
  if (!slot) return '';
  return _loadedFontStacks.get(String(slot)) || '';
}

export async function saveCustomFont(slot, name, arrayBuffer) {
  const actualSlot =
    !slot || slot === 'extra'
      ? `extra_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
      : String(slot);
  const db = await openFontDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(FONT_STORE, 'readwrite');
    tx.objectStore(FONT_STORE).put({ name, buffer: arrayBuffer, updatedAt: Date.now() }, actualSlot);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  saveSitePrefs({ hasCustomFonts: true });
  await applyCustomFonts();
  try { window.dispatchEvent(new CustomEvent('shibu:fonts-changed', { detail: { slot: actualSlot, name } })); } catch (_) {}
  return { slot: actualSlot, name, family: fontFamilyForSlot(actualSlot), cssStack: fontStackForSlot(actualSlot) };
}

export async function getCustomFontMeta(slot) {
  try {
    const db = await openFontDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(FONT_STORE, 'readonly');
      const req = tx.objectStore(FONT_STORE).get(slot);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch (_) {
    return null;
  }
}

export async function clearCustomFont(slot) {
  try {
    const db = await openFontDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(FONT_STORE, 'readwrite');
      tx.objectStore(FONT_STORE).delete(slot);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (_) {}
  const prevFace = _loadedFontFaces.get(String(slot));
  if (prevFace && typeof document !== 'undefined' && document.fonts) {
    try { document.fonts.delete(prevFace); } catch (_) {}
  }
  _loadedFontFaces.delete(String(slot));
  _loadedFontStacks.delete(String(slot));
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    if (PRIMARY_FONT_SLOTS[slot]) root.style.removeProperty(PRIMARY_FONT_SLOTS[slot].cssVar);
  }
  const remaining = await listCustomFonts();
  saveSitePrefs({ hasCustomFonts: remaining.length > 0 });
  try { window.dispatchEvent(new CustomEvent('shibu:fonts-changed', { detail: { slot, cleared: true } })); } catch (_) {}
}

export async function applyCustomFonts() {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined' || !document.fonts) return [];
  const records = await getAllCustomFontRecords();
  for (const rec of records) {
    if (!rec.buffer) continue;
    const family = fontFamilyForSlot(rec.slot);
    const stack = fontStackForSlot(rec.slot);
    try {
      const prevFace = _loadedFontFaces.get(rec.slot);
      if (prevFace) {
        try { document.fonts.delete(prevFace); } catch (_) {}
      }
      const bufCopy = rec.buffer instanceof ArrayBuffer ? rec.buffer.slice(0) : rec.buffer;
      const face = new FontFace(family, bufCopy);
      const loaded = await face.load();
      document.fonts.add(loaded);
      _loadedFontFaces.set(rec.slot, loaded);
      _loadedFontStacks.set(rec.slot, stack);
      if (PRIMARY_FONT_SLOTS[rec.slot]) {
        document.documentElement.style.setProperty(PRIMARY_FONT_SLOTS[rec.slot].cssVar, stack);
      }
    } catch (_) {}
  }
  return records;
}

const WM_TEMPLATE_CACHE = 'shibu-wm-template-v1';

export async function clearExtraCaches({ includeTemplates = false } = {}) {
  let deletedCount = 0;
  if ('caches' in window) {
    const keys = await caches.keys();
    for (const k of keys) {
      if (!includeTemplates && k === WM_TEMPLATE_CACHE) continue;
      if (await caches.delete(k)) deletedCount++;
    }
  }
  if (includeTemplates) {
    try { localStorage.removeItem('shibu_offline_enabled'); } catch (_) {}
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const r of regs) await r.unregister();
      }
    } catch (_) {}
  } else {
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const r of regs) await r.update();
      }
    } catch (_) {}
  }
  return deletedCount;
}

function sendSwCacheAll(worker) {
  return new Promise((resolve) => {
    if (!worker) return resolve(false);
    const ch = new MessageChannel();
    const timer = setTimeout(() => resolve(false), 15000);
    ch.port1.onmessage = (e) => {
      clearTimeout(timer);
      resolve(Boolean(e.data && e.data.ok));
    };
    worker.postMessage({ type: 'CACHE_ALL' }, [ch.port2]);
  });
}

export async function refreshAppFromServer() {
  const deleted = await clearExtraCaches({ includeTemplates: false });
  let updated = false;
  let recached = false;
  let offlineEnabled = false;
  try {
    offlineEnabled = localStorage.getItem('shibu_offline_enabled') === '1';
  } catch (_) {}

  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      for (const reg of regs) {
        try { await reg.update(); } catch (_) {}
        const waiting = reg.waiting;
        if (waiting) {
          waiting.postMessage({ type: 'SKIP_WAITING' });
          updated = true;
        } else if (reg.installing) {
          updated = true;
          await new Promise((resolve) => {
            const w = reg.installing;
            if (!w) return resolve();
            const timer = setTimeout(resolve, 2500);
            w.addEventListener('statechange', () => {
              if (w.state === 'installed' || w.state === 'activated' || w.state === 'redundant') {
                clearTimeout(timer);
                resolve();
              }
            });
          });
          if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
      }

      if (offlineEnabled) {
        let reg = await navigator.serviceWorker.getRegistration();
        if (!reg) {
          reg = await navigator.serviceWorker.register('./sw.js');
        }
        const worker = reg.active || reg.waiting || reg.installing || navigator.serviceWorker.controller;
        if (worker) {
          recached = await sendSwCacheAll(worker);
        }
      }
    }
  } catch (_) {}
  return { deleted, updated, recached };
}

/* Manim-like Staggered Whole-Page Reveal (for QPF/CBT Paste & Apply) */
export function triggerPasteStageAnimation(container) {
  if (!container || !animationsEnabled()) return;
  const items = container.querySelectorAll('.qp-title, .qp-info, .qp-sec-hdr, .qp-sec-row, .qp-q, .qp-itable, .preview-card, [id^="preview-qbox-"]');
  items.forEach((el, idx) => {
    el.style.setProperty('--manim-i', String(Math.min(idx, 14)));
  });
  container.classList.remove('manim-paste-stage');
  void container.offsetWidth;
  container.classList.add('manim-paste-stage');
  setTimeout(() => container.classList.remove('manim-paste-stage'), 750);
}

/* Lightweight Live Typing Reveal (animates only newly added tail; no blink on backspace) */
export function animateLiveReveal(containerEl, prevLen = 0, nextLen = 0) {
  if (!containerEl || !animationsEnabled()) return;
  if (nextLen < prevLen) {
    // Backspace / delete: do not flash the whole block
    return;
  }
  if (nextLen > prevLen && nextLen - prevLen <= 4) {
    // Find last non-empty text node inside containerEl (skipping hidden katex-mathml)
    const walker = document.createTreeWalker(containerEl, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        if (node.parentElement && node.parentElement.closest('.katex-mathml, .katex')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    let lastText = null;
    while (walker.nextNode()) lastText = walker.currentNode;
    if (lastText && lastText.nodeValue.length > 0) {
      const val = lastText.nodeValue;
      const tailLen = Math.min(nextLen - prevLen, val.length, 2);
      const head = val.slice(0, val.length - tailLen);
      const tail = val.slice(val.length - tailLen);
      const span = document.createElement('span');
      span.className = 'manim-char-in';
      span.textContent = tail;
      const parent = lastText.parentNode;
      if (parent) {
        lastText.nodeValue = head;
        parent.insertBefore(span, lastText.nextSibling);
        return;
      }
    }
  }
  // Skip forced-reflow container pop on math/bulk typing edits to keep keystrokes fluid
}

/* Instant navigation runtime (no blank exit/enter fades) */
export function initSiteRuntime() {
  const prefs = getSitePrefs();
  applyAnimPref(prefs.animations);
  const fontsPromise =
    typeof document !== 'undefined' && prefs.hasCustomFonts
      ? applyCustomFonts()
      : Promise.resolve([]);

  if (typeof document !== 'undefined') {
    window.addEventListener('pageshow', () => {
      if (document.body) {
        document.body.classList.remove('anim-page-enter', 'anim-page-exit');
      }
    });
  }
  return fontsPromise;
}
