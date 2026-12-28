/**
 * Joins the parts of a finished scene into a few hundred drawable meshes, the same way
 * blender/scene_optimizer.py does: one mesh per material inside every part of the house the
 * viewer shows, hides or moves (floors, roofs, ceilings, furniture, doors, sashes, fans).
 * Large faces are cut on a shared grid so soft light has enough points to land on.
 *
 * Output uses the viewer's axes (Y up). Names and patterns must match scene_optimizer.py.
 */

const ANCHOR_RE = /^(floor_\d+|(slab|surfaces|walls|furniture|ceiling|roof)_f\d+|ext_stair_tier_\d+|site_and_plot|compound_walls|building_plinth|fan_rotor_.*|door_pivot_.*|win_sash_.*|rm_wall_.*|room_(floor|walls|furniture|ceiling)|isolated_room_.*)$/;
export const MOVING_RE = /^(fan_rotor_|door_pivot_|win_sash_|rm_door_pivot_|rm_win_sash_)/;
const NO_CAST_RE = /^(ground_outside|plot_lawn|road_asphalt|road_dash_\d+|parking_paving|pedestrian_path|.*apron.*|tile_f\d+_.*|rm_tile_.*|slab_f0_.*|rm_sub_.*|ceil_f\d+_.*|rm_ceil_.*|.*_cur-?\d+)$/i;
const SITE_FLAT_RE = /^(ground_outside|road_asphalt|road_dash)/i;
const DENSIFY_MATS = /^Mat_(Wall_|Parapet|Compound_Wall|Concrete_Slab|Ceiling_White|Roof_Tile|Floor_|Lawn_Grass|Paving|Pedestrian|Accent_|Tile_Wall|Stone_Clad|Facade_Wood|Skirting_Lacquer|Ceiling_Trim|Kitchen_|Table_Marble|Slab_White|Cove_Panel|Plinth|Skirting_Granite|Stair_|Compound_Cap|Balcony_Kerb)/;
const OUTDOOR_MATS = /^Mat_(Wall_Exterior|Wall_Trim|Parapet|Compound_Wall|Roof_Tile|Lawn_Grass|Paving|Pedestrian|Concrete_Slab|Stair_|Compound_Cap)/;

// ---- Placement ---------------------------------------------------------------------------
const toMatrix = (o) => {
  let m;
  if (o.quat) {
    const [w, x, y, z] = o.quat;
    m = [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y), 2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x), 2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)];
  } else {
    const [a, b, c] = o.rotation_euler || [0, 0, 0];
    const [sa, ca, sb, cb, sc, cc] = [Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b), Math.sin(c), Math.cos(c)];
    m = [cc * cb, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa, sc * cb, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa, -sb, cb * sa, cb * ca];
  }
  return { r: m.map((v) => v * o.scale), t: o.location };
};
const mul = (a, b) => {
  const r = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = a.r[i * 3] * b.r[j] + a.r[i * 3 + 1] * b.r[3 + j] + a.r[i * 3 + 2] * b.r[6 + j];
  return { r, t: [0, 1, 2].map((i) => a.r[i * 3] * b.t[0] + a.r[i * 3 + 1] * b.t[1] + a.r[i * 3 + 2] * b.t[2] + a.t[i]) };
};
/** Inverse of a turn and a move (groups are never scaled). */
const inverse = (a) => {
  const r = [a.r[0], a.r[3], a.r[6], a.r[1], a.r[4], a.r[7], a.r[2], a.r[5], a.r[8]];
  return { r, t: [0, 1, 2].map((i) => -(r[i * 3] * a.t[0] + r[i * 3 + 1] * a.t[1] + r[i * 3 + 2] * a.t[2])) };
};
const STILL = { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
/** Turn as x, y, z, w in the viewer's axes. */
function quaternion(r) {
  const tr = r[0] + r[4] + r[8];
  let w, x, y, z;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    [w, x, y, z] = [s / 4, (r[7] - r[5]) / s, (r[2] - r[6]) / s, (r[3] - r[1]) / s];
  } else if (r[0] > r[4] && r[0] > r[8]) {
    const s = Math.sqrt(1 + r[0] - r[4] - r[8]) * 2;
    [w, x, y, z] = [(r[7] - r[5]) / s, s / 4, (r[1] + r[3]) / s, (r[2] + r[6]) / s];
  } else if (r[4] > r[8]) {
    const s = Math.sqrt(1 + r[4] - r[0] - r[8]) * 2;
    [w, x, y, z] = [(r[2] - r[6]) / s, (r[1] + r[3]) / s, s / 4, (r[5] + r[7]) / s];
  } else {
    const s = Math.sqrt(1 + r[8] - r[0] - r[4]) * 2;
    [w, x, y, z] = [(r[3] - r[1]) / s, (r[2] + r[6]) / s, (r[5] + r[7]) / s, s / 4];
  }
  return [x, z, -y, w];
}

// ---- Faces to triangles ------------------------------------------------------------------
/** Triangles of a face given as [u, v] corners, also when it is not convex. */
function ears(pts) {
  const n = pts.length;
  const area = (a, b, c) => (pts[b][0] - pts[a][0]) * (pts[c][1] - pts[a][1]) - (pts[b][1] - pts[a][1]) * (pts[c][0] - pts[a][0]);
  let bent = false;
  for (let i = 0; i < n && !bent; i++) bent = area(i, (i + 1) % n, (i + 2) % n) < -1e-10;
  const out = [];
  if (!bent) {
    for (let i = 1; i < n - 1; i++) out.push(0, i, i + 1);
    return out;
  }
  const left = pts.map((_, i) => i);
  while (left.length > 3) {
    let cut = -1;
    for (let i = 0; i < left.length && cut < 0; i++) {
      const [a, b, c] = [left[(i + left.length - 1) % left.length], left[i], left[(i + 1) % left.length]];
      if (area(a, b, c) <= 1e-12) continue;
      if (!left.some((p) => p !== a && p !== b && p !== c && area(a, b, p) >= 0 && area(b, c, p) >= 0 && area(c, a, p) >= 0)) cut = i;
    }
    if (cut < 0) cut = 0; // only slivers are left
    out.push(left[(cut + left.length - 1) % left.length], left[cut], left[(cut + 1) % left.length]);
    left.splice(cut, 1);
  }
  out.push(...left);
  return out;
}

/** Growing number list that ends as an exact typed array. */
class Pile {
  constructor(Type, size) {
    this.a = new Type(size);
    this.n = 0;
  }

  room(more) {
    if (this.n + more <= this.a.length) return;
    const bigger = new this.a.constructor(Math.max(this.a.length * 2, this.n + more));
    bigger.set(this.a);
    this.a = bigger;
  }

  done() {
    return this.a.slice(0, this.n);
  }
}

/** Cut a flat face (corners as [x,y,z, nx,ny,nz, u,v]) along the grid lines of one axis. */
function slice(poly, ax, grid, origin) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of poly) {
    lo = Math.min(lo, p[ax]);
    hi = Math.max(hi, p[ax]);
  }
  const out = [];
  let rest = poly;
  for (let k = Math.ceil((lo + origin + 0.02) / grid); k * grid - origin < hi - 0.02; k++) {
    const at = k * grid - origin;
    const low = [];
    const high = [];
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      const b = rest[(i + 1) % rest.length];
      const da = a[ax] - at;
      const db = b[ax] - at;
      if (da <= 0) low.push(a);
      if (da >= 0) high.push(a);
      if (da * db < 0) {
        const t = da / (da - db);
        const m = a.map((v, j) => v + (b[j] - v) * t);
        m[ax] = at;
        low.push(m);
        high.push(m);
      }
    }
    if (low.length > 2) out.push(low);
    rest = high;
    if (rest.length < 3) return out;
  }
  out.push(rest);
  return out;
}

function write(target, ob, m, inv, grid, origin) {
  const { p, n, uv, idx, cnt } = ob.geo;
  const { P, N, U, I } = target;
  const place = mul(inv, m);
  const [r, t] = [place.r, place.t];
  const s = 1 / Math.hypot(r[0], r[3], r[6]);
  const [ku, kv] = ob.mat.uvScale;
  const count = p.length / 3;
  const put = (x, y, z, nx, ny, nz, u, v) => {
    const at = P.n / 3;
    const l = 32767 / (Math.hypot(nx, ny, nz) || 1);
    P.a[P.n++] = x;
    P.a[P.n++] = z;
    P.a[P.n++] = -y;
    N.a[N.n++] = Math.round(nx * l);
    N.a[N.n++] = Math.round(nz * l);
    N.a[N.n++] = Math.round(-ny * l);
    U.a[U.n++] = u * ku;
    U.a[U.n++] = 1 - v * kv;
    return at;
  };
  const corner = (i) => {
    const [x, y, z] = [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
    const [a, b, c] = [n[i * 3] * s, n[i * 3 + 1] * s, n[i * 3 + 2] * s];
    return [
      r[0] * x + r[1] * y + r[2] * z + t[0], r[3] * x + r[4] * y + r[5] * z + t[1], r[6] * x + r[7] * y + r[8] * z + t[2],
      r[0] * a + r[1] * b + r[2] * c, r[3] * a + r[4] * b + r[5] * c, r[6] * a + r[7] * b + r[8] * c, uv[i * 2], uv[i * 2 + 1],
    ];
  };
  const triangles = (corners, ids) => {
    I.room((ids.length - 2) * 3);
    if (ids.length === 3) {
      for (const q of ids) I.a[I.n++] = q;
      return;
    }
    // Look along the face's own direction to split it.
    let [nx, ny, nz] = [0, 0, 0];
    corners.forEach((a, i) => {
      const b = corners[(i + 1) % corners.length];
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
    });
    const [ax, ay, az] = [Math.abs(nx), Math.abs(ny), Math.abs(nz)];
    const flat = az >= ax && az >= ay ? (c) => [nz < 0 ? -c[0] : c[0], c[1]] : ax >= ay ? (c) => [nx < 0 ? -c[1] : c[1], c[2]] : (c) => [ny < 0 ? -c[2] : c[2], c[0]];
    for (const q of ears(corners.map(flat))) I.a[I.n++] = ids[q];
  };

  if (!grid) {
    const base = P.n / 3;
    P.room(count * 3);
    N.room(count * 3);
    U.room(count * 2);
    const all = [];
    for (let i = 0; i < count; i++) {
      const c = corner(i);
      all.push(c);
      put(...c);
    }
    if (!cnt) {
      I.room(idx.length);
      for (let i = 0; i < idx.length; i++) I.a[I.n++] = base + idx[i];
      return;
    }
    let k = 0;
    for (const c of cnt) {
      const ids = Array.from(idx.subarray(k, k + c));
      triangles(ids.map((i) => all[i]), ids.map((i) => base + i));
      k += c;
    }
    return;
  }
  let k = 0;
  for (const c of cnt) {
    let cells = [Array.from(idx.subarray(k, k + c), corner)];
    k += c;
    // Grid lines are the house's own, so neighbouring parts are cut at the same places.
    for (let ax = 0; ax < 3; ax++) cells = cells.flatMap((q) => slice(q, ax, grid, origin[ax]));
    const seen = new Map();
    for (const cell of cells) {
      P.room(cell.length * 3);
      N.room(cell.length * 3);
      U.room(cell.length * 2);
      const ids = cell.map((q) => {
        const key = `${Math.round(q[0] * 2000)},${Math.round(q[1] * 2000)},${Math.round(q[2] * 2000)}`;
        let id = seen.get(key);
        if (id === undefined) seen.set(key, (id = put(...q)));
        return id;
      });
      triangles(cell, ids);
    }
  }
}

/**
 * parts: sceneObjects(). moving: names of doors and sashes. origin: where the scene's zero lies
 * in the house. detail: 0 = never cut faces, 1 = the full grid, more = coarser.
 */
export function assemble(parts, { moving = [], origin = [0, 0, 0], detail = 1 } = {}) {
  const live = new Set(moving);
  const world = new Map();
  const worldOf = (o) => {
    let m = world.get(o);
    if (!m) {
      m = o.parent ? mul(worldOf(o.parent), toMatrix(o)) : toMatrix(o);
      world.set(o, m);
    }
    return m;
  };
  const isAnchor = (o) => live.has(o.name) || ANCHOR_RE.test(o.name);
  const anchorOf = (o) => {
    let p = o.parent;
    while (p && !isAnchor(p) && p.parent) p = p.parent;
    return p;
  };
  const hasChild = new Set(parts.map((o) => o.parent).filter(Boolean));
  const groups = new Map();
  for (const o of parts) {
    if (!o.geo) continue;
    const anchor = anchorOf(o);
    const still = SITE_FLAT_RE.test(o.name) ? 'flat' : '';
    const quiet = NO_CAST_RE.test(o.name);
    const alone = hasChild.has(o) ? o.name : '';
    const name = alone || `${quiet ? 'nc_' : 'm_'}${still}${anchor ? anchor.name : ''}__${o.mat.name}`;
    if (!groups.has(name)) groups.set(name, { name, anchor, still, mat: o.mat, list: [] });
    groups.get(name).list.push(o);
  }

  const nodes = [];
  const index = new Map();
  const node = (o) => {
    if (!o) return -1;
    if (index.has(o)) return index.get(o);
    const parent = node(o.parent);
    const at = nodes.length;
    index.set(o, at);
    const [x, y, z] = o.location;
    nodes.push({ name: o.name, parent, position: [x, z, -y], quaternion: quaternion(toMatrix({ ...o, scale: 1 }).r), extras: o.extras });
    return at;
  };
  for (const o of parts) if (!o.geo && isAnchor(o)) node(o);

  const materials = {};
  const meshes = [];
  for (const g of groups.values()) {
    const inv = g.anchor ? inverse(worldOf(g.anchor)) : STILL;
    const still = !(g.anchor && (live.has(g.anchor.name) || MOVING_RE.test(g.anchor.name)));
    const cut = detail && still && !g.still && DENSIFY_MATS.test(g.mat.name);
    const grid = cut ? detail * (OUTDOOR_MATS.test(g.mat.name) ? 0.5 : g.mat.name.startsWith('Mat_Floor_') ? 0.16 : 0.25) : 0;
    const from = g.anchor ? worldOf(g.anchor).t : [0, 0, 0];
    const size = g.list.reduce((s, o) => s + o.geo.p.length, 0);
    const target = { P: new Pile(Float32Array, size), N: new Pile(Int16Array, size), U: new Pile(Float32Array, size), I: new Pile(Uint32Array, size) };
    for (const o of g.list) write(target, o, worldOf(o), inv, grid, from.map((v, i) => v + origin[i]));
    materials[g.mat.name] = g.mat;
    const index32 = target.I.done();
    const many = target.P.n / 3;
    const w = g.anchor ? worldOf(g.anchor) : STILL;
    meshes.push({
      name: g.name.slice(0, 60), node: node(g.anchor), mat: g.mat.name, still,
      p: target.P.done(), n: target.N.done(), uv: target.U.done(), idx: many < 65536 ? Uint16Array.from(index32) : index32,
      world: { r: w.r, t: w.t },
    });
  }
  return { nodes, meshes, materials };
}
