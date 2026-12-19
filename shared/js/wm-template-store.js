/* Saved Watermark Template Cache Store + In-App Password Unlock Modal */

export const WM_TEMPLATE_CACHE = 'shibu-wm-template-v1';
const WM_TEMPLATE_PATH = '/__shibu_wm_template__.json';

function templateRequestUrl() {
  return new URL(WM_TEMPLATE_PATH, location.origin).href;
}

export async function saveWatermarkTemplate({ dataUrl, name = 'Saved Template', mime = 'image/png' } = {}) {
  if (!dataUrl || typeof dataUrl !== 'string') {
    return { ok: false, reason: 'invalid' };
  }
  if (typeof caches === 'undefined') {
    return { ok: false, reason: 'no-cache-api' };
  }
  try {
    const cache = await caches.open(WM_TEMPLATE_CACHE);
    const payload = {
      name: String(name || 'Saved Template'),
      mime: String(mime || 'image/png'),
      dataUrl,
      savedAt: Date.now()
    };
    const resp = new Response(JSON.stringify(payload), {
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
    await cache.put(templateRequestUrl(), resp);
    return { ok: true, template: payload };
  } catch (_) {
    return { ok: false, reason: 'storage-error' };
  }
}

export async function getWatermarkTemplate() {
  if (typeof caches === 'undefined') return null;
  try {
    const cache = await caches.open(WM_TEMPLATE_CACHE);
    const match = await cache.match(templateRequestUrl());
    if (!match) return null;
    const data = await match.json();
    if (!data || !data.dataUrl) return null;
    return data;
  } catch (_) {
    return null;
  }
}

export async function hasWatermarkTemplate() {
  const tpl = await getWatermarkTemplate();
  return Boolean(tpl && tpl.dataUrl);
}

export async function clearWatermarkTemplate() {
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open(WM_TEMPLATE_CACHE);
    const deleted = await cache.delete(templateRequestUrl());
    await caches.delete(WM_TEMPLATE_CACHE);
    return deleted;
  } catch (_) {
    return false;
  }
}

function ensurePasswordModal() {
  let modal = document.getElementById('wm-pwd-modal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'wm-pwd-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'wm-pwd-title');

  modal.innerHTML = `
    <div class="wm-modal-panel">
      <div class="wm-modal-hdr">
        <span id="wm-pwd-title" class="wm-modal-title">🔒 Unlock Default Watermark</span>
        <button type="button" id="wm-pwd-close" class="icon-btn" title="Close" aria-label="Close">✕</button>
      </div>
      <div class="wm-modal-body">
        <div class="wm-pwd-row">
          <input id="wm-pwd-input" class="wm-pwd-input" type="password" placeholder="Enter watermark password…" autocomplete="current-password" spellcheck="false" />
          <button type="button" id="wm-pwd-eye" class="btn btn-ghost btn-sm" title="Show or hide password" aria-label="Toggle password visibility">👁</button>
        </div>
        <div id="wm-pwd-err" class="wm-modal-err" hidden></div>
      </div>
      <div class="wm-modal-ftr">
        <button type="button" id="wm-pwd-cancel" class="btn btn-ghost btn-sm">Cancel</button>
        <button type="button" id="wm-pwd-submit" class="btn btn-primary btn-sm">Unlock</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);
  return modal;
}

/**
 * Prompts the user for the default watermark password using an in-app modal (never window.prompt)
 * and unlocks watermark-vault lazily.
 * @returns {Promise<{dataUrl: string, svgText: string} | null>}
 */
export function promptWatermarkPassword({ fallbackUrl = '../watermark.svg', title = '🔒 Unlock Default Watermark' } = {}) {
  return new Promise((resolve) => {
    const modal = ensurePasswordModal();
    const titleEl = document.getElementById('wm-pwd-title');
    const inputEl = document.getElementById('wm-pwd-input');
    const eyeBtn = document.getElementById('wm-pwd-eye');
    const errEl = document.getElementById('wm-pwd-err');
    const cancelBtn = document.getElementById('wm-pwd-cancel');
    const closeBtn = document.getElementById('wm-pwd-close');
    const submitBtn = document.getElementById('wm-pwd-submit');

    if (titleEl) titleEl.textContent = title;
    inputEl.value = '';
    inputEl.type = 'password';
    if (eyeBtn) eyeBtn.textContent = '👁';
    errEl.hidden = true;
    errEl.textContent = '';
    submitBtn.disabled = false;
    submitBtn.textContent = 'Unlock';

    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      modal.classList.remove('show');
      cleanup();
      resolve(result);
    };

    const showErr = (msg) => {
      errEl.textContent = msg;
      errEl.hidden = false;
    };

    const onEye = () => {
      const showing = inputEl.type === 'text';
      inputEl.type = showing ? 'password' : 'text';
      eyeBtn.textContent = showing ? '👁' : '🙈';
      inputEl.focus();
    };

    const onSubmit = async () => {
      const pwd = inputEl.value.trim();
      if (!pwd) {
        showErr('Please enter the password.');
        inputEl.focus();
        return;
      }
      submitBtn.disabled = true;
      submitBtn.textContent = 'Unlocking…';
      errEl.hidden = true;
      try {
        const { unlockDefaultWatermarkDetailed } = await import('./watermark-vault.js');
        const res = await unlockDefaultWatermarkDetailed(pwd, fallbackUrl);
        if (res && res.ok) {
          finish({ dataUrl: res.dataUrl, svgText: res.svgText });
          return;
        }
        if (res?.reason === 'no-crypto') {
          showErr('Encrypted unlock requires HTTPS or localhost Web Crypto support.');
        } else if (res?.reason === 'missing') {
          showErr('Default watermark source is unavailable.');
        } else {
          showErr('Incorrect password. Please try again.');
        }
      } catch (_) {
        showErr('Unable to unlock watermark right now.');
      } finally {
        if (!settled) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Unlock';
          inputEl.focus();
          inputEl.select();
        }
      }
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(null);
      } else if (e.key === 'Enter' && document.activeElement === inputEl) {
        e.preventDefault();
        onSubmit();
      }
    };

    const onBackdrop = (e) => {
      if (e.target === modal) finish(null);
    };

    const onCancel = () => finish(null);

    const cleanup = () => {
      eyeBtn?.removeEventListener('click', onEye);
      submitBtn?.removeEventListener('click', onSubmit);
      cancelBtn?.removeEventListener('click', onCancel);
      closeBtn?.removeEventListener('click', onCancel);
      modal.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKeyDown);
    };

    eyeBtn?.addEventListener('click', onEye);
    submitBtn?.addEventListener('click', onSubmit);
    cancelBtn?.addEventListener('click', onCancel);
    closeBtn?.addEventListener('click', onCancel);
    modal.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKeyDown);

    modal.classList.add('show');
    setTimeout(() => inputEl.focus(), 40);
  });
}
