/**
 * Soft light for a house built in the browser: sky, bounced sunlight, daylight from the windows,
 * and lamps. The counterpart of blender/light_baker.py, with the same strengths and the same
 * output per vertex (see bakedLight.js):
 *   R = sqrt(day / 4), G = sqrt(lamps / 4), B = 0.5 + day warmth / 2.4
 *
 * The house is filled into a grid of cells about 10 cm wide. Every cell next to a surface gets the
 * light arriving on that side, by looking around from there; light then bounces between cells.
 * All positions are in the viewer's axes (Y up).
 */


const RANGE = 4;
const SUN = [2.7, 2.7 * 0.87, 2.7 * 0.69].map((v) => v / Math.PI);
const SKY = [0.52, 0.66, 0.86];
const FAR_GROUND = [0.3, 0.32, 0.33]; // seen past the edge of the grid
const WINDOW = [6.2, 6.3, 6.4];
const SEE_THROUGH = /glass|sheer|foliage|leaf|leaves|mirror|calathea|anthurium|plant/i; // indoor plants are thinner than a cell
const NO_LIGHT = /glass|glow|mirror/i;
const LAMP_POWER = { Mat_Lamp_Glow: 330, Mat_Cove_Glow: 40, Mat_TV_Halo_Glow: 14, Mat_Jali_Glow: 4, Mat_Lamp_Shade: 6.5, Mat_Display_Glow: 1.5 };
const STAIR_LAMP = 6; // strong enough to light steps as well as a room
const LAMP_LEVEL = 0.3 + 0.5 * 0.76 + 0.2 * 0.5;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Placement of a mesh in the viewer's axes, from the scripts' axes. */
function placement({ r, t }, shift) {
  return [r[0], r[2], -r[1], t[0] + shift[0], r[6], r[8], -r[7], t[2] + shift[1], -r[3], -r[5], r[4], -t[1] + shift[2]];
}

/** How brightly a material throws light back (linear red, green, blue). */
function reflectance(mat, tones) {
  const base = tones[mat.maps?.albedo] || null;
  const tint = mat.tint || [1, 1, 1];
  return [0, 1, 2].map((i) => clamp(base ? base[i] * tint[i] : mat.color[i], 0.02, 0.86));
}

function sunDirection(facing) {
  const f = { north: [0, -1], east: [1, 0], west: [-1, 0] }[facing] || [0, 1];
  const r = [f[1], -f[0]];
  const d = [f[0] * 0.68 + r[0] * 0.82, 1.12, f[1] * 0.68 + r[1] * 0.82];
  const l = Math.hypot(...d);
  return d.map((v) => v / l);
}

/** Stairs drawn into the house have rooms all around and no window: a soft lamp above every landing. */
function stairLamps({ externalStair: stair, floors }) {
  const half = stair?.landings?.[0]; // halfway up; the landing at the floors is at the other end
  if (!half || stair.sharedEdge) return [];
  const { innerBounds: box } = stair;
  const over = (x, y, z) => ({ c: [x, y + 2.25, z], side: [0, 0, 0, 1, 0, 0], power: STAIR_LAMP });
  return floors.flatMap((fl, i) => [
    over(2 * box.cxM - half.cxM, fl.baseElevM, 2 * box.czM - half.czM),
    ...(i < floors.length - 1 ? [over(half.cxM, fl.baseElevM + (fl.floorToFloorM ?? 3.048) / 2, half.czM)] : []),
  ]);
}

export class SoftLight {
  /** cells: about how many grid cells to use; rays: how many looks around per surface cell. */
  constructor(model, sceneData, tones, { cells = 1.8e6, rays = 28 } = {}) {
    this.rays = rays;
    this._layGrid(sceneData, cells);
    this._fill(model, tones);
    this._distances();
    this._findOpenAir(sceneData);
    this._collect(model);
    this._emitters(sceneData);
    this._solve(sceneData);
  }

  _layGrid(data, cells) {
    const p = data.plot.bounds;
    const o = data.envelope.outerBounds;
    const lo = [Math.min(p.minXM, o.minXM) - 0.8, -0.35, Math.min(p.minZM, o.minZM) - 0.8];
    const hi = [Math.max(p.maxXM, o.maxXM) + 0.8, data.envelope.totalHeightM + 3.2, Math.max(p.maxZM, o.maxZM) + 0.8];
    const vol = (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2]);
    this.size = clamp(Math.cbrt(vol / cells), 0.095, 0.2);
    this.lo = lo.map((v, i) => v - [0.031, 0.017, 0.043][i]); // so few surfaces lie exactly between cells
    [this.nx, this.ny, this.nz] = hi.map((v, i) => Math.ceil((v - this.lo[i]) / this.size) + 1);
    this.count = this.nx * this.ny * this.nz;
    this.sy = this.nx;
    this.sz = this.nx * this.ny;
    this.dirStep = [1, -1, this.sy, -this.sy, this.sz, -this.sz];
  }

  /** Mark the cells that surfaces pass through, and gather the lamps on the way. */
  _fill(model, tones) {
    const { size, nx, ny, nz, sy, sz } = this;
    const [lx, ly, lz] = this.lo;
    const solid = new Uint8Array(this.count);
    this.solid = solid;
    const names = [null];
    const lampBits = new Map();
    const shades = [];
    for (const m of model.meshes) {
      const mat = model.materials[m.mat];
      if (SEE_THROUGH.test(m.mat) || !m.still) continue;
      let id = names.indexOf(m.mat);
      if (id < 0) id = names.push(m.mat) - 1;
      const power = LAMP_POWER[m.mat] || 0;
      const w = placement(m.world, [0, 0, 0]);
      const { p, idx } = m;
      const v = new Float64Array(9);
      for (let i = 0; i < idx.length; i += 3) {
        for (let c = 0; c < 3; c++) {
          const a = idx[i + c] * 3;
          const x = p[a];
          const y = p[a + 1];
          const z = p[a + 2];
          v[c * 3] = w[0] * x + w[1] * y + w[2] * z + w[3];
          v[c * 3 + 1] = w[4] * x + w[5] * y + w[6] * z + w[7];
          v[c * 3 + 2] = w[8] * x + w[9] * y + w[10] * z + w[11];
        }
        const ux = v[3] - v[0];
        const uy = v[4] - v[1];
        const uz = v[5] - v[2];
        const wx = v[6] - v[0];
        const wy = v[7] - v[1];
        const wz = v[8] - v[2];
        let ax = uy * wz - uz * wy;
        let ay = uz * wx - ux * wz;
        let az = ux * wy - uy * wx;
        const twice = Math.sqrt(ax * ax + ay * ay + az * az);
        if (twice < 1e-9) continue;
        if (power) {
          const at = [v[0] + (ux + wx) / 3, v[1] + (uy + wy) / 3, v[2] + (uz + wz) / 3];
          if (m.mat === 'Mat_Lamp_Shade') shades.push(at);
          const key = `${m.mat}|${at.map((q) => Math.floor(q / 0.3)).join()}`;
          let e = lampBits.get(key);
          if (!e) lampBits.set(key, (e = { mat: m.mat, power, area: 0, c: [0, 0, 0], side: [0, 0, 0, 0, 0, 0] }));
          e.area += twice / 2;
          at.forEach((q, k) => { e.c[k] += (q * twice) / 2; });
          [ax, ay, az].forEach((q, k) => { e.side[k * 2 + (q < 0 ? 1 : 0)] += Math.abs(q) / 2; });
        }
        ax /= twice;
        ay /= twice;
        az /= twice;
        // Points no more than half a cell apart, a hair inside the surface.
        const long = Math.max(Math.hypot(ux, uy, uz), Math.hypot(wx, wy, wz), Math.hypot(ux - wx, uy - wy, uz - wz));
        const steps = Math.max(1, Math.ceil(long / (size * 0.55)));
        const ox = v[0] - ax * 0.002 - lx;
        const oy = v[1] - ay * 0.002 - ly;
        const oz = v[2] - az * 0.002 - lz;
        for (let a = 0; a <= steps; a++) {
          for (let b = 0; a + b <= steps; b++) {
            const s = a / steps;
            const t = b / steps;
            const x = Math.floor((ox + ux * s + wx * t) / size);
            const y = Math.floor((oy + uy * s + wy * t) / size);
            const z = Math.floor((oz + uz * s + wz * t) / size);
            if (x >= 0 && y >= 0 && z >= 0 && x < nx && y < ny && z < nz) solid[x + y * sy + z * sz] = id;
          }
        }
      }
    }
    this.back = new Float32Array(names.length * 3);
    names.forEach((n, i) => n && this.back.set(reflectance(model.materials[n], tones), i * 3));
    // A bulb inside a shade is hidden by it; the shade does the shining.
    this.lamps = [...lampBits.values()].map((e) => ({ ...e, c: e.c.map((q) => q / e.area) }))
      .filter((e) => e.mat !== 'Mat_Lamp_Glow' || !shades.some((s) => Math.hypot(s[0] - e.c[0], s[1] - e.c[1], s[2] - e.c[2]) < 0.2));
  }

  /** For each cell, how many cells away the nearest surface is, so looks can skip empty air. */
  _distances() {
    const { nx, ny, nz, sy, sz, solid } = this;
    const d = new Uint8Array(this.count);
    for (let i = 0; i < d.length; i++) d[i] = solid[i] ? 0 : 60;
    const near = [];
    for (let z = -1; z <= 0; z++) for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) if (z < 0 || y < 0 || (y === 0 && x < 0)) near.push(x + y * sy + z * sz);
    const pass = (sign) => {
      const go = (n) => (sign > 0 ? [1, n - 1, 1] : [n - 2, 0, -1]);
      const [x0, x1, dx] = go(nx);
      const [y0, y1, dy] = go(ny);
      const [z0, z1, dz] = go(nz);
      for (let z = z0; z !== z1; z += dz) {
        for (let y = y0; y !== y1; y += dy) {
          for (let x = x0; x !== x1; x += dx) {
            const i = x + y * sy + z * sz;
            let best = d[i];
            if (best < 2) continue;
            for (let k = 0; k < 13; k++) {
              const q = d[i + sign * near[k]] + 1;
              if (q < best) best = q;
            }
            d[i] = best;
          }
        }
      }
    };
    pass(1);
    pass(-1);
    // The outermost layer has no neighbours to ask: step through it carefully.
    for (let z = 0; z < nz; z++) {
      for (let y = 0; y < ny; y++) {
        for (let x = 0; x < nx; x++) {
          if (x && y && z && x < nx - 1 && y < ny - 1 && z < nz - 1) continue;
          const i = x + y * sy + z * sz;
          if (!solid[i]) d[i] = 1;
        }
      }
    }
    this.dist = d;
  }

  /** Air that can be reached from outside or from a room; hollows inside walls do not count. */
  _findOpenAir(data) {
    const { nx, ny, nz, sy, sz, solid, size, lo } = this;
    const open = new Uint8Array(this.count);
    const queue = new Int32Array(this.count);
    let n = 0;
    const seed = (i) => {
      if (!solid[i] && !open[i]) {
        open[i] = 1;
        queue[n++] = i;
      }
    };
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) seed(x + (ny - 1) * sy + z * sz);
    for (const fl of data.floors) {
      for (const rm of fl.rooms) {
        for (const { bounds: b } of rm.parts) {
          const at = [(b.minXM + b.maxXM) / 2, fl.baseElevM + 2.2, (b.minZM + b.maxZM) / 2].map((v, i) => Math.floor((v - lo[i]) / size));
          seed(at[0] + at[1] * sy + at[2] * sz);
        }
      }
    }
    for (let h = 0; h < n; h++) {
      const i = queue[h];
      const x = i % nx;
      const y = Math.floor(i / sy) % ny;
      const z = Math.floor(i / sz);
      if (x > 0) seed(i - 1);
      if (x < nx - 1) seed(i + 1);
      if (y > 0) seed(i - sy);
      if (y < ny - 1) seed(i + sy);
      if (z > 0) seed(i - sz);
      if (z < nz - 1) seed(i + sz);
    }
    this.open = open;
    this.reached = queue.subarray(0, n);
  }

  /** The cell sides that need light: next to a surface, or where a vertex asks for it. */
  _collect(model) {
    const { nx, ny, nz, sy, solid, open } = this;
    this.slot = new Int32Array(this.count * 6).fill(-1);
    const cell = [];
    const dir = [];
    this.add = (i, d) => {
      if (this.slot[i * 6 + d] < 0) {
        this.slot[i * 6 + d] = cell.length;
        cell.push(i);
        dir.push(d);
      }
    };
    for (let h = 0; h < this.reached.length; h++) {
      const i = this.reached[h];
      const x = i % nx;
      const y = Math.floor(i / sy) % ny;
      const z = Math.floor(i / this.sz);
      if (x > 0 && solid[i - 1]) this.add(i, 0);
      if (x < nx - 1 && solid[i + 1]) this.add(i, 1);
      if (y > 0 && solid[i - sy]) this.add(i, 2);
      if (y < ny - 1 && solid[i + sy]) this.add(i, 3);
      if (z > 0 && solid[i - this.sz]) this.add(i, 4);
      if (z < nz - 1 && solid[i + this.sz]) this.add(i, 5);
    }
    // Things that hang free, such as fans, leaves and open doors.
    for (const m of model.meshes) {
      if (NO_LIGHT.test(m.mat)) continue;
      this._each(m, [0, 0, 0], (k, x, y, z, ax, ay, az) => {
        const i = this._cellNear(x, y, z, ax, ay, az);
        if (i < 0 || !open[i]) return;
        if (ax > 0.3) this.add(i, 0);
        else if (ax < -0.3) this.add(i, 1);
        if (ay > 0.3) this.add(i, 2);
        else if (ay < -0.3) this.add(i, 3);
        if (az > 0.3) this.add(i, 4);
        else if (az < -0.3) this.add(i, 5);
      });
    }
    this.cell = Int32Array.from(cell);
    this.dir = Uint8Array.from(dir);
  }

  /** Every vertex of a mesh with its place and direction in the house. */
  _each(m, shift, use) {
    const w = placement(m.world, shift);
    const { p, n } = m;
    for (let k = 0; k < p.length; k += 3) {
      const nx = n[k] / 32767;
      const ny = n[k + 1] / 32767;
      const nz = n[k + 2] / 32767;
      use(k / 3,
        w[0] * p[k] + w[1] * p[k + 1] + w[2] * p[k + 2] + w[3], w[4] * p[k] + w[5] * p[k + 1] + w[6] * p[k + 2] + w[7], w[8] * p[k] + w[9] * p[k + 1] + w[10] * p[k + 2] + w[11],
        w[0] * nx + w[1] * ny + w[2] * nz, w[4] * nx + w[5] * ny + w[6] * nz, w[8] * nx + w[9] * ny + w[10] * nz);
    }
  }

  _cellNear(x, y, z, ax, ay, az) {
    const { size, lo, nx, ny, nz } = this;
    const i = Math.floor((x - lo[0]) / size + ax * 0.7);
    const j = Math.floor((y - lo[1]) / size + ay * 0.7);
    const k = Math.floor((z - lo[2]) / size + az * 0.7);
    return i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? -1 : i + j * this.sy + k * this.sz;
  }

  /** Daylight panels just inside each window, and the lamps, as small shining tiles. */
  _emitters(data) {
    const rooms = [];
    data.floors.forEach((fl) => fl.rooms.forEach((r) => r.parts.forEach(({ bounds: b }) => rooms.push({ b, y0: fl.baseElevM - 0.1, y1: fl.baseElevM + (fl.floorToFloorM ?? 3.048), id: r.id, lit: r.hasCeiling !== false && r.type !== 'open_terrace' }))));
    const ids = [...new Set(rooms.map((r) => r.id))];
    this.roomAt = (x, y, z) => {
      for (const r of rooms) if (y >= r.y0 && y < r.y1 && x >= r.b.minXM && x <= r.b.maxXM && z >= r.b.minZM && z <= r.b.maxZM) return ids.indexOf(r.id) + 1;
      return 0;
    };
    const day = [];
    for (const fl of data.floors) {
      const inside = rooms.filter((r) => r.lit && Math.abs(r.y0 + 0.1 - fl.baseElevM) < 0.01);
      for (const w of fl.walls) {
        if (w.isParapet) continue;
        const flat = w.orientation === 'h';
        const thick = flat ? w.bounds.dM : w.bounds.wM;
        for (const op of w.openings || []) {
          if (op.kind !== 'window' && op.kind !== 'ventilator') continue;
          const at = (off, along = 0) => (flat ? [op.cxM + along, op.czM + off] : [op.cxM + off, op.czM + along]);
          const sides = [-1, 1].filter((s) => {
            const [x, z] = at(s * (thick / 2 + 0.25));
            return inside.some(({ b }) => x >= b.minXM && x <= b.maxXM && z >= b.minZM && z <= b.maxZM);
          });
          if (sides.length !== 1) continue;
          const [s] = sides;
          const wide = op.widthM * 0.92;
          const high = op.heightM * 0.92;
          const cols = Math.max(1, Math.round(wide / 0.4));
          const rows = Math.max(1, Math.round(high / 0.4));
          const mid = fl.baseElevM + (op.sillM || 0) + op.heightM / 2;
          for (let i = 0; i < cols; i++) {
            for (let j = 0; j < rows; j++) {
              const [x, z] = at(s * (thick / 2 + this.size * 0.6), ((i + 0.5) / cols - 0.5) * wide);
              const side = [0, 0, 0, 0, 0, 0];
              side[(flat ? 4 : 0) + (s < 0 ? 1 : 0)] = (wide * high) / cols / rows;
              day.push({ c: [x, mid + ((j + 0.5) / rows - 0.5) * high, z], side, power: op.kind === 'ventilator' ? 1.6 : 1 });
            }
          }
        }
      }
    }
    const pack = (list) => {
      const out = new Float64Array(list.length * 11);
      list.forEach((e, i) => out.set([...e.c, ...e.side.map((a) => a * e.power), this.roomAt(...e.c), 0], i * 11));
      return out;
    };
    this.windows = pack(day);
    this.shining = pack([...this.lamps, ...stairLamps(data)].map((e) => ({ ...e, power: e.power * LAMP_LEVEL })));
  }

  /**
   * Look from (x, y, z), in cells, towards (dx, dy, dz) for at most `far` cells.
   * Returns the surface cell met, -1 for open sky, -2 when nothing is in the way before `far`.
   */
  _look(x, y, z, dx, dy, dz, far) {
    const { dist, nx, ny, nz, sy, sz } = this;
    const big = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
    const inv = 1 / big;
    let t = 0;
    let last = -1;
    for (;;) {
      const px = x + dx * t;
      const py = y + dy * t;
      const pz = z + dz * t;
      if (px < 0 || py < 0 || pz < 0 || px >= nx || py >= ny || pz >= nz) return -1;
      const i = (px | 0) + (py | 0) * sy + (pz | 0) * sz;
      const d = dist[i];
      if (d === 0) {
        this.before = last;
        return i;
      }
      last = i;
      t += (d > 1 ? d - 1 : 0.4) * inv;
      if (t >= far) return -2;
    }
  }

  /**
   * Light on one cell side straight from shining tiles: more looks go to the stronger ones.
   * `near` (metres squared) keeps a tile from blazing on what almost touches it.
   */
  _direct(tiles, near, x, y, z, d, room, u, looks) {
    const n = tiles.length / 11;
    const { weights, values, size, lo } = this;
    const ax = d >> 1;
    const sg = d & 1 ? -1 : 1;
    let total = 0;
    for (let e = 0; e < n; e++) {
      const o = e * 11;
      const dx = tiles[o] - x;
      const dy = tiles[o + 1] - y;
      const dz = tiles[o + 2] - z;
      const toward = (ax === 0 ? dx : ax === 1 ? dy : dz) * sg;
      let val = 0;
      if (toward > 0 && dy > -3.4 && dy < 3.4) {
        const r2 = dx * dx + dy * dy + dz * dz;
        if (r2 < 90) {
          const facing = Math.abs(dx) * tiles[o + (dx > 0 ? 4 : 3)] + Math.abs(dy) * tiles[o + (dy > 0 ? 6 : 5)] + Math.abs(dz) * tiles[o + (dz > 0 ? 8 : 7)];
          val = (toward * facing) / (Math.PI * r2 * Math.max(r2, near));
        }
      }
      values[e] = val;
      total += weights[e] = val * (tiles[o + 9] === room ? 1 : 0.25);
    }
    if (total <= 0) return 0;
    let sum = 0;
    let run = 0;
    let e = -1;
    const [gx, gy, gz] = [(x - lo[0]) / size, (y - lo[1]) / size, (z - lo[2]) / size];
    for (let k = 0; k < looks; k++) {
      const goal = ((k + u) / looks) * total;
      while (run <= goal && e < n - 1) run += weights[++e];
      if (!(weights[e] > 0)) continue;
      const o = e * 11;
      const dx = tiles[o] - x;
      const dy = tiles[o + 1] - y;
      const dz = tiles[o + 2] - z;
      const r = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (r / size < 1.8 || this._look(gx, gy, gz, dx / r, dy / r, dz / r, r / size - 1.7) < 0) sum += values[e] / weights[e];
    }
    return (sum * total) / looks;
  }

  _solve(data) {
    const { cell, dir, rays, size, lo, nx, ny, sy, sz, slot, solid, back, dirStep } = this;
    const n = cell.length;
    const day = new Float32Array(n * 3); // straight from sky and windows
    const lamp = new Float32Array(n);
    const sun = new Float32Array(n);
    const seen = new Int32Array(n * rays);
    const tiles = Math.max(this.windows.length, this.shining.length) / 11;
    this.weights = new Float64Array(tiles);
    this.values = new Float64Array(tiles);
    const sd = sunDirection(data.facing);
    const D = [0, 0, 0];
    for (let s = 0; s < n; s++) {
      const i = cell[s];
      const d = dir[s];
      const ax = d >> 1;
      const sg = d & 1 ? -1 : 1;
      const cx = (i % nx) + 0.5;
      const cy = (Math.floor(i / sy) % ny) + 0.5;
      const cz = Math.floor(i / sz) + 0.5;
      // Every place turns its looks differently; smoothing afterwards evens them out.
      const h = Math.imul(i * 6 + d + 1, 0x9e3779b1) >>> 0;
      const r1 = h / 4294967296;
      const r2 = (Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0) / 4294967296;
      let sky = 0;
      let ground = 0;
      for (let k = 0; k < rays; k++) {
        const u = (k + r1) / rays;
        const a = ((k * 0.61803398875 + r2) % 1) * 6.283185307;
        const q = Math.sqrt(u);
        D[ax] = sg * Math.sqrt(1 - u) + 1e-6;
        D[(ax + 1) % 3] = q * Math.cos(a) + 1e-6;
        D[(ax + 2) % 3] = q * Math.sin(a) + 1e-6;
        const hit = this._look(cx, cy, cz, D[0], D[1], D[2], 1e9);
        let to = -1;
        if (hit < 0) {
          if (D[1] > -0.02) sky++;
          else ground++;
        } else if (this.before >= 0) {
          // Which side of the surface was met: the axis the look moves along most.
          const from = this.before * 6;
          const [px, py, pz] = [Math.abs(D[0]), Math.abs(D[1]), Math.abs(D[2])];
          const order = px > py ? (px > pz ? (py > pz ? 12 : 21) : 201) : py > pz ? (px > pz ? 102 : 120) : 210;
          const axes = order === 12 ? [0, 1, 2] : order === 21 ? [0, 2, 1] : order === 201 ? [2, 0, 1] : order === 102 ? [1, 0, 2] : order === 120 ? [1, 2, 0] : [2, 1, 0];
          for (let q2 = 0; q2 < 3 && to < 0; q2++) {
            const g = axes[q2] * 2 + (D[axes[q2]] > 0 ? 1 : 0);
            if (solid[this.before - dirStep[g]]) to = slot[from + g];
          }
          for (let q2 = 0; q2 < 3 && to < 0; q2++) to = slot[from + axes[q2] * 2 + (D[axes[q2]] > 0 ? 1 : 0)];
        }
        seen[s * rays + k] = to;
      }
      const wx = lo[0] + cx * size;
      const wy = lo[1] + cy * size;
      const wz = lo[2] + cz * size;
      const room = this.roomAt(wx, wy, wz);
      const win = this._direct(this.windows, 0.3, wx, wy, wz, d, room, r1, 8);
      for (let c = 0; c < 3; c++) day[s * 3 + c] = win * WINDOW[c] + (sky * SKY[c] + ground * FAR_GROUND[c]) / rays;
      lamp[s] = this._direct(this.shining, 0.06, wx, wy, wz, d, room, r2, 8);
      const face = sd[ax] * sg;
      if (face > 0 && this._look(cx, cy, cz, sd[0], sd[1], sd[2], 1e9) === -1) sun[s] = face;
    }
    // What each cell side sends back, bounced a few times around the rooms.
    const L = new Float32Array(n * 4);
    const next = new Float32Array(n * 4);
    for (let s = 0; s < n; s++) L.set([day[s * 3], day[s * 3 + 1], day[s * 3 + 2], lamp[s]], s * 4);
    const paint = new Uint8Array(n);
    for (let s = 0; s < n; s++) paint[s] = solid[cell[s] - dirStep[dir[s]]] || 0;
    for (let round = 0; round < 4; round++) {
      for (let s = 0; s < n; s++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let l = 0;
        for (let k = s * rays, e = k + rays; k < e; k++) {
          const t = seen[k];
          if (t < 0) continue;
          const c = paint[t] * 3;
          const o = t * 4;
          r += back[c] * (L[o] + sun[t] * SUN[0]);
          g += back[c + 1] * (L[o + 1] + sun[t] * SUN[1]);
          b += back[c + 2] * (L[o + 2] + sun[t] * SUN[2]);
          l += (0.3 * back[c] + 0.5 * back[c + 1] + 0.2 * back[c + 2]) * L[o + 3];
        }
        const o = s * 4;
        next[o] = day[s * 3] + r / rays;
        next[o + 1] = day[s * 3 + 1] + g / rays;
        next[o + 2] = day[s * 3 + 2] + b / rays;
        next[o + 3] = lamp[s] + l / rays;
      }
      L.set(next);
    }
    // Even out along each surface.
    for (let round = 0; round < 4; round++) {
      for (let s = 0; s < n; s++) {
        const i = cell[s];
        const d = dir[s];
        let w = 2;
        const o = s * 4;
        const sum = [L[o] * 2, L[o + 1] * 2, L[o + 2] * 2, L[o + 3] * 2];
        for (let q = 0; q < 6; q++) {
          if (q >> 1 === d >> 1) continue;
          const j = (i + dirStep[q]) * 6 + d;
          const t = j >= 0 && j < slot.length ? slot[j] : -1;
          if (t < 0) continue;
          for (let c = 0; c < 4; c++) sum[c] += L[t * 4 + c];
          w++;
        }
        for (let c = 0; c < 4; c++) next[o + c] = sum[c] / w;
      }
      L.set(next);
    }
    this.light = L;
    this.seenSides = n;
    // No longer needed once solved.
    this.dist = this.solid = this.open = this.reached = this.cell = this.dir = this.weights = this.values = null;
  }

  /** Light at a point facing (ax, ay, az), written to `out` as red, green, blue, lamps. */
  _at(x, y, z, ax, ay, az, out) {
    const { size, lo, nx, ny, nz, sy, sz, slot, light } = this;
    const fx = (x - lo[0]) / size + ax * 0.7 - 0.5;
    const fy = (y - lo[1]) / size + ay * 0.7 - 0.5;
    const fz = (z - lo[2]) / size + az * 0.7 - 0.5;
    out[0] = out[1] = out[2] = out[3] = 0;
    if (fx < 0 || fy < 0 || fz < 0 || fx >= nx - 1 || fy >= ny - 1 || fz >= nz - 1) {
      [out[0], out[1], out[2]] = SKY;
      return;
    }
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const z0 = Math.floor(fz);
    let all = 0;
    for (let axis = 0; axis < 3; axis++) {
      const a = axis === 0 ? ax : axis === 1 ? ay : az;
      if (Math.abs(a) < 0.12) continue;
      const d = axis * 2 + (a < 0 ? 1 : 0);
      const share = a * a;
      let sum = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      let l = 0;
      for (let reach = 0; reach < 3 && sum < 1e-4; reach++) {
        // Usually the eight cells around; further out only for corners buried in other parts.
        for (let k = -reach; k <= 1 + reach; k++) {
          for (let j = -reach; j <= 1 + reach; j++) {
            for (let i = -reach; i <= 1 + reach; i++) {
              const cx = x0 + i;
              const cy = y0 + j;
              const cz = z0 + k;
              if (cx < 0 || cy < 0 || cz < 0 || cx >= nx || cy >= ny || cz >= nz) continue;
              const s = slot[(cx + cy * sy + cz * sz) * 6 + d];
              if (s < 0) continue;
              const w = Math.max(0.0005, 1 + reach - Math.abs(cx - fx)) * Math.max(0.0005, 1 + reach - Math.abs(cy - fy)) * Math.max(0.0005, 1 + reach - Math.abs(cz - fz));
              if (w < 1e-6) continue;
              sum += w;
              r += light[s * 4] * w;
              g += light[s * 4 + 1] * w;
              b += light[s * 4 + 2] * w;
              l += light[s * 4 + 3] * w;
            }
          }
        }
      }
      if (sum <= 0) continue;
      const k = share / sum;
      out[0] += r * k;
      out[1] += g * k;
      out[2] += b * k;
      out[3] += l * k;
      all += share;
    }
    if (all > 0) for (let c = 0; c < 4; c++) out[c] /= all;
    else this._around(fx, fy, fz, ax, ay, az, out);
  }

  /** For ledges narrower than a cell: the light on whatever is close by, except what faces away. */
  _around(fx, fy, fz, ax, ay, az, out) {
    const { nx, ny, nz, sy, sz, slot, light } = this;
    const facing = [ax, -ax, ay, -ay, az, -az];
    let sum = 0;
    for (let reach = 1; reach <= 4 && sum === 0; reach++) {
      for (let z = Math.max(0, Math.round(fz) - reach); z <= Math.min(nz - 1, Math.round(fz) + reach); z++) {
        for (let y = Math.max(0, Math.round(fy) - reach); y <= Math.min(ny - 1, Math.round(fy) + reach); y++) {
          for (let x = Math.max(0, Math.round(fx) - reach); x <= Math.min(nx - 1, Math.round(fx) + reach); x++) {
            const ahead = (x - fx) * ax + (y - fy) * ay + (z - fz) * az;
            if (ahead < -0.5) continue; // behind the surface may be another room
            for (let d = 0; d < 6; d++) {
              if (facing[d] < -0.5) continue;
              const s = slot[(x + y * sy + z * sz) * 6 + d];
              if (s < 0) continue;
              const w = 1 / (0.3 + (x - fx) ** 2 + (y - fy) ** 2 + (z - fz) ** 2);
              sum += w;
              for (let c = 0; c < 4; c++) out[c] += light[s * 4 + c] * w;
            }
          }
        }
      }
    }
    if (sum > 0) for (let c = 0; c < 4; c++) out[c] /= sum;
  }

  /** Store the light in every mesh of the house, or of a room whose zero lies at `origin`. */
  apply(model, origin = [0, 0, 0]) {
    const out = [0, 0, 0, 0];
    for (const m of model.meshes) {
      if (NO_LIGHT.test(m.mat)) continue;
      const light = new Uint16Array((m.p.length / 3) * 4);
      this._each(m, origin, (k, x, y, z, ax, ay, az) => {
        this._at(x, y, z, ax, ay, az, out);
        const lum = out[0] * 0.2126 + out[1] * 0.7152 + out[2] * 0.0722;
        const warm = (out[0] - out[2]) / Math.max(lum * 2, 1e-4);
        light[k * 4] = Math.sqrt(clamp(lum / RANGE, 0, 1)) * 65535;
        light[k * 4 + 1] = Math.sqrt(clamp(out[3] / RANGE, 0, 1)) * 65535;
        light[k * 4 + 2] = clamp(0.5 + warm / 2.4, 0, 1) * 65535;
        light[k * 4 + 3] = 65535;
      });
      m.light = light;
    }
  }
}

