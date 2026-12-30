/** Straight-edged room shapes on a plan, in feet: outlines, rectangles and areas. */

import { roundFt } from '../config/units.js';

export const r3 = (v) => roundFt(v, 3);
const TOL = 0.004;

/** Sorted values with near-duplicates removed. */
export function lines(values) {
  const out = [];
  for (const v of [...values].sort((a, b) => a - b)) if (!out.length || v - out[out.length - 1] > TOL) out.push(v);
  return out;
}

/** A floor cut into cells along the given lines. Every cell holds one number, 0 to begin with. */
export class Cells {
  constructor(xs, ys) {
    this.xs = lines(xs);
    this.ys = lines(ys);
    this.nx = Math.max(0, this.xs.length - 1);
    this.ny = Math.max(0, this.ys.length - 1);
    this.v = new Int16Array(this.nx * this.ny);
  }

  static around(rects, pads = [0]) {
    return new Cells(
      rects.flatMap((r) => pads.flatMap((p) => [r.x - p, r.x + r.w + p])),
      rects.flatMap((r) => pads.flatMap((p) => [r.y - p, r.y + r.h + p])),
    );
  }

  at(i, j) {
    return i < 0 || j < 0 || i >= this.nx || j >= this.ny ? -1 : this.v[j * this.nx + i];
  }

  /** Call `fn(i, j, index)` for each cell whose middle lies in the rectangle grown by `pad`. */
  within(r, pad, fn) {
    const x0 = r.x - pad, x1 = r.x + r.w + pad, y0 = r.y - pad, y1 = r.y + r.h + pad;
    for (let j = 0; j < this.ny; j++) {
      const cy = (this.ys[j] + this.ys[j + 1]) / 2;
      if (cy < y0 || cy > y1) continue;
      for (let i = 0; i < this.nx; i++) {
        const cx = (this.xs[i] + this.xs[i + 1]) / 2;
        if (cx > x0 && cx < x1) fn(i, j, j * this.nx + i);
      }
    }
  }

  mark(r, value, pad = 0) {
    this.within(r, pad, (i, j, k) => { this.v[k] = value; });
    return this;
  }

  rect(i, j, i1 = i, j1 = j) {
    return { x: r3(this.xs[i]), y: r3(this.ys[j]), w: r3(this.xs[i1 + 1] - this.xs[i]), h: r3(this.ys[j1 + 1] - this.ys[j]) };
  }

  /** The chosen cells as few rectangles, the largest first. */
  rects(chosen) {
    const left = new Uint8Array(this.v.length);
    let count = 0;
    for (let k = 0; k < left.length; k++) if (chosen(this.v[k], k)) { left[k] = 1; count++; }
    const out = [];
    while (count > 0) {
      let best = null;
      const wide = new Float64Array(this.nx); // column heights ending in the current row
      const from = new Int32Array(this.nx);
      for (let j = 0; j < this.ny; j++) {
        for (let i = 0; i < this.nx; i++) {
          if (left[j * this.nx + i]) {
            if (!wide[i]) from[i] = j;
            wide[i] = this.ys[j + 1] - this.ys[from[i]];
          } else wide[i] = 0;
        }
        for (let i = 0; i < this.nx; i++) {
          if (!wide[i]) continue;
          let top = from[i];
          for (let e = i; e < this.nx && wide[e]; e++) {
            top = Math.max(top, from[e]);
            const area = (this.xs[e + 1] - this.xs[i]) * (this.ys[j + 1] - this.ys[top]);
            if (!best || area > best.area + 1e-6) best = { area, i, i1: e, j: top, j1: j };
          }
        }
      }
      for (let j = best.j; j <= best.j1; j++) for (let i = best.i; i <= best.i1; i++) { left[j * this.nx + i] = 0; count--; }
      out.push(this.rect(best.i, best.j, best.i1, best.j1));
    }
    return out;
  }
}

export const rectPoints = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map((p) => p.map(r3));

/** An outline without repeated points and without points in the middle of a straight wall. */
export function cleanOutline(pts) {
  let out = pts.map((p) => [r3(p[0]), r3(p[1])]);
  for (let again = true; again && out.length > 3;) {
    again = false;
    for (let i = 0; i < out.length; i++) {
      const a = out[(i + out.length - 1) % out.length], b = out[i], c = out[(i + 1) % out.length];
      const same = Math.abs(a[0] - b[0]) < TOL && Math.abs(a[1] - b[1]) < TOL;
      const straight = (Math.abs(a[0] - b[0]) < TOL && Math.abs(b[0] - c[0]) < TOL) || (Math.abs(a[1] - b[1]) < TOL && Math.abs(b[1] - c[1]) < TOL);
      if (same || straight) {
        out = out.filter((_, k) => k !== i);
        again = true;
        break;
      }
    }
  }
  return out;
}

export function outlineArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length];
    a += x0 * y1 - x1 * y0;
  }
  return Math.abs(a / 2);
}

export function boxOf(pts) {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: r3(Math.max(...xs) - x), h: r3(Math.max(...ys) - y) };
}

export function insideOutline(pts, x, y) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The rectangles a room is made of, the largest first. */
export function outlineRects(pts) {
  const p = cleanOutline(pts);
  if (p.length < 4) return [];
  const c = new Cells(p.map((q) => q[0]), p.map((q) => q[1]));
  return c.rects((_, k) => {
    const i = k % c.nx, j = (k - i) / c.nx;
    return insideOutline(p, (c.xs[i] + c.xs[i + 1]) / 2, (c.ys[j] + c.ys[j + 1]) / 2);
  });
}

/** True for a closed shape of straight, square-cornered walls that never crosses itself. */
export function isGoodOutline(pts, least = 1) {
  const p = cleanOutline(pts);
  if (p.length < 4 || p.length > 40) return false;
  for (let i = 0; i < p.length; i++) {
    const [a, b] = [p[i], p[(i + 1) % p.length]];
    if (Math.abs(a[0] - b[0]) > TOL && Math.abs(a[1] - b[1]) > TOL) return false;
  }
  const rects = outlineRects(p);
  const box = boxOf(p);
  // A shape that crosses itself covers a different area than its outline says.
  return box.w >= least && box.h >= least && Math.abs(rects.reduce((s, r) => s + r.w * r.h, 0) - outlineArea(p)) < 0.05
    && rects.every((r) => Math.min(r.w, r.h) > 0.2);
}

export const overlapArea = (a, b, pad = 0) => Math.max(0, Math.min(a.x + a.w + pad, b.x + b.w) - Math.max(a.x - pad, b.x))
  * Math.max(0, Math.min(a.y + a.h + pad, b.y + b.h) - Math.max(a.y - pad, b.y));

/** `[a, b]` without the parts covered by `cuts`. */
export function without(a, b, cuts, least = 0.02) {
  const out = [];
  let from = a;
  for (const [c0, c1] of [...cuts].sort((p, q) => p[0] - q[0])) {
    if (c0 - from > least) out.push([from, Math.min(c0, b)]);
    from = Math.max(from, c1);
    if (from >= b) break;
  }
  if (b - from > least) out.push([from, b]);
  return out;
}
