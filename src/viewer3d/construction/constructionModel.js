/**
 * Turns `sceneData` (the exact 3D description made from the user's floor plan) into the boxes and
 * outline edges of the construction animation, each with the moment it is built. Pure data, no
 * Three.js.
 *
 * Positions follow blender/architectural_builder.py, so the animated house and the finished model
 * have the same walls, slabs, openings, stairs and parapets.
 */

export const MOTION = Object.freeze({
  RISE: 0,   // grows up from `base`
  SETTLE: 1, // spreads out from its middle while coming down into place
  GROW_X: 2, // grows from its middle along x
  GROW_Z: 3, // grows from its middle along z
});

export const TONE = Object.freeze({ PLASTER: 0, CONCRETE: 1, FRAME: 2, TIMBER: 3, GLASS: 4, SET_OUT: 5 });

const EPS = 0.004;
const RAIL_BASE_M = 0.4; // as RAIL_BASE_H in the house builder

function uniqueSorted(values) {
  const out = [];
  for (const v of values.sort((a, b) => a - b)) if (!out.length || v - out[out.length - 1] > EPS) out.push(v);
  return out;
}

function rectOf(b, pad = 0, clampTo = null) {
  const r = { x0: b.minXM - pad, x1: b.maxXM + pad, z0: b.minZM - pad, z1: b.maxZM + pad };
  if (clampTo) {
    r.x0 = Math.max(r.x0, clampTo.minXM);
    r.x1 = Math.min(r.x1, clampTo.maxXM);
    r.z0 = Math.max(r.z0, clampTo.minZM);
    r.z1 = Math.min(r.z1, clampTo.maxZM);
  }
  return r;
}

/** Index of the rect covering each cell of the grid made by all rect edges (-1 = empty). */
function cellGrid(rects) {
  const xs = uniqueSorted(rects.flatMap((r) => [r.x0, r.x1]));
  const zs = uniqueSorted(rects.flatMap((r) => [r.z0, r.z1]));
  const nx = xs.length - 1;
  const nz = zs.length - 1;
  const cells = new Int16Array(Math.max(0, nx * nz)).fill(-1);
  rects.forEach((r, i) => {
    for (let iz = 0; iz < nz; iz++) {
      const cz = (zs[iz] + zs[iz + 1]) / 2;
      if (cz < r.z0 || cz > r.z1) continue;
      for (let ix = 0; ix < nx; ix++) {
        const cx = (xs[ix] + xs[ix + 1]) / 2;
        if (cells[iz * nx + ix] < 0 && cx >= r.x0 && cx <= r.x1) cells[iz * nx + ix] = i;
      }
    }
  });
  const at = (ix, iz) => (ix < 0 || iz < 0 || ix >= nx || iz >= nz ? -1 : cells[iz * nx + ix]);
  return { xs, zs, nx, nz, at };
}

/** Overlapping rects to the same area in separate rects. */
export function disjointRects(rects) {
  const list = rects.filter((r) => r.x1 - r.x0 > EPS && r.z1 - r.z0 > EPS);
  if (!list.length) return [];
  const { xs, zs, nx, nz, at } = cellGrid(list);
  const used = new Uint8Array(nx * nz);
  const free = (ix, iz) => ix < nx && iz < nz && at(ix, iz) >= 0 && !used[iz * nx + ix];
  const out = [];
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      if (!free(ix, iz)) continue;
      let xe = ix + 1;
      while (free(xe, iz)) xe++;
      let ze = iz + 1;
      const rowFree = (z) => {
        for (let k = ix; k < xe; k++) if (!free(k, z)) return false;
        return true;
      };
      while (ze < nz && rowFree(ze)) ze++;
      for (let z = iz; z < ze; z++) for (let x = ix; x < xe; x++) used[z * nx + x] = 1;
      out.push({ x0: xs[ix], x1: xs[xe], z0: zs[iz], z1: zs[ze] });
    }
  }
  return out;
}

/** Parts of [lo, hi] not covered by `cuts`. */
function subtractSpans(lo, hi, cuts, keep = 0.06) {
  const out = [];
  let at = lo;
  for (const [a, b] of cuts.filter(([a, b]) => b > lo && a < hi).sort((p, q) => p[0] - q[0])) {
    if (a > at) out.push([at, a]);
    at = Math.max(at, b);
  }
  if (hi > at) out.push([at, hi]);
  return out.filter(([a, b]) => b - a >= keep);
}

/** Outer edges of the union of rects, as { side, at, from, to }. */
function unionEdges(rects) {
  const { xs, zs, nx, nz, at } = cellGrid(rects);
  const lines = new Map();
  const add = (side, pos, a, b) => {
    const key = `${side}${pos.toFixed(3)}`;
    if (!lines.has(key)) lines.set(key, { side, at: pos, spans: [] });
    const { spans } = lines.get(key);
    const last = spans[spans.length - 1];
    if (last && Math.abs(last[1] - a) < 0.015) last[1] = b;
    else spans.push([a, b]);
  };
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      if (at(ix, iz) < 0) continue;
      if (at(ix, iz - 1) < 0) add('north', zs[iz], xs[ix], xs[ix + 1]);
      if (at(ix, iz + 1) < 0) add('south', zs[iz + 1], xs[ix], xs[ix + 1]);
    }
  }
  for (let ix = 0; ix < nx; ix++) {
    for (let iz = 0; iz < nz; iz++) {
      if (at(ix, iz) < 0) continue;
      if (at(ix - 1, iz) < 0) add('west', xs[ix], zs[iz], zs[iz + 1]);
      if (at(ix + 1, iz) < 0) add('east', xs[ix + 1], zs[iz], zs[iz + 1]);
    }
  }
  return [...lines.values()].flatMap((l) => l.spans.map(([from, to]) => ({ side: l.side, at: l.at, from, to })));
}

/** Wall-thickness gaps where interior walls meet (same rule as blender/wall_junctions.py). */
function junctionGaps(floor) {
  const solid = [...floor.walls.filter((w) => !w.isParapet).map((w) => w.bounds), ...floor.cornerPillars].map((b) => rectOf(b));
  const every = [...solid, ...floor.parts.map((p) => rectOf(p.bounds))];
  const xs = uniqueSorted(every.flatMap((r) => [r.x0, r.x1]));
  const zs = uniqueSorted(every.flatMap((r) => [r.z0, r.z1]));
  const hit = (list, x, z) => list.some((r) => r.x0 < x && x < r.x1 && r.z0 < z && z < r.z1);
  const out = [];
  for (let i = 0; i + 1 < xs.length; i++) {
    if (xs[i + 1] - xs[i] > 0.25) continue;
    for (let j = 0; j + 1 < zs.length; j++) {
      if (zs[j + 1] - zs[j] > 0.25) continue;
      const cx = (xs[i] + xs[i + 1]) / 2;
      const cz = (zs[j] + zs[j + 1]) / 2;
      if (hit(every, cx, cz)) continue;
      const touching = hit(solid, xs[i] - 0.02, cz) + hit(solid, xs[i + 1] + 0.02, cz)
        + hit(solid, cx, zs[j] - 0.02) + hit(solid, cx, zs[j + 1] + 0.02);
      if (touching >= 2) out.push({ x0: xs[i], x1: xs[i + 1], z0: zs[j], z1: zs[j + 1] });
    }
  }
  return out;
}

class Builder {
  constructor() {
    this.boxes = [];
    this.edges = [];
  }

  /** `time` = { start, dur, motion?, base?, height? }; base and height drive RISE. */
  box(r, y0, y1, tone, time) {
    if (r.x1 - r.x0 < 0.003 || r.z1 - r.z0 < 0.003 || y1 - y0 < 0.003) return null;
    const b = {
      ...r, y0, y1, tone,
      start: time.start,
      dur: time.dur,
      motion: time.motion ?? MOTION.RISE,
      base: time.base ?? y0,
      height: time.height ?? y1 - y0,
    };
    this.boxes.push(b);
    return b;
  }

  /** Edge that moves together with `owner`. `minY` = height at which a rising edge appears. */
  edge(a, b, owner, minY = Math.min(a[1], b[1])) {
    this.edges.push({
      a, b, minY,
      start: owner.start, dur: owner.dur, motion: owner.motion, base: owner.base, height: owner.height,
      cx: (owner.x0 + owner.x1) / 2, cz: (owner.z0 + owner.z1) / 2,
    });
  }

  boxEdges(b) {
    this.outline([b], b.y0, b.y1, true);
  }

  /**
   * Clean outline of touching boxes of equal height: only true corners and rims get a line, never
   * the seam between two pieces of the same wall.
   */
  outline(owners, y0, y1, bottom = false) {
    if (!owners.length) return;
    const { xs, zs, nx, nz, at } = cellGrid(owners);
    const levels = bottom ? [y0, y1] : [y1];
    const rim = (key, o, a, b) => {
      if (o < 0) return;
      for (const y of levels) this.edge([a[0], y, a[1]], [b[0], y, b[1]], owners[o], y0);
    };
    for (let iz = 0; iz <= nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const up = at(ix, iz - 1);
        const dn = at(ix, iz);
        if ((up < 0) === (dn < 0)) continue;
        const o = up < 0 ? dn : up;
        let end = ix + 1;
        while (end < nx) {
          const u2 = at(end, iz - 1);
          const d2 = at(end, iz);
          if ((u2 < 0) !== (up < 0) || (d2 < 0) !== (dn < 0) || (u2 < 0 ? d2 : u2) !== o) break;
          end++;
        }
        rim('h', o, [xs[ix], zs[iz]], [xs[end], zs[iz]]);
        ix = end - 1;
      }
    }
    for (let ix = 0; ix <= nx; ix++) {
      for (let iz = 0; iz < nz; iz++) {
        const lt = at(ix - 1, iz);
        const rt = at(ix, iz);
        if ((lt < 0) === (rt < 0)) continue;
        const o = lt < 0 ? rt : lt;
        let end = iz + 1;
        while (end < nz) {
          const l2 = at(ix - 1, end);
          const r2 = at(ix, end);
          if ((l2 < 0) !== (lt < 0) || (r2 < 0) !== (rt < 0) || (l2 < 0 ? r2 : l2) !== o) break;
          end++;
        }
        rim('v', o, [xs[ix], zs[iz]], [xs[ix], zs[end]]);
        iz = end - 1;
      }
    }
    for (let iz = 0; iz <= nz; iz++) {
      for (let ix = 0; ix <= nx; ix++) {
        const q = [at(ix - 1, iz - 1), at(ix, iz - 1), at(ix - 1, iz), at(ix, iz)];
        const full = q.filter((o) => o >= 0);
        const diagonal = full.length === 2 && ((q[0] >= 0) === (q[3] >= 0));
        if (full.length !== 1 && full.length !== 3 && !diagonal) continue;
        this.edge([xs[ix], y0, zs[iz]], [xs[ix], y1, zs[iz]], owners[full[0]], y0);
      }
    }
  }
}

/** Spread `items` over a time window in the given order. Returns item -> { start, dur }. */
function schedule(items, orderOf, start, end, dur) {
  const sorted = [...items].sort((a, b) => orderOf(a) - orderOf(b));
  const step = sorted.length > 1 ? Math.max(0, end - start - dur) / (sorted.length - 1) : 0;
  return new Map(sorted.map((it, i) => [it, { start: start + i * step, dur }]));
}

function buildFoundation(b, sd, w) {
  const env = sd.envelope;
  const h = env.plinthHeightM;
  const plates = [env.outerBounds, env.frontWingOuterBounds].filter(Boolean).map((r) => rectOf(r, 0.07));
  const time = { start: w.foundation.start + 0.25, dur: 2.3 };
  const pieces = disjointRects(plates).map((r) => b.box(r, 0, h - 0.002, TONE.SET_OUT, time));
  b.outline(pieces, 0, h - 0.002);

  const pads = (env.frontCeilingSlab?.columns || []).map((c) => rectOf(c.bounds, 0.04));
  pads.forEach((r, i) => {
    const pad = b.box(r, 0, 0.22, TONE.CONCRETE, { start: w.foundation.start + 1.5 + i * 0.12, dur: 1 });
    if (pad) b.boxEdges(pad);
  });
}

function buildFloorSlab(b, sd, floor, start) {
  const fcs = sd.envelope.frontCeilingSlab || {};
  const front = fcs.upperOuterBoundsList?.length ? fcs.upperOuterBoundsList : fcs.outerBoundsList || [];
  const rects = [
    ...floor.parts.filter((p) => !p.isFrontSlabTerrace).map((p) => rectOf(p.bounds, 0.125, sd.plot.bounds)),
    ...front.map((r) => rectOf(r)),
    ...floor.terraceBridges.map((t) => rectOf(t.bounds, 0.02)),
    ...(floor.passageSlabs || []).map((r) => rectOf(r, 0.125, sd.plot.bounds)),
  ];
  const y1 = floor.baseElevM - 0.002;
  const pieces = disjointRects(rects).map((r, i, all) => b.box(r, y1 - floor.slabThicknessM, y1, TONE.CONCRETE, {
    start: start + (i / Math.max(1, all.length)) * 0.5, dur: 1.3, motion: MOTION.SETTLE,
  }));
  b.outline(pieces.filter(Boolean), y1 - floor.slabThicknessM, y1, true);
}

function buildWalls(b, sd, floor, start, len, angleOf) {
  const y0 = floor.baseElevM;
  const full = y0 + floor.clearWallHeightM;
  const outer = floor.walls.filter((w) => w.kind !== 'internal');
  const inner = floor.walls.filter((w) => w.kind === 'internal');
  const lead = floor.floorIndex > 0 ? 1.0 : 0.1;
  const door = sd.mainEntrance || { cxM: 0, czM: 0 };
  const fromDoor = (w) => Math.hypot(w.bounds.cxM - door.cxM, w.bounds.czM - door.czM);
  // Outer walls go round the house from the main door; the rooms inside follow, nearest first.
  const times = new Map([
    ...schedule(outer, (w) => angleOf(w.bounds.cxM, w.bounds.czM), start + lead, start + len - 1.9, 1.5),
    ...schedule(inner, fromDoor, start + lead + 1.6, start + len, 1.4),
  ]);
  const nearestTime = (r) => {
    let best = null;
    let bestD = Infinity;
    for (const w of outer.concat(inner)) {
      const dx = Math.max(w.bounds.minXM - r.x1, r.x0 - w.bounds.maxXM, 0);
      const dz = Math.max(w.bounds.minZM - r.z1, r.z0 - w.bounds.maxZM, 0);
      if (dx + dz < bestD) { bestD = dx + dz; best = w; }
    }
    return times.get(best) || { start, dur: 1.5 };
  };

  const tall = [];
  const low = [];
  for (const w of floor.walls) {
    const top = y0 + w.heightM;
    const time = { ...times.get(w), base: y0, height: w.heightM };
    const r = rectOf(w.bounds);
    const alongX = w.orientation === 'h';
    const [u0, u1] = alongX ? [r.x0, r.x1] : [r.z0, r.z1];
    const piece = (a, c, ya, yb) => b.box(alongX ? { ...r, x0: a, x1: c } : { ...r, z0: a, z1: c }, ya, yb, TONE.PLASTER, time);
    const owner = { ...r, ...time, motion: MOTION.RISE };
    // Balcony edges of upper floors: a low wall, then glass under a hand rail, as in the finished house.
    const isRailed = w.isParapet && floor.floorIndex > 0 && w.heightM > 0.75;
    const line = alongX ? (r.z0 + r.z1) / 2 : (r.x0 + r.x1) / 2;
    const thin = (a, c, ya, yb, half, tone) => {
      const box = b.box(alongX ? { x0: a, x1: c, z0: line - half, z1: line + half } : { x0: line - half, x1: line + half, z0: a, z1: c }, ya, yb, tone, time);
      if (box) box.isRailing = true;
    };
    const full = (a, c) => {
      if (!isRailed || c - a < 0.05) return piece(a, c, y0, top);
      piece(a, c, y0, y0 + RAIL_BASE_M);
      thin(a + 0.03, c - 0.03, y0 + RAIL_BASE_M, top - 0.05, 0.008, TONE.GLASS);
      thin(a, c, top - 0.05, top, 0.03, TONE.FRAME);
      return null;
    };
    let at = u0;
    const holes = w.openings
      .filter((o) => o.localEndM - o.localStartM > 0.05)
      .map((o) => ({ a: Math.max(u0, u0 + o.localStartM), c: Math.min(u1, u0 + o.localEndM), lo: y0 + o.sillM, hi: Math.min(top, y0 + o.sillM + o.heightM) }))
      .sort((p, q) => p.a - q.a);
    for (const o of holes) {
      full(at, o.a);
      piece(o.a, o.c, y0, o.lo);
      piece(o.a, o.c, o.hi, top);
      at = Math.max(at, o.c);
      for (const n of alongX ? [r.z0, r.z1] : [r.x0, r.x1]) {
        const p = (u, y) => (alongX ? [u, y, n] : [n, y, u]);
        b.edge(p(o.a, o.lo), p(o.a, o.hi), owner);
        b.edge(p(o.c, o.lo), p(o.c, o.hi), owner);
        if (o.lo > y0 + 0.01) b.edge(p(o.a, o.lo), p(o.c, o.lo), owner);
        if (o.hi < top - 0.01) b.edge(p(o.a, o.hi), p(o.c, o.hi), owner);
      }
    }
    full(at, u1);
    (w.isParapet ? low : tall).push(owner);
  }
  for (const r of [...junctionGaps(floor), ...floor.cornerPillars.map((p) => rectOf(p))]) {
    const box = b.box(r, y0, full, TONE.PLASTER, { ...nearestTime(r), base: y0, height: full - y0 });
    if (box) tall.push(box);
  }
  for (const p of floor.parapetCornerPillars) {
    const box = b.box(rectOf(p), y0, y0 + floor.parapetHeightM, TONE.PLASTER, nearestTime(rectOf(p)));
    if (box) low.push(box);
  }
  // The solid wall round the open passage, last of this floor.
  const around = (floor.upperCompoundWalls || []).map((w) => b.box(rectOf(w.bounds), y0, y0 + w.heightM + 0.07, TONE.PLASTER, { start: start + len - 1.7, dur: 1.4 })).filter(Boolean);
  if (around.length) b.outline(around, y0, around[0].y1);
  b.outline(tall, y0, full);
  b.outline(low, y0, y0 + floor.parapetHeightM);

  // Porch columns that carry the front slab of the floor above.
  (sd.envelope.frontCeilingSlab?.columns || []).forEach((c, i) => {
    const pad = floor.floorIndex > 0 ? 0.006 : 0;
    const box = b.box(rectOf(c.bounds, pad), floor.floorIndex > 0 ? y0 : 0.22, full, TONE.PLASTER, { start: start + lead + 0.3 + i * 0.25, dur: 1.6 });
    if (box) b.boxEdges(box);
  });
  // Columns under the passage of the floor above.
  (sd.floors[floor.floorIndex + 1]?.passageColumns || []).forEach((c, i) => {
    const box = b.box(rectOf(c), floor.floorIndex > 0 ? y0 : 0, full, TONE.PLASTER, { start: start + lead + 0.5 + i * 0.1, dur: 1.6 });
    if (box) b.boxEdges(box);
  });
}

function buildStairTier(b, stair, tier, storey, start, len) {
  const first = tier === 0;
  const flights = first ? stair.flights : stair.upperFlights;
  const landings = first ? stair.landings : stair.upperLandings;
  const y0 = stair.baseElevM + tier * storey;
  const half = storey / 2;
  const slab = (bounds, top, at) => {
    const box = b.box(rectOf(bounds), top - 0.18, top, TONE.CONCRETE, { start: at, dur: 0.8, motion: MOTION.SETTLE });
    if (box) b.boxEdges(box);
  };
  const span = (len - 1.4) / 2;
  flights.forEach((f, fi) => {
    const r = rectOf(f.bounds);
    const steps = Math.max(5, Number(f.treads) || 8);
    const alongZ = f.direction === 'north' || f.direction === 'south';
    const forward = f.direction === 'south' || f.direction === 'east';
    const [u0, u1] = alongZ ? [r.z0, r.z1] : [r.x0, r.x1];
    const run = (u1 - u0) / steps;
    for (let s = 0; s < steps; s++) {
      const a = forward ? u0 + s * run : u1 - (s + 1) * run;
      const top = y0 + (fi ? half : 0) + ((s + 1) * half) / steps;
      const box = b.box(alongZ ? { ...r, z0: a, z1: a + run } : { ...r, x0: a, x1: a + run }, Math.max(0, top - 0.3), top, TONE.CONCRETE, {
        start: start + fi * (span + 0.5) + (s / steps) * span, dur: 0.5,
      });
      if (box) b.boxEdges(box);
    }
  });
  for (const l of landings) slab(l, y0 + half, start + span);
  if (stair.upperLandingBounds) slab(stair.upperLandingBounds, y0 + storey, start + len - 0.9);
}

/** The closed sides of the stair tower with their glass, and columns in the corners without a wall. */
function buildStairTower(b, stair, floors, storey, w) {
  const o = stair.outerBounds;
  const t = Math.max(0.18, stair.wallThicknessM || 0.18);
  const corners = [[o.minXM, o.minZM], [o.maxXM - t, o.minZM], [o.minXM, o.maxZM - t], [o.maxXM - t, o.maxZM - t]];
  floors.forEach((floor, k) => {
    const start = w.walls.start + k * w.wallsPerFloor + 0.6;
    const walls = (stair.towerWalls || []).filter((q) => q.floorIndex === k);
    const owners = [];
    walls.forEach((q, i) => {
      const r = rectOf(q.bounds);
      const alongX = q.orientation === 'h';
      const from = alongX ? r.x0 : r.z0;
      const time = { start: start + i * 0.5, dur: 1.8, base: q.y0M, height: q.y1M - q.y0M };
      const piece = (a, c, ya, yb, tone = TONE.PLASTER, more = time) => b.box(alongX ? { ...r, x0: from + a, x1: from + c } : { ...r, z0: from + a, z1: from + c }, ya, yb, tone, more);
      const holes = [q.door, q.glass].filter(Boolean).sort((p, n) => p.localStartM - n.localStartM);
      let at = 0;
      for (const h of holes) {
        piece(at, h.localStartM, q.y0M, q.y1M);
        piece(h.localStartM, h.localEndM, q.y0M, h.y0M);
        piece(h.localStartM, h.localEndM, h.y1M, q.y1M);
        at = h.localEndM;
      }
      piece(at, alongX ? r.x1 - r.x0 : r.z1 - r.z0, q.y0M, q.y1M);
      owners.push({ ...r, ...time, motion: MOTION.RISE });
      const g = q.glass;
      if (!g) return;
      const late = { start: w.openings.start + 0.6 + k * 0.5 + i * 0.3, dur: 0.9 };
      const mid = alongX ? (r.z0 + r.z1) / 2 : (r.x0 + r.x1) / 2;
      const thin = (a, c, ya, yb, half, tone) => b.box(alongX ? { x0: from + a, x1: from + c, z0: mid - half, z1: mid + half } : { x0: mid - half, x1: mid + half, z0: from + a, z1: from + c }, ya, yb, tone, late);
      thin(g.localStartM, g.localStartM + 0.05, g.y0M, g.y1M, 0.08, TONE.FRAME);
      thin(g.localEndM - 0.05, g.localEndM, g.y0M, g.y1M, 0.08, TONE.FRAME);
      const rows = Math.max(2, Math.round((g.y1M - g.y0M) / 1.05));
      for (let n = 0; n <= rows; n++) {
        const y = Math.min(Math.max(g.y0M + ((g.y1M - g.y0M) * n) / rows, g.y0M + 0.025), g.y1M - 0.025);
        thin(g.localStartM + 0.05, g.localEndM - 0.05, y - 0.025, y + 0.025, 0.07, TONE.FRAME);
      }
      thin(g.localStartM + 0.05, g.localEndM - 0.05, g.y0M + 0.05, g.y1M - 0.05, 0.007, TONE.GLASS);
    });
    b.outline(owners, owners[0]?.base, owners[0] ? owners[0].base + owners[0].height : 0);
    const y0 = k ? stair.baseElevM + k * storey : 0;
    const y1 = stair.baseElevM + (k + 1) * storey - (k === floors.length - 1 ? 0.1524 : 0);
    corners.forEach(([x, z], i) => {
      const r = { x0: x, x1: x + t, z0: z, z1: z + t };
      const mx = x + t / 2;
      const mz = z + t / 2;
      if (walls.some(({ bounds: q }) => q.minXM - 0.03 < mx && mx < q.maxXM + 0.03 && q.minZM - 0.03 < mz && mz < q.maxZM + 0.03)) return;
      const box = b.box(r, y0, y1, TONE.PLASTER, { start: start + i * 0.2, dur: 1.7 });
      if (box) for (const [ex, ez] of [[r.x0, r.z0], [r.x1, r.z0], [r.x0, r.z1], [r.x1, r.z1]]) b.edge([ex, y0, ez], [ex, y1, ez], box);
    });
  });
}

/** Steel steps from the top floor up to the roof. */
function buildRoofSteps(b, s, w) {
  const r = rectOf(s.bounds);
  const alongZ = s.direction === 'north' || s.direction === 'south';
  const forward = s.direction === 'south' || s.direction === 'east';
  const [u0, u1] = alongZ ? [r.z0, r.z1] : [r.x0, r.x1];
  const run = (u1 - u0) / s.treads;
  const start = w.roof.end - 2.6;
  for (let i = 0; i < s.treads; i++) {
    const a = forward ? u0 + i * run : u1 - (i + 1) * run;
    const top = s.baseM + ((i + 1) * (s.topM - s.baseM)) / s.treads;
    const box = b.box(alongZ ? { ...r, z0: a, z1: a + run } : { ...r, x0: a, x1: a + run }, top - 0.03, top, TONE.FRAME, { start: start + (i / s.treads) * 1.2, dur: 0.5 });
    if (box) b.boxEdges(box);
  }
  if (!s.platform) return;
  const deck = b.box(rectOf(s.platform), s.topM - 0.045, s.topM - 0.002, TONE.FRAME, { start: start + 1.3, dur: 0.8, motion: MOTION.SETTLE });
  if (deck) b.boxEdges(deck);
}

function buildOpenings(b, floor, start, end, angleOf) {
  const y0 = floor.baseElevM;
  const list = floor.walls.flatMap((w) => w.openings.filter((o) => o.kind !== 'open_arch').map((o) => ({ o, w })));
  const times = schedule(list, ({ o }) => angleOf(o.cxM, o.czM), start, end, 1.4);
  for (const item of list) {
    const { o, w } = item;
    const { start: t0 } = times.get(item);
    const alongX = w.orientation === 'h';
    const thick = alongX ? w.bounds.dM : w.bounds.wM;
    const centre = alongX ? o.cxM : o.czM;
    const across = alongX ? w.bounds.czM : w.bounds.cxM;
    const lo = y0 + o.sillM;
    const hi = lo + o.heightM;
    const half = o.widthM / 2;
    const isWindow = o.kind === 'window' || o.kind === 'ventilator';
    const grow = alongX ? MOTION.GROW_X : MOTION.GROW_Z;
    // u runs along the wall, n across it.
    const part = (u0, u1, n0, n1, ya, yb, tone, delay, dur, motion = MOTION.RISE) => b.box(
      alongX ? { x0: centre + u0, x1: centre + u1, z0: across + n0, z1: across + n1 } : { x0: across + n0, x1: across + n1, z0: centre + u0, z1: centre + u1 },
      ya, yb, tone, { start: t0 + delay, dur, motion }
    );
    if (isWindow) {
      const f = o.kind === 'ventilator' ? 0.042 : 0.056;
      const d = Math.min(thick - 0.01, 0.15) / 2;
      part(-half, half, -d, d, lo, lo + f, TONE.FRAME, 0, 0.45, grow);
      part(-half, -half + f, -d, d, lo + f, hi - f, TONE.FRAME, 0.2, 0.55);
      part(half - f, half, -d, d, lo + f, hi - f, TONE.FRAME, 0.2, 0.55);
      part(-half, half, -d, d, hi - f, hi, TONE.FRAME, 0.6, 0.4, grow);
      if (o.kind === 'window') part(-0.02, 0.02, -0.02, 0.02, lo + f, hi - f, TONE.FRAME, 0.55, 0.45);
      part(-half + f, half - f, -0.007, 0.007, lo + f, hi - f, TONE.GLASS, 0.75, 0.6);
      if (o.kind === 'window' && w.kind !== 'internal' && w.side) {
        // Sunshade over the window, on the outside face.
        const out = w.side === 'north' || w.side === 'west' ? -1 : 1;
        const n = [out * (thick / 2), out * (thick / 2 + 0.36)].sort((p, q) => p - q);
        const shade = part(-half - 0.15, half + 0.15, n[0], n[1], hi + 0.034, hi + 0.096, TONE.PLASTER, 0.7, 0.7, grow);
        if (shade) b.boxEdges(shade);
      }
      continue;
    }
    if (o.isStairAccess && w.isParapet) continue; // an open gap in the terrace wall, not a door
    const main = o.kind === 'main_door' || o.isMainEntrance || o.isMainUpperEntry;
    const f = main ? 0.075 : 0.055;
    const d = thick / 2 + (main ? 0.037 : 0.018);
    part(-half, -half + f, -d, d, lo, hi - f, TONE.TIMBER, 0, 0.7);
    part(half - f, half, -d, d, lo, hi - f, TONE.TIMBER, 0, 0.7);
    part(-half, half, -d, d, hi - f, hi, TONE.TIMBER, 0.55, 0.4, grow);
    part(-half + f, half - f, -0.022, 0.022, lo + 0.01, hi - f, TONE.TIMBER, 0.7, 0.7);
    if (main) {
      const side = o.side || (o.swingDir ? { south: 'north', north: 'south', east: 'west', west: 'east' }[o.swingDir] : null);
      const out = side === 'north' || side === 'west' ? -1 : 1;
      const depth = o.isMainUpperEntry ? 0.6 : 0.72;
      const n = [out * (thick / 2), out * (thick / 2 + depth)].sort((p, q) => p - q);
      const canopy = part(-half - 0.36, half + 0.36, n[0], n[1], hi + 0.1, hi + 0.183, TONE.PLASTER, 0.8, 0.7, grow);
      if (canopy) b.boxEdges(canopy);
      if (o.kind === 'main_door' || o.isMainEntrance) {
        const count = Math.max(2, Math.min(4, Math.round(y0 / 0.155)));
        for (let s = 1; s < count; s++) {
          const near = thick / 2 + (s - 1) * 0.34;
          const sn = [out * near, out * (near + 0.34)].sort((p, q) => p - q);
          const sw = half + 0.19 + s * 0.07;
          const step = part(-sw, sw, sn[0], sn[1], 0, y0 * (1 - s / count), TONE.CONCRETE, 0.15 * s, 0.7);
          if (step) b.boxEdges(step);
        }
      }
    }
  }
}

function buildRoof(b, sd, w, angleOf) {
  const top = sd.floors[sd.floors.length - 1];
  const house = (top.roofPlates || []).map((r) => rectOf(r));
  const y0 = top.baseElevM + top.clearWallHeightM + 0.002;
  const y1 = y0 + top.slabThicknessM - 0.002;
  if (!house.length) return;
  const plates = disjointRects(house).sort((p, q) => angleOf((p.x0 + p.x1) / 2, (p.z0 + p.z1) / 2) - angleOf((q.x0 + q.x1) / 2, (q.z0 + q.z1) / 2));
  const spread = Math.min(1, plates.length * 0.2);
  const pieces = plates.map((r, i) => b.box(r, y0, y1, TONE.CONCRETE, {
    start: w.roof.start + 0.1 + (i / plates.length) * spread, dur: 1.5, motion: MOTION.SETTLE,
  })).filter(Boolean);
  b.outline(pieces, y0, y1, true);

  // Guard wall round the roof edge, open only where the steps arrive.
  const rim = house;
  const gate = top.roofGate;
  const t = 0.15;
  const owners = [];
  const bands = [];
  const time = (x, z) => ({ start: w.roof.start + 1.7 + angleOf(x, z) * 1.0, dur: 1.2 });
  for (const e of unionEdges(rim).sort((p, q) => (p.side < q.side ? -1 : 1))) {
    const alongX = e.side === 'north' || e.side === 'south';
    const [lo, hi] = e.side === 'north' || e.side === 'west' ? [e.at, e.at + t] : [e.at - t, e.at];
    const cuts = [];
    if (gate) {
      const [g0, g1, gu0, gu1] = alongX ? [gate.minZM, gate.maxZM, gate.minXM, gate.maxXM] : [gate.minXM, gate.maxXM, gate.minZM, gate.maxZM];
      const near = Math.abs((e.side === 'north' || e.side === 'west' ? g1 : g0) - e.at) <= 0.08;
      if (near || (g0 <= e.at + 0.06 && g1 >= e.at - 0.06)) cuts.push([gu0 - 0.04, gu1 + 0.04]);
    }
    if (!alongX) for (const h of bands) if (hi > h.x0 && lo < h.x1) cuts.push([h.z0, h.z1]);
    for (const [a, c] of subtractSpans(e.from, e.to, cuts)) {
      const r = alongX ? { x0: a, x1: c, z0: lo, z1: hi } : { x0: lo, x1: hi, z0: a, z1: c };
      if (alongX) bands.push(r);
      const box = b.box(r, y1 + 0.002, y1 + 0.918, TONE.PLASTER, time((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2));
      if (box) owners.push(box);
    }
  }
  b.outline(owners, y1 + 0.002, y1 + 0.918);
}

function buildSite(b, sd, w, angleOf) {
  const plot = sd.plot;
  const p = rectOf(plot.bounds);
  const t = plot.compoundWallThicknessM || 0.1524;
  const h = plot.compoundWallHeightM || 1.524;
  const gates = [sd.parking?.gateBounds, sd.parking?.pedGateBounds].filter(Boolean);
  const time = (x, z) => ({ start: w.roof.start + 2.0 + angleOf(x, z) * 1.2, dur: 1.2 });
  const owners = [];
  for (const [alongX, at, u0, u1] of [
    [true, p.z0, p.x0, p.x1], [true, p.z1 - t, p.x0, p.x1],
    [false, p.x0, p.z0 + t, p.z1 - t], [false, p.x1 - t, p.z0 + t, p.z1 - t],
  ]) {
    const mid = at + t / 2;
    const cuts = gates.filter((g) => Math.abs((alongX ? g.czM : g.cxM) - mid) <= 0.65)
      .map((g) => (alongX ? [g.minXM, g.maxXM] : [g.minZM, g.maxZM]));
    const rect = (a, c, pad = 0) => (alongX ? { x0: a, x1: c, z0: at - pad, z1: at + t + pad } : { x0: at - pad, x1: at + t + pad, z0: a, z1: c });
    for (const [a, c] of subtractSpans(u0, u1, cuts.map(([a0, c0]) => [a0 - 0.082, c0 + 0.082]))) {
      const r = rect(a, c);
      const box = b.box(r, 0, h + 0.07, TONE.PLASTER, time((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2));
      if (box) owners.push(box);
    }
    for (const [a, c] of cuts) {
      if (c - a < 0.5) continue;
      for (const u of [a, c]) {
        const r = rect(u - 0.08, u + 0.08, 0.045);
        const pier = b.box(r, 0, h + 0.216, TONE.PLASTER, time((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2));
        if (pier) b.boxEdges(pier);
      }
    }
  }
  b.outline(owners, 0, h + 0.07);

  const bath = sd.rearCornerBath?.bounds;
  if (bath) {
    const r = rectOf(bath);
    const base = b.box(r, 0, 0.14, TONE.CONCRETE, { start: w.foundation.start + 1.2, dur: 1.2 });
    if (base) b.boxEdges(base);
    const s = 0.15;
    const at = w.walls.start + 3;
    const sides = [
      { ...r, z1: r.z0 + s }, { ...r, z0: r.z1 - s },
      { ...r, x1: r.x0 + s, z0: r.z0 + s, z1: r.z1 - s }, { ...r, x0: r.x1 - s, z0: r.z0 + s, z1: r.z1 - s },
    ].map((q, i) => b.box(q, 0.14, 2.59, TONE.PLASTER, { start: at + i * 0.3, dur: 1.4 })).filter(Boolean);
    b.outline(sides, 0.14, 2.59);
    const lid = b.box({ x0: r.x0 - 0.08, x1: r.x1 + 0.08, z0: r.z0 - 0.08, z1: r.z1 + 0.08 }, 2.592, 2.78, TONE.CONCRETE, {
      start: w.roof.start + 0.9, dur: 1.3, motion: MOTION.SETTLE,
    });
    if (lid) b.boxEdges(lid);
  }
}

/** Closed outline of every ground-floor room, for the light that traces the plan. */
function roomLoops(floor) {
  return floor.parts.map((p) => rectOf(p.bounds, -0.03)).filter((r) => r.x1 - r.x0 > 0.3 && r.z1 - r.z0 > 0.3);
}

/**
 * @param {object} sceneData from adaptFloorPlanTo3D
 * @param {object} windows from createWindows
 * @returns {{ boxes: object[], edges: object[], rooms: object[] }}
 */
export function buildConstructionModel(sceneData, windows) {
  const b = new Builder();
  const env = sceneData.envelope;
  const c = env.outerBounds;
  const door = sceneData.mainEntrance || { cxM: c.cxM, czM: c.maxZM };
  const from = Math.atan2(door.czM - c.czM, door.cxM - c.cxM);
  // 0..1 going once round the house, starting at the main door.
  const angleOf = (x, z) => {
    const a = (Math.atan2(z - c.czM, x - c.cxM) - from) / (Math.PI * 2);
    return a - Math.floor(a + 1e-6);
  };
  const storey = sceneData.floors[0].floorToFloorM;
  const per = windows.wallsPerFloor;

  buildFoundation(b, sceneData, windows);
  sceneData.floors.forEach((floor, i) => {
    const start = windows.walls.start + i * per;
    if (i > 0) buildFloorSlab(b, sceneData, floor, start);
    buildWalls(b, sceneData, floor, start, per, angleOf);
  });

  const stair = sceneData.externalStair;
  if (stair) {
    buildStairTower(b, stair, sceneData.floors, storey, windows);
    for (let t = 0; t < stair.flightTiers; t++) buildStairTier(b, stair, t, storey, windows.walls.start + t * per + 1.2, per - 1.3);
  }

  const oLen = windows.openings.end - windows.openings.start;
  sceneData.floors.forEach((floor, i, all) => {
    const start = windows.openings.start + (i / all.length) * oLen * 0.62;
    buildOpenings(b, floor, start, start + oLen * (all.length > 1 ? 0.55 : 1), angleOf);
  });
  buildRoof(b, sceneData, windows, angleOf);
  if (sceneData.roofSteps) buildRoofSteps(b, sceneData.roofSteps, windows);
  buildSite(b, sceneData, windows, angleOf);
  return { boxes: b.boxes, edges: b.edges, rooms: roomLoops(sceneData.floors[0]) };
}
