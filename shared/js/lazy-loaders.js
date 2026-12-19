/* On-demand lazy loaders for heavy vendor libraries (KaTeX, CropperJS, JSZip) */

const _scriptPromises = new Map();
const _styleLoaded = new Set();

function resolveFromHere(relPath) {
  return new URL(relPath, import.meta.url).href;
}

export function loadStyleOnce(href) {
  if (typeof document === 'undefined') return;
  if (_styleLoaded.has(href)) return;
  const targetPath = new URL(href, location.href).pathname;
  const existing = Array.from(document.querySelectorAll('link[rel="stylesheet"]')).some((el) => {
    try {
      return new URL(el.href, location.href).pathname === targetPath;
    } catch (_) {
      return false;
    }
  });
  if (existing) {
    _styleLoaded.add(href);
    return;
  }
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.dataset.lazyHref = href;
  document.head.appendChild(link);
  _styleLoaded.add(href);
}

export function loadScriptOnce(src) {
  if (typeof document === 'undefined') return Promise.resolve();
  if (_scriptPromises.has(src)) return _scriptPromises.get(src);

  const targetPath = new URL(src, location.href).pathname;
  const existing = Array.from(document.querySelectorAll('script[src]')).find((el) => {
    try {
      return new URL(el.src, location.href).pathname === targetPath;
    } catch (_) {
      return false;
    }
  });
  if (existing && existing.dataset.loaded === '1') {
    const done = Promise.resolve();
    _scriptPromises.set(src, done);
    return done;
  }

  const p = new Promise((resolve, reject) => {
    const script = existing || document.createElement('script');
    const onLoad = () => {
      script.dataset.loaded = '1';
      cleanup();
      resolve();
    };
    const onErr = (err) => {
      cleanup();
      _scriptPromises.delete(src);
      reject(err instanceof Error ? err : new Error(`Failed to load ${src}`));
    };
    const cleanup = () => {
      script.removeEventListener('load', onLoad);
      script.removeEventListener('error', onErr);
    };
    script.addEventListener('load', onLoad);
    script.addEventListener('error', onErr);
    if (!existing) {
      script.src = src;
      script.async = true;
      document.head.appendChild(script);
    }
  });
  _scriptPromises.set(src, p);
  return p;
}

export function hasMathMarkup(text) {
  if (!text) return false;
  return /\[(?:EQ|CHEM):|\\\[|\\\(|\$\$|\$[^$\n]+\$/i.test(String(text));
}

let _katexPromise = null;
export function loadKatex({ withAutoRender = false } = {}) {
  loadStyleOnce(resolveFromHere('../../libs/katex.min.css'));
  if (globalThis.katex && (!withAutoRender || globalThis.renderMathInElement)) {
    return Promise.resolve(globalThis.katex);
  }
  if (!_katexPromise) {
    _katexPromise = loadScriptOnce(resolveFromHere('../../libs/katex.min.js')).catch((err) => {
      _katexPromise = null;
      throw err;
    });
  }
  if (!withAutoRender) {
    return _katexPromise.then(() => globalThis.katex);
  }
  return _katexPromise
    .then(() => loadScriptOnce(resolveFromHere('../../libs/auto-render.min.js')))
    .then(() => globalThis.katex);
}

let _cropperPromise = null;
export function loadCropper() {
  loadStyleOnce(resolveFromHere('../../cbt/vendor/cropper/cropper.min.css'));
  if (globalThis.Cropper) return Promise.resolve(globalThis.Cropper);
  if (!_cropperPromise) {
    _cropperPromise = loadScriptOnce(resolveFromHere('../../cbt/vendor/cropper/cropper.min.js'))
      .then(() => globalThis.Cropper)
      .catch((err) => {
        _cropperPromise = null;
        throw err;
      });
  }
  return _cropperPromise;
}

let _jszipPromise = null;
export function loadJSZip() {
  if (globalThis.JSZip) return Promise.resolve(globalThis.JSZip);
  if (!_jszipPromise) {
    _jszipPromise = loadScriptOnce(resolveFromHere('../../libs/jszip.min.js'))
      .then(() => globalThis.JSZip)
      .catch((err) => {
        _jszipPromise = null;
        throw err;
      });
  }
  return _jszipPromise;
}
