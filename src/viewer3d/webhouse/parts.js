/**
 * The building blocks behind houseRules.js: boxes, turned and lofted shapes, tubes, cloth and
 * leaves, as plain number arrays. Each function takes the same arguments as its namesake in
 * blender/ (shapes.py, furniture_assets.py, foliage.py, architectural_builder.py).
 *
 * Everything here is in the scripts' own axes (Z up); assemble.js turns it into the viewer's.
 * No Three.js and no page access, so it also runs in a background worker.
 */

const TAU = Math.PI * 2;
const WOOD_MATS = new Set(['Mat_Door_Frame', 'Mat_Door_Panel', 'Mat_Main_Door_Panel', 'Mat_Wood_Walnut', 'Mat_Wood_Oak']);

let objects = [];
let models = null;

/** Start an empty scene. */
export function clearScene() {
  objects = [];
}
export const sceneObjects = () => objects;
export function useModels(m) {
  models = m;
}

/** Reads assets/models/web/models.bin (see blender/tools/pack_web_models.py). */
export function readModels(buffer) {
  const len = new DataView(buffer).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, len)));
  const base = 4 + len;
  const raw = (e) => (e.t === 'u16' ? new Uint16Array(buffer, base + e.at, e.n) : new Int8Array(buffer, base + e.at, e.n));
  const real = (e) => {
    const q = raw(e);
    const k = e.lo.length;
    const out = new Float32Array(e.n);
    for (let i = 0; i < out.length; i++) out[i] = e.lo[i % k] + (q[i] / 65535) * e.span[i % k];
    return out;
  };
  const soft = {};
  for (const [kind, e] of Object.entries(head.soft)) soft[kind] = { v: real(e.v), uv: real(e.uv), l: raw(e.l), rings: e.rings || null };
  const decorSet = {};
  for (const [kind, e] of Object.entries(head.decor)) {
    const nq = raw(e.n);
    const n = new Float32Array(nq.length);
    for (let i = 0; i < n.length; i++) n[i] = nq[i] / 127;
    const p = real(e.p);
    let top = -Infinity;
    for (let i = 2; i < p.length; i += 3) top = Math.max(top, p[i]);
    decorSet[kind] = { geo: { p, n, uv: real(e.uv), idx: raw(e.i), cnt: null }, top, mat: e.mat };
  }
  return { soft, decor: decorSet, materials: head.materials, tones: head.tones || {} };
}

// ---- Objects -----------------------------------------------------------------------------
function add(name, geo, loc, mat, parent, rot) {
  const ob = { name, geo, mat, parent: parent || null, location: loc || [0, 0, 0], rotation_euler: rot || null, quat: null, scale: 1, extras: null, children: 0 };
  objects.push(ob);
  return ob;
}

export function make_empty_group(name, loc_b, col, parent = null, extras = null) {
  const ob = add(name, null, loc_b, null, parent, null);
  ob.extras = extras;
  return ob;
}

export const get_or_make_collection = (name) => ({ name });

/** A material as plain settings; assemble.js / webHouse.js make the real one. */
export function _create_pbr_mat(name, tex_set = null, base_color = [0.8, 0.8, 0.8, 1], roughness = 0.65, metallic = 0, uv_scale = [1, 1],
  normal_strength = 0.55, alpha = 1, coat = 0, coat_roughness = 0.16, specular_ior = 0.5, tint = null, emission = null, emission_strength = 0) {
  return {
    name, maps: tex_set, color: base_color, roughness, metallic, uvScale: uv_scale, normalStrength: normal_strength, alpha,
    coat, coatRoughness: coat_roughness, specular: specular_ior, tint, emission: emission_strength > 0 ? emission : null, emissionStrength: emission_strength,
    doubleSided: ['Curtain', 'Shade', 'Foliage', 'Throw', 'Duvet', 'Pendant', 'Brass', 'Glass'].some((k) => name.includes(k)),
  };
}

// ---- From corner lists to drawable arrays ------------------------------------------------
/**
 * verts: flat xyz list. loops: corner -> vertex. cnt: corners per face. uv: flat, per corner.
 * smooth: per face. Flat faces keep their own normal; smooth ones share it with smooth neighbours.
 */
function build(verts, loops, cnt, uv, smooth) {
  const faces = cnt.length;
  const nv = verts.length / 3;
  const fn = new Float64Array(faces * 3);
  const vn = new Float64Array(nv * 3);
  let flatCorners = 0;
  let k = 0;
  for (let f = 0; f < faces; f++) {
    const c = cnt[f];
    let nx = 0;
    let ny = 0;
    let nz = 0;
    let a = loops[k + c - 1] * 3;
    for (let i = 0; i < c; i++) {
      const b = loops[k + i] * 3;
      nx += (verts[a + 1] - verts[b + 1]) * (verts[a + 2] + verts[b + 2]);
      ny += (verts[a + 2] - verts[b + 2]) * (verts[a] + verts[b]);
      nz += (verts[a] - verts[b]) * (verts[a + 1] + verts[b + 1]);
      a = b;
    }
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    fn[f * 3] = nx /= len;
    fn[f * 3 + 1] = ny /= len;
    fn[f * 3 + 2] = nz /= len;
    if (smooth[f]) {
      for (let i = 0; i < c; i++) {
        const o = loops[k + i] * 3;
        const q = loops[k + ((i + 1) % c)] * 3;
        const r = loops[k + ((i + c - 1) % c)] * 3;
        const ax = verts[q] - verts[o];
        const ay = verts[q + 1] - verts[o + 1];
        const az = verts[q + 2] - verts[o + 2];
        const bx = verts[r] - verts[o];
        const by = verts[r + 1] - verts[o + 1];
        const bz = verts[r + 2] - verts[o + 2];
        const d = Math.sqrt((ax * ax + ay * ay + az * az) * (bx * bx + by * by + bz * bz));
        const w = d > 1e-14 ? Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by + az * bz) / d))) : 0;
        vn[o] += nx * w;
        vn[o + 1] += ny * w;
        vn[o + 2] += nz * w;
      }
    } else flatCorners += c;
    k += c;
  }
  // Smooth corners of one vertex are shared when their map position is the same too.
  const total = loops.length;
  const idx = new Uint32Array(total);
  const src = new Uint32Array(total); // drawn vertex -> corner
  const own = new Int32Array(total).fill(-1); // drawn vertex -> flat face
  const head = new Int32Array(nv).fill(-1);
  const next = new Int32Array(flatCorners === total ? 0 : total);
  let n = 0;
  k = 0;
  for (let f = 0; f < faces; f++) {
    for (let i = 0; i < cnt[f]; i++, k++) {
      if (!smooth[f]) {
        src[n] = k;
        own[n] = f;
        idx[k] = n++;
        continue;
      }
      const v = loops[k];
      let e = head[v];
      while (e >= 0 && (Math.abs(uv[src[e] * 2] - uv[k * 2]) > 1e-6 || Math.abs(uv[src[e] * 2 + 1] - uv[k * 2 + 1]) > 1e-6)) e = next[e];
      if (e < 0) {
        src[n] = k;
        next[n] = head[v];
        head[v] = n;
        e = n++;
      }
      idx[k] = e;
    }
  }
  const p = new Float32Array(n * 3);
  const nor = new Float32Array(n * 3);
  const tex = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const c = src[i];
    const v = loops[c] * 3;
    p[i * 3] = verts[v];
    p[i * 3 + 1] = verts[v + 1];
    p[i * 3 + 2] = verts[v + 2];
    const [from, at] = own[i] >= 0 ? [fn, own[i] * 3] : [vn, v];
    const len = Math.sqrt(from[at] ** 2 + from[at + 1] ** 2 + from[at + 2] ** 2) || 1;
    nor[i * 3] = from[at] / len;
    nor[i * 3 + 1] = from[at + 1] / len;
    nor[i * 3 + 2] = from[at + 2] / len;
    tex[i * 2] = uv[c * 2];
    tex[i * 2 + 1] = uv[c * 2 + 1];
  }
  return { p, n: nor, uv: tex, idx, cnt };
}

/** Face normals of a corner list, for choosing which way a texture is laid on. */
function faceNormal(verts, loops, at, c) {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  let a = loops[at + c - 1] * 3;
  for (let i = 0; i < c; i++) {
    const b = loops[at + i] * 3;
    nx += (verts[a + 1] - verts[b + 1]) * (verts[a + 2] + verts[b + 2]);
    ny += (verts[a + 2] - verts[b + 2]) * (verts[a] + verts[b]);
    nz += (verts[a] - verts[b]) * (verts[a + 1] + verts[b + 1]);
    a = b;
  }
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  return [nx / len, ny / len, nz / len];
}

const blocks = new Map();
/** Corners and faces of a box with rounded edges of `seg` steps (0 = sharp); shared by all sizes. */
function block(seg) {
  if (blocks.has(seg)) return blocks.get(seg);
  const inner = []; // sign of the corner each vertex belongs to
  const dir = []; // unit push from the corner's rounding centre
  const loops = [];
  const cnt = [];
  const big = [];
  const face = (list, main) => {
    loops.push(...list);
    cnt.push(list.length);
    big.push(main);
  };
  const at = new Map();
  const vert = (s, i, j, k) => {
    const key = `${s}|${i},${j},${k}`;
    if (!at.has(key)) {
      at.set(key, inner.length);
      inner.push(s);
      if (!seg) dir.push([0, 0, 0]);
      else {
        const v = [i, j, k].map((q) => Math.sin((q / seg) * (Math.PI / 2)));
        const l = Math.hypot(...v);
        dir.push(v.map((q, ax) => (q / l) * s[ax]));
      }
    }
    return at.get(key);
  };
  const S = seg || 1;
  const pole = (s, ax) => (seg ? vert(s, ax === 0 ? S : 0, ax === 1 ? S : 0, ax === 2 ? S : 0) : vert(s, 0, 0, 0));
  const signs = [-1, 1];
  for (let ax = 0; ax < 3; ax++) {
    const u = (ax + 1) % 3;
    const v = (ax + 2) % 3;
    for (const s of signs) {
      const c = (a, b) => {
        const q = [0, 0, 0];
        q[ax] = s;
        q[u] = a;
        q[v] = b;
        return pole(q, ax);
      };
      const ring = [c(-1, -1), c(1, -1), c(1, 1), c(-1, 1)];
      face(s > 0 ? ring : ring.reverse(), true);
      if (!seg) continue;
    }
    if (!seg) continue;
    // The four edges that run along `ax`.
    for (const a of signs) {
      for (const b of signs) {
        for (let i = 0; i < S; i++) {
          const e = (end, step) => {
            const q = [0, 0, 0];
            q[ax] = end;
            q[u] = a;
            q[v] = b;
            const w = [0, 0, 0];
            w[u] = S - step;
            w[v] = step;
            return vert(q, ...w);
          };
          const ring = [e(-1, i), e(1, i), e(1, i + 1), e(-1, i + 1)];
          face(a * b > 0 ? ring.reverse() : ring, false);
        }
      }
    }
  }
  if (seg) {
    for (const a of signs) {
      for (const b of signs) {
        for (const c of signs) {
          const q = [a, b, c];
          for (let i = 0; i < S; i++) {
            for (let j = 0; i + j < S; j++) {
              const k = S - i - j;
              const up = [vert(q, i + 1, j, k - 1), vert(q, i, j + 1, k - 1), vert(q, i, j, k)];
              face(a * b * c > 0 ? up : up.reverse(), false);
              if (k > 1) {
                const down = [vert(q, i + 1, j, k - 1), vert(q, i + 1, j + 1, k - 2), vert(q, i, j + 1, k - 1)];
                face(a * b * c > 0 ? down : down.reverse(), false);
              }
            }
          }
        }
      }
    }
  }
  const out = { inner, dir, loops: Uint32Array.from(loops), cnt: Uint16Array.from(cnt), big, flat: new Uint8Array(cnt.length), all: new Uint8Array(cnt.length).fill(1), edges: Uint8Array.from(big, (m) => (m ? 0 : 1)) };
  blocks.set(seg, out);
  return out;
}

function boxVerts(shape, size, bw) {
  const v = new Float64Array(shape.inner.length * 3);
  for (let i = 0; i < shape.inner.length; i++) {
    for (let ax = 0; ax < 3; ax++) v[i * 3 + ax] = shape.inner[i][ax] * (size[ax] / 2 - bw) + shape.dir[i][ax] * bw;
  }
  return v;
}

/** Map positions per corner from `place(normal, x, y, z)`. */
function layUv(verts, loops, cnt, place) {
  const uv = new Float32Array(loops.length * 2);
  let k = 0;
  for (let f = 0; f < cnt.length; f++) {
    const nor = faceNormal(verts, loops, k, cnt[f]);
    const lay = place(nor);
    for (let i = 0; i < cnt[f]; i++, k++) {
      const v = loops[k] * 3;
      const [a, b] = lay(verts[v], verts[v + 1], verts[v + 2]);
      uv[k * 2] = a;
      uv[k * 2 + 1] = b;
    }
  }
  return uv;
}
const mostly = (n) => {
  const [ax, ay, az] = n.map(Math.abs);
  return az >= ax - 1e-6 && az >= ay - 1e-6 ? 2 : ax >= ay - 1e-6 ? 0 : 1;
};
const FLAT_ON = [(x, y, z) => [y, z], (x, y, z) => [x, z], (x, y) => [x, y]];

// ---- Boxes -------------------------------------------------------------------------------
export function make_uv_box(name, w_m, h_m, d_m, cx_m, cy_m, cz_m, mat, col, uv_scale_m = 1, parent = null, bevel = 0, extras = null) {
  if (w_m <= 0.003 || h_m <= 0.003 || d_m <= 0.003) return null;
  const bw = bevel > 0.002 ? Math.min(bevel, w_m * 0.2, d_m * 0.2, h_m * 0.2) : 0;
  const shape = block(bw > 0.002 ? 1 : 0);
  const verts = boxVerts(shape, [w_m, d_m, h_m], bw > 0.002 ? bw : 0);
  const loc = [cx_m, -cz_m, cy_m];
  const k = 1 / Math.max(0.05, uv_scale_m);
  const wood = WOOD_MATS.has(mat.name); // grain follows the length of the board
  const uv = layUv(verts, shape.loops, shape.cnt, (n) => {
    const on = mostly(n);
    const turn = wood && ((on !== 2 && h_m > (on === 0 ? d_m : w_m)) || (on === 2 && d_m > w_m));
    return (x, y, z) => {
      const q = FLAT_ON[on](x + loc[0], y + loc[1], z + loc[2]);
      return turn ? [q[1] * k, q[0] * k] : [q[0] * k, q[1] * k];
    };
  });
  const ob = add(name, build(verts, shape.loops, shape.cnt, uv, shape.flat), loc, mat, parent);
  ob.extras = extras;
  return ob;
}

export function make_beveled_box(name, size, loc_b, mat, col, bevel_width = 0.015, segments = 2, parent = null, smooth = null) {
  const [sx, sy, sz] = size;
  if (sx <= 0.004 || sy <= 0.004 || sz <= 0.004) return null;
  const bw = Math.min(bevel_width, sx * 0.24, sy * 0.24, sz * 0.24);
  const round = bw > 0.0018 && segments > 0;
  const shape = block(round ? segments : 0);
  const verts = boxVerts(shape, size, round ? bw : 0);
  const uv = layUv(verts, shape.loops, shape.cnt, (n) => FLAT_ON[mostly(n)]);
  const soften = smooth === null ? segments >= 2 && bw >= 0.016 : Boolean(smooth);
  return add(name, build(verts, shape.loops, shape.cnt, uv, soften ? shape.all : shape.flat), loc_b, mat, parent);
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(text) {
  let c = 0xffffffff;
  for (const b of new TextEncoder().encode(text)) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Bevelled box: broad faces stay flat, edges catch the light. Grain follows the longest side. */
export function box(name, size, loc, mat, col, parent, bevel = 0.004, seg = 1, rot = null, grain = null) {
  const least = Math.min(...size);
  if (least <= 0.0015) return null;
  const bw = Math.min(bevel, least * 0.46);
  const round = bw > 0.0008 && seg > 0;
  const shape = block(round ? seg : 0);
  const verts = boxVerts(shape, size, round ? bw : 0);
  const long = { x: 0, y: 1, z: 2 }[grain] ?? size.indexOf(Math.max(...size));
  const seed = crc32(name);
  const ou = ((seed % 977) / 977) * 1.7;
  const ov = ((Math.floor(seed / 977) % 991) / 991) * 1.7; // every board shows other grain
  const uv = layUv(verts, shape.loops, shape.cnt, (n) => {
    const a = n.map(Math.abs);
    const on = a.findIndex((q) => q > Math.max(...a) - 1e-6);
    const axes = [0, 1, 2].filter((i) => i !== on);
    if (axes[1] === long) axes.reverse();
    return (...c) => [c[axes[0]] + ou, c[axes[1]] + ov];
  });
  return add(name, build(verts, shape.loops, shape.cnt, uv, shape.edges), loc, mat, parent, rot);
}

/** Sloping slab between two top edges given in the plan's axes (y up). */
export function make_inclined_slab(name, p0_g, p1_g, width_m, thick_m, is_z, mat, col, uv_scale_m = 1.4, parent = null) {
  const h = width_m / 2;
  const g = [];
  for (const drop of [0, thick_m]) {
    for (const [[x, y, z], s] of [[p0_g, -h], [p0_g, h], [p1_g, h], [p1_g, -h]]) g.push(is_z ? [x + s, y - drop, z] : [x, y - drop, z + s]);
  }
  const verts = g.flatMap(([x, y, z]) => [x, -z, y]);
  const mid = [0, 1, 2].map((ax) => g.reduce((s, _, i) => s + verts[i * 3 + ax], 0) / 8);
  const loops = [];
  for (const f of [[0, 1, 2, 3], [7, 6, 5, 4], [0, 4, 5, 1], [3, 2, 6, 7], [0, 3, 7, 4], [1, 5, 6, 2]]) {
    const n = faceNormal(verts, f, 0, 4);
    const out = [0, 1, 2].reduce((s, ax) => s + n[ax] * (verts[f[0] * 3 + ax] - mid[ax]), 0);
    loops.push(...(out < 0 ? f.reverse() : f));
  }
  const cnt = new Uint16Array(6).fill(4);
  const k = 1 / Math.max(0.05, uv_scale_m);
  const uv = layUv(verts, loops, cnt, (n) => {
    const lay = FLAT_ON[mostly(n)];
    return (x, y, z) => lay(x, y, z).map((q) => q * k);
  });
  return add(name, build(verts, loops, cnt, uv, new Uint8Array(6)), [0, 0, 0], mat, parent);
}

// ---- Round things ------------------------------------------------------------------------
function cone(r0, r1, depth, segs) {
  const verts = [];
  for (const [r, z] of [[r0, -depth / 2], [r1, depth / 2]]) {
    for (let i = 0; i < segs; i++) verts.push(Math.sin((i / segs) * TAU) * r, Math.cos((i / segs) * TAU) * r, z);
  }
  const loops = [];
  const cnt = [];
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    loops.push(j, i, segs + i, segs + j);
    cnt.push(4);
  }
  for (let i = 0; i < segs; i++) loops.push(i);
  for (let i = segs - 1; i >= 0; i--) loops.push(segs + i);
  cnt.push(segs, segs);
  const radius = Math.max(r0, r1);
  const circ = Math.max(TAU * Math.max(radius, 0.01), 0.1);
  const uv = new Float32Array(loops.length * 2);
  let k = 0;
  for (const c of cnt) {
    let first = 0;
    for (let i = 0; i < c; i++, k++) {
      const v = loops[k] * 3;
      if (c === segs && k >= segs * 4) {
        uv.set([verts[v], verts[v + 1]], k * 2);
        continue;
      }
      let u = Math.atan2(verts[v + 1], verts[v]) / TAU + 0.5;
      if (i === 0) first = u;
      else if (u - first > 0.5) u -= 1; // the strip where the sheet's two ends meet
      else if (first - u > 0.5) u += 1;
      uv.set([u * circ, verts[v + 2] + depth / 2], k * 2);
    }
  }
  const smooth = Uint8Array.from(cnt, (_, i) => (i < segs ? 1 : 0));
  return build(verts, loops, Uint16Array.from(cnt), uv, smooth);
}

export function make_cylinder(name, radius, depth, loc_b, mat, col, verts = 16, rot_euler = [0, 0, 0], parent = null) {
  if (radius <= 0.002 || depth <= 0.002) return null;
  return add(name, cone(radius, radius, depth, verts), loc_b, mat, parent, rot_euler);
}
export function _make_tapered_cyl(name, r_bottom, r_top, depth, loc_b, mat, col, verts = 10, rot_euler = [0, 0, 0], parent = null) {
  if (Math.max(r_bottom, r_top) <= 0.002 || depth <= 0.002) return null;
  return add(name, cone(r_bottom, r_top, depth, verts), loc_b, mat, parent, rot_euler);
}

export function make_uv_sphere(name, radius, loc_b, mat, col, scale = [1, 1, 1], segs = 12, rings = 8, parent = null) {
  const verts = [];
  const uvAt = [];
  for (let j = 0; j <= rings; j++) {
    const t = (j / rings) * Math.PI; // 0 at the bottom
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * TAU;
      const r = Math.sin(t) * radius;
      verts.push(Math.cos(a) * r * scale[0], Math.sin(a) * r * scale[1], -Math.cos(t) * radius * scale[2]);
      uvAt.push([i / segs, 1 - j / rings]);
    }
  }
  const loops = [];
  const cnt = [];
  const uv = [];
  for (let j = 0; j < rings; j++) {
    for (let i = 0; i < segs; i++) {
      const k = (i + 1) % segs;
      const q = [[j, i], [j, k], [j + 1, k], [j + 1, i]];
      if (j === 0) q.splice(1, 1);
      if (j === rings - 1) q.splice(2, 1);
      for (const [r, c] of q) {
        const pole = r === 0 || r === rings;
        loops.push(r * segs + (pole ? 0 : c));
        const [u, v] = uvAt[r * segs + c];
        uv.push(c === 0 && i === segs - 1 ? u + 1 : u, v);
      }
      cnt.push(q.length);
    }
  }
  return add(name, build(verts, loops, Uint16Array.from(cnt), uv, new Uint8Array(cnt.length).fill(1)), loc_b, mat, parent);
}

/** Skin a stack of closed rings (each a list of [x, y, z], bottom to top, counter-clockwise). */
export function loft(name, rings, mat, col, parent, loc = [0, 0, 0], cap_bottom = true, cap_top = true, smooth = true, rot = null, solid = null) {
  const rows = rings.length;
  const n = rings[0].length;
  const verts = new Float64Array(rows * n * 3);
  for (let j = 0; j < rows; j++) for (let i = 0; i < n; i++) verts.set(rings[j][i], (j * n + i) * 3);
  const far = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const acc = [0];
  for (let j = 1; j < rows; j++) acc.push(acc[j - 1] + far(rings[j - 1][0], rings[j][0]));
  let big = rings[0];
  let widest = -Infinity;
  for (const r of rings) {
    const w = r.reduce((m, p) => Math.max(m, p[0]), -Infinity);
    if (w > widest) [big, widest] = [r, w];
  }
  const peri = [0];
  for (let i = 0; i < n; i++) peri.push(peri[i] + far(big[i], big[(i + 1) % n]));
  const sides = (rows - 1) * n;
  const caps = (cap_bottom ? 1 : 0) + (cap_top ? 1 : 0);
  const loops = new Uint32Array(sides * 4 + caps * n);
  const uv = new Float32Array(loops.length * 2);
  const cnt = new Uint16Array(sides + caps).fill(4);
  const soft = new Uint8Array(sides + caps).fill(smooth ? 1 : 0);
  let k = 0;
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < n; i++, k += 4) {
      const e = (i + 1) % n;
      loops.set([j * n + i, j * n + e, (j + 1) * n + e, (j + 1) * n + i], k);
      uv.set([peri[i], acc[j], peri[i + 1], acc[j], peri[i + 1], acc[j + 1], peri[i], acc[j + 1]], k * 2);
    }
  }
  let f = sides;
  const cap = (from, back) => {
    for (let i = 0; i < n; i++, k++) {
      const v = from + (back ? n - 1 - i : i);
      loops[k] = v;
      uv[k * 2] = verts[v * 3];
      uv[k * 2 + 1] = verts[v * 3 + 1];
    }
    cnt[f] = n;
    soft[f++] = 0;
  };
  if (cap_bottom) cap(0, true);
  if (cap_top) cap((rows - 1) * n, false);
  if (solid || (solid === null && cap_bottom && cap_top)) {
    // Closed bodies always face outwards, whichever way their rings were drawn.
    let vol = 0;
    for (let q = 0; q < sides * 4; q += 4) {
      const [a, b, c, d] = [0, 1, 2, 3].map((i) => loops[q + i] * 3);
      vol += triple(verts, a, b, c) + triple(verts, a, c, d);
    }
    if (vol < 0) {
      let at = 0;
      for (const c of cnt) {
        loops.subarray(at, at + c).reverse();
        for (let i = 0; i < c / 2 - 0.5; i++) {
          const [p, q] = [(at + i) * 2, (at + c - 1 - i) * 2];
          [uv[p], uv[p + 1], uv[q], uv[q + 1]] = [uv[q], uv[q + 1], uv[p], uv[p + 1]];
        }
        at += c;
      }
    }
  }
  return add(name, build(verts, loops, cnt, uv, soft), loc, mat, parent, rot);
}
function triple(v, a, b, c) {
  return (v[a + 1] * v[b + 2] - v[a + 2] * v[b + 1]) * v[c] + (v[a + 2] * v[b] - v[a] * v[b + 2]) * v[c + 1] + (v[a] * v[b + 1] - v[a + 1] * v[b]) * v[c + 2];
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a) => {
  const l = Math.hypot(...a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};

export function tube(name, pts, radius, mat, col, parent, loc = [0, 0, 0], sides = 6, closed = false, rot = null) {
  const n = pts.length;
  let ref = [0.013, 0.017, 1];
  const rings = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const a = i || closed ? pts[(i + n - 1) % n] : p;
    const b = i < n - 1 || closed ? pts[(i + 1) % n] : p;
    const t = unit(sub(b, a));
    if (Math.abs(dot(t, ref)) > 0.97) ref = [1, 0.021, 0];
    const s = unit(cross(t, ref));
    const u = cross(s, t);
    ref = u;
    const ring = [];
    for (let k = 0; k < sides; k++) {
      const c = -radius * Math.cos((k * TAU) / sides);
      const e = -radius * Math.sin((k * TAU) / sides);
      ring.push([p[0] + s[0] * c + u[0] * e, p[1] + s[1] * c + u[1] * e, p[2] + s[2] * c + u[2] * e]);
    }
    rings.push(ring);
  }
  if (closed) rings.push(rings[0]);
  return loft(name, rings, mat, col, parent, loc, !closed, !closed, true, rot, true);
}

export function _add_rail_bar(name, p0_b, p1_b, radius, mat, col, parent) {
  const d = sub(p1_b, p0_b);
  const length = Math.hypot(...d);
  if (length < 0.05) return;
  const ob = make_cylinder(name, radius, length, [0, 1, 2].map((i) => (p0_b[i] + p1_b[i]) / 2), mat, col, 10, undefined, parent);
  const [x, y, z] = unit(d);
  // Shortest turn from straight up to the bar's direction.
  if (ob) ob.quat = z < -0.99999 ? [0, 1, 0, 0] : ((l) => [(1 + z) / l, -y / l, x / l, 0])(Math.hypot(1 + z, x, y));
}

// ---- Cloth -------------------------------------------------------------------------------
export function mesh_from_arrays(name, verts, loops, starts, uvs = null, smooth = true) {
  const cnt = Uint16Array.from(starts, (s, i) => (i + 1 < starts.length ? starts[i + 1] : loops.length) - s);
  return build(verts.flat(), loops, cnt, uvs ? uvs.flat() : new Float32Array(loops.length * 2), new Uint8Array(cnt.length).fill(smooth ? 1 : 0));
}
export const _finish = (name, me, loc, mat, col, parent, rot = null) => add(name, me, loc, mat, parent, rot);

const quads = (loops) => new Uint16Array(loops.length / 4).fill(4);
const allSoft = (loops) => new Uint8Array(loops.length / 4).fill(1);

/** Pillow / cushion scaled to `size` (width, depth, thickness). `piping` adds the sewn cord. */
export function soft(name, kind, size, loc, mat, col, parent, rot = null, piping = null, pipe_r = 0.005, flip = false) {
  const d = models?.soft[kind];
  if (!d) return box(name, size, loc, mat, col, parent, Math.min(...size) * 0.3, 3, rot);
  const k = [0, 1, 2].map((ax) => {
    let [lo, hi] = [Infinity, -Infinity];
    for (let i = ax; i < d.v.length; i += 3) [lo, hi] = [Math.min(lo, d.v[i]), Math.max(hi, d.v[i])];
    return size[ax] / (hi - lo);
  });
  const v = Float64Array.from(d.v, (q, i) => q * k[i % 3] * (flip && i % 3 === 0 ? -1 : 1));
  const loops = Uint32Array.from(d.l);
  const grow = (k[0] + k[1]) / 2;
  const uv = Float32Array.from(d.uv, (q) => q * grow);
  if (flip) {
    // Mirrored copy, so a pair never looks cloned.
    for (let q = 0; q < loops.length; q += 4) {
      loops.subarray(q, q + 4).reverse();
      const four = uv.slice(q * 2, q * 2 + 8);
      for (let i = 0; i < 4; i++) uv.set(four.subarray((3 - i) * 2, (3 - i) * 2 + 2), (q + i) * 2);
    }
  }
  const ob = add(name, build(v, loops, quads(loops), uv, allSoft(loops)), loc, mat, parent, rot);
  if (piping && d.rings) {
    const rings = ['pill', 'cush', 'lumb'].includes(kind.slice(0, 4)) ? d.rings.slice(-1) : d.rings;
    rings.forEach((ring, ri) => tube(`${name}_pipe${ri}`, ring.map((i) => [v[i * 3], v[i * 3 + 1], v[i * 3 + 2]]), pipe_r, piping, col, parent, loc, 5, true, rot));
  }
  return ob;
}

/** Simulated quilt / throw fitted over a mattress (w, d); folds never leave `limit` (w, d). */
export function bedding(name, kind, mattress, limit, top_z, mat, col, parent, lift = 0.004, hem = 0.24, y0 = 0) {
  const d = models?.soft[kind];
  if (!d) return box(name, [limit[0] - 0.01, mattress[1] * 0.6, 0.05], [0, y0 - mattress[1] * 0.18, top_z + 0.03], mat, col, parent, 0.02, 2);
  const v = Float64Array.from(d.v);
  const sim = kind === 'duvet' ? [1.7, 1.95] : [1.72, 1.97];
  for (const ax of [0, 1]) {
    const half = sim[ax] / 2;
    const out = mattress[ax] / 2;
    const room = Math.max(0.004, limit[ax] / 2 - out);
    let most = 1e-4;
    for (let i = ax; i < v.length; i += 3) most = Math.max(most, Math.abs(v[i]) - half);
    for (let i = ax; i < v.length; i += 3) {
      const a = Math.abs(v[i]);
      v[i] = Math.sign(v[i]) * (a <= half ? (a * out) / half : out + (room * (a - half)) / most);
    }
  }
  for (let i = 0; i < v.length; i += 3) {
    if (v[i + 2] < 0) v[i + 2] *= hem / 0.24;
    v[i + 1] += y0;
    v[i + 2] += top_z + lift;
  }
  return add(name, build(v, d.l, quads(d.l), d.uv, allSoft(d.l)), [0, 0, 0], mat, parent);
}

/** Repeatable chance: the same seed always gives the same folds and leaves. */
function chance(seed) {
  let s = (seed * 2654435761) >>> 0;
  return (lo, hi) => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return lo + (((t ^ (t >>> 14)) >>> 0) / 4294967296) * (hi - lo);
  };
}

/** Hanging cloth with uneven natural pleats, tight at the rod and fuller at the hem. */
export function curtain(name, width, height, folds, depth, mat, col, parent, loc, rot = null, seed = 0, gather = 0) {
  const rng = chance(seed + 7);
  const nx = folds * 8;
  const nz = 7;
  const amp = Array.from({ length: folds + 2 }, () => rng(0.75, 1.15));
  const ph = Array.from({ length: folds + 2 }, () => rng(-0.5, 0.5));
  const verts = [];
  const at = [];
  for (let k = 0; k <= nz; k++) {
    const t = k / nz; // 0 at the top
    const pinch = 1 - gather * Math.exp(-(((t - 0.56) / 0.12) ** 2));
    for (let i = 0; i <= nx; i++) {
      const u = (i / nx) * folds;
      const j = Math.min(Math.floor(u), folds);
      const part = u % 1;
      const a = amp[j] * (1 - part) + amp[j + 1] * part;
      const wob = ph[j] * (1 - part) + ph[j + 1] * part;
      const y = depth * a * (0.72 + 0.28 * t) * Math.sin(u * TAU + wob * t * 1.4);
      const x = (i / nx - 0.5) * width * pinch * (0.97 + 0.03 * t) + 0.25 * depth * t * Math.sin(u * 2.1 + ph[0] * 5);
      verts.push(x, y, -t * height);
      at.push([(i / nx) * width * 2, -t * height]);
    }
  }
  const n = nx + 1;
  const loops = [];
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) loops.push((k + 1) * n + i, (k + 1) * n + i + 1, k * n + i + 1, k * n + i);
  return add(name, build(verts, loops, quads(loops), loops.flatMap((i) => at[i]), allSoft(loops)), loc, mat, parent, rot);
}

// ---- Plants and scanned objects ----------------------------------------------------------
/** clusters: [[x, y, z, radius]]. Leaves sit on the shells and lean outwards. */
export function build_leaf_cloud(name, clusters, n_leaves, leaf, mat, col, parent, seed = 1) {
  const rng = chance(seed);
  const total = clusters.reduce((s, c) => s + c[3] ** 2, 0);
  const verts = [];
  const loops = [];
  for (const [cx, cy, cz, rad] of clusters) {
    const many = Math.max(6, Math.trunc((n_leaves * rad * rad) / total));
    for (let q = 0; q < many; q++) {
      const z = rng(-0.75, 1);
      const a = rng(0, TAU);
      const s = Math.sqrt(1 - z * z);
      const out = [s * Math.cos(a), s * Math.sin(a), z];
      const r = rad * rng(0.72, 1.06);
      const n = unit([out[0] + rng(-0.7, 0.7), out[1] + rng(-0.7, 0.7), out[2] + rng(-0.2, 0.8)]);
      const side = unit(cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n));
      const up = cross(n, side);
      const turn = rng(0, TAU);
      const [c, d] = [Math.cos(turn), Math.sin(turn)];
      const l = leaf * rng(0.75, 1.25);
      const w = leaf * rng(0.32, 0.5);
      for (const [x, y, h] of [[-l / 2, 0, 0], [0, -w / 2, leaf * 0.07], [l / 2, 0, -leaf * 0.05], [0, w / 2, leaf * 0.07]]) {
        const [e, f] = [x * c - y * d, x * d + y * c];
        loops.push(verts.length / 3);
        verts.push(cx + out[0] * r + side[0] * e + up[0] * f + n[0] * h, cy + out[1] * r + side[1] * e + up[1] * f + n[1] * h, cz + out[2] * r + side[2] * e + up[2] * f + n[2] * h);
      }
    }
  }
  return add(name, build(verts, loops, quads(loops), new Float32Array(loops.length * 2), new Uint8Array(loops.length / 4)), [0, 0, 0], mat, parent);
}

const decorMats = new Map();
/** Copy of a scanned object (see blender/tools/pack_decor.py). */
export function decor(name, kind, loc, col, parent, height = null, rot_z = 0, rot = null) {
  const d = models?.decor[kind];
  if (!d) return null;
  if (!decorMats.has(d.mat)) {
    const m = models.materials[d.mat];
    decorMats.set(d.mat, { ..._create_pbr_mat(d.mat, m.maps, [1, 1, 1, 1], 1, m.metallic, [1, 1], 1), metalMap: m.metallic > 0, doubleSided: true });
  }
  const ob = add(name, d.geo, loc, decorMats.get(d.mat), parent, rot || [0, 0, rot_z]);
  if (height) ob.scale = height / d.top;
  return ob;
}
