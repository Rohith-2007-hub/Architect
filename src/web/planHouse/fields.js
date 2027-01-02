/** The pieces that the screens are made of. `k` is where the answer is kept, such as "plotWidth". */

import { esc } from '../kit.js';
import { get } from './state.js';

const idOf = (k) => `f-${k.replace(/\W/g, '-')}`;
/** `field` is the name that the planner uses when an answer is wrong. */
export const error = (field) => `<span class="err" data-err="${esc(field)}" id="err-${esc(field)}" hidden></span>`;

export const number = (s, k, { label, min, max }) => `
  <div class="field"><label for="${idOf(k)}">${esc(label)}</label>
    <span class="ph-num"><input id="${idOf(k)}" type="number" inputmode="decimal" data-k="${k}" data-field="${k}" aria-describedby="err-${k}" min="${min}" max="${max}" step="0.5" value="${esc(get(s, k) ?? '')}"><span>feet</span></span>${error(k)}</div>`;

/** A few choices as a row of buttons. `data` says what a press changes. */
export const pick = ({ name, label, options, value, data, isLabelHidden = false }) => `
  <fieldset class="ph-pick"><legend${isLabelHidden ? ' class="sr"' : ''}>${esc(label)}</legend><div class="ph-seg">${options.map(([v, text]) => `
    <label><input type="radio" name="${esc(name)}" ${data} value="${esc(v)}"${String(value) === String(v) ? ' checked' : ''}><span>${esc(text)}</span></label>`).join('')}</div></fieldset>`;

export const check = ({ label, data, isOn, isFixed = false }) => `
  <label class="ph-check"><input type="checkbox" ${data}${isOn ? ' checked' : ''}${isFixed ? ' disabled' : ''}><span>${esc(label)}</span></label>`;

export const group = (title, inner) => `<section class="ph-group">${title ? `<h3>${esc(title)}</h3>` : ''}${inner}</section>`;
