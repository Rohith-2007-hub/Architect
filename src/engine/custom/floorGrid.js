/** Areas of one floor as yes/no maps over a shared set of lines, so that they can be combined exactly. */

import { Cells, lines, r3 } from './shapes.js';

export class FloorGrid {
  constructor(rects, pads) {
    const xs = [], ys = [];
    for (const r of rects) {
      for (const p of pads) {
        xs.push(r3(r.x - p), r3(r.x + r.w + p));
        ys.push(r3(r.y - p), r3(r.y + r.h + p));
      }
    }
    if (!xs.length) xs.push(0, 1), ys.push(0, 1);
    xs.push(Math.min(...xs) - 12, Math.max(...xs) + 12);
    ys.push(Math.min(...ys) - 12, Math.max(...ys) + 12);
    this.xs = lines(xs);
    this.ys = lines(ys);
    this.nx = this.xs.length - 1;
    this.ny = this.ys.length - 1;
    this.cx = this.xs.slice(1).map((v, i) => (v + this.xs[i]) / 2);
    this.cy = this.ys.slice(1).map((v, i) => (v + this.ys[i]) / 2);
  }

  none() {
    return new Uint8Array(this.nx * this.ny);
  }

  /** First and past-the-last index of the middles between a and b. */
  span(mid, a, b) {
    let i = 0;
    while (i < mid.length && mid[i] <= a) i++;
    let e = i;
    while (e < mid.length && mid[e] < b) e++;
    return [i, e];
  }

  area(rects) {
    const m = this.none();
    for (const r of rects) {
      const [i0, i1] = this.span(this.cx, r.x, r.x + r.w);
      const [j0, j1] = this.span(this.cy, r.y, r.y + r.h);
      for (let j = j0; j < j1; j++) m.fill(1, j * this.nx + i0, j * this.nx + i1);
    }
    return m;
  }

  where(fn) {
    const m = this.none();
    for (let k = 0; k < m.length; k++) if (fn(k)) m[k] = 1;
    return m;
  }

  /** The area and everything within `d` feet of it, corners included. */
  grow(mask, d) {
    const { nx, ny } = this;
    const wide = this.none();
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        if (!mask[j * nx + i]) continue;
        let e = i;
        while (e < nx && mask[j * nx + e]) e++;
        const [a, b] = this.span(this.cx, this.xs[i] - d, this.xs[e] + d);
        wide.fill(1, j * nx + a, j * nx + b);
        i = e;
      }
    }
    const out = this.none();
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        if (!wide[j * nx + i]) continue;
        let e = j;
        while (e < ny && wide[e * nx + i]) e++;
        const [a, b] = this.span(this.cy, this.ys[j] - d, this.ys[e] + d);
        for (let k = a; k < b; k++) out[k * nx + i] = 1;
        j = e;
      }
    }
    return out;
  }

  /** Close every gap narrower than twice `d`. */
  close(mask, d) {
    const big = this.grow(mask, d);
    const off = this.grow(this.where((k) => !big[k]), d);
    return this.where((k) => mask[k] || !off[k]);
  }

  /** Separate pieces of an area, each as its own map. */
  pieces(mask) {
    const seen = this.none();
    const out = [];
    for (let s = 0; s < mask.length; s++) {
      if (!mask[s] || seen[s]) continue;
      const m = this.none();
      const todo = [s];
      seen[s] = 1;
      while (todo.length) {
        const k = todo.pop();
        m[k] = 1;
        const i = k % this.nx;
        for (const n of [i > 0 ? k - 1 : -1, i < this.nx - 1 ? k + 1 : -1, k - this.nx, k + this.nx]) {
          if (n >= 0 && n < mask.length && mask[n] && !seen[n]) seen[n] = 1, todo.push(n);
        }
      }
      out.push(m);
    }
    return out;
  }

  /** Every cell that can be reached from the edge of the drawing without crossing `walls`. */
  outside(walls) {
    const m = this.none();
    m[0] = 1;
    const todo = [0];
    while (todo.length) {
      const k = todo.pop();
      const i = k % this.nx;
      for (const n of [i > 0 ? k - 1 : -1, i < this.nx - 1 ? k + 1 : -1, k - this.nx, k + this.nx]) {
        if (n >= 0 && n < m.length && !walls[n] && !m[n]) m[n] = 1, todo.push(n);
      }
    }
    return m;
  }

  /** An area as few rectangles, the largest first. */
  rects(mask) {
    const { nx, ny } = this;
    const useX = new Set(), useY = new Set();
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        if ((i ? mask[k - 1] : 0) !== mask[k]) useX.add(i);
        if ((j ? mask[k - nx] : 0) !== mask[k]) useY.add(j);
      }
    }
    if (!useX.size) return [];
    const small = new Cells([...useX].map((i) => this.xs[i]), [...useY].map((j) => this.ys[j]));
    const ix = [...useX].sort((a, b) => a - b), iy = [...useY].sort((a, b) => a - b);
    return small.rects((_, k) => {
      const i = k % small.nx;
      return mask[iy[(k - i) / small.nx] * nx + ix[i]];
    });
  }
}
