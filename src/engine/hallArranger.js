/**
 * Hall Arranger.
 * Furnishes the open hall of a finished plan as one space instead of room by room:
 *   - every living hall and family lounge gets a TV unit with a sofa facing it at a proper distance
 *   - sitting at the TV, bedroom doors are ahead or to the side, never behind
 *   - people walk to every door without passing between the sofa and the TV when that is possible
 *   - the TV always hangs on a real wall; there are no wooden partitions
 *   - the wall beside the bedrooms and baths is the first choice for the TV
 *   - the dining table stands back from the seating, beside the pooja where the plan allows it
 *   - nothing stands in front of the main door
 * arrangeHall() only moves furniture. hallVariants() proposes other shares of the open space between
 * living and dining; the strategy runs each one through every rule before using it.
 */

import { FURNITURE_SPECS } from './config/furnitureConfig.js';
import { WALL_CONFIG } from './config/widthProfiles.js';
import { roundFt } from './config/units.js';
import { getRoomWallMeta } from './furnitureManager.js';
import { sharedEdge } from './attachedBaths.js';
import { UTILITY_FLOOR } from './openLayouts.js';

const OPEN_TYPES = new Set(['living', 'dining', 'passage', 'family_lounge', 'kitchen']);
const SEATING_TYPES = ['living', 'family_lounge'];
const OPP = { north: 'south', south: 'north', east: 'west', west: 'east' };
const VEC = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };

/** Sofa centre to TV unit centre, in feet. */
export const TV_DISTANCE = Object.freeze({ snug: 4.8, tight: 5.25, min: 6.5, idealMin: 10.5, idealMax: 13, max: 14.5 });
const HOME_WALL = 60; // the TV on the wall of a bedroom or bath leaves the outer side free for the sofa
const BY_POOJA = 50;
const CLOSEST = 8; // below this many feet other ways are tried
const OWN_CORNER = 100; // the sofa on the floor of the former utility, out of everybody's way
/** What it costs when the sofa stands closer to the TV than is comfortable, and much more when it is too close. */
const tooClose = (dist) => Math.max(0, TV_DISTANCE.idealMin - dist) * 24 + Math.max(0, 8.5 - dist) * 16;
const FREED = /_wing_d\d$/; // hall floor a compact dining gave up
const T = WALL_CONFIG.internal;
const SEAM = 0.25; // open rooms stand a wall's thickness apart, with floor in between
const CELL = 0.5;
const BODY = 0.95; // half the width kept clear for walking
const CHAIR = 1.15;

const centre = (r) => [r.x + r.w / 2, r.y + r.h / 2];
const grow = (r, p) => ({ x: r.x - p, y: r.y - p, w: r.w + 2 * p, h: r.h + 2 * p });
const inside = (r, room, pad) => r.x >= room.x + pad - 1e-4 && r.y >= room.y + pad - 1e-4
  && r.x + r.w <= room.x + room.w - pad + 1e-4 && r.y + r.h <= room.y + room.h - pad + 1e-4;
const hits = (r, list) => {
  for (const o of list) {
    const w = Math.min(r.x + r.w, o.x + o.w) - Math.max(r.x, o.x);
    if (w <= 0) continue;
    const h = Math.min(r.y + r.h, o.y + o.h) - Math.max(r.y, o.y);
    if (h > 0 && w * h > 0.01) return true;
  }
  return false;
};
const holds = (rects, x, y) => rects.some((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
const tidy = (r) => ({ ...r, x: roundFt(r.x, 3), y: roundFt(r.y, 3), w: roundFt(r.w, 3), h: roundFt(r.h, 3) });
const gapBetween = (a, b) => Math.hypot(
  Math.max(0, a.x - b.x - b.w, b.x - a.x - a.w), Math.max(0, a.y - b.y - b.h, b.y - a.y - a.h));

/** Rectangle against `side` of `room`: `u` = centre along that wall, `off` = distance from it. */
function against(room, side, u, off, len, depth) {
  if (side === 'north') return { x: u - len / 2, y: room.y + off, w: len, h: depth };
  if (side === 'south') return { x: u - len / 2, y: room.y + room.h - off - depth, w: len, h: depth };
  if (side === 'west') return { x: room.x + off, y: u - len / 2, w: depth, h: len };
  return { x: room.x + room.w - off - depth, y: u - len / 2, w: depth, h: len };
}

/** True when a door lies behind someone looking along `v`, rather than ahead or beside. */
export function isBehind(eye, v, door) {
  const dx = door[0] - eye[0];
  const dy = door[1] - eye[1];
  const ahead = dx * v[0] + dy * v[1];
  return ahead < 0 && -ahead > Math.abs(dx * v[1] + dy * v[0]);
}

/** True when a door is only just beside the viewer: over the shoulder rather than in sight. */
const overShoulder = (eye, v, [x, y]) => !isBehind(eye, v, [x, y]) && isBehind(eye, v, [
  eye[0] + (x - eye[0]) * (v[0] ? 1 : 0.8), eye[1] + (y - eye[1]) * (v[1] ? 1 : 0.8)]);

export const viewVector = (tv) => VEC[tv.side];

/** Doors people walk to from the open hall, each with the spot where they stand in front of it. */
export function hallDoors(floorPlan) {
  const byId = new Map(floorPlan.rooms.map((r) => [r.id, r]));
  const out = [];
  for (const d of floorPlan.connectivity?.doors || []) {
    if (d.kind === 'open_arch') continue;
    const ends = [byId.get(d.roomA), byId.get(d.roomB)];
    const hall = ends.find((r) => r && OPEN_TYPES.has(r.type));
    if (!hall) continue;
    const other = ends.find((r) => r && r !== hall);
    const x = (d.x + d.xEnd) / 2;
    const y = (d.y + d.yEnd) / 2;
    const [cx, cy] = centre(hall);
    const step = d.orientation === 'v' ? [Math.sign(cx - x) * 1.3, 0] : [0, Math.sign(cy - y) * 1.3];
    out.push({
      at: [x, y],
      stand: [x + step[0], y + step[1]],
      outside: !other,
      bedroom: Boolean(other && /bedroom/.test(other.type)),
      entrance: Boolean(d.isMainEntrance || d.kind === 'main_door' || d.isMainUpperEntry),
    });
  }
  return out;
}

/** Coarse walking map of the open rooms: which doors can be reached around the furniture? */
class WalkMap {
  constructor(open, fixed, doors, kitchens, walls) {
    const x0 = Math.min(...open.map((r) => r.x));
    const y0 = Math.min(...open.map((r) => r.y));
    this.x0 = x0;
    this.y0 = y0;
    this.nx = Math.ceil((Math.max(...open.map((r) => r.x + r.w)) - x0) / CELL) + 1;
    this.ny = Math.ceil((Math.max(...open.map((r) => r.y + r.h)) - y0) / CELL) + 1;
    const floor = open.map((r) => grow(r, SEAM));
    this.base = new Uint8Array(this.nx * this.ny);
    for (let j = 0; j < this.ny; j++) {
      for (let i = 0; i < this.nx; i++) {
        const x = x0 + i * CELL;
        const y = y0 + j * CELL;
        this.base[j * this.nx + i] = [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1], [-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7]]
          .every(([a, b]) => holds(floor, x + a * BODY, y + b * BODY)) ? 1 : 0;
      }
    }
    this._block(this.base, fixed);
    this._block(this.base, walls, BODY - 0.1);
    this.targets = doors.map((d) => ({ ...d, cell: this._near(d.stand) }));
    for (const k of kitchens) this.targets.push({ cell: this._near(centre(k)), at: centre(k) });
    this.targets = this.targets.filter((t) => t.cell >= 0);
    this.start = this.targets.find((t) => t.entrance) || this.targets.find((t) => !t.bedroom) || this.targets[0];
    if (this.start) {
      const seen = this._flood(this.base);
      this.targets = this.targets.filter((t) => seen[t.cell]).map((t) => ({ ...t, steps: seen[t.cell] }));
    }
    // Cells at which each of the targets counts as reached.
    this.goalsAt = new Array(this.base.length);
    this.met = new Uint16Array(this.targets.length);
    this.targets.forEach((t, g) => { for (const c of this._around(t.cell, 1)) (this.goalsAt[c] ||= []).push(g); });
  }

  _near([x, y]) {
    let best = -1;
    let far = 2.2;
    const ci = Math.round((x - this.x0) / CELL);
    const cj = Math.round((y - this.y0) / CELL);
    for (let j = Math.max(0, cj - 4); j <= Math.min(this.ny - 1, cj + 4); j++) {
      for (let i = Math.max(0, ci - 4); i <= Math.min(this.nx - 1, ci + 4); i++) {
        const d = Math.hypot(this.x0 + i * CELL - x, this.y0 + j * CELL - y);
        if (this.base[j * this.nx + i] && d < far) [far, best] = [d, j * this.nx + i];
      }
    }
    return best;
  }

  _block(grid, rects, pad = BODY) {
    for (const r of rects) {
      const i0 = Math.max(0, Math.ceil((r.x - pad - this.x0) / CELL + 0.01));
      const i1 = Math.min(this.nx - 1, Math.floor((r.x + r.w + pad - this.x0) / CELL - 0.01));
      const j0 = Math.max(0, Math.ceil((r.y - pad - this.y0) / CELL + 0.01));
      const j1 = Math.min(this.ny - 1, Math.floor((r.y + r.h + pad - this.y0) / CELL - 0.01));
      for (let j = j0; j <= j1; j++) grid.fill(0, j * this.nx + i0, j * this.nx + Math.max(i0, i1 + 1));
    }
  }

  /**
   * Steps from the main door to every free cell; 0 = cannot be reached. With `goals` it ends as soon as each of
   * them is reached. The outermost cells are never free, so no neighbour lies outside the map. The array is reused.
   */
  _flood(grid, goals = 0) {
    const { nx } = this;
    const steps = (this.steps ||= new Uint16Array(grid.length)).fill(0);
    const queue = (this.queue ||= new Int32Array(grid.length));
    let tail = 0;
    let start = this.start.cell;
    // The furniture may stand close to the first door: start from the nearest free floor.
    if (!grid[start]) start = this._around(start, 2).find((c) => grid[c]);
    if (start !== undefined) {
      steps[start] = 1;
      queue[tail++] = start;
    }
    let left = goals;
    for (let head = 0; head < tail; head++) {
      const c = queue[head];
      if (goals && this.goalsAt[c]) {
        for (const g of this.goalsAt[c]) {
          if (this.met[g]) continue;
          this.met[g] = steps[c]; // nearer cells come first, so this is the shortest way
          left -= 1;
        }
        if (!left) break;
      }
      const n = steps[c] + 1;
      if (grid[c - 1] && !steps[c - 1]) { steps[c - 1] = n; queue[tail++] = c - 1; }
      if (grid[c + 1] && !steps[c + 1]) { steps[c + 1] = n; queue[tail++] = c + 1; }
      if (grid[c - nx] && !steps[c - nx]) { steps[c - nx] = n; queue[tail++] = c - nx; }
      if (grid[c + nx] && !steps[c + nx]) { steps[c + nx] = n; queue[tail++] = c + nx; }
    }
    return steps;
  }

  _around(cell, reach) {
    const [ci, cj] = [cell % this.nx, Math.floor(cell / this.nx)];
    const out = [];
    for (let j = Math.max(0, cj - reach); j <= Math.min(this.ny - 1, cj + reach); j++) {
      for (let i = Math.max(0, ci - reach); i <= Math.min(this.nx - 1, ci + reach); i++) out.push(j * this.nx + i);
    }
    return out;
  }

  /** What these things in the way cost: doors that cannot be reached, and extra feet walked to the others. */
  effect(solid, keepOut = []) {
    if (!this.start) return { lost: 0, extra: 0 };
    const grid = (this.grid ||= this.base.slice());
    grid.set(this.base);
    this._block(grid, solid);
    this._block(grid, keepOut, 0);
    this.met.fill(0);
    this._flood(grid, this.targets.length);
    let lost = 0;
    let extra = 0;
    this.targets.forEach((t, g) => {
      if (!this.met[g]) lost++;
      else extra += Math.min(20, Math.max(0, (this.met[g] - t.steps) * CELL));
    });
    return { lost, extra };
  }

  static entryZones(floorPlan, open, deep = 4.5) {
    return (floorPlan.connectivity?.doors || []).filter((d) => d.isMainEntrance || d.isMainUpperEntry || d.kind === 'main_door' || d.kind === 'rear_door').flatMap((d) => {
      const hall = open.find((r) => r.id === d.roomA || r.id === d.roomB);
      if (!hall) return [];
      if (d.orientation === 'v') return [{ x: hall.x + hall.w / 2 > d.x ? d.x : d.x - deep, y: d.y, w: deep, h: d.yEnd - d.y }];
      return [{ x: d.x, y: hall.y + hall.h / 2 > d.y ? d.y : d.y - deep, w: d.xEnd - d.x, h: deep }];
    });
  }
}

/** The way through every door and passage opening, `reach` times the full depth. The sofa stays out of it. */
export function doorWays(floorPlan, reach = 1) {
  const byId = new Map(floorPlan.rooms.map((r) => [r.id, r]));
  const out = [];
  for (const d of floorPlan.connectivity?.doors || []) {
    const ends = [byId.get(d.roomA), byId.get(d.roomB)];
    const outside = !ends[0] || !ends[1];
    if (d.kind === 'open_arch' && !ends.some((r) => r && ['passage', 'drawing', 'staircase'].includes(r.type))) continue;
    const deep = (outside ? 8 : 4.5) * reach;
    for (const hall of ends) {
      if (!hall || !['living', 'family_lounge', 'dining'].includes(hall.type)) continue;
      const [cx, cy] = centre(hall);
      if (d.orientation === 'v') out.push({ x: cx > d.x ? d.x : d.xEnd - deep, y: d.y - 0.3, w: deep, h: d.yEnd - d.y + 0.6 });
      else out.push({ x: d.x - 0.3, y: cy > d.y ? d.y : d.yEnd - deep, w: d.xEnd - d.x + 0.6, h: deep });
    }
  }
  return out;
}

/** Every place a TV can hang on a real wall. */
function tvPlaces({ parts, metas, blockers, privateRooms }, tvDef, tight) {
  const out = [];
  for (const part of parts) {
    for (const side of Object.keys(OPP)) {
      for (const [r0, r1] of metas.get(part.id).solidRuns[side]) {
        for (const len of new Set([tvDef.w, 3.5, 3, ...(tight ? [2.5] : [])])) {
          if (r1 - r0 < len + 0.06) continue;
          const lo = r0 + len / 2 + 0.03;
          const hi = r1 - len / 2 - 0.03;
          const n = Math.max(1, Math.ceil((hi - lo) / 1.25));
          for (let k = 0; k <= n; k++) {
            const u = lo + ((hi - lo) * k) / n;
            const tv = { side, u, len, part, ...against(part, side, u, 0.12, len, tvDef.d) };
            if (!inside(tv, part, 0.05) || hits(tv, blockers)) continue;
            out.push({ tv, home: hits(against(part, side, u, -T - 0.4, len * 0.6, 0.3), privateRooms) });
            if (hi - lo < 0.05) break;
          }
        }
      }
    }
  }
  return out;
}

/** The floor between the sofa and the TV. */
function viewLane(sofa, tv) {
  const isH = tv.side === 'north' || tv.side === 'south';
  if (isH) {
    const x0 = Math.min(tv.x + 0.5, sofa.x + sofa.w / 2 - 1);
    const x1 = Math.max(tv.x + tv.w - 0.5, sofa.x + sofa.w / 2 + 1);
    const y0 = Math.min(tv.y + tv.h, sofa.y + sofa.h);
    return { x: x0, y: y0, w: x1 - x0, h: Math.max(tv.y, sofa.y) - y0 };
  }
  const y0 = Math.min(tv.y + 0.5, sofa.y + sofa.h / 2 - 1);
  const y1 = Math.max(tv.y + tv.h - 0.5, sofa.y + sofa.h / 2 + 1);
  const x0 = Math.min(tv.x + tv.w, sofa.x + sofa.w);
  return { x: x0, y: y0, w: Math.max(tv.x, sofa.x) - x0, h: y1 - y0 };
}

function coveredBy(rect, rects) {
  const floor = rects.map((r) => grow(r, SEAM));
  const nx = Math.max(1, Math.ceil(rect.w / 0.6));
  const ny = Math.max(1, Math.ceil(rect.h / 0.6));
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j <= ny; j++) if (!holds(floor, rect.x + (rect.w * i) / nx, rect.y + (rect.h * j) / ny)) return false;
  }
  return true;
}

function seatingOptions(hall, tight = false, atLeast = -Infinity) {
  const { parts, metas, spec, blockers, bedrooms, doors, wayIn, ways, snug } = hall;
  const nearest = snug ? TV_DISTANCE.snug : tight ? TV_DISTANCE.tight : TV_DISTANCE.min;
  const tvDef = spec.items.find((i) => i.id === 'tv_unit');
  const sofaDef = spec.items.find((i) => i.id === 'sofa_main');
  const coffeeDef = spec.items.find((i) => i.id === 'coffee');
  const sizes = [[sofaDef.w, sofaDef.d], [5.5, 2.5], [4.75, 2.35], [4.6, 2.35]].filter(([w], i) => i === 0 || w < sofaDef.w - 0.1);
  const out = [];
  const front = doors.find((d) => d.entrance)?.at;
  const far = ([x, y]) => Math.hypot(x - front[0], y - front[1]);
  // The dining is passed only when it lies near the straight way from the main door to the sofa.
  const pastDining = (eye) => {
    if (!front || !hall.dining) return false;
    const [dx, dy] = centre(hall.dining);
    const reach = far(eye);
    return reach > far([dx, dy]) + 1 && Math.abs((eye[0] - front[0]) * (dy - front[1]) - (eye[1] - front[1]) * (dx - front[0])) / reach < 6;
  };
  const inPart = new Map(parts.map((p) => [p, blockers.filter((b) => hits(b, [p]))]));
  for (const { tv, home } of tvPlaces(hall, tvDef, tight)) {
    const v = VEC[tv.side];
    const isH = v[0] === 0;
    const [tx, ty] = centre(tv);
    const back = OPP[tv.side];
    // On the wall of the main door people walk in past the TV, and the house lies behind the sofa.
    const byEntrance = doors.some((d) => d.entrance && Math.abs(isH ? d.at[1] - ty : d.at[0] - tx) < 1.8 && Math.abs(isH ? d.at[0] - tx : d.at[1] - ty) < 7);
    for (const [len, depth] of sizes) {
      // The most this TV and sofa can score; anything below `atLeast` is not worth building.
      const base = 360 + (home ? HOME_WALL : 0) + tv.len * 8 + len * 10;
      if (base + OWN_CORNER < atLeast) continue;
      for (const part of parts) {
        const plain = base + (part.id === UTILITY_FLOOR ? OWN_CORNER : 0);
        const span = isH ? part.h : part.w;
        const tvAt = Math.abs((isH ? ty : tx) - { north: part.y, south: part.y + part.h, west: part.x, east: part.x + part.w }[back]);
        const offs = [0.22];
        for (let dist = nearest; dist <= TV_DISTANCE.max; dist += 0.75) offs.push(tvAt - dist - depth / 2);
        for (const off of offs) {
          if (off < 0.2 || off > span - depth - 0.1) continue;
          const apart = Math.abs(tvAt - off - depth / 2);
          if (apart < nearest - 0.01 || apart > TV_DISTANCE.max + 0.01) continue;
          const reach = plain - (off < 0.5 ? 0 : 45) - tooClose(apart) - Math.max(0, apart - TV_DISTANCE.idealMax) * 10;
          if (reach < atLeast) continue;
          // Slide the sofa just enough to stay inside its part of the hall.
          const mid = isH ? tx : ty;
          const lo = (isH ? part.x : part.y) + 0.16 + len / 2;
          const hi = (isH ? part.x + part.w : part.y + part.h) - 0.16 - len / 2;
          const fit = hi < lo ? 0 : Math.min(hi, Math.max(lo, mid)) - mid;
          for (const shift of tight ? [0, -0.8, 0.8, -1.6, 1.6] : [0, -0.6, 0.6, -1.2, 1.2, ...(fit && Math.abs(fit) < 0.9 ? [fit] : [])]) {
            if (reach - Math.abs(shift) * 35 < atLeast) continue;
            const sofa = { side: back, ...against(part, back, (isH ? tx : ty) + shift, off, len, depth) };
            if (!inside(sofa, part, 0.15) || hits(sofa, inPart.get(part)) || hits(sofa, [tv])) continue;
            const eye = centre(sofa);
            const dist = (tx - eye[0]) * v[0] + (ty - eye[1]) * v[1];
            if (dist < nearest - 0.01 || dist > TV_DISTANCE.max + 0.01) continue;
            const lane = viewLane(sofa, tv);
            const doorClose = ([x, y]) => gapBetween(sofa, { x, y, w: 0, h: 0 }) < 5;
            const behind = bedrooms.filter((d) => isBehind(eye, v, d.at)).length;
            const u = isH ? eye[0] : eye[1];
            const meta = metas.get(part.id);
            const open = (meta.suppressedCuts[back] || []).some(([a, b]) => Math.min(b, u + len / 2) - Math.max(a, u - len / 2) > 0.5);
            const backed = off < 0.5 && !open;
            const table = coffeeRect(sofa, coffeeDef, v, dist - depth / 2 - tvDef.d / 2);
            const coffee = table && !hits(table, blockers) ? table : null;
            let score = 300 - behind * 220 + (home ? HOME_WALL : 0) - Math.abs(shift) * 35 + tv.len * 8 + len * 10;
            score -= tooClose(dist) + Math.max(0, dist - TV_DISTANCE.idealMax) * 10;
            score += backed ? 45 : 0;
            if (bedrooms.some((d) => overShoulder(eye, v, d.at))) score -= 25;
            if (!backed && bedrooms.some((d) => doorClose(d.at) && (d.at[0] - eye[0]) * v[0] + (d.at[1] - eye[1]) * v[1] < -1)) score -= 70; // its back to a bedroom door
            if (part.id === UTILITY_FLOOR && tv.part !== part && home && dist > TV_DISTANCE.idealMin - 1) score += OWN_CORNER;
            if (coffee) score += 15;
            if (byEntrance) score -= 45;
            if (pastDining(eye)) score -= 80; // guests would walk past the dining to sit down
            if (hits(sofa, wayIn)) score -= 60; // the first thing met on walking in
            if (hits(sofa, ways)) score -= 40; // in the path of a door
            if ((FREED.test(part.id) && tv.part.isExtension) || (FREED.test(tv.part.id) && part.isExtension)) score -= 70; // tucked away behind the dining
            if (FREED.test(part.id) && FREED.test(tv.part.id)) score -= 60; // wholly behind the dining, away from the hall
            if (hits(lane, blockers)) score -= 25; // a door opening between the sofa and the TV
            out.push({ score, tv, sofa, coffee, lane, part, behind, home, dist });
          }
        }
      }
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Best first, skipping seats whose view of the TV crosses a wall (a slow check, so only when reached). */
function* clearViews(options, parts) {
  for (const o of options) {
    o.clear ??= coveredBy(o.lane, parts);
    if (o.clear) yield o;
  }
}

function coffeeRect(sofa, def, v, gap) {
  if (!def || gap < 3.6) return null;
  const isH = v[0] === 0;
  const depth = Math.min(def.d, gap - 2.4);
  const len = Math.min(def.w, (isH ? sofa.w : sofa.h) - 1);
  const [cx, cy] = centre(sofa);
  const go = (isH ? sofa.h : sofa.w) / 2 + 1.1 + depth / 2;
  const [w, h] = isH ? [len, depth] : [depth, len];
  return { x: cx + v[0] * go - w / 2, y: cy + v[1] * go - h / 2, w, h };
}

/** A second sofa at right angles, only where it leaves the TV view and every route free. */
function sideSofa(pick, spec, parts, blockers, map, solid) {
  const def = spec.items.find((i) => i.id === 'sofa_side');
  if (!def || !pick.coffee) return null;
  const isH = pick.sofa.side === 'north' || pick.sofa.side === 'south';
  const [mx, my] = centre(pick.coffee);
  const before = map.effect(solid, [pick.lane]);
  for (const side of isH ? ['west', 'east'] : ['north', 'south']) {
    const k = side === 'west' || side === 'north' ? -1 : 1;
    for (const part of parts) {
      const meta = metasOpen(part, side, isH ? my : mx, def.w);
      const r = { side, ...against(part, side, isH ? my : mx, 0.22, def.w, def.d) };
      const [cx, cy] = centre(r);
      const reach = Math.abs(isH ? cx - mx : cy - my);
      if (!meta || k * (isH ? cx - mx : cy - my) < 0 || reach > 6.5) continue;
      if (!inside(r, part, 0.15) || hits(r, [...blockers, grow(pick.coffee, 0.9), grow(pick.sofa, 0.2), pick.lane, pick.tv])) continue;
      const after = map.effect([...solid, r], [pick.lane]);
      if (after.lost > before.lost || after.extra > before.extra + 4) continue;
      return r;
    }
  }
  return null;

  function metasOpen(part, side, u, len) {
    const cuts = pick.metas.get(part.id).suppressedCuts[side] || [];
    return !cuts.some(([a, b]) => Math.min(b, u + len / 2) - Math.max(a, u - len / 2) > 0.35);
  }
}

/** The best seating of one hall, or null when none reaches `floor`. */
function seat(floorPlan, type, ctx, floor = -Infinity) {
  const parts = floorPlan.rooms.filter((r) => r.type === type);
  if (!parts.length) return null;
  const spec = FURNITURE_SPECS[type];
  const { metas, map, doors } = ctx;
  const dining = type === 'living' ? floorPlan.rooms.find((r) => r.type === 'dining' && !r.isExtension) : null;
  const hall = { ...ctx, parts, spec, dining, bedrooms: doors.filter((d) => d.bedroom) };
  let best = null;
  const consider = (options) => {
    let tried = 0;
    for (const o of clearViews(options, parts)) {
      // Sorted, and the checks below only take away. Keep looking while every seat so far closes off a door.
      if (++tried > (best?.lost ? 1500 : 160) || (best && o.score <= best.total)) break;
      const solid = [o.tv, o.sofa];
      const { lost } = map.effect(solid);
      // Everyone should reach every door without walking between the sofa and the TV.
      const around = map.effect(solid, [o.lane]);
      const cross = around.lost > lost ? (60 + 15 * (around.lost - lost)) * (o.home ? 0.5 : 1) : 0;
      const total = o.score - lost * 260 - cross - around.extra * 2.5;
      if (!best || total > best.total) best = { ...o, total, solid, metas, lost, crossing: Math.max(0, around.lost - lost), extra: around.extra };
    }
  };
  // Look among the best seats first; only a difficult hall needs the full search.
  for (const tier of [460, 400, 340, -Infinity]) {
    const atLeast = Math.max(tier, floor);
    best = null;
    let options = seatingOptions(hall, false, atLeast);
    if (atLeast === -Infinity) {
      let good = false;
      for (const o of clearViews(options, parts)) {
        good = !o.behind && o.score > 250;
        if (good || o.score <= 250) break;
      }
      if (!good) options = [...options, ...seatingOptions(hall, true)].sort((a, b) => b.score - a.score);
    }
    consider(options);
    if ((best && best.total >= atLeast) || atLeast > tier) break;
  }
  return best && best.total >= floor ? { ...best, type } : null;
}

/** The same windows with one of the hall's wide windows narrowed to either of its ends, which frees wall for a TV. */
function narrowerWindows(floorPlan, parts) {
  const KEEP = 2.75;
  const ids = new Set(parts.map((p) => p.id));
  const windows = floorPlan.windows || [];
  return windows.filter((w) => w.kind === 'window' && !w.isOwn && ids.has(w.roomId) && w.width >= KEEP + 1).flatMap((w) => {
    const [from, to] = w.orientation === 'h' ? ['x', 'xEnd'] : ['y', 'yEnd'];
    return [{ [to]: roundFt(w[from] + KEEP, 3) }, { [from]: roundFt(w[to] - KEEP, 3) }]
      .map((change) => windows.map((o) => (o === w ? { ...w, ...change, width: KEEP } : o)));
  });
}

/** Put the chosen TV, sofa and tables into their rooms. */
function furnish(floorPlan, best, { blockers, map }) {
  const parts = floorPlan.rooms.filter((r) => r.type === best.type);
  const spec = FURNITURE_SPECS[best.type];
  const put = (item, home) => {
    const [x, y] = centre(item);
    const room = parts.find((p) => holds([p], x, y)) || home;
    room.furniture.push(tidy(item));
  };
  for (const p of parts) p.furniture = [];
  const label = (id) => spec.items.find((i) => i.id === id)?.label;
  put({ id: 'sofa_main', label: label('sofa_main'), kind: 'sofa', ...best.sofa, opp: best.tv.side }, best.part);
  const { x, y, w, h, side } = best.tv;
  put({ id: 'tv_unit', label: label('tv_unit'), kind: 'tv_unit', side, x, y, w, h }, best.tv.part);
  if (best.coffee) put({ id: 'coffee', label: label('coffee'), kind: 'coffee_table', ...best.coffee }, best.part);
  const extra = sideSofa(best, spec, parts, blockers, map, best.solid);
  if (extra) {
    put({ id: 'sofa_side', label: label('sofa_side'), kind: 'sofa', ...extra }, best.part);
    best.solid.push(extra);
  }
  return best;
}

/** Stand the dining table away from the seating, with room to pull out every chair. */
function setDiningBack(room, seating, { blockers, map }) {
  const old = (room.furniture || []).find((i) => i.kind === 'dining_table');
  if (!old) return;
  const [long, short] = [Math.max(old.w, old.h), Math.min(old.w, old.h)];
  const chairs = (t) => (t.w >= t.h ? { ...t, y: t.y - CHAIR, h: t.h + 2 * CHAIR } : { ...t, x: t.x - CHAIR, w: t.w + 2 * CHAIR });
  const solid = seating?.solid || [];
  const rate = (t, beat = -Infinity) => {
    const box = chairs(t);
    if (!inside(t, room, 0.5) || !inside(box, room, 0.02) || hits(box, [...blockers, ...solid])) return -Infinity;
    const near = seating ? Math.min(...[...solid, seating.lane].map((s) => gapBetween(box, s))) : 4;
    const slack = Math.min(box.x - room.x, room.x + room.w - box.x - box.w, box.y - room.y, room.y + room.h - box.y - box.h);
    const score = Math.min(near, 9) * 8 - Math.max(0, 0.6 - slack) * 6;
    return score <= beat ? -Infinity : score - map.effect([...solid, box]).lost * 60;
  };
  let best = { score: rate(old), t: old };
  for (const [w, h] of [[long, short], [short, long]]) {
    const [rx, ry] = [room.w - w, room.h - h];
    for (let i = 0; i <= 6; i++) {
      for (let j = 0; j <= 6; j++) {
        const t = { x: room.x + 0.55 + ((rx - 1.1) * i) / 6, y: room.y + 0.55 + ((ry - 1.1) * j) / 6, w, h };
        const score = rate(t, best.score + 0.5);
        if (score > best.score + 0.5) best = { score, t };
      }
    }
  }
  if (best.t !== old) Object.assign(old, tidy({ ...best.t }));
}

/** A dining for a family needs about 7 x 7 ft; anything well above this belongs to the hall. */
export const DINING = Object.freeze({ sizes: [7, 8.5], enough: 52, most: 76 });

/**
 * The same plan with a dining of about 7 x 7 to 8.5 ft kept against the kitchen. The floor it gives up
 * joins the living hall, so the TV unit can move back and the hall grows.
 */
export function compactDinings(rooms, { sizes = DINING.sizes, upTo = 66 } = {}) {
  const dining = rooms.find((r) => r.type === 'dining' && !r.isExtension);
  const living = rooms.find((r) => r.type === 'living' && !r.isExtension);
  if (!dining || !living) return [];
  const kitchens = rooms.filter((r) => r.type === 'kitchen');
  const halls = rooms.filter((r) => r.type === 'living');
  const spare = rooms.filter((r) => r.type === 'dining' && r.isExtension);
  const piece = (id, x, y, w, h) => ({
    ...living, id, isExtension: true, mergeGroup: 'living', furniture: [],
    x: roundFt(x, 3), y: roundFt(y, 3), w: roundFt(w, 3), h: roundFt(h, 3), areaSqFt: roundFt(w * h, 2),
  });
  const cuts = (from, full) => {
    const out = sizes.filter((n) => full - n - T >= 1.5).flatMap((n) => [[from, n], [from + full - n, n]]);
    return out.length ? out : [[from, full]];
  };
  // It stays in its outer corner, by the window, so no dead strip is left behind it.
  const outer = Object.keys(OPP).filter((side) => {
    const isH = side === 'north' || side === 'south';
    const strip = against(dining, side, isH ? dining.x + dining.w / 2 : dining.y + dining.h / 2, -0.6, isH ? dining.w : dining.h, 0.5);
    return !hits(strip, rooms.filter((r) => r !== dining));
  });
  const edge = (r, side) => ({ north: r.y, south: r.y + r.h, west: r.x, east: r.x + r.w }[side]);
  const out = [];
  for (const [x, w] of cuts(dining.x, dining.w)) {
    for (const [y, h] of cuts(dining.y, dining.h)) {
      if (w * h > upTo || w * h > dining.w * dining.h - 8) continue;
      const small = { ...dining, x: roundFt(x, 3), y: roundFt(y, 3), w: roundFt(w, 3), h: roundFt(h, 3), areaSqFt: roundFt(w * h, 2) };
      if (kitchens.some((k) => sharedEdge(k, dining) > 0) && !kitchens.some((k) => sharedEdge(k, small) >= 3.5)) continue;
      const restW = dining.w - w - T;
      const restH = dining.h - h - T;
      const sx = x > dining.x + 0.01 ? dining.x : x + w + T;
      const sy = y > dining.y + 0.01 ? dining.y : y + h + T;
      const splits = [];
      if (restW > 0 && restH > 0) {
        splits.push([[sx, dining.y, restW, dining.h], [x, sy, w, restH]], [[dining.x, sy, dining.w, restH], [sx, y, restW, h]]);
      } else if (restW > 0) splits.push([[sx, dining.y, restW, dining.h]]);
      else splits.push([[dining.x, sy, dining.w, restH]]);
      for (const split of splits) {
        const freed = [...spare.map((r) => [r.x, r.y, r.w, r.h]), ...split].map((r, i) => piece(`f0_living_wing_d${i + 1}`, ...r));
        // Every piece must be open to the hall, directly or through the one before it.
        const joined = [...halls];
        let left = freed;
        for (let k = 0; k < freed.length; k++) {
          const next = left.filter((r) => joined.some((o) => sharedEdge(o, r) >= 2));
          joined.push(...next);
          left = left.filter((r) => !next.includes(r));
        }
        if (left.length) continue;
        const kept = outer.filter((side) => Math.abs(edge(small, side) - edge(dining, side)) < 0.02).length;
        out.push([kept, [
          ...rooms.filter((r) => !spare.includes(r)).map((r) => (r === dining ? small : r === living ? { ...living, mergeGroup: 'living' } : { ...r })),
          ...freed,
        ]]);
      }
    }
  }
  const most = Math.max(...out.map(([kept]) => kept));
  return out.filter(([kept]) => kept === most).map(([, plan]) => plan);
}

/**
 * Other ways to share the open space between living and dining. The dining and the hall wing in line
 * with it form one strip: the dining takes either end of it and the seating gets the rest.
 */
export function hallVariants(rooms) {
  const dining = rooms.find((r) => r.type === 'dining' && !r.isExtension);
  const living = rooms.find((r) => r.type === 'living' && !r.isExtension);
  if (!dining || !living || rooms.some((r) => r.type === 'dining' && r.isExtension)) return [];
  const out = [];
  for (const [p, s, q, t] of [['y', 'h', 'x', 'w'], ['x', 'w', 'y', 'h']]) {
    const near = (a, b) => Math.abs(a - b) < 0.04;
    const wing = rooms.find((r) => r.type === 'living' && r.isExtension && near(r[q], dining[q]) && near(r[t], dining[t])
      && (near(r[p] + r[s] + T, dining[p]) || near(dining[p] + dining[s] + T, r[p])));
    const from = Math.min(dining[p], wing ? wing[p] : Infinity);
    const span = dining[s] + (wing ? wing[s] + T : 0);
    // On a very short span the dining takes what the smallest sofa leaves.
    const snug = roundFt(span - T - 4.94, 3);
    for (const size of [...(snug >= 4.6 && snug < 4.8 ? [snug] : []), 4.8, 5.5, 7, 8.5]) {
      const rest = roundFt(span - size - T, 3);
      if (rest < 4.94 - 1e-6 || Math.max(size, dining[t]) / Math.min(size, dining[t]) > 2.2) continue;
      for (const first of [true, false]) {
        const at = roundFt(first ? from : from + rest + T, 3);
        if (near(at, dining[p]) && near(size, dining[s])) continue;
        const place = (r, pos, len) => {
          const n = { ...r, [p]: roundFt(pos, 3), [s]: len };
          return { ...n, areaSqFt: roundFt(n.w * n.h, 2) };
        };
        const base = wing || { ...living, id: 'f0_living_wing_d1', isExtension: true, mergeGroup: 'living', [q]: dining[q], [t]: dining[t] };
        const main = { ...living, mergeGroup: 'living' };
        out.push([
          ...rooms.filter((r) => r !== wing).map((r) => (r === dining ? place(dining, at, size) : r === living ? main : { ...r })),
          place(base, first ? from + size + T : from, rest),
        ]);
      }
    }
  }
  return out;
}

/**
 * Arrange the seating and dining of one finished floor; returns the chosen seating with a comfort score.
 * With `beat`, a hall that cannot be more comfortable than that is given up early (null).
 */
export function arrangeHall(floorPlan, beat = -Infinity) {
  const { rooms } = floorPlan;
  const open = rooms.filter((r) => OPEN_TYPES.has(r.type));
  if (!open.some((r) => SEATING_TYPES.includes(r.type))) return;
  const doorsRaw = floorPlan.connectivity?.doors || [];
  const metas = new Map(open.map((r) => [r.id, getRoomWallMeta(r, doorsRaw, floorPlan.windows || [], rooms)]));
  const blockers = [...[...metas.values()].flatMap((m) => m.strictDoorBlockers), ...doorsRaw.map((d) => d.swingRect).filter(Boolean)];
  // Leave room to walk in: nothing stands within reach of the main door.
  blockers.push(...WalkMap.entryZones(floorPlan, open));
  const wayIn = WalkMap.entryZones(floorPlan, open, 8);
  const kitchens = open.filter((r) => r.type === 'kitchen' && !r.isExtension);
  const doors = hallDoors(floorPlan);
  const walls = open.flatMap((r) => Object.entries(metas.get(r.id).solidRuns).flatMap(([side, runs]) => runs
    .map(([a, b]) => against(r, side, (a + b) / 2, -T, b - a, T))));
  const map = new WalkMap(open, kitchens.flatMap((k) => k.furniture || []), doors, kitchens, walls);
  const privateRooms = rooms.filter((r) => r.isBedroom || /_bedroom$|_bath$/.test(r.type));
  const ctx = { metas, blockers, map, doors, wayIn, privateRooms, ways: doorWays(floorPlan) };
  let seating = null;
  for (const type of SEATING_TYPES) {
    // A very small hall may have no such spot: first bring the sofa a little closer to a real wall,
    // and only then let a unit stand nearer to a door, still a full step clear of it.
    const floor = beat - BY_POOJA; // the most the checks below can still add
    let found = seat(floorPlan, type, ctx, floor);
    const better = (other) => (other && (!found || other.total > found.total) ? other : found);
    if (!found || found.lost) found = better(seat(floorPlan, type, { ...ctx, snug: true }, floor));
    if ((!found || found.lost) && floor < 200) {
      const last = seat(floorPlan, type, { ...ctx, ways: doorWays(floorPlan, 0.6) });
      if (last) last.total -= 200; // any other share of the space is better than this
      found = better(last);
    }
    // Where the walls bring the sofa too close to the TV, or leave no place for one, a wide window can give way.
    if (!found || found.dist < CLOSEST) {
      const parts = rooms.filter((r) => r.type === type);
      for (const windows of narrowerWindows(floorPlan, parts)) {
        const own = new Map(metas);
        for (const r of parts) own.set(r.id, getRoomWallMeta(r, doorsRaw, windows, rooms));
        const other = seat(floorPlan, type, { ...ctx, metas: own }, floor);
        if (other) other.total -= 30;
        if (better(other) !== found) found = { ...other, windows };
      }
      if (found?.windows) floorPlan.windows = found.windows;
    }
    if (found) furnish(floorPlan, found, ctx);
    seating = found || seating;
  }
  const tables = rooms.filter((r) => r.type === 'dining');
  for (const d of tables) setDiningBack(d, seating, ctx);
  if (!seating) return null;
  const table = tables.flatMap((r) => r.furniture || []).find((i) => i.kind === 'dining_table');
  seating.comfort = seating.total;
  if (tables.length) {
    const main = tables.find((r) => !r.isExtension) || tables[0];
    if (!table) seating.comfort -= 300;
    else {
      const gap = Math.min(...[...seating.solid, seating.lane].map((s) => gapBetween(table, s)));
      seating.comfort -= Math.max(0, 4 - gap) * 10 + (Math.max(table.w, table.h) < 4.5 ? 20 : 0);
    }
    const byPooja = rooms.some((r) => r.type === 'pooja' && sharedEdge(r, main) > 2);
    if (byPooja) seating.comfort += BY_POOJA;
    if (kitchens.length && !kitchens.some((k) => gapBetween(k, main) < T + 0.05)) seating.comfort -= byPooja && kitchens.some((k) => k.openToHall) ? 0 : 80;
    seating.comfort -= Math.max(0, 7 - Math.min(main.w, main.h)) * 8;
    // Floor a dining does not need is better in the hall.
    const area = tables.reduce((a, r) => a + r.w * r.h, 0);
    seating.comfort -= Math.max(0, area - DINING.enough) * 2 + Math.max(0, area - DINING.most);
  }
  return seating;
}

/** Overlapping by more than `by` feet both ways. */
const touches = (r, list, by) => list.some((o) => Math.min(r.x + r.w, o.x + o.w) - Math.max(r.x, o.x) > by && Math.min(r.y + r.h, o.y + o.h) - Math.max(r.y, o.y) > by);

/** Where people walk in a drawing room: through each opening, and straight on between two of them. */
export function drawingWays(room, doors) {
  const STEP = 2.4;
  const mouths = doors.filter((d) => d.roomA === room.id || d.roomB === room.id).map((d) => {
    const v = d.orientation === 'v';
    const mid = v ? (d.y + d.yEnd) / 2 : (d.x + d.xEnd) / 2;
    const half = Math.min(2.6, v ? d.yEnd - d.y : d.xEnd - d.x) / 2;
    const near = v ? (d.x < room.x + room.w / 2 ? 'west' : 'east') : (d.y < room.y + room.h / 2 ? 'north' : 'south');
    return { near, mid, half, rect: against(room, near, mid, 0, half * 2, STEP) };
  });
  const out = mouths.map((m) => m.rect);
  for (const a of mouths) {
    const b = mouths.find((o) => o.near === OPP[a.near] && Math.abs(o.mid - a.mid) < 1.6);
    if (b) out.push(against(room, a.near, (a.mid + b.mid) / 2, 0, 2.4, a.near === 'north' || a.near === 'south' ? room.h : room.w));
  }
  return out;
}

/** The sofa of a drawing room never stands across the way from the door to the hall. */
export function clearDrawing(floorPlan) {
  const doors = floorPlan.connectivity?.doors || [];
  for (const room of floorPlan.rooms.filter((r) => r.type === 'drawing')) {
    const sofa = (room.furniture || []).find((i) => i.kind === 'sofa');
    const coffee = (room.furniture || []).find((i) => i.kind === 'coffee_table');
    const ways = drawingWays(room, doors);
    const leaves = doors.filter((d) => d.swingRect && d.swingInto === room.id).map((d) => d.swingRect);
    if (!sofa || ![sofa, coffee].some((i) => i && (touches(i, ways, 0.2) || touches(i, leaves, 0.01)))) continue;
    const others = [...leaves.map((r) => grow(r, 0.05)), ...room.furniture.filter((i) => i !== sofa && i !== coffee && !/rug|fan/.test(i.kind))];
    const depth = Math.min(sofa.w, sofa.h, 2.35);
    let best = null;
    for (const side of Object.keys(OPP)) {
      const flat = side === 'north' || side === 'south';
      const [from, run] = flat ? [room.x, room.w] : [room.y, room.h];
      for (const len of [6, 5.25, 4.5, 3.8, 3]) {
        for (let u = from + len / 2 + 0.15; u <= from + run - len / 2 - 0.1; u += 0.25) {
          // A slightly shallower sofa where the door would brush the usual one.
          const spot = [depth, Math.min(depth, 2.1)].map((d) => against(room, side, u, 0.1, len, d)).find((r) => !touches(r, others, 0.02));
          if (!spot) continue;
          // A sofa that has to reach a little into the way still leaves most of it free.
          const inWay = Math.max(0, ...ways.map((w) => Math.min(
            Math.min(spot.x + spot.w, w.x + w.w) - Math.max(spot.x, w.x), Math.min(spot.y + spot.h, w.y + w.h) - Math.max(spot.y, w.y))));
          if (inWay > 0.6) continue;
          const score = len - inWay * 8 - Math.abs(u - from - run / 2) * 0.1;
          if (!best || score > best.score) best = { score, spot, side };
        }
      }
    }
    if (!best) continue;
    const v = { north: [0, 1], south: [0, -1], west: [1, 0], east: [-1, 0] }[best.side];
    Object.assign(sofa, tidy(best.spot), { side: best.side, opp: OPP[best.side] });
    const table = coffee && coffeeRect(sofa, { w: 2.6, d: 1.5 }, v, v[0] ? room.w - depth : room.h - depth);
    if (table && !touches(table, [...ways, ...others], 0.1) && table.x >= room.x && table.x + table.w <= room.x + room.w && table.y >= room.y && table.y + table.h <= room.y + room.h) {
      Object.assign(coffee, tidy(table));
    } else room.furniture = room.furniture.filter((i) => i !== coffee);
  }
}
