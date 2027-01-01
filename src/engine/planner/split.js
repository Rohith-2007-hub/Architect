/** Cuts one floor into separate homes, with a shared lobby where they need one. */

import { r3 } from '../custom/shapes.js';
import { THICK, THIN } from '../custom/walls.js';

const LOBBY = 3.6;
const SPINE = 4.25;
const LEAST = 11.4;

/**
 * `open` lists the sides of a home that look outside; `turned` homes have their hall at the back.
 * Positions are measured from the left (`u`) and from the front wall (`v`).
 * @returns {{ regions: { u, v, w, h, open, turned }[], shared: { u, v, w, h }[] }[]}
 */
export function splits(w, h, weights, isUpper) {
  const n = weights.length;
  const all = ['left', 'right', 'front', 'back'];
  if (n === 1) return [{ regions: [{ u: 0, v: 0, w, h, open: all, turned: false }], shared: [] }];
  const out = [];
  const top = isUpper ? r3(LOBBY + THIN) : 0;
  const lobby = isUpper ? [{ u: 0, v: 0, w, h: LOBBY }] : [];
  const sides = (without) => all.filter((s) => s !== without && (s !== 'front' || !isUpper));

  if (n === 2) {
    const free = r3(w - THICK);
    const fair = weights[0] / (weights[0] + weights[1]);
    for (const k of [...new Set([0.5, Math.max(0.36, Math.min(0.64, fair))])]) {
      const left = r3(free * k);
      if (Math.min(left, free - left) < LEAST) continue;
      out.push({
        regions: [{ u: 0, v: top, w: left, h: r3(h - top), open: sides('right'), turned: false }, { u: r3(left + THICK), v: top, w: r3(free - left), h: r3(h - top), open: sides('left'), turned: false }],
        shared: lobby,
      });
    }
    return out;
  }

  // Three or four homes: two on each side of a corridor from the front to the back.
  const side = r3((w - SPINE - 2 * THIN) / 2);
  if (side < LEAST) return out;
  const left = [0, 1];
  const right = n === 4 ? [2, 3] : [2];
  const regions = [];
  for (const [list, u, closed] of [[left, 0, 'right'], [right, r3(side + SPINE + 2 * THIN), 'left']]) {
    if (list.length === 1) {
      regions[list[0]] = { u, v: top, w: side, h: r3(h - top), open: sides(closed), turned: false };
      continue;
    }
    const deep = r3(h - top - THICK);
    const first = r3(deep * Math.max(0.42, Math.min(0.58, weights[list[0]] / (weights[list[0]] + weights[list[1]]))));
    regions[list[0]] = { u, v: top, w: side, h: first, open: sides(closed).filter((s) => s !== 'back'), turned: false };
    regions[list[1]] = { u, v: r3(top + first + THICK), w: side, h: r3(deep - first), open: sides(closed).filter((s) => s !== 'front'), turned: true };
  }
  return [{ regions, shared: [...lobby, { u: r3(side + THIN), v: top, w: SPINE, h: r3(h - top) }] }];
}
