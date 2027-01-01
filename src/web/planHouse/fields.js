/** The pieces that the steps are made of. `k` is where the answer is kept, such as "duplex.pooja". */

import { esc } from '../kit.js';
import { get } from './state.js';

const idOf = (k) => `f-${k.replace(/\W/g, '-')}`;
/** `field` is the name that the planner uses when an answer is wrong. */
const error = (field) => `<span class="err" data-err="${esc(field)}" id="err-${esc(field)}" hidden></span>`;

export const number = (s, k, { label, hint = '', unit = 'feet', min, max, step = 0.5, field = k.split('.').at(-1), blank = '' }) => `
  <div class="field"><label for="${idOf(k)}">${esc(label)}</label>
    <span class="ph-num"><input id="${idOf(k)}" type="number" inputmode="decimal" data-k="${k}" data-field="${esc(field)}" aria-describedby="err-${esc(field)}" min="${min}" max="${max}" step="${step}" value="${esc(get(s, k) ?? '')}" placeholder="${esc(blank)}">${unit ? `<span>${esc(unit)}</span>` : ''}</span>
    ${hint ? `<span class="hint">${esc(hint)}</span>` : ''}${error(field)}</div>`;

export const text = (s, k, { label, list = null, blank = '' }) => `
  <div class="field"><label for="${idOf(k)}">${esc(label)}</label><input id="${idOf(k)}" type="text" maxlength="40" data-k="${k}" value="${esc(get(s, k) ?? '')}" placeholder="${esc(blank)}"${list ? ` list="${idOf(k)}-list"` : ''}>
  ${list ? `<datalist id="${idOf(k)}-list">${list.map((v) => `<option value="${esc(v)}">`).join('')}</datalist>` : ''}</div>`;

/** A few choices as a row of buttons. */
export const pick = (s, k, { label, options, hint = '', field = k.split('.').at(-1), isNumber = false }) => `
  <fieldset class="ph-pick"><legend>${esc(label)}</legend><div class="ph-seg">${options.map(([value, name]) => `
    <label><input type="radio" name="${idOf(k)}" data-k="${k}"${isNumber ? ' data-number' : ''} value="${esc(value)}"${String(get(s, k)) === String(value) ? ' checked' : ''}><span>${esc(name)}</span></label>`).join('')}</div>
    ${hint ? `<span class="hint">${esc(hint)}</span>` : ''}${error(field)}</fieldset>`;

export const toggle = (s, k, { label, hint = '' }) => `
  <label class="ph-toggle"><input type="checkbox" role="switch" data-k="${k}"${get(s, k) ? ' checked' : ''}><span><b>${esc(label)}</b>${hint ? `<small>${esc(hint)}</small>` : ''}</span></label>`;

export const select = (s, k, { label, options, field = k.split('.').at(-1), isNumber = false }) => `
  <div class="field"><label for="${idOf(k)}">${esc(label)}</label><select id="${idOf(k)}" data-k="${k}"${isNumber ? ' data-number' : ''}>${options.map(([v, name]) => `<option value="${esc(v)}"${String(get(s, k)) === String(v) ? ' selected' : ''}>${esc(name)}</option>`).join('')}</select>${error(field)}</div>`;

export const group = (title, inner, note = '') => `<section class="ph-group">${title ? `<h3>${esc(title)}</h3>` : ''}${note ? `<p class="muted">${esc(note)}</p>` : ''}${inner}</section>`;
export const grid = (...items) => `<div class="ph-grid">${items.join('')}</div>`;
export const toggles = (...items) => `<div class="ph-toggles">${items.join('')}</div>`;
export { error };
