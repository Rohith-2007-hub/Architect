/** Walls between and around the parts of one hand-drawn floor. */

import { WALL_CONFIG } from '../config/widthProfiles.js';
import { lines, r3 } from './shapes.js';

export const THIN = WALL_CONFIG.internal;
export const THICK = WALL_CONFIG.external;
const WIDEST = 2 * THICK + 0.02;
const SIDES = [['north', 'h'], ['south', 'h'], ['west', 'v'], ['east', 'v']];
const OPP = { north: 'south', south: 'north', east: 'west', west: 'east' };

/** Rooms that flow into each other when they stand side by side in the same home. */
const FLOWING = new Set(['living', 'dining', 'passage', 'family_lounge']);
export const flows = (a, b) => (a.unit || 0) === (b.unit || 0) && FLOWING.has(a.type) && FLOWING.has(b.type) && (a.type !== b.type || a.type === 'passage');

const edgeAt = (r, side) => ({ north: r.y, south: r.y + r.h, west: r.x, east: r.x + r.w })[side];
const away = (side) => (side === 'north' || side === 'west' ? -1 : 1);

/** Outer walls end at the inner face of the room; the wall itself stands outside this line. */
export function wallRect(w) {
  if (w.kind === 'internal') return { x: w.x0, y: w.y0, w: r3(w.x1 - w.x0), h: r3(w.y1 - w.y0) };
  const t = w.thickness;
  return w.orientation === 'h'
    ? { x: w.x0, y: r3(w.side === 'north' ? w.y0 - t : w.y0), w: r3(w.x1 - w.x0), h: t }
    : { x: r3(w.side === 'west' ? w.x0 - t : w.x0), y: w.y0, w: t, h: r3(w.y1 - w.y0) };
}

/** `closed` holds pairs of rooms, as `a|b`, that have a wall between them although they could flow. */
export function drawWalls(parts, closed = null) {
  const found = [];
  for (const p of parts) {
    const isDeck = p.type === 'open_terrace';
    for (const [side, orientation] of SIDES) {
      const flat = orientation === 'h';
      const at = edgeAt(p, side);
      const dir = away(side);
      const [a, b] = flat ? [p.x, p.x + p.w] : [p.y, p.y + p.h];
      const near = [];
      for (const q of parts) {
        if (q === p) continue;
        const d = (edgeAt(q, OPP[side]) - at) * dir;
        const [s, e] = flat ? [q.x, q.x + q.w] : [q.y, q.y + q.h];
        if (d < -0.01 || d > WIDEST || Math.min(b, e) - Math.max(a, s) < 0.01) continue;
        near.push({ q, d, s: Math.max(a, s), e: Math.min(b, e) });
      }
      const cuts = lines([a, b, ...near.flatMap((n) => [n.s, n.e])]);
      let last = null;
      for (let i = 0; i + 1 < cuts.length; i++) {
        const mid = (cuts[i] + cuts[i + 1]) / 2;
        const hit = near.filter((n) => mid > n.s && mid < n.e).sort((m, n) => m.d - n.d)[0] || null;
        const same = last && last.q === (hit?.q || null) && Math.abs(last.d - (hit?.d ?? -1)) < 0.01;
        if (same) last.e = cuts[i + 1];
        else found.push(last = { p, side, orientation, at, dir, isDeck, q: hit?.q || null, d: hit?.d ?? -1, s: cuts[i], e: cuts[i + 1] });
      }
    }
  }

  const externalWalls = [];
  const internalWalls = [];
  const beside = (f, g) => g && g.p === f.p && g.side === f.side && g.q && g.q.type !== 'open_terrace';
  for (const [n, f] of found.entries()) {
    const { p, q, side, orientation, at, dir, s, e } = f;
    if (q && q.room === p.room) continue;
    // The joint where partitions meet is not an outer wall; the shell fills it.
    if (!q && !f.isDeck && e - s <= THICK + 0.01 && (beside(f, found[n - 1]) || beside(f, found[n + 1]))) continue;
    const qDeck = q?.type === 'open_terrace';
    if (f.isDeck && q && (qDeck ? f.d < THICK : true)) continue; // the house has its own wall here
    const flat = orientation === 'h';
    if (q && !qDeck) {
      if (dir < 0) continue; // seen from the other room
      const wall = { kind: 'internal', orientation, roomA: p.id, roomB: q.id, sideA: side, sideB: OPP[side], length: r3(e - s), thickness: r3(Math.max(f.d, 0.05)) };
      const [t0, t1] = [r3(at), r3(at + f.d)];
      Object.assign(wall, flat ? { x0: r3(s), x1: r3(e), y0: t0, y1: t1 } : { x0: t0, x1: t1, y0: r3(s), y1: r3(e) });
      if (flows(p, q) && f.d <= THIN + 0.03 && !closed?.has([p.room, q.room].sort().join('|'))) wall.open = true;
      else wall.keep = true;
      internalWalls.push(wall);
      continue;
    }
    externalWalls.push({
      kind: 'external', orientation, side, roomId: p.id, ...(qDeck ? { terraceRoomId: q.id } : {}),
      ...(flat ? { x0: r3(s), x1: r3(e), y0: r3(at), y1: r3(at) } : { x0: r3(at), x1: r3(at), y0: r3(s), y1: r3(e) }),
      length: r3(e - s), thickness: THICK,
    });
  }

  // An outer wall runs on past the end of a partition, so that no slot is left behind it.
  const isDeck = new Map(parts.map((p) => [p.id, p.type === 'open_terrace']));
  for (const w of externalWalls) {
    const flat = w.orientation === 'h';
    const [k0, k1, pos] = flat ? ['x0', 'x1', 'y0'] : ['y0', 'y1', 'x0'];
    const next = externalWalls.find((o) => o !== w && o.side === w.side && Math.abs(o[pos] - w[pos]) < 0.01
      && isDeck.get(o.roomId) === isDeck.get(w.roomId) && o[k0] - w[k1] > 0.01 && o[k0] - w[k1] < WIDEST);
    if (!next) continue;
    w[k1] = next[k0];
    w.length = r3(w[k1] - w[k0]);
  }
  externalWalls.forEach((w, i) => { w.id = `ext_${i + 1}`; });
  internalWalls.forEach((w, i) => { w.id = `int_${i + 1}`; });
  return { externalWalls, internalWalls };
}
