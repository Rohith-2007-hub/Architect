/**
 * Input panel helpers: the small picture of the plot with its land area, and button rows
 * for short choices.
 */

import { toFeet, fromFeet, formatLength, toCents, PLOT_LIMITS } from '../engine/floorPlanEngine.js';

const NS = 'http://www.w3.org/2000/svg';
const VIEW = 150;
const ROAD = 20;
const UNIT_WORD = { ft: 'feet', m: 'metres', yd: 'yards' };
const SIDE = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };

/** Value for a size box in the chosen unit, rounded inwards so the limits themselves stay valid. */
export function toUnitInput(ft, unit, limits = PLOT_LIMITS) {
  if (unit === 'ft') return String(Math.round(ft * 2) / 2);
  const max = Math.abs(ft - limits.maxWidth) < 0.01 || Math.abs(ft - limits.maxLength) < 0.01;
  const min = Math.abs(ft - limits.minWidth) < 0.01 || Math.abs(ft - limits.minLength) < 0.01;
  const n = fromFeet(ft, unit) * 100;
  const r = max ? Math.floor(n + 1e-6) : min ? Math.ceil(n - 1e-6) : Math.round(n);
  return (r / 100).toFixed(2);
}

function node(tag, attrs = {}, text = null) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text != null) n.textContent = text;
  return n;
}

/** Plot size in feet, or null while a box is empty or out of the supported range. */
export function readPlotFeet({ plotWidth, plotLength, unit }, limits = PLOT_LIMITS) {
  const w = toFeet(Number(plotWidth.value), unit.value);
  const l = toFeet(Number(plotLength.value), unit.value);
  const ok = (v, lo, hi) => Number.isFinite(v) && v >= lo - 0.01 && v <= hi + 0.01;
  return {
    w,
    l,
    widthOk: ok(w, limits.minWidth, limits.maxWidth),
    lengthOk: ok(l, limits.minLength, limits.maxLength),
  };
}

/** Keeps the small plot picture, the land area and the size messages in step with the form. */
export function initPlotBoard({ svg, els, areaOut, limits = PLOT_LIMITS }) {
  svg.setAttribute('viewBox', `0 0 ${VIEW} ${VIEW}`);

  function render() {
    const size = readPlotFeet(els, limits);
    const unit = els.unit.value;
    const valid = size.widthOk && size.lengthOk;
    const side = document.querySelector('input[name="facing"]:checked')?.value || 'east';

    for (const [input, hint, ok, name, lo, hi] of [
      [els.plotWidth, els.widthHint, size.widthOk, 'Road side', limits.minWidth, limits.maxWidth],
      [els.plotLength, els.lengthHint, size.lengthOk, 'Front to back', limits.minLength, limits.maxLength],
    ]) {
      input.setAttribute('aria-invalid', String(!ok));
      const text = `${name} must be ${toUnitInput(lo, unit, limits)} to ${toUnitInput(hi, unit, limits)} ${UNIT_WORD[unit]}.`;
      if (hint.textContent !== text) hint.textContent = text;
      hint.hidden = ok;
    }

    svg.replaceChildren();
    const w = valid ? size.w : 30;
    const l = valid ? size.l : 50;
    const [nx, ny] = SIDE[side];
    // North is always up. Leave room for the road, its name and the size labels.
    const k = (VIEW - 62) / Math.max(w, l);
    const pw = (nx ? l : w) * k;
    const ph = (nx ? w : l) * k;
    const x0 = (VIEW - pw) / 2 - nx * 10;
    const y0 = (VIEW - ph) / 2 - ny * 10;
    const r = nx
      ? { x: nx > 0 ? x0 + pw + 2 : x0 - ROAD - 2, y: 0, width: ROAD, height: VIEW }
      : { x: 0, y: ny > 0 ? y0 + ph + 2 : y0 - ROAD - 2, width: VIEW, height: ROAD };
    const label = (x, y, cls, text, turn = 0) => node('text', {
      x, y, class: cls, 'dominant-baseline': 'central', transform: `rotate(${turn} ${x} ${y})`,
    }, text);
    svg.append(
      node('rect', { ...r, class: 'pb-road' }),
      label(r.x + r.width / 2, r.y + r.height / 2, 'pb-road-name', 'Road', nx ? -90 : 0),
      node('rect', { x: x0, y: y0, width: pw, height: ph, class: `pb-plot${valid ? '' : ' is-unknown'}` })
    );
    if (valid) {
      svg.append(
        label(x0 + pw / 2, y0 + 12, 'pb-size', formatLength(nx ? l : w, unit)),
        label(x0 + 12, y0 + ph / 2, 'pb-size', formatLength(nx ? w : l, unit), -90)
      );
    }

    const sqFt = size.w * size.l;
    const lines = valid
      ? [
        ['strong', `${toCents(sqFt).toFixed(2)} cents`],
        ['span', `${Math.round(sqFt).toLocaleString('en-IN')} sq ft`],
        ['span', `${(sqFt / 9).toFixed(1)} sq yards`],
        ['span', `${side.charAt(0).toUpperCase() + side.slice(1)}-facing house`],
      ]
      : [['span', 'Correct the plot size to see the land area.']];
    areaOut.replaceChildren(...lines.map(([tag, text]) => {
      const n = document.createElement(tag);
      n.textContent = text;
      return n;
    }));
  }

  render();
  return { render };
}

/**
 * Show a short <select> as a row of buttons. The select keeps the value (and stays in the form),
 * so code that reads or sets it is unaffected; call refresh() after changing it from code.
 */
export function segmentSelect(select, { label, text = (o) => o.textContent } = {}) {
  const row = document.createElement('div');
  row.className = 'segments';
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', label);
  select.hidden = true;
  select.after(row);

  const refresh = () => {
    const opts = [...select.options].filter((o) => !o.disabled);
    row.replaceChildren(...opts.map((o) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text(o);
      b.setAttribute('aria-pressed', String(o.value === select.value));
      b.addEventListener('click', () => {
        if (select.value === o.value) return;
        select.value = o.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        refresh();
        [...row.children].find((c) => c.getAttribute('aria-pressed') === 'true')?.focus();
      });
      return b;
    }));
  };
  refresh();
  return refresh;
}
