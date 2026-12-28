/** Small shared pieces: talking to our server, messages, dialogs and plain-language formats. */

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || 'Something went wrong. Please try again.');
    this.status = status;
    this.code = body?.code || '';
    this.field = body?.field || null;
  }
}

export async function api(path, { method = 'GET', body, signal } = {}) {
  const isFile = body instanceof Blob;
  let res;
  try {
    res = await fetch(path, {
      method,
      signal,
      headers: body === undefined || isFile ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined || isFile ? body : JSON.stringify(body),
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError(0, { code: 'OFFLINE', message: 'We could not reach the website. Check your internet connection and try again.' });
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) throw new ApiError(res.status, data);
  return data;
}

export function goToLogin() {
  const here = location.pathname + location.search;
  location.assign(`/login?${new URLSearchParams({ next: here, notice: 'signed-out' })}`);
}

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function toast(text, { bad = false, action = null, onAction = null } = {}) {
  let tray = document.querySelector('.toasts');
  if (!tray) {
    tray = document.createElement('div');
    tray.className = 'toasts';
    tray.setAttribute('role', 'status');
    document.body.appendChild(tray);
  }
  const t = document.createElement('div');
  t.className = `toast${bad ? ' is-bad' : ''}`;
  const span = document.createElement('span');
  span.textContent = text;
  t.append(span);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = action;
    b.addEventListener('click', () => {
      t.remove();
      onAction?.();
    });
    t.append(b);
  }
  tray.append(t);
  setTimeout(() => t.remove(), bad || action ? 9000 : 4000);
}

/** Tell the person what failed. A finished session goes to the login page instead. */
export function showError(err) {
  if (err?.name === 'AbortError') return;
  if (err?.status === 401) goToLogin();
  else toast(err?.message || 'Something went wrong. Please try again.', { bad: true });
}

/**
 * One question at a time. Resolves true (or the typed text) once `run` has worked, or null when cancelled.
 * `run` does the work while the dialog waits, so a failure can be shown where it happened.
 */
export function ask({ title, text = '', confirm, danger = false, field = null, run = null }) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'box';
    d.setAttribute('aria-labelledby', 'boxTitle');
    d.innerHTML = `<form novalidate>
      <h2 id="boxTitle">${esc(title)}</h2>
      ${text ? `<p>${esc(text)}</p>` : ''}
      ${field ? `<label class="box-field">${esc(field.label)}<input name="value" autocomplete="off" maxlength="${field.max || 80}" value="${esc(field.value || '')}"></label>` : ''}
      <p class="box-error" role="alert" hidden></p>
      <div class="box-actions">
        <button class="btn btn-quiet" type="button" data-cancel>Cancel</button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-main'}" type="submit">${esc(confirm)}</button>
      </div></form>`;
    document.body.append(d);
    const input = d.querySelector('input');
    const error = d.querySelector('.box-error');
    const go = d.querySelector('[type=submit]');
    let result = null;
    d.querySelector('[data-cancel]').addEventListener('click', () => d.close());
    d.addEventListener('close', () => {
      d.remove();
      resolve(result);
    });
    d.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (go.getAttribute('aria-busy') === 'true') return;
      const value = input ? input.value.trim() : true;
      error.hidden = true;
      if (input && !value) {
        error.textContent = field.empty || 'Fill this in first.';
        error.hidden = false;
        input.focus();
        return;
      }
      go.setAttribute('aria-busy', 'true');
      try {
        await run?.(value);
        result = value;
        d.close();
      } catch (err) {
        if (err.status === 401) goToLogin();
        error.textContent = err.message;
        error.hidden = false;
      } finally {
        go.removeAttribute('aria-busy');
      }
    });
    d.showModal();
    if (input) input.select();
    else if (danger) d.querySelector('[data-cancel]').focus();
  });
}

const TO_UNIT = { ft: 1, m: 3.280839895, yd: 3 };

export function plotSize(p) {
  if (!p.plotWidthFt || !p.plotLengthFt) return '';
  const u = TO_UNIT[p.unit] ? p.unit : 'ft';
  const n = (v) => String(Math.round((v / TO_UNIT[u]) * 10) / 10);
  return `${n(p.plotWidthFt)} × ${n(p.plotLengthFt)} ${u}`;
}

export const floorsText = (f) => ({ G: '1 floor', 'G+1': '2 floors (G+1)', 'G+2': '3 floors (G+2)' })[f] || '';

export function when(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const min = Math.round((Date.now() - t) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const d = new Date(t);
  const clock = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === new Date().toDateString()) return `today, ${clock}`;
  if (d.toDateString() === new Date(Date.now() - 864e5).toDateString()) return `yesterday, ${clock}`;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}
