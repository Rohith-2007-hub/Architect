/**
 * The way a visitor would walk through this exact house: in at the main door, into every room of the
 * ground floor, up the stairs, into every room of the next floor, and so on to the top. The homes of a
 * rented house are entered one after another through their own doors.
 * Worked out once from the plan and the walking space of the 3D house, with the same rules for walls,
 * stairs and furniture as the walk a visitor steers (walkthroughController.js), so it fits every layout.
 * Plain numbers only; the camera that follows it is in cinematicPreview.js.
 */

import { WalkthroughController } from './walkthroughController.js';

const CELL_M = 0.13;
const STEP_M = 0.05;
const LEVEL_M = 0.6; // two places above each other are this far apart
const CLIMB_M = 0.45; // more than this in one step is no way
const BODY_M = 0.12; // least room on each side of the camera; the way keeps further off where it can
const EASY_M = 0.24;
const LOOK_FROM_M = 2.1;
const FLAT_RE = /rug|carpet|mat$|fan|curtain|art|mirror|lamp|clock|shower/i;
const MOST_EXACT = 9; // more rooms than this on a floor are put in order step by step

/** What a visitor wants to see most; rooms that are not here are only passed. */
const WORTH = {
  living: 9, kitchen: 8, master_bedroom: 7, drawing: 6, other_bedroom: 6, dining: 5, family_lounge: 5,
  pooja: 4, attached_bath: 2, common_bath: 3, utility: 1, store: 1,
};

const largest = (parts) => parts.reduce((a, p) => (p.bounds.wM * p.bounds.dM > a.wM * a.dM ? p.bounds : a), parts[0].bounds);

/** The middle of what stands in a room, pulled a little towards the middle of the room itself. */
export function roomFocus(room) {
  const b = largest(room.parts);
  let [x, z, sum] = [b.cxM, b.czM, 1];
  for (const { kind, bounds: f } of room.furniture || []) {
    if (!f || FLAT_RE.test(kind)) continue;
    const [fx, fz] = [(f.minXM + f.maxXM) / 2, (f.minZM + f.maxZM) / 2];
    if (fx < b.minXM || fx > b.maxXM || fz < b.minZM || fz > b.maxZM) continue;
    const area = (f.maxXM - f.minXM) * (f.maxZM - f.minZM) * 2;
    x += fx * area;
    z += fz * area;
    sum += area;
  }
  return { x: x / sum, z: z / sum };
}

const rect = (b) => ({ minX: b.minXM, maxX: b.maxXM, minZ: b.minZM, maxZ: b.maxZM });

/** Walls with their door openings cut out. */
function solidWalls(floor) {
  const out = [];
  for (const wall of floor.walls) {
    if (wall.isParapet) continue;
    let pieces = [rect(wall.bounds)];
    for (const d of floor.doors) {
      const along = d.orientation === 'h';
      const gap = along
        ? { minX: d.cxM - d.widthM / 2, maxX: d.cxM + d.widthM / 2, minZ: d.czM - 0.3, maxZ: d.czM + 0.3 }
        : { minX: d.cxM - 0.3, maxX: d.cxM + 0.3, minZ: d.czM - d.widthM / 2, maxZ: d.czM + d.widthM / 2 };
      pieces = pieces.flatMap((p) => {
        if (p.maxX <= gap.minX || p.minX >= gap.maxX || p.maxZ <= gap.minZ || p.minZ >= gap.maxZ) return [p];
        return along
          ? [{ ...p, maxX: gap.minX }, { ...p, minX: gap.maxX }].filter((q) => q.maxX - q.minX > 0.01)
          : [{ ...p, maxZ: gap.minZ }, { ...p, minZ: gap.maxZ }].filter((q) => q.maxZ - q.minZ > 0.01);
      });
    }
    out.push(...pieces);
  }
  return out;
}

/** An open door stands at right angles to its wall, on the hinge side. */
function openLeaf(d, cardinals) {
  const dir = cardinals[d.swingDir];
  if (!dir || /arch|opening/i.test(d.kind)) return null;
  const at = (d.hinge === 'end' ? 1 : -1) * (d.widthM / 2);
  const [x, z] = d.orientation === 'h' ? [d.cxM + at, d.czM] : [d.cxM, d.czM + at];
  const [x2, z2] = [x + dir.x * d.widthM, z + dir.z * d.widthM];
  return { minX: Math.min(x, x2) - 0.02, maxX: Math.max(x, x2) + 0.02, minZ: Math.min(z, z2) - 0.02, maxZ: Math.max(z, z2) + 0.02 };
}

/** Distance to a rectangle, squared. */
const gapTo2 = (r, x, z) => {
  const dx = x < r.minX ? r.minX - x : x > r.maxX ? x - r.maxX : 0;
  const dz = z < r.minZ ? r.minZ - z : z > r.maxZ ? z - r.maxZ : 0;
  return dx * dx + dz * dz;
};

const NEAR = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const EYE_M = 1.62;
const WAIST_M = 0.55;
const isIn = (b, x, z, pad = 0) => x > b.minXM - pad && x < b.maxXM + pad && z > b.minZM - pad && z < b.maxZM + pad;

/** Every place of the house where one can stand, on all floors and on the stairs, and how they join. */
class Ground {
  /** `house`: { colliders, stairWalkZones } of the 3D model. Without it there are no stairs, only the ground floor. */
  constructor(scene, house) {
    this.scene = scene;
    this.walker = new WalkthroughController(null, null, scene, { stairWalkZones: house?.stairWalkZones || [] });
    const walls = house?.colliders?.length ? house.colliders : scene.floors.flatMap((fl) => solidWalls(fl)
      .map((r) => ({ ...r, minY: fl.baseElevM, maxY: fl.baseElevM + fl.clearWallHeightM })));
    const leaves = scene.floors.flatMap((fl) => fl.doors.map((d) => openLeaf(d, scene.cardinals)).filter(Boolean)
      .map((r) => ({ ...r, minY: fl.baseElevM, maxY: fl.baseElevM + 2, isLeaf: true })));
    this.bins = new Map(); // what stands within a metre of each square metre
    for (const r of [...walls.map((w) => ({ ...w, isWall: true })), ...this.walker._furnitureColliders, ...leaves]) {
      for (let i = Math.floor(r.minX - 1); i <= Math.floor(r.maxX + 1); i++) {
        for (let j = Math.floor(r.minZ - 1); j <= Math.floor(r.maxZ + 1); j++) {
          const k = i * 4096 + j;
          if (!this.bins.has(k)) this.bins.set(k, []);
          this.bins.get(k).push(r);
        }
      }
    }
    this.top = Math.max(...(house?.stairWalkZones?.length ? scene.floors : scene.floors.slice(0, 1)).map((fl) => fl.baseElevM)) + CLIMB_M;
    this.spots = []; // { x, z, y, free, next: [indexes] }
  }

  _around(x, z) {
    return this.bins.get(Math.floor(x) * 4096 + Math.floor(z)) || [];
  }

  /** Room to the nearest thing, up to a metre. Open doors count, unless `noLeaves`. */
  clearance(x, z, y, noLeaves = false) {
    let best = 1;
    for (const r of this._around(x, z)) {
      if (r.maxY < y + WAIST_M || r.minY > y + EYE_M || (noLeaves && r.isLeaf)) continue;
      const g = gapTo2(r, x, z);
      if (g < best) best = g;
    }
    return Math.sqrt(best);
  }

  /** Nothing but air between two points, at eye height (walls only, furniture is lower). */
  sees(a, b, y) {
    const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.08);
    for (let k = 1; k < n; k++) {
      const x = a.x + ((b.x - a.x) * k) / n;
      const z = a.z + ((b.z - a.z) * k) / n;
      if (this._around(x, z).some((r) => r.isWall && r.maxY > y + 1.2 && r.minY < y + EYE_M && x > r.minX && x < r.maxX && z > r.minZ && z < r.maxZ)) return false;
    }
    return true;
  }

  /** Walks out from just behind the main door to everywhere, a few steps at a time. */
  * survey(door, inward) {
    const { spots, scene } = this;
    const plot = scene.plot.bounds;
    const seen = new Map();
    const visit = (i, j, from) => {
      const [x, z] = [this.x0 + i * CELL_M, this.z0 + j * CELL_M];
      if (!isIn(plot, x, z, 0.4)) return -1;
      const y = this.walker.supportAt(x, z, from);
      if (Math.abs(y - from) > CLIMB_M || y > this.top) return -1;
      const key = (i + 2000) * 4000000 + (j + 2000) * 100 + Math.round(y / LEVEL_M);
      const old = seen.get(key);
      if (old !== undefined) return old;
      const hard = this.clearance(x, z, y, true);
      const at = hard < BODY_M ? -1 : spots.push({ x, z, y, i, j, free: Math.min(hard, Math.max(0.03, this.clearance(x, z, y))), next: [] }) - 1;
      seen.set(key, at);
      return at;
    };
    const base = scene.floors[0].baseElevM;
    for (const into of [0.35, 0.55, 0.8, 1.1, 1.5]) {
      this.x0 = door.cxM + inward.x * into;
      this.z0 = door.czM + inward.z * into;
      if (visit(0, 0, base) >= 0) break;
      seen.clear();
    }
    for (let k = 0; k < spots.length; k++) {
      if (k % 250 === 0) yield;
      const s = spots[k];
      for (const [i, j] of NEAR) {
        const to = visit(s.i + i, s.j + j, s.y);
        if (to >= 0) s.next.push(to);
      }
    }
  }

  /** Shortest comfortable way from one place to all of `goals`, keeping to the middle of passages. */
  spread(from, goals) {
    const { spots } = this;
    const dist = new Float64Array(spots.length).fill(Infinity);
    const prev = new Int32Array(spots.length).fill(-1);
    const left = goals && new Set(goals);
    const heap = [[0, from]];
    dist[from] = 0;
    const push = (e) => {
      let i = heap.push(e) - 1;
      while (i > 0) {
        const up = (i - 1) >> 1;
        if (heap[up][0] <= e[0]) break;
        heap[i] = heap[up];
        i = up;
      }
      heap[i] = e;
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (!heap.length) return top;
      let i = 0;
      for (;;) {
        let kid = 2 * i + 1;
        if (kid >= heap.length) break;
        if (kid + 1 < heap.length && heap[kid + 1][0] < heap[kid][0]) kid += 1;
        if (heap[kid][0] >= last[0]) break;
        heap[i] = heap[kid];
        i = kid;
      }
      heap[i] = last;
      return top;
    };
    while (heap.length) {
      const [d, i] = pop();
      if (d > dist[i]) continue;
      if (left?.delete(i) && !left.size) break;
      const a = spots[i];
      for (const j of a.next) {
        const b = spots[j];
        const nd = d + Math.hypot(b.x - a.x, b.z - a.z, b.y - a.y) * (1 + 2 * Math.max(0, 0.55 - b.free) + 25 * Math.max(0, EASY_M - b.free) + (b.free < BODY_M ? 12 : 0));
        if (nd < dist[j]) {
          dist[j] = nd;
          prev[j] = i;
          push([nd, j]);
        }
      }
    }
    return { dist, prev };
  }
}

/** A good order for many stops: always the nearest next, then pieces turned round while that is shorter. */
function goodOrder(cost) {
  const n = cost.length;
  const order = [0];
  const left = new Set(Array.from({ length: n - 2 }, (_, i) => i + 1));
  while (left.size) {
    const at = order.at(-1);
    const next = [...left].reduce((a, b) => (cost[at][b] < cost[at][a] ? b : a));
    left.delete(next);
    order.push(next);
  }
  order.push(n - 1);
  for (let better = true; better;) {
    better = false;
    for (let i = 1; i < n - 2; i++) {
      for (let j = i + 1; j < n - 1; j++) {
        const [a, b, c, d] = [order[i - 1], order[i], order[j], order[j + 1]];
        if (cost[a][c] + cost[b][d] < cost[a][b] + cost[c][d] - 0.01) {
          order.splice(i, j - i + 1, ...order.slice(i, j + 1).reverse());
          better = true;
        }
      }
    }
  }
  return order;
}

/** Best order to visit the stops, starting at 0 and finishing at the last one. */
function bestOrder(cost) {
  const n = cost.length;
  const mid = n - 2;
  if (mid <= 0) return [0, n - 1];
  const full = 1 << mid;
  const best = Array.from({ length: full }, () => new Float64Array(mid).fill(Infinity));
  const from = Array.from({ length: full }, () => new Int8Array(mid).fill(-1));
  for (let i = 0; i < mid; i++) best[1 << i][i] = cost[0][i + 1];
  for (let set = 1; set < full; set++) {
    for (let i = 0; i < mid; i++) {
      if (best[set][i] === Infinity) continue;
      for (let j = 0; j < mid; j++) {
        if (set & (1 << j)) continue;
        const d = best[set][i] + cost[i + 1][j + 1];
        if (d < best[set | (1 << j)][j]) {
          best[set | (1 << j)][j] = d;
          from[set | (1 << j)][j] = i;
        }
      }
    }
  }
  let end = 0;
  for (let i = 1; i < mid; i++) if (best[full - 1][i] + cost[i + 1][n - 1] < best[full - 1][end] + cost[end + 1][n - 1]) end = i;
  const order = [n - 1];
  for (let set = full - 1, i = end; i >= 0;) {
    order.push(i + 1);
    const p = from[set][i];
    set ^= 1 << i;
    i = p;
  }
  return [...order, 0].reverse();
}

/** Round the corners without ever coming closer to a wall or a sofa than the walk itself did. */
function* roundOff(ground, points, times) {
  let now = points;
  for (let k = 0; k < times; k++) {
    if (k % 2 === 0) yield;
    now = now.map((p, i) => {
      if (i === 0 || i === now.length - 1) return p;
      const [a, b] = [now[i - 1], now[i + 1]];
      const x = p.x / 2 + (a.x + b.x) / 4;
      const z = p.z / 2 + (a.z + b.z) / 4;
      const y = p.y / 2 + (a.y + b.y) / 4;
      if (p.free > BODY_M + 0.06 && k % 4) return { x, z, y, free: p.free - 0.003 };
      const free = ground.clearance(x, z, y);
      return free >= Math.min(EASY_M, p.free) ? { x, z, y, free } : { ...p, y };
    });
  }
  return now;
}

/** Returns what planRouteSteps does, at once. */
export function planRoute(scene, house) {
  const steps = planRouteSteps(scene, house);
  for (;;) {
    const { done, value } = steps.next();
    if (done) return value;
  }
}

/**
 * { door, inward, points: [{ x, z, y }] every 5 cm, stops: [{ room, focus, worth, at }], top, clearance }, or null.
 * `y` is the floor or the stair underfoot, `at` an index into `points`, `top` the floor where the walk ends.
 * It works in small pieces, so that a page can go on drawing in between.
 */
export function* planRouteSteps(scene, house = null) {
  const door = scene.mainEntrance;
  const inward = { x: -scene.cardinals[door.side].x, z: -scene.cardinals[door.side].z };
  const ground = new Ground(scene, house);
  yield* ground.survey(door, inward);
  const { spots } = ground;
  if (!spots.length) return null;
  const first = ground.spread(0);
  yield;

  /** A place for each room of a floor: just inside its doorway, with the room in front. */
  const placesOn = (floor, here) => floor.rooms.map((room) => {
    if (!(room.type in WORTH)) return null;
    const focus = roomFocus(room);
    const isBath = /bath/.test(room.type);
    let spot = -1;
    let least = Infinity;
    for (const i of here) {
      const p = spots[i];
      const far = Math.hypot(focus.x - p.x, focus.z - p.z);
      if (far > 3.6) continue;
      const within = room.parts.some(({ bounds: b }) => isIn(b, p.x, p.z, -0.2));
      // From inside where possible; a bathroom and a small room are seen well from the door.
      const score = first.dist[i] + Math.abs(far - LOOK_FROM_M) * 0.8 + (far < 0.9 ? 1.5 : 0) + (within ? 0 : isBath ? 0.8 : 2.6) + Math.max(0, EASY_M - p.free) * 8;
      if (score < least && ground.sees(p, focus, p.y)) [least, spot] = [score, i];
    }
    return spot >= 0 ? { room, focus, spot, worth: WORTH[room.type] } : null;
  }).filter(Boolean);

  const floors = scene.floors.map((floor) => {
    const here = [];
    let way = -1; // the first place one comes to on this floor
    spots.forEach((p, i) => {
      if (Math.abs(p.y - floor.baseElevM) > 0.12 || first.dist[i] === Infinity) return;
      if (!floor.rooms.some((r) => r.parts.some(({ bounds: b }) => isIn(b, p.x, p.z, 0.3)))) return;
      here.push(i);
      if (way < 0 || first.dist[i] < first.dist[way]) way = i;
    });
    return { floor, here, way };
  }).filter((f) => f.way >= 0);
  yield;

  // Floor by floor from the bottom; on each the shortest round that ends where the next one begins.
  const cells = [0];
  const marks = [];
  let at = 0;
  for (const [n, { floor, here }] of floors.entries()) {
    const places = placesOn(floor, here);
    yield;
    let end = floors[n + 1]?.way ?? -1;
    if (end < 0) {
      // The visit ends where there is most air around the camera, in the hall of the last floor.
      const hall = floor.rooms.find((r) => /living|lounge/.test(r.type)) || places[0]?.room || floor.rooms[0];
      const heart = roomFocus(hall);
      let airy = -Infinity;
      for (const i of here) {
        const p = spots[i];
        if (!hall.parts.some(({ bounds: b }) => isIn(b, p.x, p.z))) continue;
        const score = Math.min(p.free, 0.9) * 2 - Math.hypot(p.x - heart.x, p.z - heart.z) * 0.35;
        if (score > airy) [airy, end] = [score, i];
      }
      if (end < 0) end = places.at(-1)?.spot ?? at;
    }
    const nodes = [at, ...places.map((p) => p.spot), end];
    const ways = [];
    for (const from of nodes.slice(0, -1)) {
      ways.push(ground.spread(from, nodes));
      yield;
    }
    const cost = nodes.map((_, a) => nodes.map((b) => (a === nodes.length - 1 ? Infinity : ways[a].dist[b])));
    const order = places.length <= MOST_EXACT ? bestOrder(cost) : goodOrder(cost);
    order.forEach((to, k) => {
      if (k) {
        const leg = [];
        const { prev } = ways[order[k - 1]];
        for (let i = nodes[to]; i >= 0; i = prev[i]) leg.push(i);
        cells.push(...leg.reverse().slice(1));
      }
      if (to > 0 && to <= places.length) marks.push({ place: places[to - 1], cell: cells.length - 1 });
    });
    at = end;
    yield;
  }

  // The same walk in small equal steps, starting in the doorway itself.
  const raw = [{ x: door.cxM, z: door.czM, y: spots[0].y }, ...cells.map((i) => spots[i])];
  const points = [{ x: raw[0].x, z: raw[0].z, y: raw[0].y }];
  const index = [];
  for (let i = 1; i < raw.length; i++) {
    const [a, b] = [raw[i - 1], raw[i]];
    const n = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.z - a.z) / STEP_M));
    for (let k = 1; k <= n; k++) points.push({ x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
    index[i - 1] = points.length - 1;
  }
  for (const p of points) p.free = ground.clearance(p.x, p.z, p.y);
  const walked = yield* roundOff(ground, points, 120);
  return {
    door,
    inward,
    points: walked.map(({ x, z, y }) => ({ x, z, y })),
    stops: marks.map(({ place, cell }) => ({ room: place.room, focus: place.focus, worth: place.worth, at: index[cell] })),
    top: floors.at(-1)?.floor || scene.floors[0],
    clearance: (x, z, y, noLeaves) => ground.clearance(x, z, y, noLeaves),
  };
}
