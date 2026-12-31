/**
 * The way a visitor would walk through this exact house: in at the main door, along the hall and
 * passages, a few steps into each room through its own doorway, and back to the middle of the hall.
 * Worked out once from the plan data (walls, door openings, furniture), so it fits every layout.
 * Plain numbers only; the camera that follows it is in cinematicPreview.js.
 */

const CELL_M = 0.11;
const STEP_M = 0.05;
const BODY_M = [0.24, 0.17, 0.12]; // room left on each side of the camera; less only if there is no way
const LOOK_FROM_M = 2.1;
const FLAT_RE = /rug|carpet|mat$|fan|curtain|art|mirror|lamp|clock|shower/i;

/** What a visitor wants to see most. When a house has too many rooms for the time, the last go first. */
const WORTH = {
  living: 9, kitchen: 8, master_bedroom: 7, drawing: 6, other_bedroom: 6, dining: 5, family_lounge: 5,
  pooja: 4, attached_bath: 2, common_bath: 3, utility: 1,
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

class Ground {
  constructor(floor, bounds, cardinals) {
    this.minX = bounds.minXM - 0.2;
    this.minZ = bounds.minZM - 0.2;
    this.nx = Math.ceil((bounds.maxXM + 0.2 - this.minX) / CELL_M);
    this.nz = Math.ceil((bounds.maxZM + 0.2 - this.minZ) / CELL_M);
    this.walls = solidWalls(floor);
    const things = floor.rooms.flatMap((r) => r.furniture || []).filter((f) => f.bounds && !FLAT_RE.test(f.kind)).map((f) => rect(f.bounds));
    this.solid = [...this.walls, ...things, ...floor.doors.map((d) => openLeaf(d, cardinals)).filter(Boolean)];
    this.free = new Float32Array(this.nx * this.nz);
    this.inside = new Uint8Array(this.nx * this.nz);
    this.rooms = floor.rooms.flatMap((r) => r.parts.map((p) => p.bounds));
  }

  /** Measures the room around every cell, a few rows at a time. */
  * survey() {
    const { rooms } = this;
    for (let i = 0; i < this.free.length; i++) {
      if (i % (this.nx * 4) === 0) yield;
      const { x, z } = this.at(i);
      this.free[i] = this.clearance(x, z);
      this.inside[i] = rooms.some((b) => x > b.minXM - 0.32 && x < b.maxXM + 0.32 && z > b.minZM - 0.32 && z < b.maxZM + 0.32) ? 1 : 0;
    }
  }

  at(i) {
    return { x: this.minX + ((i % this.nx) + 0.5) * CELL_M, z: this.minZ + (Math.floor(i / this.nx) + 0.5) * CELL_M };
  }

  cell(x, z) {
    const i = Math.floor((x - this.minX) / CELL_M);
    const j = Math.floor((z - this.minZ) / CELL_M);
    return i < 0 || j < 0 || i >= this.nx || j >= this.nz ? -1 : j * this.nx + i;
  }

  clearance(x, z) {
    let best = 1;
    for (const r of this.solid) {
      const g = gapTo2(r, x, z);
      if (g < best) best = g;
    }
    return Math.sqrt(best);
  }

  /** Nothing but air between two points, at eye height (walls only, furniture is lower). */
  sees(a, b) {
    const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.08);
    for (let k = 1; k < n; k++) {
      const x = a.x + ((b.x - a.x) * k) / n;
      const z = a.z + ((b.z - a.z) * k) / n;
      if (this.walls.some((r) => x > r.minX && x < r.maxX && z > r.minZ && z < r.maxZ)) return false;
    }
    return true;
  }

  /** Nearest cell with room to stand. */
  stand(p, body) {
    let best = -1;
    let near = Infinity;
    for (let i = 0; i < this.free.length; i++) {
      if (this.free[i] < body || !this.inside[i]) continue;
      const c = this.at(i);
      const d = (c.x - p.x) ** 2 + (c.z - p.z) ** 2;
      if (d < near) [near, best] = [d, i];
    }
    return best;
  }

  /** Shortest comfortable way from one cell to everywhere, keeping to the middle of passages. */
  spread(from, body) {
    const dist = new Float64Array(this.free.length).fill(Infinity);
    const prev = new Int32Array(this.free.length).fill(-1);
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
      const cx = i % this.nx;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          if ((!dx && !dz) || cx + dx < 0 || cx + dx >= this.nx) continue;
          const j = i + dz * this.nx + dx;
          if (j < 0 || j >= dist.length || this.free[j] < body || !this.inside[j]) continue;
          const nd = d + Math.hypot(dx, dz) * CELL_M * (1 + 2 * Math.max(0, 0.55 - this.free[j]));
          if (nd < dist[j]) {
            dist[j] = nd;
            prev[j] = i;
            push([nd, j]);
          }
        }
      }
    }
    return { dist, prev };
  }
}

/** Best order to visit the stops, starting at 0 and finishing at the last one. */
function bestOrder(cost) {
  const n = cost.length;
  const mid = n - 2;
  if (mid <= 0) return { order: [0, n - 1], total: cost[0][n - 1] };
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
  const total = best[full - 1][end] + cost[end + 1][n - 1];
  const order = [n - 1];
  for (let set = full - 1, i = end; i >= 0;) {
    order.push(i + 1);
    const p = from[set][i];
    set ^= 1 << i;
    i = p;
  }
  return { order: [...order, 0].reverse(), total };
}

/** Round the corners without ever coming closer to a wall or a sofa than the walk itself did. */
function* roundOff(ground, points, body, times) {
  let now = points;
  for (let k = 0; k < times; k++) {
    if (k % 8 === 0) yield;
    now = now.map((p, i) => {
      if (i === 0 || i === now.length - 1) return p;
      const x = p.x / 2 + (now[i - 1].x + now[i + 1].x) / 4;
      const z = p.z / 2 + (now[i - 1].z + now[i + 1].z) / 4;
      return p.free > body + 0.06 || ground.clearance(x, z) >= Math.min(body, p.free) ? { ...p, x, z, free: k % 4 ? p.free - 0.003 : ground.clearance(x, z) } : p;
    });
  }
  return now;
}

/**
 * Returns { door, inward, points: [{ x, z }] every 5 cm, stops: [{ room, focus, at }], body }.
 * `at` is an index into `points`. `reach` is the longest walk, in metres, that fits the time.
 */
export function planRoute(scene, reach = 20) {
  const steps = planRouteSteps(scene, reach);
  for (;;) {
    const { done, value } = steps.next();
    if (done) return value;
  }
}

/** The same, in small pieces of work, so that a page can go on drawing in between. */
export function* planRouteSteps(scene, reach = 20) {
  const floor = scene.floors[0];
  const door = scene.mainEntrance;
  const inward = { x: -scene.cardinals[door.side].x, z: -scene.cardinals[door.side].z };
  const env = scene.envelope;
  const wing = env.frontWingOuterBounds || env.outerBounds;
  const bounds = {
    minXM: Math.min(env.outerBounds.minXM, wing.minXM), maxXM: Math.max(env.outerBounds.maxXM, wing.maxXM),
    minZM: Math.min(env.outerBounds.minZM, wing.minZM), maxZM: Math.max(env.outerBounds.maxZM, wing.maxZM),
  };
  const ground = new Ground(floor, bounds, scene.cardinals);
  yield* ground.survey();
  const hall = floor.rooms.find((r) => r.type === 'living') || floor.rooms[0];
  let best = null;
  for (const body of BODY_M) {
    const start = ground.stand({ x: door.cxM + inward.x * 0.35, z: door.czM + inward.z * 0.35 }, body);
    if (start < 0) continue;
    const first = ground.spread(start, body);
    yield;

    // The visit ends where there is most air around the camera, in the hall.
    let end = -1;
    let airy = -Infinity;
    const heart = roomFocus(hall);
    for (let i = 0; i < ground.free.length; i++) {
      if (first.dist[i] === Infinity) continue;
      const p = ground.at(i);
      if (!hall.parts.some(({ bounds: b }) => p.x > b.minXM && p.x < b.maxXM && p.z > b.minZM && p.z < b.maxZM)) continue;
      const score = Math.min(ground.free[i], 0.9) * 2 - Math.hypot(p.x - heart.x, p.z - heart.z) * 0.35;
      if (score > airy) [airy, end] = [score, i];
    }
    if (end < 0) continue;

    // A spot for each room: just inside its doorway, with the room in front.
    const spots = (outside) => floor.rooms.map((room) => {
      if (!(room.type in WORTH)) return null;
      const focus = roomFocus(room);
      let spot = -1;
      let least = Infinity;
      for (let i = 0; i < ground.free.length; i++) {
        if (first.dist[i] >= least) continue;
        const p = ground.at(i);
        const far = Math.hypot(focus.x - p.x, focus.z - p.z);
        if (far < 0.9 || far > 3.6) continue;
        const within = room.parts.some(({ bounds: b }) => p.x > b.minXM + 0.25 && p.x < b.maxXM - 0.25 && p.z > b.minZM + 0.25 && p.z < b.maxZM - 0.25);
        const score = first.dist[i] + Math.abs(far - LOOK_FROM_M) * 0.8 + (within ? 0 : outside);
        if (score < least && ground.sees(p, focus)) [least, spot] = [score, i];
      }
      return spot >= 0 ? { room, focus, spot, worth: WORTH[room.type] } : null;
    }).filter(Boolean).sort((a, b) => b.worth - a.worth)
      .filter((s, i, list) => !/bath/.test(s.room.type) || list.findIndex((o) => /bath/.test(o.room.type)) === i); // one bath is enough

    // Step into the rooms; in a large house look into them from the doorway, so that all are seen.
    const ways = new Map([[start, first]]);
    for (const outside of [2.2, 0.4]) {
      const stops = spots(outside).slice(0, 9);
      const all = stops.length;
      yield;
      for (const s of stops) {
        if (ways.has(s.spot)) continue;
        ways.set(s.spot, ground.spread(s.spot, body));
        yield;
      }
      let plan;
      for (;;) {
        const cells = [start, ...stops.map((s) => s.spot), end];
        const cost = cells.map((a) => cells.map((b) => (a === end ? Infinity : ways.get(a).dist[b])));
        plan = { ...bestOrder(cost), cells };
        if (plan.total <= reach || stops.length <= 3) break;
        stops.pop();
      }
      const worth = stops.reduce((sum, s) => sum + s.worth, 0);
      if (!best || worth > best.worth) best = { worth, plan, stops, ways, body };
      if (stops.length === all) break;
    }
    const rooms = floor.rooms.filter((r) => r.type in WORTH && WORTH[r.type] > 3);
    if (rooms.every((r) => best.stops.some((s) => s.room === r))) break;
  }
  if (!best) return null;

  const { plan, stops, ways, body } = best;
  const cells = [];
  const marks = [];
  plan.order.forEach((n, k) => {
    if (k === 0) return;
    const from = plan.cells[plan.order[k - 1]];
    const leg = [];
    const { prev } = ways.get(from);
    for (let i = plan.cells[n]; i >= 0; i = prev[i]) leg.push(i);
    cells.push(...leg.reverse().slice(k === 1 ? 0 : 1));
    if (n > 0 && n <= stops.length) marks.push({ stop: stops[n - 1], cell: cells.length - 1 });
  });
  // The same walk in small equal steps, starting in the doorway itself.
  const raw = [{ x: door.cxM, z: door.czM }, ...cells.map((i) => ground.at(i))];
  const points = [{ ...raw[0] }];
  const at = [];
  for (let i = 1; i < raw.length; i++) {
    const [a, b] = [raw[i - 1], raw[i]];
    const n = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.z - a.z) / STEP_M));
    for (let k = 1; k <= n; k++) points.push({ x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n });
    at[i - 1] = points.length - 1;
  }
  for (const p of points) p.free = ground.clearance(p.x, p.z);
  const walked = yield* roundOff(ground, points, body, 160);
  return {
    door,
    inward,
    body,
    points: walked.map(({ x, z }) => ({ x, z })),
    stops: marks.map(({ stop, cell }) => ({ room: stop.room, focus: stop.focus, worth: stop.worth, at: at[cell] })),
    clearance: (x, z) => ground.clearance(x, z),
  };
}
