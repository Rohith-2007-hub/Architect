/** Turning, straightening and cutting a page, and the rectangle that is drawn on it. */

import { sheet } from './readFile.js';

const SENT_SIDE = 1600;
const FULL = { x: 0, y: 0, w: 1, h: 1 };
export const inset = (d) => ({ x: d, y: d, w: 1 - 2 * d, h: 1 - 2 * d });

/** The page after quarter turns to the right and a small lean in degrees. */
export function turned(page, quarters, lean) {
  const across = quarters % 2 === 1;
  const [canvas, g] = sheet(across ? page.height : page.width, across ? page.width : page.height);
  g.translate(canvas.width / 2, canvas.height / 2);
  g.rotate((quarters * 90 + lean) * (Math.PI / 180));
  g.drawImage(page, -page.width / 2, -page.height / 2);
  return canvas;
}

export function cut(page, r = FULL) {
  const [w, h] = [page.width * r.w, page.height * r.h];
  const k = Math.min(1, SENT_SIDE / Math.max(w, h));
  const [canvas, g] = sheet(w * k, h * k);
  g.drawImage(page, page.width * r.x, page.height * r.y, w, h, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function toJpeg(canvas) {
  for (const quality of [0.86, 0.7, 0.5]) {
    const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', quality));
    if (blob && blob.size < 2.8 * 1024 * 1024) return blob;
  }
  throw new Error('too large');
}

/** Where a page has marks on it, counted at full size: a plot line can be one dot wide and vanishes in a small copy. */
function marksOn(page) {
  const { width: W, height: H } = page;
  const [small, s] = sheet(160, 160);
  s.drawImage(page, 0, 0, 160, 160);
  const light = (d, i) => d[i] * 0.3 + d[i + 1] * 0.6 + d[i + 2] * 0.1;
  const few = s.getImageData(0, 0, 160, 160).data;
  small.width = 0;
  const usual = Array.from({ length: 160 * 160 }, (_, i) => light(few, i * 4)).sort((a, b) => a - b)[160 * 80];
  const [rows, cols] = [new Uint32Array(H), new Uint32Array(W)];
  let total = 0;
  const BAND = 128;
  const [band, g] = sheet(W, BAND);
  for (let top = 0; top < H; top += BAND) {
    const h = Math.min(BAND, H - top);
    g.drawImage(page, 0, top, W, h, 0, 0, W, h);
    const { data } = g.getImageData(0, 0, W, h);
    for (let i = 0, n = 0; i < data.length; i += 4, n++) {
      if (Math.abs(light(data, i) - usual) <= 24) continue;
      rows[top + ((n / W) | 0)]++;
      cols[n % W]++;
      total++;
    }
  }
  band.width = 0;
  return { rows, cols, share: total / (W * H) };
}

/** True for a page with next to nothing on it, so that no reading is spent on it. */
export const looksEmpty = (page) => marksOn(page).share < 0.001;

/** The part of a page with the drawing on it, without its empty margins. */
export function trimmed(page) {
  const { rows, cols } = marksOn(page);
  const span = (counts, across) => {
    const least = Math.max(3, across * 0.004);
    const first = counts.findIndex((n) => n >= least);
    if (first < 0) return [0, 1];
    return [Math.max(0, first / counts.length - 0.02), Math.min(1, (counts.findLastIndex((n) => n >= least) + 1) / counts.length + 0.02)];
  };
  const [[x0, x1], [y0, y1]] = [span(cols, page.height), span(rows, page.width)];
  return x1 - x0 > 0.2 && y1 - y0 > 0.2 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : FULL;
}

const HANDLES = { nw: 'Top left corner', n: 'Top edge', ne: 'Top right corner', e: 'Right edge', se: 'Bottom right corner', s: 'Bottom edge', sw: 'Bottom left corner', w: 'Left edge' };
const LEAST = 0.08;

/** Shows a page with a rectangle to pull into place. The rectangle is in parts of the page, 0 to 1. */
export function frameOn(host, page, rect, onChange) {
  host.innerHTML = `<div class="frame-page"><div class="frame">${Object.entries(HANDLES).map(([h, name]) => `<button type="button" class="frame-grip is-${h}" data-h="${h}" aria-label="${name}. Use the arrow keys to move it."></button>`).join('')}</div></div>`;
  const box = host.firstElementChild;
  const frame = box.firstElementChild;
  page.classList.add('frame-canvas');
  box.prepend(page);
  let r = { ...rect };
  let drag = null;

  function show() {
    Object.assign(frame.style, { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
  }
  function pull(from, h, dx, dy) {
    let [x0, y0, x1, y1] = [from.x, from.y, from.x + from.w, from.y + from.h];
    if (!h) {
      const [mx, my] = [Math.max(-x0, Math.min(1 - x1, dx)), Math.max(-y0, Math.min(1 - y1, dy))];
      [x0, x1, y0, y1] = [x0 + mx, x1 + mx, y0 + my, y1 + my];
    } else {
      if (h.includes('w')) x0 = Math.max(0, Math.min(x1 - LEAST, x0 + dx));
      if (h.includes('e')) x1 = Math.min(1, Math.max(x0 + LEAST, x1 + dx));
      if (h.includes('n')) y0 = Math.max(0, Math.min(y1 - LEAST, y0 + dy));
      if (h.includes('s')) y1 = Math.min(1, Math.max(y0 + LEAST, y1 + dy));
    }
    r = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    show();
    onChange(r);
  }
  frame.addEventListener('pointerdown', (e) => {
    if (drag || e.button) return;
    e.preventDefault();
    e.target.focus?.({ preventScroll: true });
    frame.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, h: e.target.dataset.h || '', from: r };
  });
  frame.addEventListener('pointermove', (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const b = box.getBoundingClientRect();
    pull(drag.from, drag.h, (e.clientX - drag.x) / b.width, (e.clientY - drag.y) / b.height);
  });
  for (const end of ['pointerup', 'pointercancel']) frame.addEventListener(end, () => { drag = null; });
  frame.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!step) return;
    e.preventDefault();
    const by = e.shiftKey ? 0.02 : 0.003;
    pull(r, e.target.dataset.h || '', step[0] * by, step[1] * by);
  });
  show();
  return { set(next) { r = { ...next }; show(); } };
}
