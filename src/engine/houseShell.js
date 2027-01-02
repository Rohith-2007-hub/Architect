/**
 * The outside of a house as it is usually built in India, worked out from its plan:
 *  - a closed stair tower on the road side, with glass for daylight,
 *  - on the upper floors an open passage on the wider side and at the back, out to the plot line, with
 *    a solid wall standing on top of the compound wall. It ends at the house wall on the 2 ft side,
 *  - one plain roof over the house, the front balcony and the stairs,
 *  - steel steps at the back from the top floor to the roof.
 * All sizes in feet, all rectangles in plan coordinates.
 */

import { boxOf, Cells, overlapArea, r3, without } from './custom/shapes.js';
import { uvToWorldRect, worldToUvRect } from './directionMapper.js';

export const SHELL_FT = Object.freeze({ passageWall: 4, entryHead: 7.5, storey: 10.5, plinth: 1.5 });

const WALL = 0.5;
const HOUSE_WALL = 0.75;
const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east' };
const rect = (x, y, w, h) => ({ x: r3(x), y: r3(y), w: r3(w), h: r3(h) });
const grow = (r, p) => rect(r.x - p, r.y - p, r.w + 2 * p, r.h + 2 * p);
const boxAround = (rects) => boxOf(rects.flatMap((r) => [[r.x, r.y], [r.x + r.w, r.y + r.h]]));
const area = (rects) => rects.reduce((s, r) => s + r.w * r.h, 0);

/** The area of `rects` without `cuts`, as separate rectangles. */
function minus(rects, cuts = []) {
  const g = Cells.around([...rects, ...cuts]);
  for (const r of rects) g.mark(r, 1);
  for (const c of cuts) g.mark(c, 0);
  return g.rects((v) => v === 1);
}

/** Plan rectangles seen from the road: x runs along the road, y away from it. */
function roadView(geom) {
  const { plotWidth: W, plotLength: L, facing } = geom;
  const along = facing === 'north' || facing === 'south' ? ['east', 'west'] : ['south', 'north'];
  return {
    W, L, along,
    see: (r) => { const a = worldToUvRect(r, W, L, facing); return rect(a.u, a.v, a.du, a.dv); },
    put: (r) => { const a = uvToWorldRect(r.x, r.y, r.w, r.h, W, L, facing); return rect(a.x, a.y, a.w, a.h); },
  };
}

function passageOf(candidate, view) {
  const { plotGeom: geom, floors, externalStair: stair } = candidate;
  const meta = geom.upperFloorMeta;
  if (candidate.isHandDrawn || floors.length < 2 || !meta) return null;
  const { W, L, see, put } = view;
  const house = see(meta.upperOuterRect);
  const isHigh = meta.wideSetbackUvSide === 'sideU1'; // the wider side is where x is largest
  const front = geom.frontCeilingSlab?.slabFrontOffsetFt ?? 1;
  const back = house.y + house.h;
  const sideW = isHigh ? W - house.x - house.w : house.x;
  const fronts = (meta.upperFrontSlabOuterRects || []).map(see);
  const taken = [...fronts, ...[stair?.rect, meta.upperWingOuterRect].filter(Boolean).map(see)];
  const slabs = minus([rect(isHigh ? W - sideW : 0, front, sideW, L - front), rect(0, back, W, L - back)], taken);
  const walls = [
    { part: 'side', r: rect(isHigh ? W - WALL : 0, front, WALL, L - front) },
    { part: 'back', r: rect(isHigh ? 0 : WALL, L - WALL, W - WALL, WALL) },
    { part: 'end', r: rect(isHigh ? 0 : W - WALL, back, WALL, L - WALL - back) },
  ];
  const decks = minus(slabs, [...walls.map((w) => w.r), rect(0, front, W, WALL)]);

  // Wide passages rest on columns beside the compound wall.
  const size = 0.75;
  const spots = [];
  const row = (from, to, at) => {
    const n = Math.max(1, Math.ceil((to - from) / 13));
    for (let i = 0; i <= n; i++) spots.push(at(from + ((to - from) * i) / n));
  };
  const reachesSide = fronts.some((f) => (isHigh ? W - f.x - f.w : f.x) < 1.3);
  if (sideW >= 5) row(reachesSide ? house.y + 1 : front + 0.4, L - 1.35, (y) => [isHigh ? W - 1.35 : 1.35, y]);
  if (L - back >= 5) row(1.35, W - 1.35, (x) => [x, L - 1.35]);
  const bath = candidate.rearCornerBath?.rect ? see(candidate.rearCornerBath.rect) : null;
  const ways = [candidate.parking?.bayRect, candidate.parking?.pedestrianPath, candidate.parking?.pedGateRect].filter(Boolean).map((r) => grow(see(r), 0.6));
  const columns = [];
  for (const [x0, y] of spots) {
    let x = x0;
    if (bath && overlapArea(rect(x - 0.4, y - 0.4, 0.8, 0.8), grow(bath, 0.2)) > 0) x = bath.x < W / 2 ? bath.x + bath.w + 0.8 : bath.x - 0.8;
    const c = rect(x - size / 2, y - size / 2, size, size);
    if (ways.some((r) => overlapArea(c, r) > 0) || columns.some((o) => Math.hypot(o.x - c.x, o.y - c.y) < 3)) continue;
    columns.push(c);
  }
  const wallOf = ({ part, r }) => {
    const p = put(r);
    return { part, rect: p, orientation: p.w >= p.h ? 'h' : 'v', side: part === 'back' ? geom.sides.rear : geom.sides[(part === 'side') === isHigh ? 'sideU1' : 'sideU0'] };
  };
  return { slabs: slabs.map(put), decks: decks.map(put), walls: walls.map(wallOf), columns: columns.map(put) };
}

const sideOfEdge = (e, r) => (e.orientation === 'h' ? (e.wallPos < r.y + r.h / 2 ? 'north' : 'south') : (e.wallPos < r.x + r.w / 2 ? 'west' : 'east'));

/** The closed sides of the stair tower on one floor, each with its way in and its glass. */
function stairWallsOf(candidate, floorIndex) {
  const stair = candidate.externalStair;
  const info = stair?.stairInfo;
  if (!info || stair.isInside) return [];
  const { facing } = candidate.plotGeom;
  const r = stair.rect;
  const arrival = info.upperTerraceEdge || info.upperLandingEdge;
  const open = arrival ? sideOfEdge(arrival, r) : OPPOSITE[facing];
  const rooms = candidate.floors[floorIndex].rooms;
  let sides;
  // Stairs that end at one end of a long side, at a landing beside them, keep the wall along their steps.
  const isBeside = Boolean(stair.isDrawn && arrival && (arrival.orientation === 'h' ? r.w : r.h) - (arrival.end - arrival.start) > 3);
  if (stair.isHandPlaced) {
    sides = ['north', 'south', 'west', 'east'].filter((s) => isBeside || s !== open);
  } else {
    sides = [stair.positionLabel === 'rear' ? OPPOSITE[facing] : facing, OPPOSITE[open]];
  }
  const out = [];
  for (const side of sides.sort((a, b) => 'nsew'.indexOf(a[0]) - 'nsew'.indexOf(b[0]))) {
    const flat = side === 'north' || side === 'south';
    const box = flat ? rect(r.x, side === 'north' ? r.y : r.y + r.h - WALL, r.w, WALL) : rect(side === 'west' ? r.x : r.x + r.w - WALL, r.y, WALL, r.h);
    const [k, size] = flat ? ['x', 'w'] : ['y', 'h'];
    const cuts = out.filter((o) => overlapArea(o.rect, box) > 0.01).map((o) => [o.rect[k], o.rect[k] + o.rect[size]]);
    if (stair.isHandPlaced) {
      // Where the customer's own rooms stand against the stairs there is a wall already.
      const near = grow(box, 1);
      if (isBeside && side === open) cuts.push([arrival.start - 0.3, arrival.end + 0.3]);
      for (const q of rooms) if (overlapArea(near, q) > 0.4) cuts.push([q[k] - HOUSE_WALL, q[k] + q[size] + HOUSE_WALL]);
    }
    for (const [a, b] of without(box[k], box[k] + box[size], cuts, 1)) {
      const entry = floorIndex === 0 && info.entryEdge && sideOfEdge(info.entryEdge, r) === side ? [Math.max(a, info.entryEdge.start), Math.min(b, info.entryEdge.end)] : null;
      const door = entry && entry[1] - entry[0] > 1 ? entry : null;
      // The glass keeps the same place on every floor, so it is set out beside the way in on all of them.
      const e = info.entryEdge && sideOfEdge(info.entryEdge, r) === side ? [[info.entryEdge.start - 0.3, info.entryEdge.end + 0.3]] : [];
      const [g0, g1] = without(a + 0.6, b - 0.6, e).sort((p, q) => q[1] - q[0] - p[1] + p[0])[0] || [0, 0];
      const wide = Math.min(5, Math.max(2.4, (g1 - g0) * 0.5));
      const glass = g1 - g0 >= 2.6 ? [(g0 + g1 - wide) / 2, (g0 + g1 + wide) / 2].map(r3) : null;
      out.push({ side, orientation: flat ? 'h' : 'v', rect: flat ? rect(a, box.y, b - a, WALL) : rect(box.x, a, WALL, b - a), door: door?.map(r3) || null, glass });
    }
  }
  return out;
}

/** Steel steps in the open strip behind the house, clear of windows and doors as far as possible. */
function stepsBehind(candidate, view, roof) {
  const { plotGeom: geom, floors } = candidate;
  const { W, L, see, put, along } = view;
  const n = floors.length;
  const meta = geom.upperFloorMeta;
  const house = see(n > 1 && meta ? meta.upperOuterRect : geom.outerRect);
  const isHigh = geom.setbacks.sideU1 >= geom.setbacks.sideU0;
  const starts = meta ? meta.wideSetbackUvSide === 'sideU1' : isHigh;
  const back = house.y + house.h;
  const clear = L - WALL - back;
  if (clear < 1.2) return null;
  const rise = SHELL_FT.storey + (n > 1 ? 0 : SHELL_FT.plinth);
  const run = r3(rise * 0.6);
  const top = 2.5; // the small platform beside the roof edge
  const off = clear >= 3.4 ? 1.3 : 0.1;
  const width = Math.min(2.3, clear - off - 0.05);
  const roofBox = see(roof);
  const floor = floors[n - 1];
  const behind = geom.sides.rear;
  const spans = (list) => list.map((o) => see(rect(o.x, o.y, o.xEnd - o.x, o.yEnd - o.y)));
  const windows = spans((floor.windows || []).filter((o) => o.side === behind));
  const doors = spans((floor.connectivity?.doors || []).concat(floor.connectivity?.rearDoor || []).filter((o) => o.side === behind));
  const bath = n === 1 && candidate.rearCornerBath?.rect ? grow(see(candidate.rearCornerBath.rect), 0.3) : null;
  let best = null;
  for (let move = 0; move <= W; move += 0.5) {
    const from = starts ? W - 3.2 - move : 3.2 + move;
    const [a, b] = starts ? [from - run - top, from] : [from, from + run + top];
    const platform = [starts ? a : b - top, starts ? a + top : b];
    if (a < 0.6 || b > W - 0.6 || platform[0] < roofBox.x + 0.3 || platform[1] > roofBox.x + roofBox.w - 0.3) continue;
    const box = rect(a, back, b - a, off + width);
    if (bath && overlapArea(box, bath) > 0) continue;
    const hit = (list, pad) => list.reduce((s, o) => s + Math.max(0, Math.min(b, o.x + o.w + pad) - Math.max(a, o.x - pad)), 0);
    const score = hit(windows, 0.4) + 50 * hit(doors, 0.5) + 0.02 * move;
    if (!best || score < best.score - 1e-6) best = { score, a, b, platform };
  }
  if (!best) return null;
  const flight = starts ? rect(best.a + top, back + off, run, width) : rect(best.a, back + off, run, width);
  return {
    floorIndex: n - 1, direction: starts ? along[1] : along[0], treads: n > 1 ? 14 : 16, isFromGround: n === 1, inShaft: false,
    flight: put(flight), platform: put(rect(best.platform[0], back, top, off + width)),
    gate: put(rect(best.platform[0] + 0.1, back - 0.4, top - 0.2, 0.8)), hatch: null,
  };
}

/** For a house drawn by the customer: steel steps over the stair well, out through an opening in the roof. */
function stepsInShaft(candidate) {
  const stair = candidate.externalStair;
  const { upperLandingRect: land, upperFlights: flights = [] } = stair?.stairInfo || {};
  if (!land || !flights.length) return null;
  const core = stair.innerRect;
  const flat = flights[0].direction === 'east' || flights[0].direction === 'west';
  const [k, size, x, wide] = flat ? ['x', 'w', 'y', 'h'] : ['y', 'h', 'x', 'w'];
  const ahead = land[k] + land[size] / 2 < core[k] + core[size] / 2;
  const from = ahead ? land[k] + land[size] : land[k];
  const room = ahead ? core[k] + core[size] - from : from - core[k];
  const run = r3(Math.min(SHELL_FT.storey * 0.6, Math.max(2.4, room - 2)));
  if (run > room) return null;
  const isPair = flights[1] && flights[1].direction !== flights[0].direction;
  const lane = isPair ? [flights[0].rect[x], flights[0].rect[wide]] : [core[x], core[wide] * 0.5];
  const width = Math.min(2.3, lane[1] - 0.3);
  const at = lane[0] + (lane[1] - width) / 2;
  const make = (u0, u1, a, b) => {
    const [p, q] = ahead ? [from + u0, from + u1] : [from - u1, from - u0];
    return flat ? rect(p, a, q - p, b - a) : rect(a, p, b - a, q - p);
  };
  return {
    floorIndex: candidate.floors.length - 1, direction: flat ? (ahead ? 'east' : 'west') : ahead ? 'south' : 'north', treads: 14, isFromGround: false, inShaft: true,
    flight: make(0, run, at, at + width), platform: null,
    hatch: make(run * 0.3, run, at - 0.25, at + width + 0.25), gate: make(run - 0.4, run + 0.4, at, at + width),
  };
}

function roofOf(candidate) {
  const { plotGeom: geom, floors, externalStair: stair } = candidate;
  const top = floors[floors.length - 1];
  const plot = geom.plotRect;
  const inPlot = (r) => {
    const [x, y] = [Math.max(plot.x, r.x), Math.max(plot.y, r.y)];
    return rect(x, y, Math.min(plot.x + plot.w, r.x + r.w) - x, Math.min(plot.y + plot.h, r.y + r.h) - y);
  };
  if (!candidate.isHandDrawn) {
    const meta = floors.length > 1 ? geom.upperFloorMeta : null;
    const parts = meta ? [meta.upperOuterRect, meta.upperWingOuterRect, ...(meta.upperFrontSlabOuterRects || [])] : [geom.outerRect, geom.frontWingRect, ...(geom.frontCeilingSlab?.outerRects || [])];
    return [inPlot(boxAround([...parts, stair?.rect].filter(Boolean)))];
  }
  const house = top.rooms.filter((r) => r.type !== 'open_terrace').map((r) => grow(r, 0.76));
  if (!house.length) return [];
  const own = [...house, ...((floors.length === 1 && top.shell?.porch) || []), ...(stair && floors.length > 1 ? [grow(stair.rect, 0.02)] : [])].map(inPlot);
  const open = top.rooms.filter((r) => r.type === 'open_terrace').map((r) => inPlot(grow(r, 0.5)));
  const whole = boxAround([...own, ...open]);
  // One plain roof, unless the customer's own outline leaves a large part of it open.
  return whole.w * whole.h <= 1.35 * area(minus([...own, ...open])) ? [whole] : minus(own);
}

/** @returns {{ passage, stairWalls, flightTiers, roof, roofGate, steps, hasStairs }} */
export function houseShell(candidate) {
  const { floors, externalStair: stair, plotGeom: geom } = candidate;
  const n = floors.length;
  const view = roadView(geom);
  const isOwn = Boolean(candidate.isHandDrawn);
  // A single floor needs no stairs, only the steel steps; stairs that the customer drew stay.
  const hasStairs = Boolean(stair) && (n > 1 || isOwn);
  const plates = roofOf(candidate);
  const steps = !plates.length ? null : isOwn ? (n > 1 && stair ? stepsInShaft(candidate) : null) : stepsBehind(candidate, view, plates[0]);
  let holes = steps?.hatch ? [steps.hatch] : [];
  let roofGate = steps?.gate || null;
  if (isOwn && stair && n === 1) {
    holes = [stair.rect];
    const e = stair.stairInfo.upperTerraceEdge || stair.stairInfo.upperLandingEdge;
    if (e) roofGate = e.orientation === 'h' ? rect(e.start, (e.wallPos < stair.rect.y + stair.rect.h / 2 ? stair.rect.y : stair.rect.y + stair.rect.h) - 0.4, e.end - e.start, 0.8) : rect((e.wallPos < stair.rect.x + stair.rect.w / 2 ? stair.rect.x : stair.rect.x + stair.rect.w) - 0.4, e.start, 0.8, e.end - e.start);
  }
  return {
    hasStairs,
    flightTiers: !hasStairs ? 0 : Math.max(1, n - 1),
    stairWalls: hasStairs ? floors.map((_, i) => stairWallsOf(candidate, i)) : [],
    passage: passageOf(candidate, view),
    roof: holes.length ? minus(plates, holes) : plates,
    roofGate,
    steps,
  };
}
