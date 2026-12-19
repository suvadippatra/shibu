/* Local IndexedDB library for saved Question Papers (QP) and CBT Exams.
 * Shown only when the web app is installed (standalone PWA) OR offline cache is enabled.
 */

const DB_NAME = 'shibu_library_db';
const STORE_NAME = 'items';
const DB_VERSION = 1;

let _dbPromise = null;

export function isAppInstalled() {
  if (typeof window === 'undefined') return false;
  try {
    if (window.navigator && window.navigator.standalone === true) return true;
    if (window.matchMedia) {
      if (window.matchMedia('(display-mode: standalone)').matches) return true;
      if (window.matchMedia('(display-mode: window-controls-overlay)').matches) return true;
    }
  } catch (_) {}
  return false;
}

export function isOfflineCacheEnabled() {
  try {
    return localStorage.getItem('shibu_offline_enabled') === '1';
  } catch (_) {
    return false;
  }
}

export function isLibraryEnabled() {
  return isAppInstalled() || isOfflineCacheEnabled();
}

function openDb() {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
        store.createIndex('kind', 'kind', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      _dbPromise = null;
      reject(req.error);
    };
  });
  return _dbPromise;
}

export function makeLibraryId(kind = 'qp') {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${kind}_${Date.now().toString(36)}_${rand}`;
}

export async function getLibraryItem(id) {
  if (!id) return null;
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch (_) {
    return null;
  }
}

export async function saveLibraryItem(record) {
  if (!record || !record.kind) return null;
  const db = await openDb();
  const id = record.id || makeLibraryId(record.kind);
  const existing = record.id ? await getLibraryItem(id) : null;
  const now = Date.now();
  const entry = {
    id,
    kind: record.kind === 'cbt' ? 'cbt' : 'qp',
    title: String(record.title || (record.kind === 'cbt' ? 'Untitled CBT Exam' : 'Untitled Question Paper')).trim(),
    subtitle: String(record.subtitle || '').trim(),
    secCount: Number(record.secCount) || 0,
    qCount: Number(record.qCount) || 0,
    createdAt: existing?.createdAt || record.createdAt || now,
    updatedAt: now,
    payload: record.payload
  };
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(entry);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return entry;
}

export async function listLibraryItems(kind = 'all') {
  try {
    const db = await openDb();
    const rows = await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    });
    const filtered = kind === 'qp' || kind === 'cbt' ? rows.filter((r) => r.kind === kind) : rows;
    filtered.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return filtered;
  } catch (_) {
    return [];
  }
}

export async function deleteLibraryItem(id) {
  if (!id) return false;
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch (_) {
    return false;
  }
}

export async function renameLibraryItem(id, newTitle) {
  const trimmed = String(newTitle || '').trim();
  if (!id || !trimmed) return null;
  try {
    const existing = await getLibraryItem(id);
    if (!existing) return null;
    const nextPayload = existing.payload ? { ...existing.payload } : undefined;
    if (nextPayload) {
      if (existing.kind === 'cbt') {
        if (nextPayload.snapshot && typeof nextPayload.snapshot === 'object') {
          nextPayload.snapshot = { ...nextPayload.snapshot, examTitle: trimmed };
        }
        if (typeof nextPayload.cbt === 'string') {
          if (/^EXAM_TITLE:/m.test(nextPayload.cbt)) {
            nextPayload.cbt = nextPayload.cbt.replace(/^EXAM_TITLE:.*$/m, `EXAM_TITLE: ${trimmed}`);
          }
        }
      } else {
        if (nextPayload.snapshot && typeof nextPayload.snapshot === 'object') {
          nextPayload.snapshot = { ...nextPayload.snapshot, topTitle: trimmed };
        }
        if (typeof nextPayload.qpf === 'string') {
          if (/^TOP_TITLE:/m.test(nextPayload.qpf)) {
            nextPayload.qpf = nextPayload.qpf.replace(/^TOP_TITLE:.*$/m, `TOP_TITLE: ${trimmed}`);
          }
        }
      }
    }
    const db = await openDb();
    const updated = {
      ...existing,
      title: trimmed,
      updatedAt: Date.now(),
      ...(nextPayload ? { payload: nextPayload } : {})
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(updated);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return updated;
  } catch (_) {
    return null;
  }
}

export async function clearLibraryItems() {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch (_) {
    return false;
  }
}

export async function getLibraryStats() {
  const items = await listLibraryItems('all');
  let qp = 0;
  let cbt = 0;
  for (const it of items) {
    if (it.kind === 'cbt') cbt++;
    else qp++;
  }
  return { total: items.length, qp, cbt };
}

export function formatRelativeTime(ts) {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  if (days < 7) return `${days}d ago`;
  try {
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  } catch (_) {
    return '';
  }
}
