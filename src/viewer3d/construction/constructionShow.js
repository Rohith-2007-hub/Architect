/**
 * Directs the construction animation inside the viewer's own renderer, scene and camera:
 *   plan on paper -> blueprint -> foundation -> walls -> doors and windows -> roof
 *   -> the finished house rises through the model -> a slow turn that ends on the viewer's view.
 *
 * It follows the real generation job through `setServerStage` and `presentHouse`.
 */

import * as THREE from '../../vendor/three/three.module.js';
import { ConstructionTimeline, STAGES, serverNote } from './constructionTimeline.js';
import { buildConstructionModel } from './constructionModel.js';
import { createConstructionMeshes } from './constructionMeshes.js';
import { createPlanSheet } from './planSheet.js';
import { HouseReveal } from './houseReveal.js';
import { paintSky } from './skyBackdrop.js';

const BLUE = 0x2b5f88;
const HORIZON = 0x6b98b8;
const DAY_FOG = 0xdfe8ec;
const DEG = Math.PI / 180;
const FAR = 1e4;

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const lerp = (a, b, t) => a + (b - a) * t;
/** Natural start and stop. */
const ease = (t) => { const k = clamp01(t); return k * k * k * (k * (k * 6 - 15) + 10); };
const span = (t, a, b) => ease((t - a) / (b - a));
const rawSrgb = (hex) => new THREE.Color(hex).convertLinearToSRGB();

const ORBIT_S = 5.5;
const ORBIT_ARC = 56 * DEG;

export class ConstructionShow {
  /**
   * @param {object} o
   * @param {object} o.candidate plan as shown in 2D
   * @param {object} o.sceneData the same plan as exact 3D data
   * @param {THREE.WebGLRenderer} o.renderer
   * @param {THREE.Scene} o.scene
   * @param {THREE.DirectionalLight} o.sun
   * @param {object} o.camera the viewer's CameraController
   * @param {THREE.Box3} o.houseBox box the viewer will frame at the end
   * @param {() => object} o.finalView { azimuth, polar, margin, insetBottom } of the viewer's view
   * @param {string} o.unit
   * @param {boolean} o.still no camera or building motion (reduced motion, very slow device)
   * @param {boolean} o.mobile
   * @param {() => () => void} o.houseLights sets the lights as the finished house wants them; returns the way back
   * @param {(state: object) => void} o.onState called when the stage, note or paper colour changes
   */
  constructor(o) {
    Object.assign(this, o);
    this.timeline = new ConstructionTimeline(this.sceneData.floorCount);
    this.model = buildConstructionModel(this.sceneData, this.timeline.windows);
    const pb = this.sceneData.plot.bounds;
    this.plotBox = new THREE.Box3(new THREE.Vector3(pb.minXM, 0, pb.minZM), new THREE.Vector3(pb.maxXM, 0.1, pb.maxZM));

    this.fx = {
      uTime: { value: -1 },
      uCutY: { value: -FAR },
      uCutR: { value: 0 },
      uMid: { value: new THREE.Vector2(pb.cxM, pb.czM) },
      uSolid: { value: 1 },
      uPrint: { value: 1 },
      uEdges: { value: 0.62 },
      uPlan: { value: null },
      uPlanXf: { value: new THREE.Matrix3() },
      uDevelop: { value: -3 },
      uPlot: { value: new THREE.Vector4(pb.minXM, pb.minZM, pb.maxXM, pb.maxZM) },
      uQuiet: { value: 0 },
      uTrace: { value: 0 },
      uTraceFade: { value: 1 },
      uBlue: { value: rawSrgb(BLUE) },
      uHorizon: { value: rawSrgb(HORIZON) },
    };

    this.sheet = createPlanSheet({
      candidate: this.candidate,
      sceneData: this.sceneData,
      rooms: this.model.rooms,
      fx: this.fx,
      unit: this.unit,
      maxSize: this.mobile ? 2048 : 2560,
      anisotropy: Math.min(8, this.renderer.capabilities.getMaxAnisotropy()),
    });
    this.meshes = createConstructionMeshes(this.model, this.fx);
    this.meshes.group.visible = !this.still;
    this.scene.add(this.sheet.group, this.meshes.group);

    this.phase = 'build'; // 'build' | 'finish' | 'orbit' | 'done'
    this.clock = 0;
    this.phaseClock = 0;
    this.house = null;
    this.reveal = null;
    this.started = false;
    this.disposed = false;
    this.view = { az: 0, polar: 0.02, margin: 0.8, inset: 0.1, top: 0.1 };
    this._from = null;
    this._stateKey = '';
    this._done = new Promise((resolve) => { this._resolveDone = resolve; });
    this._day = 0;
    this._setDaylight(0, new THREE.Color(0xffffff));
    this._frame();
    // The first picture waits until the graphics chip is ready for it, so the page never does.
    this.preparing = true;
    this.sheet.ready.then(() => {
      if (this.disposed) return undefined;
      if (this.fx.uPlan.value) this.renderer.initTexture(this.fx.uPlan.value);
      return this.renderer.compileAsync(this.scene, this.camera.active);
    }).catch(() => {}).then(() => {
      this.preparing = false;
      this.started = true;
    });
  }

  setServerStage(stage, status) {
    this.serverStage = stage;
    this.serverStatus = status;
    this.timeline.setServerStage(stage);
  }

  /**
   * Hand over the loaded house. Resolves when the show is over and the scene holds only that house.
   */
  async presentHouse(root) {
    this.house = root;
    this.reveal = new HouseReveal(root, this.fx);
    await this.reveal.prepare(this.renderer, this.camera.active, this.scene, () => this.disposed || this.phase === 'done', this.houseLights);
    if (this.disposed) return;
    this.setServerStage('ready');
    this.timeline.setHouseReady();
    await this._done;
  }

  get canSkip() {
    return this.timeline.houseReady && this.phase !== 'done';
  }

  /** Nothing casts a new shadow while only the camera moves. */
  get shadowsMoving() {
    return this.phase === 'build' || this.phase === 'finish';
  }

  /** The finished house is on screen and may be turned by hand. */
  get houseShown() {
    return this.phase === 'orbit' || this.phase === 'done';
  }

  /** End now. The camera stays where it is so the viewer can glide on from there. */
  skip() {
    if (!this.canSkip) return;
    this._showHouse();
    this._end();
  }

  /** Called every frame. */
  update(dt) {
    if (this.disposed || this.phase === 'done' || !this.started) return;
    this.clock += dt;
    this.phaseClock += dt;
    if (this.still) this._updateStill();
    else if (this.phase === 'build') this._updateBuild(dt);
    else if (this.phase === 'finish') this._updateFinish();
    else if (this.phase === 'orbit') this._updateOrbit();
    if (this.phase !== 'done') this._report();
  }

  _enter(phase) {
    this.phase = phase;
    this.phaseClock = 0;
    this._from = { ...this.view };
  }

  _updateStill() {
    this.fx.uDevelop.value = FAR;
    this._setDaylight(0, new THREE.Color(HORIZON));
    if (this.timeline.houseReady) {
      this._showHouse();
      this._end();
    }
  }

  _updateBuild(dt) {
    const tl = this.timeline;
    const w = tl.windows;
    tl.advance(dt);
    const t = tl.t;
    const fx = this.fx;
    fx.uTime.value = t;
    const develop = clamp01((t - 0.7) / 2.4);
    fx.uDevelop.value = develop < 1 ? lerp(-3, 60, develop ** 2.2) : FAR;
    fx.uTrace.value = clamp01((t - 1.5) / 2.6);
    fx.uTraceFade.value = 1 - span(t, w.foundation.start + 0.2, w.foundation.end);
    fx.uQuiet.value = span(t, w.foundation.start - 0.6, w.foundation.end);
    this._setDaylight(0, new THREE.Color(0xffffff).lerp(new THREE.Color(HORIZON), clamp01((t - 1.2) / 1.6)));

    // Goals for the camera; the view follows them softly, so a change of stage never jerks.
    const tilt = span(t, 2.3, w.foundation.end + 0.6);
    const turned = Math.max(0, this.clock - 2.3);
    const wallsUp = clamp01((t - w.walls.start) / (w.walls.end - w.walls.start));
    const roof = clamp01((t - w.roof.start) / (w.roof.end - w.roof.start));
    const goal = {
      az: Math.sin((turned * Math.PI * 2) / 58) * 46 * DEG * tilt,
      polar: lerp(0.02, lerp(50, 57, wallsUp) * DEG, tilt) - 5 * DEG * roof,
      margin: lerp(lerp(0.80, 0.86, clamp01(t / 3)), 0.88, tilt),
      // On a tall screen the caption would sit on the drawing's own title.
      inset: lerp(this.camera.aspect < 0.9 ? 0.24 : 0.11, 0.11, tilt),
      top: lerp(0.1, lerp(2.2, this.houseBox.max.y, Math.max(wallsUp, roof)), tilt),
    };
    const follow = 1 - Math.exp(-dt * 2.4);
    for (const k of Object.keys(goal)) this.view[k] += (goal[k] - this.view[k]) * follow;
    this._frame();

    if (tl.done) this._startFinish();
  }

  _startFinish() {
    this._enter('finish');
    const box = new THREE.Box3().setFromObject(this.house);
    this.houseTop = box.max.y + 0.2;
    this.finishLength = 3.8 + 1.1 * (this.sceneData.floorCount - 1);
    this.reveal.shown = true;
    this.house.visible = true;
  }

  /** The finished house rises through the model, floor by floor, open to the sky as it goes. */
  _updateFinish() {
    const s = this.phaseClock;
    const len = this.finishLength;
    const fx = this.fx;
    fx.uSolid.value = 1 - span(s, 0, 0.9);
    this.meshes.parts.visible = fx.uSolid.value > 0.002;
    fx.uCutR.value = lerp(0, 130, Math.pow(clamp01((s - 0.15) / 2.2), 2.4));
    fx.uCutY.value = lerp(-0.25, this.houseTop, clamp01((s - 0.35) / (len - 0.35)) ** 1.25);
    fx.uEdges.value = 0.62 * (1 - span(s, len - 0.8, len));
    // One set of shadows hands over to the other in the dark moment between them.
    const dip = Math.abs(s - 0.85) / 0.75;
    this.sun.shadow.intensity = clamp01(dip);
    if (s > 0.85) this.meshes.parts.castShadow = false;
    this.sheet.shadowMat.opacity = 0.34 * (1 - span(s, 0.2, 1.4));
    this._setDaylight(span(s, 0.5, 2.6), new THREE.Color(HORIZON));

    const final = this.finalView();
    const k = span(s, 0, len * 0.72);
    this.view.az = lerp(this._from.az, final.azimuth - ORBIT_ARC, k);
    this.view.polar = lerp(this._from.polar, 41 * DEG, k);
    this.view.margin = lerp(this._from.margin, 0.9, k);
    this.view.top = lerp(this._from.top, this.houseBox.max.y, k);
    this._frame();

    if (s >= len) {
      this._showHouse();
      this._enter('orbit');
    }
  }

  /** A slow turn round the finished house that stops exactly on the viewer's own view. */
  _updateOrbit() {
    const k = ease(this.phaseClock / ORBIT_S);
    const final = this.finalView();
    this.view.az = lerp(this._from.az, final.azimuth, k);
    this.view.polar = lerp(this._from.polar, final.polar, k);
    this.view.margin = lerp(this._from.margin, final.margin, k);
    this.view.inset = lerp(this._from.inset, final.insetBottom, k);
    this.view.top = this.houseBox.max.y;
    this._frame({ ...final, share: k });
    if (this.phaseClock >= ORBIT_S) this._end();
  }

  /** Whole house visible with its own materials; everything of the show gone from the scene. */
  _showHouse() {
    if (this._houseShown) return;
    this._houseShown = true;
    this.fx.uCutY.value = FAR;
    this.fx.uCutR.value = FAR;
    this.reveal.finish();
    this.reveal.shown = true;
    this.house.visible = true;
    this.sun.shadow.intensity = 1;
    this.houseLights?.();
    this._setDaylight(1);
    this._removeModel();
  }

  _removeModel() {
    if (!this.sheet) return;
    this.scene.remove(this.sheet.group, this.meshes.group);
    this.sheet.dispose();
    this.meshes.dispose();
    this.sheet = null;
    this.meshes = null;
  }

  _end() {
    this.phase = 'done';
    this._resolveDone();
  }

  _setDaylight(t, from = null) {
    const key = `${t.toFixed(3)}${from ? from.getHexString() : ''}`;
    if (key === this._skyKey) return;
    this._skyKey = key;
    paintSky(this.scene.background, from, t);
    const day = new THREE.Color(DAY_FOG);
    this.scene.fog.color.copy(from ? from.clone().lerp(day, t) : day);
  }

  /** Put the camera where `view` says, fitting the plot to the screen; `last` is the viewer's own view, blended in by `share`. */
  _frame(last = null) {
    const v = this.view;
    const box = this.plotBox.clone();
    box.max.y = v.top;
    // Seen from straight above, leave room for the drawing's own road and title.
    const flat = clamp01(1 - v.polar / (35 * DEG));
    box.expandByVector(new THREE.Vector3(1.2 * flat, 0, 1.2 * flat));
    const pose = this.camera.poseForDirection(box, this.sceneData.facing, v.az, v.polar, { margin: v.margin, insetBottom: v.inset });
    if (last?.points) {
      const own = this.camera.poseForDirection(this.houseBox, this.sceneData.facing, v.az, v.polar, { ...last, margin: v.margin, insetBottom: v.inset });
      pose.position.lerp(own.position, last.share);
      pose.target.lerp(own.target, last.share);
    }
    this.camera.place(pose);
  }

  _report() {
    const tl = this.timeline;
    let id = tl.stageId;
    let note = serverNote(this.serverStage, this.serverStatus);
    if (this.phase === 'finish') { id = 'finishes'; note = 'Floors, paint, doors and furniture'; }
    if (this.phase === 'orbit') { id = 'reveal'; note = 'Drag to turn it yourself'; }
    let title = STAGES.find((s) => s.id === id).title;
    if (this.still) title = 'Building your house';
    else if (id === 'walls' && this.sceneData.floorCount > 1) {
      title = `Raising the ${this.sceneData.floors[tl.wallFloor].floorName.toLowerCase()} walls`;
    }
    const onBlue = this.phase === 'build' && (this.still || tl.t > 1.9);
    const state = { id: this.still ? null : id, title, note, paper: this.phase === 'build' && !onBlue, canSkip: this.canSkip };
    const key = JSON.stringify(state);
    if (key === this._stateKey) return;
    this._stateKey = key;
    this.onState?.(state);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (!this._houseShown) this.reveal?.finish();
    this._removeModel();
    this._resolveDone();
  }
}
