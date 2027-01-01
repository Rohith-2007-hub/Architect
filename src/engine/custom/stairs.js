/**
 * Stairs the way a customer's drawing shows them: any size, inside the house or beside it. The plan
 * keeps them as an open shaft through all floors, with the same fields as the stairs of other plans.
 */

import { boxOf, overlapArea, r3, without } from './shapes.js';
import { THICK } from './walls.js';

const PAD = 0.5; // the posts of the stairs stand in the walls around them
const REACH = 1.3; // rooms this close share a wall with the stairs
const HALLS = new Set(['living', 'passage', 'dining', 'family_lounge', 'drawing', 'open_terrace']);
const rect = (x, y, w, h) => ({ x: r3(x), y: r3(y), w: r3(w), h: r3(h) });

/** The sides of the shaft that `strip` touches; `side` is the wall of the room behind it. */
function edgesOf(strip, core) {
  const [x1, y1, cx1, cy1] = [strip.x + strip.w, strip.y + strip.h, core.x + core.w, core.y + core.h];
  const flat = { orientation: 'h', start: strip.x, end: r3(x1) };
  const tall = { orientation: 'v', start: strip.y, end: r3(y1) };
  return [
    Math.abs(strip.y - core.y) < 0.01 && { side: 'south', ...flat, wallPos: core.y },
    Math.abs(y1 - cy1) < 0.01 && { side: 'north', ...flat, wallPos: r3(cy1) },
    Math.abs(strip.x - core.x) < 0.01 && { side: 'east', ...tall, wallPos: core.x },
    Math.abs(x1 - cx1) < 0.01 && { side: 'west', ...tall, wallPos: r3(cx1) },
  ].filter(Boolean);
}

const beyond = (e) => {
  const at = e.side === 'south' || e.side === 'east' ? e.wallPos - REACH : e.wallPos;
  return e.orientation === 'h' ? { x: e.start, y: at, w: e.end - e.start, h: REACH } : { x: at, y: e.start, w: REACH, h: e.end - e.start };
};
/** The stretches of this side, as [from, to], where none of `rects` stands. */
const bareParts = (e, rects) => {
  const b = beyond(e);
  const [k, size, across, deep] = e.orientation === 'h' ? ['x', 'w', 'y', 'h'] : ['y', 'h', 'x', 'w'];
  return without(e.start, e.end, rects.filter((r) => Math.min(b[across] + b[deep], r[across] + r[deep]) - Math.max(b[across], r[across]) > 0.05).map((r) => [r[k], r[k] + r[size]]));
};
/** How many feet of this side stand against one of `rects`. */
const touch = (e, rects) => e.end - e.start - bareParts(e, rects).reduce((s, [p, q]) => s + q - p, 0);

/** The free shaft: the drawn stairs without the part that the walls around them need. */
export function stairShaft(drawn, rooms) {
  const box = { ...drawn };
  for (const e of edgesOf(drawn, drawn)) {
    const near = rooms.filter((r) => overlapArea(beyond(e), r) > 0.4);
    if (!near.length) continue;
    const low = e.side === 'south' || e.side === 'east';
    const [k, size] = e.orientation === 'h' ? ['y', 'h'] : ['x', 'w'];
    const gap = Math.min(...near.map((r) => Math.max(0, low ? e.wallPos - r[k] - r[size] : r[k] - e.wallPos)));
    const cut = Math.max(0, THICK - gap);
    if (box[size] - cut < 3) continue;
    box[size] -= cut;
    if (low) box[k] += cut;
  }
  return rect(box.x, box.y, box.w, box.h);
}

/**
 * `ground` and `upper` are the rooms of those floors: [{ x, y, w, h, type }]. `place` says whether the
 * stairs are entered from the hall ('inside') or from the open ('outside'); without it the rooms decide.
 */
export function buildDrawnStair(core, floors, ground, upper, place = null) {
  const isFlat = core.w >= core.h;
  const [long, short] = isFlat ? [core.w, core.h] : [core.h, core.w];
  const isPair = short >= 4.6; // two flights beside each other, otherwise one straight run
  const deep = r3(Math.max(2, Math.min(3.5, isPair ? short / 2 : 3, long * 0.28)));
  const make = (turned) => {
    const put = (u0, u1, v0, v1) => {
      const [a, b] = turned ? [long - u1, long - u0] : [u0, u1];
      return isFlat ? rect(core.x + a, core.y + v0, b - a, v1 - v0) : rect(core.x + v0, core.y + a, v1 - v0, b - a);
    };
    const [away, back] = isFlat ? (turned ? ['west', 'east'] : ['east', 'west']) : turned ? ['north', 'south'] : ['south', 'north'];
    const flight = (n, r, direction) => ({ id: `flight_${n}`, rect: r, treads: 8, direction, startStep: n * 8 - 7, endStep: n * 8 });
    if (isPair) {
      const wide = (short - 0.3) / 2;
      return {
        entry: put(0, deep, 0, short), top: put(0, deep, 0, short), landings: [put(long - deep, long, 0, short)], away,
        flights: [flight(1, put(deep, long - deep, 0, wide), away), flight(2, put(deep, long - deep, short - wide, short), back)],
      };
    }
    const [from, to] = [Math.min(2.4, long * 0.2), long - deep];
    const mid = (from + to) / 2;
    return { entry: put(0, from, 0, short), top: put(to, long, 0, short), landings: [], away, flights: [flight(1, put(from, mid, 0, short), away), flight(2, put(mid, to, 0, short), away)] };
  };

  const best = (edges, rooms) => edges.map((e) => ({ e, v: Math.min(3, touch(e, rooms.filter((r) => HALLS.has(r.type)))) * 2 + Math.min(3, touch(e, rooms)) })).sort((a, b) => b.v - a.v)[0];
  const box = ground.length ? boxOf(ground.flatMap((r) => [[r.x, r.y], [r.x + r.w, r.y + r.h]])) : null;
  const sides = edgesOf(core, core);
  const covered = sides.reduce((s, e) => s + Math.min(e.end - e.start, touch(e, ground)), 0) / (2 * (long + short));
  const isInside = place ? place === 'inside' : Boolean(box) && overlapArea(core, box) > core.w * core.h * 0.9 && covered > 0.38;
  // Going up starts where the hall is, or outside, and ends where the upper hall is.
  const [plan] = [false, true].map((turned) => {
    const p = make(turned);
    const open = Math.max(...edgesOf(p.entry, core).map((e) => (e.end - e.start) - touch(e, ground)));
    return { ...p, v: (isInside ? best(edgesOf(p.entry, core), ground).v : Math.min(3, open) * 3) + (upper.length ? best(edgesOf(p.top, core), upper).v : 0) };
  }).sort((a, b) => b.v - a.v);

  const landingEdges = edgesOf(plan.top, core);
  const entryEdges = edgesOf(plan.entry, core);
  const edge = best(landingEdges, upper.length ? upper : ground).e;
  const entry = isInside ? best(entryEdges, ground).e : [...entryEdges].sort((a, b) => touch(a, ground) - touch(b, ground))[0];
  return {
    id: 'ext_stair', name: 'Staircase', isExternal: !isInside, isInside, isDrawn: true, attachSide: edge.side, positionLabel: 'side', attachedToFrontWing: false, floorCount: floors, tiers: floors,
    stairWidthFt: r3(long), stairDepthFt: r3(short), stairToCompoundGapFt: null, frontGapFt: null,
    rect: rect(core.x - PAD, core.y - PAD, core.w + 2 * PAD, core.h + 2 * PAD), innerRect: core, sharedEdge: null, approachRect: null, wallThickness: PAD, areaSqFt: r3(core.w * core.h),
    landingEdges, entryEdges,
    stairInfo: {
      stairType: isPair ? 'dogleg' : 'straight', risers: 16, riserInches: 7.5, treadInches: r3(((long - 2 * deep) / 8) * 12), flightWidthFt: r3(isPair ? (short - 0.3) / 2 : short),
      principalAscentDir: plan.away, isSouthAscent: plan.away === 'south', entryEdge: entry, flights: plan.flights, landings: plan.landings, upperFlights: plan.flights, upperLandings: plan.landings,
      upperLandingRect: plan.top, upperLandingEdge: edge, upperTerraceEdge: null, headroomOk: true, tiers: floors,
    },
  };
}

/** Outer walls for the sides of an inside staircase, only along the part where no room stands: a room has its own wall, with the way to the stairs in it. */
export function shaftWalls(stair, parts) {
  if (!stair?.isInside) return [];
  const core = stair.innerRect;
  const rooms = parts.filter((p) => p.type !== 'open_terrace');
  const isBare = new Map(edgesOf(core, core).map((e) => [e.side, touch(e, rooms) < (e.end - e.start) * 0.35]));
  return edgesOf(core, core).filter((e) => isBare.get(e.side)).flatMap((e) => bareParts(e, rooms).filter(([p, q]) => q - p > 0.3).map(([p, q]) => {
    // The wall looks away from the shaft; it runs on around a corner where the next side is bare too.
    const side = { north: 'south', south: 'north', east: 'west', west: 'east' }[e.side];
    const more = (next) => (e.orientation === 'h' && isBare.get(next) ? THICK : 0);
    const [a, b] = [r3(p - (p < e.start + 0.01 ? more('east') : 0)), r3(q + (q > e.end - 0.01 ? more('west') : 0))];
    return {
      kind: 'external', orientation: e.orientation, side, roomId: 'stairs', length: r3(b - a), thickness: THICK, isShaft: true,
      ...(e.orientation === 'h' ? { x0: a, x1: b, y0: e.wallPos, y1: e.wallPos } : { x0: e.wallPos, x1: e.wallPos, y0: a, y1: b }),
    };
  }));
}
