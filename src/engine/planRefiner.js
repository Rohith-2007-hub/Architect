/**
 * Plan refiner: improves a finished floor layout without changing which rooms it has.
 *
 * Every layout builder fills its floor with rectangles separated by one wall thickness. On such a
 * floor any shared wall can slide without opening a gap or an overlap, so this module slides walls
 * until rooms reach sensible sizes (baths at least 7 ft long, bedrooms and family lounge wide enough),
 * closes dead strips, and offers better positions for the pooja room, a third bedroom and the dining.
 *
 * It only proposes. The strategy validates every proposal in full and keeps the original layout if
 * none passes.
 */

import { WALL_CONFIG } from './config/widthProfiles.js';
import { roundFt } from './config/units.js';
import { getZoneOverlapRatio } from './vastuRuleEngine.js';

const T = WALL_CONFIG.internal;
const TOL = 0.04;
const MIN_BATH_LENGTH = 7;
const PROBES = [0.125, -0.125, 0.5, -0.5, 2, -2];
const STEPS = [1, 0.25];

const isBath = (r) => r.type === 'attached_bath' || r.type === 'common_bath';
const isFixed = (r) => r.isFrontSlabTerrace || r.type === 'staircase' || r.type === 'shaft';
const below = (v, want, k) => (v < want ? (want - v) * k : 0);
const above = (v, want, k) => (v > want ? (v - want) * k : 0);
const cloneRooms = (rooms) => rooms.map((r) => ({ ...r }));

/** Pooja size along the road and front-to-back, as used on Indian plots of this size. */
export function poojaTarget(plotWidth, plotLength) {
  return { width: plotWidth <= 45 ? 3.5 : 4.5, length: plotLength <= 55 ? 4.5 : 5 };
}

export function bathsAreFullLength(floors) {
  return floors.every((f) => f.rooms.every((r) => !isBath(r) || Math.max(r.w, r.h) >= MIN_BATH_LENGTH - 0.03));
}

/** Clear width of an open hall including the parts of it that lie side by side with no wall between. */
function openSpan(room, rooms) {
  const group = rooms.filter((r) => r !== room && r.type === room.type && (r.isExtension || room.isExtension));
  let x0 = room.x; let x1 = room.x + room.w; let y0 = room.y; let y1 = room.y + room.h;
  for (let grew = true; grew;) {
    grew = false;
    for (const g of group) {
      const covY = Math.min(g.y + g.h, room.y + room.h) - Math.max(g.y, room.y);
      const covX = Math.min(g.x + g.w, room.x + room.w) - Math.max(g.x, room.x);
      if (covY >= room.h * 0.8) {
        if (Math.abs(g.x - x1 - T) < TOL) { x1 = g.x + g.w; grew = true; }
        if (Math.abs(x0 - g.x - g.w - T) < TOL) { x0 = g.x; grew = true; }
      }
      if (covX >= room.w * 0.8) {
        if (Math.abs(g.y - y1 - T) < TOL) { y1 = g.y + g.h; grew = true; }
        if (Math.abs(y0 - g.y - g.h - T) < TOL) { y0 = g.y; grew = true; }
      }
    }
  }
  return { w: x1 - x0, h: y1 - y0 };
}

/** How far one room is from a comfortable size. 0 is ideal; hard limits cost far more than wishes. */
function roomPenalty(r, rooms, ctx) {
  const S = Math.min(r.w, r.h);
  const L = Math.max(r.w, r.h);
  const roadW = ctx.isEW ? r.h : r.w;
  const depth = ctx.isEW ? r.w : r.h;
  let p = below(S, 1, 500);

  const want = ctx.wanted.get(r.id);
  if (want) {
    if (want.road) p += Math.abs(roadW - want.road) * 80;
    if (want.depth) p += Math.abs(depth - want.depth) * 80;
  }

  if (r.isExtension) {
    p += below(S, 2.75, 30) + below(S, 3.25, 4);
    return p;
  }
  if (isBath(r)) {
    const grow = r.extendedZeroLot ? ctx.zeroLotShift : 0;
    p += above(getZoneOverlapRatio(r, 'NE', ctx.env) * r.w * r.h, ctx.bathNeLimit, 60);
    return p + below(L, MIN_BATH_LENGTH, 120) + below(L, 7.5, 3) + below(S, 4.25, 90) + below(S, 4.75, 12) + below(S, 5, 4)
      + above(S, 5.75, 25) + above(L, 7.75 + grow, 3) + above(L, 8.5 + grow, 12) + above(L, 9.4 + grow, 90) + above(r.w * r.h, 45, 1) + above(r.w * r.h, 51, 20)
      + above(L / S, 2.1, 60);
  }
  if (r.isBedroom) {
    const max = 15 + (r.extendedZeroLot ? ctx.zeroLotShift : 0);
    const master = r.type === 'master_bedroom' || /master/.test(r.id);
    return p + below(S, 10, 30) + below(S, 10.5, 12) + below(S, 11.5, 5) + below(S, master ? 12.5 : 12, 2)
      + below(L, 9.75, 60) + below(L, 11.5, 6) + below(L, 13.5, 3) + above(L, max, 200) + above(L / S, 1.9, 40);
  }
  switch (r.type) {
    case 'living':
    case 'family_lounge': {
      const o = openSpan(r, rooms);
      const s = Math.min(o.w, o.h);
      const lounge = r.type === 'family_lounge';
      return p + (lounge ? below(o.w * o.h, 170, 0.12) : 0) + below(S, 7.5, 25) + below(s, 10, 15) + below(s, 11.5, 5) + below(s, lounge ? 14 : 12.5, lounge ? 2.5 : 1.5) + above(L / S, 2.2, 60);
    }
    case 'dining':
      return p + below(r.w * r.h, 110, 0.35) + below(S, 7.25, 30) + below(S, 8.25, 3) + below(L, 8.5, 10) + above(S, 10.5, 2) + above(L, 11.5, 2.5) + above(L / S, 2.2, 60);
    case 'kitchen':
      return p + below(depth, 6.75, 80) + above(depth, 7.5, 300) + below(roadW, 7.75, 25) + below(roadW, 9, 3) + above(roadW, 13.5, 3) + above(L / S, 2.2, 60);
    case 'pooja': {
      const t = ctx.pooja;
      return p + below(S, 3.5, 90) + Math.abs(roadW - t.width) * 10 + Math.abs(depth - t.length) * 10;
    }
    case 'drawing':
      return p + below(S, 7.5, 20) + above(L, 9, 200);
    case 'utility':
      return p + below(S, 4.25, 40) + below(S, 5, 3) + above(r.w * r.h, 68, 0.5);
    case 'passage':
      return p + below(S, 3, 120) + above(S, 3.75, 3);
    case 'open_terrace':
      return p + below(S, 2, 40) + below(S, 4, 2);
    default:
      return p;
  }
}

/** Costs that depend on how rooms sit together: a hall cut in two by the pooja, or a strip between baths. */
function layoutPenalty(rooms) {
  let p = 0;
  const pooja = rooms.find((r) => r.type === 'pooja');
  if (pooja && !rooms.some((r) => r.type === 'dining' && touches(r, pooja))
    && rooms.some((r) => r.isExtension && r.type === 'living' && r.w * r.h > 85 && Math.min(r.w, r.h) < 10.5 && touches(r, pooja)
      && rooms.some((d) => d.type === 'dining' && touches(d, r)))) p += 12;
  const drawing = rooms.find((r) => r.type === 'drawing');
  const master = rooms.find((r) => r.type === 'master_bedroom' && !r.isExtension);
  for (const w of rooms) {
    if (!w.isExtension || w.type === 'open_terrace') continue;
    const S = Math.min(w.w, w.h);
    if (S < 5 && w.type === 'living' && drawing && master && touches(w, drawing) && touches(w, master)) p += 60; // dead pocket
    const L = Math.max(w.w, w.h);
    const baths = rooms.filter((b) => isBath(b) && touches(w, b));
    if (S < 3.6 && L > 7 && baths.length) p += 10;
    if (S < 6 && baths.length > 1 && !touches(baths[0], baths[1])) p += 25; // baths belong side by side, on one drain line
  }
  return p;
}

function touches(a, b) {
  const x = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const y = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return (Math.abs(x + T) < TOL && y > 0.2) || (Math.abs(y + T) < TOL && x > 0.2);
}

export function floorPenalty(rooms, ctx) {
  return rooms.reduce((s, r) => (isFixed(r) ? s : s + roomPenalty(r, rooms, ctx)), 0) + layoutPenalty(rooms);
}

/**
 * Every wall that may slide, as the rooms on its two sides. A wall is left out when any part of it
 * is an outer wall, because moving that part would change the building outline.
 */
function movableWalls(rooms, axis) {
  const [p, s, q, t] = axis === 'x' ? ['x', 'w', 'y', 'h'] : ['y', 'h', 'x', 'w'];
  const free = rooms.filter((r) => !isFixed(r));
  const seen = new Set();
  const walls = [];
  for (const start of free) {
    if (seen.has(start)) continue;
    const at = start[p] + start[s];
    const before = [start];
    const after = [];
    const queue = [[start, true]];
    const inWall = new Set([start]);
    while (queue.length) {
      const [r, isBefore] = queue.pop();
      for (const o of free) {
        if (inWall.has(o)) continue;
        const edge = isBefore ? o[p] - T : o[p] + o[s];
        if (Math.abs(edge - at) > TOL) continue;
        if (Math.min(o[q] + o[t], r[q] + r[t]) - Math.max(o[q], r[q]) <= 0.05) continue;
        inWall.add(o);
        (isBefore ? after : before).push(o);
        queue.push([o, !isBefore]);
      }
    }
    before.forEach((r) => seen.add(r));
    if (!after.length) continue;
    const span = (list) => [Math.min(...list.map((r) => r[q])), Math.max(...list.map((r) => r[q] + r[t]))];
    const [a0, a1] = span(before);
    const [b0, b1] = span(after);
    const solid = (list, lo, hi) => Math.abs(list.reduce((sum, r) => sum + r[t], 0) + T * (list.length - 1) - (hi - lo)) < 0.1;
    if (Math.abs(a0 - b0) > TOL || Math.abs(a1 - b1) > TOL || !solid(before, a0, a1) || !solid(after, b0, b1)) continue;
    walls.push({ axis, at, lo: a0, hi: a1, before, after });
  }
  return walls;
}

/** One wall continues where the other ends, so a small offset between them would show as a step. */
const meets = (a, b) => Math.min(Math.abs(a.hi - b.lo), Math.abs(b.hi - a.lo)) < T + TOL;

function slide(wall, d) {
  const [p, s] = wall.axis === 'x' ? ['x', 'w'] : ['y', 'h'];
  for (const r of wall.before) r[s] = roundFt(r[s] + d, 3);
  for (const r of wall.after) {
    r[p] = roundFt(r[p] + d, 3);
    r[s] = roundFt(r[s] - d, 3);
  }
}

/** Same as slide() without rounding, for trying a position and going straight back. */
function nudge(wall, d) {
  const [p, s] = wall.axis === 'x' ? ['x', 'w'] : ['y', 'h'];
  for (const r of wall.before) r[s] += d;
  for (const r of wall.after) { r[p] += d; r[s] -= d; }
}

const COMMON = new Set(['living', 'family_lounge', 'passage', 'dining', 'drawing', 'foyer', 'open_terrace']);

/** Shared edge between two rooms, in feet. */
function contact(a, b) {
  const x = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const y = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (Math.abs(x + T) < TOL) return Math.max(0, y);
  if (Math.abs(y + T) < TOL) return Math.max(0, x);
  return 0;
}

/** Pairs of rooms that may have a door or opening between them, with the shared edge it needs. */
function openings(rooms) {
  const list = [];
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      const [a, b] = [rooms[i], rooms[j]];
      const common = [a, b].filter((r) => COMMON.has(r.type));
      if (!common.length || (a.isFrontSlabTerrace && b.isFrontSlabTerrace)) {
        if (a.attachedTo !== b.id && b.attachedTo !== a.id) continue;
      }
      if ([a, b].some((r) => r.type === 'attached_bath') && a.attachedTo !== b.id && b.attachedTo !== a.id) continue;
      const shared = contact(a, b);
      if (shared >= 2.4) list.push({ a, b, need: Math.min(shared, 3.6) });
    }
  }
  return list;
}

/** Rooms the main door can open into, the one with the most free road-side wall first. */
function entryRooms(rooms, ctx) {
  return rooms.filter((r) => ['living', 'family_lounge', 'drawing', 'foyer'].includes(r.type))
    .map((room) => ({ room, free: ctx.freeFront(room) }))
    .filter((e) => e.free > 0)
    .sort((a, b) => b.free - a.free);
}

/** Quick check before the full validation: every room can still be reached from the hall. */
function allReachable(rooms) {
  const start = rooms.find((r) => ['living', 'drawing', 'family_lounge'].includes(r.type));
  if (!start) return true;
  const links = openings(rooms);
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const r = queue.pop();
    if (!COMMON.has(r.type) && !r.isBedroom) continue;
    for (const { a, b } of links) {
      const o = a === r ? b : b === r ? a : null;
      if (!o || seen.has(o) || (r.isBedroom && o.type !== 'attached_bath')) continue;
      if (r.type === 'dining' && o.type === 'common_bath') continue;
      seen.add(o);
      queue.push(o);
    }
  }
  return rooms.every((r) => seen.has(r) || isFixed(r) || r.type === 'open_terrace' || r.type === 'utility' || (r.isExtension && r.type.endsWith('bedroom')));
}

/** Slide every wall to where its rooms are best off, until nothing improves. Returns the final penalty. */
function slideWalls(rooms, ctx) {
  const halls = rooms.filter((r) => (r.type === 'living' || r.type === 'family_lounge') && !r.isExtension);
  const doors = openings(rooms);
  // The entrance needs its stretch of road-side wall clear of the outside staircase.
  const entries = entryRooms(rooms, ctx).slice(0, 1).map((e) => ({ room: e.room, need: Math.min(e.free, 4.75) }));
  const costOf = (list, links, entry) => {
    let sum = 0;
    for (const r of list) sum += roomPenalty(r, rooms, ctx);
    for (const d of links) sum += below(contact(d.a, d.b), d.need, 12);
    for (const e of entry) sum += below(ctx.freeFront(e.room), e.need, 40);
    return sum;
  };

  for (let sweep = 0; sweep < 14; sweep++) {
    let moved = false;
    for (const axis of ['x', 'y']) {
      const size = axis === 'x' ? 'w' : 'h';
      const walls = movableWalls(rooms, axis);
      const lines = new Map();
      for (const w of walls) {
        const k = Math.round(w.at * 8);
        if (!lines.has(k)) lines.set(k, []);
        lines.get(k).push(w);
      }
      // Walls in one line first move together, which keeps the line straight; then each may move alone.
      const moves = [...[...lines.values()].filter((g) => g.length > 1), ...walls.map((w) => [w])];
      for (const group of moves) {
        if (group.some((w) => Math.abs(w.at - group[0].at) > TOL)) continue;
        const wall = { axis, before: group.flatMap((w) => w.before), after: group.flatMap((w) => w.after) };
        const moving = new Set([...wall.before, ...wall.after]);
        const hallMoves = [...moving].some((r) => r.type === 'living' || r.type === 'family_lounge');
        const affected = hallMoves ? [...new Set([...moving, ...halls])] : [...moving];
        const links = doors.filter((d) => moving.has(d.a) || moving.has(d.b));
        const entry = entries.filter((e) => moving.has(e.room));
        const others = group.length > 1 ? [] : walls.filter((w) => w !== group[0]);
        const near = others.filter((w) => Math.abs(w.at - group[0].at) < 3 && meets(w, group[0]));
        const jogs = (at) => near.reduce((n, w) => n + (Math.abs(w.at - at) > TOL && Math.abs(w.at - at) < 3 ? 6 : 0), 0);
        const at = group[0].at;
        const now = costOf(affected, links, entry) + jogs(at);
        let best = null;
        const attempt = (d) => {
          if ((d > 0 ? wall.after : wall.before).some((r) => r[size] - Math.abs(d) < 1)) return;
          nudge(wall, d);
          const cost = costOf(affected, links, entry) + jogs(at + d);
          nudge(wall, -d);
          if (cost < now - 0.1 && (!best || cost < best.cost)) best = { d, cost };
        };
        for (const d of PROBES) attempt(d);
        for (const w of near) if (Math.abs(w.at - at) > TOL) attempt(w.at - at);
        // Only when a probe helped, look for the best distance on that side.
        if (best) for (const step of STEPS) attempt(Math.sign(best.d) * step);
        if (best) {
          slide(wall, best.d);
          group.forEach((w) => { w.at += best.d; });
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
  for (const r of rooms) {
    for (const k of ['x', 'y', 'w', 'h']) r[k] = roundFt(r[k], 3);
    r.areaSqFt = roundFt(r.w * r.h, 2);
  }
  return floorPenalty(rooms, ctx);
}

/**
 * Turn baths sideways: where a bath is too short beside a corridor that has open hall behind it,
 * push the corridor back so the bath is long along the wall and the rooms above and below gain depth.
 */
function turnBathsSideways(rooms) {
  let done = false;
  for (const axis of ['x', 'y']) {
    const size = axis === 'x' ? 'w' : 'h';
    for (const wall of movableWalls(rooms, axis)) {
      for (const [baths, corridor, sign] of [[wall.before, wall.after, 1], [wall.after, wall.before, -1]]) {
        if (!baths.length || !baths.every(isBath) || !corridor.every((r) => r.type === 'passage')) continue;
        const d = roundFt(7.5 - Math.min(...baths.map((r) => r[size])), 3);
        if (d < 0.5) continue;
        const far = movableWalls(rooms, axis).filter((w) => (sign > 0 ? w.before : w.after).every((r) => corridor.includes(r)));
        const behind = far.flatMap((w) => (sign > 0 ? w.after : w.before));
        if (!far.length || !behind.every((r) => r.isExtension && r[size] - d >= 1)) continue;
        far.forEach((w) => slide(w, sign * d));
        slide(wall, sign * d);
        done = true;
      }
    }
  }
  return done ? rooms : null;
}

/** Remove narrow hall strips that lie between a bath and another room, giving the space to the rooms beside them. */
function closeDeadStrips(rooms) {
  let out = rooms;
  let changed = false;
  for (let guard = 0; guard < 4; guard++) {
    const strip = out.find((w) => w.isExtension && ['living', 'family_lounge'].includes(w.type)
      && Math.min(w.w, w.h) < 5 && Math.max(w.w, w.h) > 7 && out.some((b) => isBath(b) && touches(w, b)) && !w.keep);
    if (!strip) break;
    const [p, s, q, t] = strip.w > strip.h ? ['y', 'h', 'x', 'w'] : ['x', 'w', 'y', 'h'];
    const side = (isBefore) => out.filter((r) => !isFixed(r) && r !== strip
      && Math.abs(isBefore ? r[p] + r[s] + T - strip[p] : r[p] - T - strip[p] - strip[s]) < TOL
      && r[q] >= strip[q] - TOL && r[q] + r[t] <= strip[q] + strip[t] + TOL);
    const fits = (list) => list.length && list.some(isBath)
      && Math.abs(list.reduce((sum, r) => sum + r[t], 0) + T * (list.length - 1) - strip[t]) < 0.1;
    const a = side(true);
    const b = side(false);
    if (fits(a)) a.forEach((r) => { r[s] = roundFt(r[s] + T + strip[s], 3); });
    else if (fits(b)) b.forEach((r) => { r[p] = strip[p]; r[s] = roundFt(r[s] + T + strip[s], 3); });
    else { strip.keep = true; continue; }
    out = out.filter((r) => r !== strip);
    changed = true;
  }
  out.forEach((r) => { delete r.keep; });
  return changed ? out : null;
}

/**
 * Small plots: give a short bath the little corridor or hall corner next to it. The bath then opens
 * straight to the hall or its bedroom. Returns one layout per useful combination.
 */
function absorbCorridors(rooms) {
  const small = (r) => (r.type === 'passage' || (r.isExtension && ['living', 'family_lounge'].includes(r.type))) && r.w * r.h <= 48;
  const short = (r) => isBath(r) && Math.max(r.w, r.h) < MIN_BATH_LENGTH;
  const options = [];
  for (const piece of rooms.filter(small)) {
    for (const [p, s, q, t] of [['x', 'w', 'y', 'h'], ['y', 'h', 'x', 'w']]) {
      for (const isBefore of [true, false]) {
        const baths = rooms.filter((r) => isBath(r)
          && Math.abs(isBefore ? r[p] + r[s] + T - piece[p] : r[p] - T - piece[p] - piece[s]) < TOL
          && r[q] >= piece[q] - TOL && r[q] + r[t] <= piece[q] + piece[t] + TOL);
        if (!baths.some(short) || Math.abs(baths.reduce((n, r) => n + r[t], 0) + T * (baths.length - 1) - piece[t]) > 0.1) continue;
        if (baths.some((r) => r[s] + T + piece[s] > 10.5)) continue;
        options.push({ piece: piece.id, baths: baths.map((r) => r.id), p, s, isBefore });
      }
    }
  }
  const out = [];
  for (let mask = 1; mask < 1 << Math.min(options.length, 3); mask++) {
    const chosen = options.filter((_, i) => mask & (1 << i));
    const used = chosen.flatMap((o) => [o.piece, ...o.baths]);
    if (new Set(used).size !== used.length) continue;
    let next = cloneRooms(rooms);
    for (const { piece: id, baths, p, s, isBefore } of chosen) {
      const piece = next.find((r) => r.id === id);
      for (const r of next.filter((o) => baths.includes(o.id))) {
        if (!isBefore) r[p] = piece[p];
        r[s] = roundFt(r[s] + T + piece[s], 3);
      }
      next = next.filter((r) => r !== piece);
    }
    out.push(next);
  }
  return out;
}

/**
 * Small plots: a short attached bath stacked with a corridor between its bedroom and the hall. Move
 * the bath to the bedroom's outer side at full depth, so the bedroom opens straight to the hall.
 */
function bathToOuterSide(rooms) {
  for (const bath of rooms.filter((r) => r.type === 'attached_bath' && Math.max(r.w, r.h) < MIN_BATH_LENGTH)) {
    const bed = rooms.find((r) => r.id === bath.attachedTo);
    if (!bed) continue;
    for (const [p, s, q, t] of [['x', 'w', 'y', 'h'], ['y', 'h', 'x', 'w']]) {
      if (Math.abs(bed[p] + bed[s] + T - bath[p]) > TOL && Math.abs(bath[p] + bath[s] + T - bed[p]) > TOL) continue;
      const column = rooms.filter((r) => Math.abs(r[p] - bath[p]) < TOL && Math.abs(r[s] - bath[s]) < TOL
        && r[q] >= bed[q] - TOL && r[q] + r[t] <= bed[q] + bed[t] + TOL);
      if (column.length < 2 || column.some((r) => r !== bath && r.type !== 'passage' && !(r.isExtension && r.type === 'living'))) continue;
      if (Math.abs(column.reduce((n, r) => n + r[t], 0) + T * (column.length - 1) - bed[t]) > 0.1 || bed[t] > 10) continue;
      if (bed[p] < bath[p]) {
        const start = bed[p];
        bed[p] = roundFt(start + bath[s] + T, 3);
        bath[p] = start;
      } else {
        const start = bath[p];
        bed[p] = start;
        bath[p] = roundFt(start + bed[s] + T, 3);
      }
      bath[q] = bed[q];
      bath[t] = bed[t];
      return rooms.filter((r) => r === bath || !column.includes(r));
    }
  }
  return null;
}

/** Swap the pooja row with the open hall behind it, so the pooja sits beside the dining and the hall stays in one piece. */
function movePoojaInward(rooms) {
  const pooja = rooms.find((r) => r.type === 'pooja');
  if (!pooja) return null;
  for (const [p, s, q, t] of [['y', 'h', 'x', 'w'], ['x', 'w', 'y', 'h']]) {
    const row = [pooja, ...rooms.filter((r) => r.isExtension && Math.abs(r[p] - pooja[p]) < TOL && Math.abs(r[s] - pooja[s]) < TOL && touches(r, pooja))];
    const lo = Math.min(...row.map((r) => r[q]));
    const hi = Math.max(...row.map((r) => r[q] + r[t]));
    const hall = rooms.find((r) => r.isExtension && r.type === 'living' && !row.includes(r) && r.w * r.h > 45
      && Math.abs(r[q] - lo) < TOL && Math.abs(r[q] + r[t] - hi) < TOL && touches(r, pooja));
    if (!hall) continue;
    const start = Math.min(pooja[p], hall[p]);
    const rowFirst = pooja[p] < hall[p];
    const rowSize = pooja[s];
    if (rowFirst) {
      hall[p] = start;
      row.forEach((r) => { r[p] = roundFt(start + hall[s] + T, 3); });
    } else {
      row.forEach((r) => { r[p] = start; });
      hall[p] = roundFt(start + rowSize + T, 3);
    }
    return rooms;
  }
  return null;
}

/**
 * West-facing, bedroom in front of a pooja that is squeezed into the rear corner: put the bedroom in
 * the corner, the pooja in front of it on the north wall, and the dining in the open strip beside.
 */
function bedroomToRearCorner(rooms, ctx) {
  if (ctx.facing !== 'west') return null;
  const pooja = rooms.find((r) => r.type === 'pooja');
  const kitchen = rooms.find((r) => r.type === 'kitchen');
  const dining = rooms.find((r) => r.type === 'dining' && !r.isExtension);
  if (!pooja || !kitchen || !dining) return null;
  const top = pooja.y;
  const bed = rooms.find((r) => r.isBedroom && Math.abs(r.y - top) < TOL && r.x + r.w < pooja.x);
  if (!bed) return null;
  const x0 = bed.x;
  const x1 = pooja.x + pooja.w;
  const y1 = kitchen.y - T;
  const inside = rooms.filter((r) => r.x >= x0 - TOL && r.y + r.h <= y1 + TOL);
  if (inside.some((r) => ![bed, pooja, dining].includes(r) && !r.isExtension)) return null;
  if (Math.abs(Math.max(...inside.map((r) => r.x + r.w)) - x1) > TOL || Math.abs(Math.max(...inside.map((r) => r.y + r.h)) - y1) > TOL) return null;
  const W = x1 - x0;
  const H = y1 - top;
  const strip = Math.max(7.5, H - 14 - T);
  const bedH = roundFt(H - strip - T, 3);
  const bedW = roundFt(Math.min(14.875, W - T - ctx.pooja.length), 3);
  const restW = roundFt(W - bedW - T, 3);
  if (bedH < 10.5 || bedW < 10.5 || restW < 4 || restW > 7.25) return null;

  const wing = inside.find((r) => r.isExtension && r.type === 'living');
  if (!wing) return null;
  const mkWing = (n, x, y, w, h) => ({ ...wing, id: `f0_living_wing_c${n}`, x: roundFt(x, 3), y: roundFt(y, 3), w: roundFt(w, 3), h: roundFt(h, 3) });
  const put = (r, x, y, w, h) => Object.assign(r, { x: roundFt(x, 3), y: roundFt(y, 3), w: roundFt(w, 3), h: roundFt(h, 3) });
  const py = top + bedH + T;
  const lobbyW = kitchen.x - TOL > x0 + 8 ? x1 - kitchen.x : 0;
  put(bed, x1 - bedW, top, bedW, bedH);
  put(pooja, x0, top, restW, ctx.pooja.width);
  put(dining, x0, py, W - (lobbyW ? lobbyW + T : 0), strip);
  const kept = rooms.filter((r) => !inside.includes(r) || [bed, pooja, dining].includes(r));
  kept.push(mkWing(1, x0, top + ctx.pooja.width + T, restW, bedH - ctx.pooja.width - T));
  if (lobbyW) kept.push(mkWing(2, x1 - lobbyW, py, lobbyW, strip));
  return kept;
}

function makeContext(raw, input, floorIndex) {
  const geom = raw.plotGeom;
  const isEW = geom.facing === 'east' || geom.facing === 'west';
  const wanted = new Map();
  const bias = input.aiPreferences?.roomSizeBias;
  if (bias) {
    const base = new Map((input.aiPreferences.baselineRooms || []).map((b) => [b.id, b]));
    for (const r of raw.floors[floorIndex].rooms) {
      if (r.isExtension) continue;
      const b = bias[r.id] || (floorIndex === 0 ? bias[r.type] : null);
      if (!b) continue;
      const from = base.get(r.id) || r;
      const road = isEW ? from.h : from.w;
      const depth = isEW ? from.w : from.h;
      wanted.set(r.id, {
        road: Number.isFinite(b.targetWidthFt) ? b.targetWidthFt : Number.isFinite(b.widthDelta) ? road + b.widthDelta : null,
        depth: Number.isFinite(b.targetDepthFt) ? b.targetDepthFt : Number.isFinite(b.depthDelta) ? depth + b.depthDelta : null,
      });
    }
  }
  const env = geom.innerRect;
  const stair = raw.externalStair?.rect;
  const [q, t] = isEW ? ['y', 'h'] : ['x', 'w'];
  const freeFront = (r) => {
    const onRoad = { north: r.y <= env.y + TOL, south: r.y + r.h >= env.y + env.h - TOL, west: r.x <= env.x + TOL, east: r.x + r.w >= env.x + env.w - TOL }[geom.facing];
    if (!onRoad) return 0;
    if (!stair) return r[t];
    const before = Math.min(r[q] + r[t], stair[q]) - r[q];
    const after = r[q] + r[t] - Math.max(r[q], stair[q] + stair[t]);
    return Math.max(before, after, 0);
  };
  return {
    facing: geom.facing,
    freeFront,
    env,
    // Baths stay out of the northeast (sq ft); only the narrowest west plots allow some, as the Vastu rule does.
    bathNeLimit: floorIndex === 0 && geom.facing === 'west' && env.h < 20.5 ? 14 : 0.15,
    isEW,
    wanted,
    pooja: poojaTarget(geom.plotWidth, geom.plotLength),
    zeroLotShift: raw.floors[floorIndex].zeroLotShiftFt || 0,
  };
}

/**
 * Proposals for one floor, best first. Many candidates share a floor (same rooms, another stair or
 * parking), and the second floor often repeats the first, so results are kept in `cache` by geometry.
 */
function floorProposals(raw, input, floorIndex, cache) {
  const ctx = makeContext(raw, input, floorIndex);
  const source = raw.floors[floorIndex].rooms;
  const stair = raw.externalStair?.rect;
  const key = `${floorIndex > 0}|${ctx.zeroLotShift}|${stair ? (ctx.isEW ? `${stair.y},${stair.h}` : `${stair.x},${stair.w}`) : ''}|${[...ctx.wanted].map(([id, w]) => `${id}:${w.road}:${w.depth}`)}|${source
    .map((r) => `${r.type}${r.isExtension ? 'e' : ''}${r.isFrontSlabTerrace ? 'f' : ''}${r.extendedZeroLot ? 'z' : ''},${r.x},${r.y},${r.w},${r.h}`).join(';')}`;
  let found = cache.get(key);
  if (!found) {
    found = computeProposals(source, ctx, floorIndex).map((rooms) => rooms.map((r) => ({
      from: source.findIndex((o) => o.id === r.id), room: r,
    })));
    cache.set(key, found);
  }
  // Take over the sizes only: ids and names belong to this floor.
  return found.map((list) => list.map(({ from, room }) => (from < 0 ? { ...room } : {
    ...source[from], x: room.x, y: room.y, w: room.w, h: room.h, areaSqFt: room.areaSqFt,
  })));
}

function computeProposals(source, ctx, floorIndex) {
  const starts = [cloneRooms(source)];
  const tidy = closeDeadStrips(cloneRooms(source));
  if (tidy) starts.push(tidy);
  for (const base of [...starts]) {
    const turned = turnBathsSideways(cloneRooms(base));
    if (turned) starts.push(turned);
  }
  let best = improve(starts, ctx, floorIndex);
  if (!best.length || best[0].rooms.some((r) => isBath(r) && Math.max(r.w, r.h) < MIN_BATH_LENGTH - 0.03)) {
    // Sliding walls was not enough: let the baths take over corridor space.
    const more = absorbCorridors(source);
    const outer = bathToOuterSide(cloneRooms(source));
    if (outer) more.push(outer, ...absorbCorridors(outer));
    best = best.concat(improve(more, ctx, floorIndex));
  }
  return best.sort((a, b) => a.penalty - b.penalty).map((o) => o.rooms);
}

function improve(starts, ctx, floorIndex) {
  if (floorIndex === 0) {
    for (const base of [...starts]) {
      // West-facing houses have the northeast at the back, where moving it would only leave an empty corner.
      const inward = ctx.facing === 'west' ? null : movePoojaInward(cloneRooms(base));
      if (inward) starts.push(inward);
      const corner = bedroomToRearCorner(cloneRooms(base), ctx);
      if (corner) { corner.preferred = true; starts.push(corner); }
    }
  }
  return starts
    .map((rooms) => ({ rooms, penalty: slideWalls(rooms, ctx) - (rooms.preferred ? 30 : 0) }))
    .filter((o) => allReachable(o.rooms))
    .sort((a, b) => a.penalty - b.penalty);
}

/** Comfort score of a finished plan: 0 is ideal. */
export function planPenalty(raw, input) {
  return raw.floors.reduce((s, f, i) => s + floorPenalty(f.rooms, makeContext(raw, input, i)) * (i === 0 ? 1 : 0.6), 0);
}

/**
 * Versions of a raw candidate to try in turn. When the validator refuses one, the floors it blames
 * move on to their next proposal; the last version is always the untouched original.
 */
export function createRefinements(raw, input, cache = new Map()) {
  const options = raw.floors.map((_, i) => [...floorProposals(raw, input, i, cache), raw.floors[i].rooms]);
  const at = options.map(() => 0);
  const build = () => ({
    ...raw,
    floors: raw.floors.map((f, i) => ({ ...f, rooms: cloneRooms(options[i][at[i]]) })),
  });
  return {
    first: build,
    next(failures) {
      const blamed = new Set(failures.map((f) => f.floor).filter((i) => Number.isInteger(i) && at[i] < options[i].length - 1));
      if (!blamed.size) at.forEach((k, i) => { if (k < options[i].length - 1) blamed.add(i); });
      if (!blamed.size) return null;
      blamed.forEach((i) => { at[i] += 1; });
      return build();
    },
  };
}
