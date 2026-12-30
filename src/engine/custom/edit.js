/** Moving, stretching and reshaping rooms on the plan. Everything here works on plain outlines in feet. */

import { toWorld } from './frame.js';
import { FLOOR_KEYS, ROOM_KINDS, isBath, isBedroom, isHouse } from './roomKinds.js';
import { boxOf, cleanOutline, isGoodOutline, outlineRects, overlapArea, r3, rectPoints } from './shapes.js';
import { THICK, THIN } from './walls.js';

const STEP_ROOM = 3; // free ground in front of the first step
export const STEP = 0.5;
export const toStep = (v, step = STEP) => r3(Math.round(v / step) * step);
export const shift = (pts, dx, dy) => pts.map(([x, y]) => [r3(x + dx), r3(y + dy)]);

/** Wall needed between two neighbours on the plan. */
export const gapBetween = (a, b) => (isHouse(a) && isHouse(b) && (a === 'open_terrace') === (b === 'open_terrace') ? THIN : THICK);

/** The sides of an outline: `axis` is the direction they can be pushed in, `out` points away from the room. */
export function sidesOf(pts) {
  let turn = 0;
  pts.forEach(([x, y], i) => { const [u, v] = pts[(i + 1) % pts.length]; turn += x * v - u * y; });
  const cw = Math.sign(turn) || 1;
  return pts.map(([x0, y0], i) => {
    const [x1, y1] = pts[(i + 1) % pts.length];
    const flat = Math.abs(y1 - y0) < Math.abs(x1 - x0);
    return flat
      ? { i, axis: 'y', at: y0, a: Math.min(x0, x1), b: Math.max(x0, x1), out: x1 > x0 ? -cw : cw }
      : { i, axis: 'x', at: x0, a: Math.min(y0, y1), b: Math.max(y0, y1), out: y1 > y0 ? cw : -cw };
  });
}

/** Push one side to a new place. The neighbouring sides become longer or shorter. */
export function moveSide(pts, i, at) {
  const s = sidesOf(pts)[i];
  const k = s.axis === 'x' ? 0 : 1;
  const out = pts.map((p) => [...p]);
  out[i][k] = r3(at);
  out[(i + 1) % pts.length][k] = r3(at);
  return out;
}

/** Cut a side at `along`, so that the half nearest to `pull` can be pushed by itself. Returns that half's number. */
export function splitSide(pts, i, along, first) {
  const s = sidesOf(pts)[i];
  const p = s.axis === 'x' ? [s.at, r3(along)] : [r3(along), s.at];
  const out = [...pts.slice(0, i + 1), p, [...p], ...pts.slice(i + 1)];
  return { pts: out, i: first ? i : i + 2 };
}

/** A quarter turn to the right about the middle. */
export function turnRoom(pts) {
  const b = boxOf(pts);
  const x = toStep(b.x + b.w / 2 - b.h / 2, 0.125), y = toStep(b.y + b.h / 2 - b.w / 2, 0.125);
  return pts.map(([px, py]) => [r3(x + b.h - (py - b.y)), r3(y + (px - b.x))]);
}

/** A quarter turn to the right, settled where it meets its neighbours again and covers them the least. */
export function turnInPlace(design, room, plot) {
  const turned = { ...room, pts: turnRoom(room.pts) };
  const b = boxOf(turned.pts);
  const old = boxOf(room.pts);
  const guides = guidesFor(design, turned, plot);
  const others = design.rooms.filter((o) => o.id !== room.id && (o.floor === room.floor || o.type === 'stairs' || room.type === 'stairs'))
    .map((o) => ({ rects: outlineRects(o.pts), gap: gapBetween(room.type, o.type) - 0.02 }));
  const mine = outlineRects(turned.pts);
  const pad = isHouse(room.type) && room.type !== 'open_terrace' ? THICK : 0;
  const spots = (axis, from, size) => [...new Set([axis === 'x' ? b.x : b.y, from, r3(from + (axis === 'x' ? old.w : old.h) - size),
    ...guides.filter((g) => g.axis === axis).map((g) => r3(g.out < 0 ? g.at : g.at - size))])];
  // A room that kept the open space around the house goes on doing so.
  const s = pad ? design.setbacks : { left: 0, rear: 0, right: 0, front: 0 };
  const beyond = (x, y, w, h) => Math.max(0, s.left + pad - x) + Math.max(0, s.rear + pad - y) + Math.max(0, x + w - plot.plotWidth + s.right + pad) + Math.max(0, y + h - plot.plotLength + s.front + pad);
  const was = beyond(old.x, old.y, old.w, old.h);
  let best = null;
  for (const x of spots('x', old.x, b.w)) {
    if (x < pad - 0.01 || x + b.w > plot.plotWidth - pad + 0.01) continue;
    for (const y of spots('y', old.y, b.h)) {
      if (y < pad - 0.01 || y + b.h > plot.plotLength - pad + 0.01) continue;
      const far = Math.hypot(x - b.x, y - b.y);
      if (far > Math.abs(b.w - b.h) / 2 + 3) continue; // it stays where the customer looks
      const here = mine.map((q) => ({ ...q, x: q.x + x - b.x, y: q.y + y - b.y }));
      const over = others.reduce((s, o) => s + here.reduce((t, p) => t + o.rects.reduce((u, q) => u + overlapArea(p, q, o.gap), 0), 0), 0);
      const value = over * 2 + far + Math.max(0, beyond(x, y, b.w, b.h) - was) * 4;
      if (!best || value < best.value - 1e-6) best = { value, x, y };
    }
  }
  return { ...turned, pts: best ? shift(turned.pts, best.x - b.x, best.y - b.y) : turned.pts };
}

/** Doors and windows that were placed by hand turn with their room. */
export function turnOpenings(openings, id) {
  return Object.fromEntries(Object.entries(openings).map(([k, o]) => [k, o.room === id && /:(?:new|door):/.test(k) ? { ...o, fx: r3(1 - o.fy), fy: o.fx } : o]));
}

/** Stretch a room to a new width and depth from its top left corner. */
export function sizeRoom(pts, w, h) {
  const b = boxOf(pts);
  return cleanOutline(pts.map(([x, y]) => [b.x + ((x - b.x) * w) / b.w, b.y + ((y - b.y) * h) / b.h]));
}

/** Lines a wall may settle on: the neighbours' walls, the plot and the open space around the house. */
export function guidesFor(design, room, plot) {
  const list = [];
  for (const o of design.rooms) {
    if (o.id === room.id) continue;
    const here = o.floor === room.floor || o.type === 'stairs' || room.type === 'stairs';
    const under = !here && isHouse(o.type) && isHouse(room.type) && o.floor === room.floor - 1;
    if (!here && !under) continue;
    const gap = gapBetween(room.type, o.type);
    for (const s of sidesOf(o.pts)) {
      if (here) list.push({ axis: s.axis, out: -s.out, at: r3(s.at + s.out * gap), a: s.a, b: s.b, touch: true });
      list.push({ axis: s.axis, out: s.out, at: s.at, a: s.a, b: s.b, touch: false });
    }
  }
  const { plotWidth: W, plotLength: L } = plot;
  const s = design.setbacks;
  const pad = isHouse(room.type) && room.type !== 'open_terrace' ? THICK : 0;
  const box = (l, t, r, b) => [['x', -1, l + pad], ['y', -1, t + pad], ['x', 1, W - r - pad], ['y', 1, L - b - pad]]
    .forEach(([axis, out, at]) => list.push({ axis, out, at: r3(at), a: -99, b: 999, touch: false }));
  box(0, 0, 0, 0);
  if (isHouse(room.type)) box(s.left, s.rear, s.right, s.front);
  if (room.type === 'stairs') box(STEP_ROOM, STEP_ROOM, STEP_ROOM, STEP_ROOM);
  return list;
}

/** How far to nudge the given sides along `axis` so that one of them meets a line. */
export function settle(sides, guides, axis, reach) {
  let best = null;
  for (const s of sides) {
    if (s.axis !== axis) continue;
    for (const g of guides) {
      if (g.axis !== axis || g.out !== s.out) continue;
      const d = g.at - s.at;
      if (Math.abs(d) > reach) continue;
      if (g.touch && Math.min(g.b, s.b) - Math.max(g.a, s.a) < 0.4) continue;
      const score = Math.abs(d) + (g.touch ? 0 : reach * 0.35);
      if (!best || score < best.score - 1e-6) best = { score, d, guide: g };
    }
  }
  return best;
}

/** Drag a whole room: it meets the walls around it, or moves in half feet. */
export function dragRoom(room, dx, dy, guides, reach) {
  const raw = shift(room.pts, dx, dy);
  const sides = sidesOf(raw);
  const b = boxOf(raw);
  const x = settle(sides, guides, 'x', reach), y = settle(sides, guides, 'y', reach);
  return {
    pts: shift(raw, x ? x.d : toStep(b.x) - b.x, y ? y.d : toStep(b.y) - b.y),
    lines: [x, y].filter(Boolean).map((s) => s.guide),
  };
}

/** Pull one side: it meets the walls around it, or the room grows in half feet. */
export function dragSide(pts, i, at, guides, reach) {
  const s = { ...sidesOf(pts)[i], at };
  const hit = settle([s], guides, s.axis, reach);
  const b = boxOf(pts);
  const far = s.axis === 'x' ? (s.out > 0 ? b.x : b.x + b.w) : (s.out > 0 ? b.y : b.y + b.h);
  const next = moveSide(pts, i, hit ? at + hit.d : far + toStep(at - far));
  return isGoodOutline(next, 2) ? { pts: next, lines: hit ? [hit.guide] : [] } : null;
}

const clash = (a, b, gap) => a.some((p) => b.some((q) => p.x < q.x + q.w + gap - 0.01 && p.x + p.w > q.x - gap + 0.01 && p.y < q.y + q.h + gap - 0.01 && p.y + p.h > q.y - gap + 0.01));

/** The nearest free place for a room that fits, scored by `cost(box)`; null when there is none. */
export function freePlace(design, room, plot, cost, { tight = true } = {}) {
  const b = boxOf(room.pts);
  const guides = guidesFor(design, room, plot);
  const others = design.rooms.filter((o) => o.id !== room.id && (o.floor === room.floor || o.type === 'stairs' || room.type === 'stairs'))
    .map((o) => ({ rects: outlineRects(o.pts), gap: gapBetween(room.type, o.type) }));
  const spots = (axis, size) => [...new Set([axis === 'x' ? b.x : b.y, ...guides.filter((g) => g.axis === axis).map((g) => r3(g.out < 0 ? g.at : g.at - size))])];
  const { plotWidth: W, plotLength: L } = plot;
  const s = tight && isHouse(room.type) ? design.setbacks : { left: 0, right: 0, front: 0, rear: 0 };
  const pad = isHouse(room.type) && room.type !== 'open_terrace' ? THICK : 0;
  const mine = outlineRects(room.pts);
  let best = null;
  for (const x of spots('x', b.w)) {
    if (x < s.left + pad - 0.01 || x + b.w > W - s.right - pad + 0.01) continue;
    for (const y of spots('y', b.h)) {
      if (y < s.rear + pad - 0.01 || y + b.h > L - s.front - pad + 0.01) continue;
      const value = cost({ x, y, w: b.w, h: b.h });
      if (best && value >= best.value) continue;
      const here = mine.map((q) => ({ ...q, x: q.x + x - b.x, y: q.y + y - b.y }));
      if (others.some((o) => clash(here, o.rects, o.gap))) continue;
      best = { value, dx: x - b.x, dy: y - b.y };
    }
  }
  return best ? shift(room.pts, best.dx, best.dy) : null;
}

/**
 * How badly stairs stand for the rooms beside them, 0 being good. Upstairs one steps off along the
 * long side against the house; the first step is on the other long side, or at the north end.
 */
function stairTrouble(view, rooms, plot) {
  const turned = plot.facing === 'east' || plot.facing === 'west';
  const [W, H] = turned ? [plot.plotLength, plot.plotWidth] : [plot.plotWidth, plot.plotLength];
  const r = toWorld(view, plot);
  const flat = r.w >= r.h;
  const near = rooms.map((b) => toWorld(b, plot));
  const strip = (side, d) => ({ north: { ...r, y: r.y - d, h: d }, south: { ...r, y: r.y + r.h, h: d }, west: { ...r, x: r.x - d, w: d }, east: { ...r, x: r.x + r.w, w: d } })[side];
  const touch = (side) => near.reduce((v, b) => v + overlapArea(strip(side, 1), b), 0);
  const [a, b] = flat ? ['north', 'south'] : ['west', 'east'];
  const house = touch(a) > touch(b) ? a : b;
  const step = strip(flat ? (house === a ? b : a) : 'north', STEP_ROOM);
  const isShut = step.x < -0.01 || step.y < -0.01 || step.x + step.w > W + 0.01 || step.y + step.h > H + 0.01 || near.some((o) => overlapArea(step, o) > 1);
  return (touch(house) > 0.9 ? 0 : 18) + (isShut ? 14 : 0);
}

// Where Vastu likes each room, as a share of the way from west to east and from north to south.
const LIKES = { kitchen: [0.85, 0.85], pooja: [0.85, 0.1], master_bedroom: [0.1, 0.9], living: [0.7, 0.25], common_bath: [0.1, 0.35], attached_bath: [0.1, 0.5], store: [0.1, 0.8], utility: [0.6, 0.9], other_bedroom: [0.1, 0.3], dining: [0.4, 0.5] };
const COMPASS = { south: (e, s) => [e, s], north: (e, s) => [1 - e, 1 - s], east: (e, s) => [1 - s, e], west: (e, s) => [s, 1 - e] };

/** A new room of the given kind at a sensible size and place. `at` = where the customer let go of it. */
export function newRoom(design, type, floor, plot, at = null) {
  const kind = ROOM_KINDS[type];
  let n = 1;
  while (design.rooms.some((r) => r.id === `r${n}`)) n++;
  const { plotWidth: W, plotLength: L, facing } = plot;
  const make = (w, h) => ({ id: `r${n}`, type, floor: kind.groundOnly ? 0 : floor, pts: rectPoints(r3((at ? at[0] : W / 2) - w / 2), r3((at ? at[1] : L / 2) - h / 2), w, h) });
  if (at) {
    const room = make(kind.w, kind.h);
    return { room: { ...room, pts: dragRoom(room, 0, 0, guidesFor(design, room, plot), 1).pts }, fits: true };
  }

  const near = design.rooms.filter((r) => r.floor === (kind.groundOnly ? 0 : floor) && isHouse(r.type));
  const s = design.setbacks;
  const liking = LIKES[type] && COMPASS[facing](...LIKES[type]);
  const target = type === 'car' ? [W * 0.2, L] : type === 'bike' ? [W * 0.75, L] : type === 'stairs' ? [W, L * 0.75]
    : liking ? [s.left + (W - s.left - s.right) * liking[0], s.rear + (L - s.rear - s.front) * liking[1]] : [W / 2, L / 2];
  const served = new Set();
  if (type === 'attached_bath') {
    for (const bath of near.filter((r) => r.type === type)) {
      const bed = near.filter((r) => isBedroom(r.type)).sort((a, b) => apart(boxOf(a.pts), boxOf(bath.pts)) - apart(boxOf(b.pts), boxOf(bath.pts)))[0];
      if (bed) served.add(bed.id);
    }
  }
  const beds = type === 'attached_bath' ? near.filter((r) => isBedroom(r.type) && !served.has(r.id)).map((r) => boxOf(r.pts)) : [];
  const boxes = near.map((r) => boxOf(r.pts));
  // Most rooms are entered from the hall, the dining area or a passage.
  const stairs = design.rooms.filter((r) => r.type === 'stairs').map((r) => boxOf(r.pts))[0];
  const doors = (isHouse(type) || type === 'stairs') && !['attached_bath', 'open_terrace', 'utility'].includes(type)
    ? near.filter((r) => ['living', 'dining', 'passage'].includes(r.type)).map((r) => boxOf(r.pts)) : [];
  const bedrooms = isBath(type) ? near.filter((r) => isBedroom(r.type)).map((r) => boxOf(r.pts)) : [];
  // A bath with no free wall at the hall is better beside a bedroom than on its own.
  const noDoor = (b) => (doors.some((o) => shares(o, b)) ? 0 : bedrooms.some((o) => shares(o, b)) ? 20 : isBath(type) ? 60 : 40);
  const cost = (b) => {
    let v = Math.hypot(b.x + b.w / 2 - target[0], b.y + b.h / 2 - target[1]) * (type === 'car' || type === 'bike' ? 3 : 1);
    if (isHouse(type) && boxes.length) v += Math.max(0, Math.min(...boxes.map((o) => apart(o, b))) - 0.5) * 4;
    if (type === 'stairs') v += stairTrouble(b, doors, plot);
    else if (stairs && (type === 'living' || type === 'passage')) v += stairTrouble(stairs, [...doors, b], plot);
    if (doors.length && type !== 'stairs') v += noDoor(b);
    if (beds.length) v += beds.some((o) => shares(o, b)) ? 0 : 60;
    if (isBath(type) || isBedroom(type)) v += b.x > s.left + THICK + 0.1 && b.x + b.w < W - s.right - THICK - 0.1 && b.y > s.rear + THICK + 0.1 && b.y + b.h < L - s.front - THICK - 0.1 ? 8 : 0;
    return v;
  };
  const sizes = kind.fixed ? [[kind.w, kind.h], [kind.h, kind.w]] : [[kind.w, kind.h], [kind.h, kind.w], [toStep((kind.w + kind.least) / 2), toStep(kind.h * 0.85)], [toStep(kind.h * 0.85), toStep((kind.w + kind.least) / 2)]];
  // Smaller inside the open space is better than bigger across it.
  for (const tight of [true, false]) {
    for (const [w, h] of sizes) {
      const room = make(w, h);
      const pts = freePlace(design, room, plot, cost, { tight });
      if (pts) return { room: { ...room, pts }, fits: true };
    }
  }
  const room = make(kind.w, kind.h);
  return { room: kind.outdoor ? { ...room, pts: rectPoints(0.5, r3(L - kind.h - 0.5), kind.w, kind.h) } : room, fits: false };
}

const apart = (a, b) => Math.hypot(Math.max(0, a.x - b.x - b.w, b.x - a.x - a.w), Math.max(0, a.y - b.y - b.h, b.y - a.y - a.h));

/** True when two rooms stand side by side with enough common wall for a door. */
const shares = (a, b) => {
  const x = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), y = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return Math.max(x, y) >= 2.9 && Math.min(x, y) > -0.5;
};

export const floorCountOf = (floors) => FLOOR_KEYS.indexOf(floors) + 1;
