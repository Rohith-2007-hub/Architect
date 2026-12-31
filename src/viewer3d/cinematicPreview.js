/**
 * The 20-second walkthrough of the house on screen: down from above the road, in at the main door,
 * through the hall and passages into the rooms, and up over the open house at the end.
 * One unbroken camera move, worked out once from the plan (tourRoute.js) and then only read back,
 * so a frame costs next to nothing. It owns no camera, scene or render loop: the viewer calls
 * `update` from its own loop, and whatever is on screen when it stops is the user's again.
 */

import * as THREE from '../vendor/three/three.module.js';
import { fitPoints, houseOutline, houseView } from './cameraController.js';
import { planRouteSteps } from './tourRoute.js';

const RAD = Math.PI / 180;
const RATE = 30; // stored camera positions per second; frames in between are blended
export const TOUR = Object.freeze({
  arrive: 4.6, inside: 10.8, rise: 4.6, // seconds, 20 in all
  eye: 1.55, raised: 1.95, // metres above the floor: walking, and looking over a room
});
const FADE_SECONDS = 0.35;
const LONGEST_WALK_M = 20;
const TURN = Object.freeze({ most: 95 * RAD, apart: 1.35 }); // fastest turn a second; seconds between two things to look at
const OPEN_ROOMS = new Set(['living', 'dining', 'kitchen', 'lounge']); // parts of the hall, without a door

const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;
const ease = (x) => { const u = clamp(x, 0, 1); return u * u * u * (u * (6 * u - 15) + 10); };
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** Never turn faster than is pleasant to watch: the quicker the turns, the earlier each one starts. */
function calmTurns(yaw) {
  for (let seconds = 0.45; ; seconds *= 1.2) {
    const row = soften(yaw, seconds);
    if (seconds > 1.7 || row.every((v, i) => i === 0 || Math.abs(v - row[i - 1]) * RATE < TURN.most)) return row;
  }
}

/** Weighted average over time: takes every sudden start, stop and turn out of a row of numbers. */
function soften(row, seconds) {
  const s = seconds * RATE;
  const reach = Math.ceil(s * 2.6);
  const w = Array.from({ length: reach + 1 }, (_, k) => Math.exp(-(k * k) / (2 * s * s)));
  const last = row.length - 1;
  return row.map((_, i) => {
    // Shorter at both ends, so that the first and last picture stay exactly as planned.
    const r = Math.min(reach, i, last - i);
    let [sum, all] = [row[i] * w[0], w[0]];
    for (let k = 1; k <= r; k++) {
      sum += (row[i - k] + row[i + k]) * w[k];
      all += 2 * w[k];
    }
    return sum / all;
  });
}

export class CinematicPreview {
  /**
   * `camera`: the viewer's CameraController. `house`: { box, floors, doors } of the model.
   * `onState`: told 'idle' | 'playing' | 'paused' | 'ended'. `onPlace`: told the room now shown, or null.
   * `onOpen`: everything above the ground floor can be taken off unseen now.
   */
  constructor(camera, box, sceneData, { doors = [], onState, onPlace, onOpen } = {}) {
    this.camera = camera;
    this.scene = sceneData;
    this.box = box;
    this.doors = doors.filter((d) => d.floorIndex === 0);
    Object.assign(this, { onState, onPlace, onOpen });
    this.state = 'idle';
    this.time = 0;
    this.room = null;
    this.indoors = 0; // 0 = outside, 1 = inside: for exposure and light
    this.opened = false;
    this.fade = 0;
    this.track = null;
    this._pace = 0;
    this._join = 1;
    this._pos = new THREE.Vector3();
    this._dir = new THREE.Vector3();
    this._target = new THREE.Vector3();
    this._from = { pos: new THREE.Vector3(), yaw: 0, pitch: 0 };
  }

  get playing() { return this.state === 'playing'; }

  get duration() { return this.track ? this.track.seconds : TOUR.arrive + TOUR.inside + TOUR.rise; }

  get progress() { return clamp(this.time / this.duration, 0, 1); }

  /** Inside, under a roof: a paused visitor looks around from the spot instead of turning the house. */
  get standing() { return this.indoors > 0.5 && !this.opened; }

  /** Share of the sun that is on: it fades out and in again around the moment the roof comes off. */
  get sunlight() {
    if (!this.track || this.state === 'idle') return 1;
    return ease(Math.abs(this.time - this.track.open) / 0.9);
  }

  /** Work the walk out ahead of time, so that Play starts at once. */
  prepare() {
    while (this.route == null) this._planOn();
    return this.route;
  }

  /** The next small piece of the plan for the walk. */
  _planOn() {
    this._steps ??= planRouteSteps(this.scene, LONGEST_WALK_M);
    const { done, value } = this._steps.next();
    if (done) this.route = value || false;
  }

  /** The same without holding up the page. `rest` waits for the next picture; `wanted` tells whether to go on. */
  async getReadySlowly(rest, wanted) {
    while (this.route == null) {
      const from = performance.now();
      while (this.route == null && performance.now() - from < 6) this._planOn();
      await rest();
      if (!wanted()) return;
    }
    this.getReady();
  }

  play() {
    if (this.state === 'playing') return;
    if (this.state !== 'paused' || !this.track) this._restart();
    this._begin();
  }

  replay() {
    this._restart();
    this._begin();
  }

  /** `now`: stop on the spot, because the user has taken hold of the camera. */
  pause(now = false) {
    if (now) {
      this._pace = 0;
      this.fade = 0;
    }
    if (this.state === 'playing') this._set('paused');
  }

  stop() {
    this._pace = 0;
    this.fade = 0;
    this.time = 0;
    this.indoors = 0;
    this.opened = false;
    this._closeDoors();
    this._enter(null);
    this._set('idle');
  }

  _set(state) {
    if (this.state === state) return;
    this.state = state;
    this.onState?.(state);
  }

  _enter(room) {
    if (this.room === room) return;
    this.room = room;
    this.onPlace?.(room);
  }

  _closeDoors() {
    for (const d of this.doors) {
      d.isOpen = false;
      d.targetAngle = d.closedAngle;
    }
  }

  /** Work the walk out ahead of time, for the view as it is now, so that Play starts at once. */
  getReady() {
    const view = `${this.camera.persp.fov}|${this.camera.aspect}`;
    if (this._filmed?.view !== view) this._filmed = { view, track: this._film() };
    return this._filmed.track;
  }

  _restart() {
    this.track = this.getReady();
    this.time = 0;
    this.indoors = 0;
    this.opened = false;
    this._closeDoors();
    this._enter(null);
  }

  /** Continue from wherever the camera is: glide when it is near, fade when it is somewhere else. */
  _begin() {
    this._pace = 0;
    const cam = this.camera.active.position;
    const want = this._read(this.time);
    const d = this._dir.copy(this.camera.controls.target).sub(cam).normalize();
    const from = this._from;
    from.pos.copy(cam).sub(this._pos);
    from.yaw = wrap(Math.atan2(d.x, d.z) - want.yaw);
    from.pitch = Math.asin(clamp(d.y, -1, 1)) - want.pitch;
    const far = from.pos.length();
    this._cut = this.standing ? far > 0.6 : far > Math.max(9, cam.distanceTo(this._middle) * 0.8);
    this._join = far < 1e-3 && Math.abs(from.yaw) < 1e-3 ? 1 : 0;
    this._joinSeconds = 0.7 + Math.abs(from.yaw) * 0.6 + Math.min(1, far * 0.12);
    this._set('playing');
  }

  /** Where the camera stands to see all of `points`, `azimuth` from the road side and `polar` from straight above. */
  _fit(points, azimuth, polar, opts) {
    const [fx, fz] = [-this.inward.x, -this.inward.z];
    const [f, r] = [Math.cos(azimuth) * Math.sin(polar), Math.sin(azimuth) * Math.sin(polar)];
    const dir = new THREE.Vector3(fx * f + fz * r, Math.cos(polar), fz * f - fx * r);
    const { position, depth } = fitPoints(points, dir, this.camera.persp.fov, this.camera.aspect, opts);
    const middle = new THREE.Box3().setFromPoints(points).getCenter(new THREE.Vector3());
    return { pos: position, middle: position.clone().addScaledVector(dir, middle.dot(dir) - depth) };
  }

  /** Every camera position of the whole walk, for this screen shape and field of view. */
  _film() {
    const { scene } = this;
    const { cardinals, envelope } = scene;
    const floor = scene.floors[0];
    const ground = floor.baseElevM;
    const ceiling = ground + floor.clearWallHeightM;
    const door = scene.mainEntrance;
    const n = { x: -cardinals[door.side].x, z: -cardinals[door.side].z };
    this.inward = n;
    this._middle = this.box.getCenter(new THREE.Vector3());
    const route = this.prepare() || { points: [{ x: door.cxM, z: door.czM }, { x: door.cxM + n.x, z: door.czM + n.z }], stops: [] };
    const home = Math.atan2(n.x, n.z);
    const X = []; const Y = []; const Z = []; const YAW = []; const PITCH = [];
    const rooms = [];
    const aim = (x, y, z, tx, ty, tz) => [Math.atan2(tx - x, tz - z), Math.atan2(ty - y, Math.hypot(tx - x, tz - z))];
    const put = (x, y, z, yaw, pitch, room = null) => {
      X.push(x); Y.push(y); Z.push(z); PITCH.push(pitch); rooms.push(room);
      YAW.push(YAW.length ? YAW.at(-1) + wrap(yaw - YAW.at(-1)) : yaw);
    };

    // 1. Inside: a steady walk that slows where there is something to see.
    const pts = route.points;
    const run = [0];
    for (let i = 1; i < pts.length; i++) run.push(run[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
    // What to look at, best first, with time in between to turn towards it. Open rooms are seen on the way anyway.
    const pace = run.at(-1) / TOUR.inside;
    const stops = [];
    for (const o of route.stops.map((s) => ({ ...s, s: run[s.at] })).sort((a, b) => OPEN_ROOMS.has(a.room.type) - OPEN_ROOMS.has(b.room.type) || b.worth - a.worth)) {
      if (stops.every((k) => Math.abs(k.s - o.s) > pace * TURN.apart)) stops.push(o);
    }
    const slow = (s) => 1 - 0.55 * Math.max(0, ...stops.map((o) => Math.exp(-(((s - o.s) / 0.5) ** 2))));
    const clock = [0];
    for (let i = 1; i < pts.length; i++) clock.push(clock[i - 1] + (run[i] - run[i - 1]) / slow(run[i]));
    const total = clock.at(-1) || 1;
    const speedIn = total / TOUR.inside;
    const walk = [];
    for (let k = 1, i = 1; k <= TOUR.inside * RATE; k++) {
      const c = (k / (TOUR.inside * RATE)) * total;
      while (i < pts.length - 1 && clock[i] < c) i += 1;
      const u = clamp((c - clock[i - 1]) / Math.max(1e-6, clock[i] - clock[i - 1]), 0, 1);
      walk.push({ x: lerp(pts[i - 1].x, pts[i].x, u), z: lerp(pts[i - 1].z, pts[i].z, u), s: lerp(run[i - 1], run[i], u) });
    }

    // 2. Arriving: from above the road, over the gate and under the porch, to the door.
    // It begins on the view the house is first shown in, so Play moves off without a jump.
    const view = houseView(scene, this.camera.aspect);
    const start = this._fit(houseOutline(scene, this.box), view.azimuth, view.polar, view);
    const doorY = ground + TOUR.eye;
    const gate = scene.plot.bounds;
    const toRoad = Math.abs(n.x ? (n.x > 0 ? door.cxM - gate.minXM : gate.maxXM - door.cxM) : (n.z > 0 ? door.czM - gate.minZM : gate.maxZM - door.czM));
    const out = (m, y) => new THREE.Vector3(door.cxM - n.x * m, y, door.czM - n.z * m);
    const curve = new THREE.CatmullRomCurve3([
      start.pos,
      out(toRoad + 5.2, Math.max(4.2, start.pos.y * 0.42)),
      out(toRoad + 1.2, 2.55),
      out(toRoad * 0.45, doorY + 0.12),
      out(0, doorY),
    ], false, 'centripetal');
    curve.arcLengthDivisions = 160;
    const length = curve.getLength();
    const end = clamp((speedIn * slow(0) * TOUR.arrive) / length, 0.05, 1);
    for (let k = 0; k < TOUR.arrive * RATE; k++) {
      const t = k / (TOUR.arrive * RATE);
      const p = curve.getPointAt(clamp((3 - end) * t * t + (end - 2) * t * t * t, 0, 1));
      // First the whole house, then the door, then what lies behind it.
      const near = ease((t - 0.12) / 0.6);
      const [yaw, pitch] = aim(p.x, p.y, p.z, lerp(start.middle.x, door.cxM + n.x * 2.4, near), lerp(start.middle.y, doorY - 0.15, near), lerp(start.middle.z, door.czM + n.z * 2.4, near));
      put(p.x, p.y, p.z, yaw, Math.min(-0.03, pitch));
    }

    // Look along the way, and into each room from its doorway until the way out is reached.
    const partOf = (p) => floor.rooms.find((r) => r.parts.some(({ bounds: b }) => p.x > b.minXM && p.x < b.maxXM && p.z > b.minZM && p.z < b.maxZM));
    const gaze = route.clearance ? this._gaze(walk, stops, route.clearance, home) : walk.map(() => home);
    let here = null;
    for (const [k, p] of walk.entries()) {
      const stop = stops.reduce((a, o) => (!a || Math.abs(o.s - p.s) < Math.abs(a.s - p.s) ? o : a), null);
      const off = stop ? p.s - stop.s : 9;
      const looking = off > -1.15 && off < 0.42;
      const raise = stop ? Math.exp(-((off / 0.75) ** 2)) : 0;
      const y = ground + lerp(TOUR.eye, TOUR.raised, raise);
      const pitch = looking ? aim(p.x, y, p.z, stop.focus.x, ground + 0.75, stop.focus.z)[1] : -5 * RAD;
      here = looking ? stop.room : partOf(p) || here;
      put(p.x, y, p.z, gaze[k], clamp(pitch, -24 * RAD, -3 * RAD), here);
    }

    // 3. Up over the open ground floor.
    const e = envelope.outerBounds;
    const w = envelope.frontWingOuterBounds || e;
    const all = [e, w].flatMap((b) => [b.minXM, b.maxXM].flatMap((x) => [b.minZM, b.maxZM].flatMap((z) => [ground, ceiling].map((y) => new THREE.Vector3(x, y, z)))));
    const last = this._fit(all, 0, 33 * RAD, { margin: 0.93, insetBottom: 0.07 });
    const [, endPitch] = aim(last.pos.x, last.pos.y, last.pos.z, last.middle.x, last.middle.y, last.middle.z);
    const seconds = TOUR.rise;
    const p0 = walk.at(-1);
    const dive = -62 * RAD;
    const top = Y.length;
    const TIP = 1.25; // seconds to look down, before the roof goes
    const y0 = ground + TOUR.eye;
    for (let k = 1; k <= seconds * RATE; k++) {
      const t = k / RATE;
      const up = (t - TIP * 0.8) / (seconds - TIP * 0.8);
      const y = lerp(lerp(y0, ground + 2.15, ease(t / TIP)), last.pos.y, ease(up));
      const back = ease((up - 0.22) / 0.78);
      const turn = lerp(YAW[top - 1], YAW[top - 1] + wrap(home - YAW[top - 1]), ease(t / (TIP * 1.7)));
      put(lerp(p0.x, last.pos.x, back), y, lerp(p0.z, last.pos.z, back), turn, lerp(lerp(-5 * RAD, dive, ease(t / TIP)), endPitch, ease((up - 0.15) / 0.85)));
    }

    const track = {
      x: soften(X, 0.2), y: soften(Y, 0.24), z: soften(Z, 0.2), yaw: calmTurns(YAW), pitch: soften(PITCH, 0.3),
      rooms: this._names(rooms), last: X.length - 1, seconds: (X.length - 1) / RATE, end: last.pos.distanceTo(last.middle),
    };
    // The roof goes at the first moment when nothing above the camera is on the screen.
    const half = (this.camera.persp.fov / 2 + 2) * RAD;
    let open = top;
    while (open < track.last && track.pitch[open] + half > 0) open += 1;
    track.open = open / RATE;
    track.inside = TOUR.arrive;
    // Doors on the way, and those of baths seen from a bedroom, are open before the camera gets there.
    track.doors = this.doors.map((d) => {
      let when = Infinity;
      for (let i = 0; i < top; i++) {
        if (Math.hypot(d.worldCenter.x - track.x[i], d.worldCenter.z - track.z[i]) < 1.15) { when = i / RATE; break; }
      }
      return { door: d, when: when - 1.25 };
    });
    return track;
  }

  /**
   * Which way to look at every step: along the way and at the rooms, but always where there is something
   * to see, never close at a wall or an open door. The best row of directions is found as a whole, so that
   * the camera starts to turn before a corner instead of after it.
   */
  _gaze(walk, stops, clearance, home) {
    const EVERY = 5; // stored positions between two decisions
    const WAYS = 40;
    const step = (2 * Math.PI) / WAYS;
    const see = (x, z, a) => {
      let d = 0.15;
      while (d < 6) {
        const free = clearance(x + Math.sin(a) * d, z + Math.cos(a) * d);
        if (free < 0.06) break;
        d += Math.max(0.08, free * 0.9);
      }
      return Math.min(6, d);
    };
    const nodes = [];
    for (let k = 0; k < walk.length; k += EVERY) {
      const p = walk[k];
      const ahead = walk[Math.min(walk.length - 1, k + Math.round(RATE * 0.9))];
      const moving = Math.hypot(ahead.x - p.x, ahead.z - p.z) > 0.2;
      const along = moving ? Math.atan2(ahead.x - p.x, ahead.z - p.z) : null;
      const depth = Array.from({ length: WAYS }, (_, i) => see(p.x, p.z, i * step));
      nodes.push(Array.from({ length: WAYS }, (_, i) => {
        const a = i * step;
        let open = 0;
        let close = 0;
        for (let j = -4; j <= 4; j++) {
          const d = depth[(i + j + WAYS) % WAYS];
          open += Math.min(d, 5) / 45;
          close += Math.max(0, 1.3 - d) / 9;
        }
        let good = open * 1.3 - close * 1.6;
        if (along !== null) good += 0.45 * Math.cos(a - along) - (Math.cos(a - along) < -0.2 ? 0.5 : 0);
        for (const o of stops) {
          const off = o.s - p.s;
          if (off < -0.6 || off > 1.6) continue;
          const at = Math.atan2(o.focus.x - p.x, o.focus.z - p.z);
          good += (OPEN_ROOMS.has(o.room.type) ? 1.6 : 6) * Math.exp(-((wrap(a - at) / 0.45) ** 2)) * (off < 0 ? 1 + off / 0.6 : 1 - off / 1.6);
        }
        return good;
      }));
    }
    // Best row of directions, a turn costing more the faster it is.
    const first = Math.round(((home % (2 * Math.PI)) + 2 * Math.PI) / step) % WAYS;
    let score = nodes[0].map((_, i) => (i === first ? 0 : -Infinity));
    const from = [];
    for (let n = 1; n < nodes.length; n++) {
      const back = new Int16Array(WAYS);
      score = nodes[n].map((good, i) => {
        let best = -Infinity;
        for (let t = -2; t <= 2; t++) {
          const was = (i - t + WAYS) % WAYS;
          const v = score[was] - 0.11 * t * t;
          if (v > best) [best, back[i]] = [v, t];
        }
        return best + good;
      });
      from.push(back);
    }
    let at = score.indexOf(Math.max(...score));
    const turns = [];
    for (let n = from.length - 1; n >= 0; n--) {
      const t = from[n][at];
      turns.unshift(t);
      at = (at - t + WAYS) % WAYS;
    }
    const rows = [first * step];
    for (const t of turns) rows.push(rows.at(-1) + t * step);
    return walk.map((_, k) => {
      const i = Math.min(rows.length - 1, Math.floor(k / EVERY));
      return lerp(rows[i], rows[Math.min(rows.length - 1, i + 1)], (k % EVERY) / EVERY);
    });
  }

  /** Rooms passed in less than half a second are not announced. */
  _names(rooms) {
    const out = rooms.slice();
    for (let i = 0; i < out.length;) {
      let j = i;
      while (j < out.length && rooms[j] === rooms[i]) j += 1;
      if (j - i < RATE * 0.5 && i > 0) for (let k = i; k < j; k++) out[k] = out[i - 1];
      i = j;
    }
    return out;
  }

  /** Fill `_pos` for this moment and return where to look. */
  _read(time) {
    const { track } = this;
    const at = clamp(time * RATE, 0, track.last);
    const i = Math.min(track.last - 1, Math.floor(at));
    const u = at - i;
    const mix = (row) => row[i] + (row[i + 1] - row[i]) * u;
    this._pos.set(mix(track.x), mix(track.y), mix(track.z));
    return { yaw: mix(track.yaw), pitch: mix(track.pitch) };
  }

  /** Call once a frame. Costs nothing unless something is moving. */
  update(dt) {
    if (this.state !== 'playing' && this._pace <= 0 && this.fade <= 0) return;
    const playing = this.state === 'playing';
    if (playing && this._cut) {
      this.fade = Math.min(1, this.fade + dt / FADE_SECONDS);
      if (this.fade < 1) return;
      this._cut = false;
      this._join = 1;
    } else this.fade = Math.max(0, this.fade - dt / FADE_SECONDS);

    this._pace = playing ? Math.min(1, this._pace + dt * 3) : Math.max(0, this._pace - dt * 4);
    if (this._pace <= 0) return;
    if (this._join < 1) this._join = Math.min(1, this._join + dt / this._joinSeconds);
    this.time = Math.min(this.track.seconds, this.time + dt * this._pace * ease(this._join));
    this._show();
    if (playing && this.time >= this.track.seconds) {
      this._pace = 0;
      this._set('ended');
    }
  }

  /** Put the camera, doors, roof and floors where they belong at this moment. */
  _show() {
    const { track, time } = this;
    let { yaw, pitch } = this._read(time);
    const left = 1 - ease(this._join);
    if (left > 0) {
      this._pos.addScaledVector(this._from.pos, left);
      yaw += this._from.yaw * left;
      pitch += this._from.pitch * left;
    }
    for (const d of track.doors) {
      if (d.door.isOpen || time < d.when) continue;
      d.door.isOpen = true;
      d.door.targetAngle = d.door.openAngle;
    }
    this.indoors = ease((time - track.inside + 0.9) / 1.3) * (1 - ease((time - track.open) / 1.2));
    if (time >= track.open) {
      if (!this.opened) {
        this.opened = true;
        this.onOpen?.();
      }
    }
    this._enter(time >= track.open ? null : track.rooms[Math.round(clamp(time * RATE, 0, track.last))]);
    // The point the user will turn around if they take over: the spot itself indoors, the house outside.
    const reach = this.standing ? 0.2 : Math.max(2, this._pos.distanceTo(this._middle));
    pitch = Math.min(-0.02, pitch);
    this._target.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(reach).add(this._pos);
    this.camera.place({ position: this._pos, target: this._target });
  }
}
