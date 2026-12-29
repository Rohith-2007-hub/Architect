/**
 * CameraController — manages Perspective & Orthographic cameras, OrbitControls,
 * smooth preset transitions (respecting true road-facing cardinal orientation),
 * zoom/fit/reset, and 360° continuous orbit inspection.
 */

import * as THREE from '../vendor/three/three.module.js';
import { OrbitControls } from '../vendor/three/controls/OrbitControls.js';
import { LABEL_LAYER } from './roomLabels.js';

/** Field of view in degrees, set by the slider and used by every perspective view. */
export const FOV = Object.freeze({ min: 75, max: 85, initial: 80 });

/** The plot that the usual view was made for: 25 x 40 ft. Larger plots are shown larger. */
const USUAL_PLOT_SQFT = 1000;

/** How the finished house is first seen: the larger the plot, the closer and the more of its long side in view. */
export function houseView(sceneData, aspect) {
  const { widthFt, lengthFt } = sceneData.plot;
  const larger = THREE.MathUtils.clamp((Math.sqrt((widthFt * lengthFt) / USUAL_PLOT_SQFT) - 1) / 0.75, 0, 1) ** 0.7;
  const mix = (usual, large) => usual + (large - usual) * larger;
  // Turn a tall phone screen towards the front, where the plot looks narrower and so larger.
  const portrait = aspect < 0.9;
  const azimuth = THREE.MathUtils.degToRad(portrait ? 21.7 : mix(38.5, 55));
  return {
    azimuth,
    polar: THREE.MathUtils.degToRad(portrait ? 53.5 : 65.2),
    frontFactor: Math.cos(azimuth),
    sideFactor: Math.sin(azimuth),
    elevFactor: portrait ? 0.74 : 0.462,
    exactFit: true,
    margin: portrait ? mix(0.86, 1.02) : mix(0.88, 1),
    insetBottom: portrait ? 0.07 : mix(0.05, -0.08),
  };
}

/** Corners of what really stands on the plot: compound wall, porch slab, house and stair cover. */
export function houseOutline(sceneData, box) {
  const { envelope, plot, externalStair, floors } = sceneData;
  const corners = (b, y) => [[b.minXM, b.minZM], [b.maxXM, b.minZM], [b.minXM, b.maxZM], [b.maxXM, b.maxZM]].map(([x, z]) => new THREE.Vector3(x, y, z));
  const roof = envelope.totalHeightM || box.max.y - 1.9;
  const porch = Math.min(roof, floors[0].baseElevM + floors[0].floorToFloorM + 1);
  return [
    ...corners(plot.bounds, 0), ...corners(plot.bounds, plot.compoundWallHeightM || 1.5),
    ...[envelope.outerBounds, envelope.upperOuterBounds, envelope.frontWingOuterBounds].filter(Boolean).flatMap((b) => corners(b, roof)),
    ...(envelope.frontCeilingSlab?.outerBoundsList || []).flatMap((b) => corners(b, porch)),
    ...(sceneData.floorCount > 1 ? envelope.frontCeilingSlab?.upperOuterBoundsList || [] : []).flatMap((b) => corners(b, roof)),
    ...(externalStair?.outerBounds ? corners(externalStair.outerBounds, box.max.y) : corners(envelope.outerBounds, box.max.y)),
  ];
}

/**
 * Camera depth and sideways place that make `points`, seen along `-dir`, fill the screen up to `margin`,
 * less the `insetTop` / `insetBottom` fractions covered by controls.
 */
export function fitPoints(points, dir, fov, aspect, { margin = 0.94, insetTop = 0, insetBottom = 0 } = {}) {
  const right = new THREE.Vector3(dir.z, 0, -dir.x).normalize();
  const up = new THREE.Vector3().crossVectors(dir, right);
  const vTan = Math.tan(THREE.MathUtils.degToRad(fov) / 2);
  const xLim = vTan * aspect * margin;
  const yTop = vTan * (1 - 2 * insetTop) * margin;
  const yBot = -vTan * (1 - 2 * insetBottom) * margin;
  const pts = points.map((v) => [v.dot(right), v.dot(up), v.dot(dir)]);
  // A point is inside a screen edge when |offset| <= limit * depth. The tightest pair of points
  // on opposite edges fixes both the camera depth and its sideways position on each axis.
  const solve = (k, lo, hi) => {
    const a = Math.max(...pts.map((p) => p[k] + hi * p[2]));
    const b = Math.min(...pts.map((p) => p[k] + lo * p[2]));
    return { depth: (a - b) / (hi - lo), at: (d) => ((a - hi * d) + (b - lo * d)) / 2 };
  };
  const h = solve(0, -xLim, xLim);
  const v = solve(1, yBot, yTop);
  const depth = Math.max(h.depth, v.depth);
  return { depth, position: right.multiplyScalar(h.at(depth)).addScaledVector(up, v.at(depth)).addScaledVector(dir, depth) };
}

export class CameraController {
  constructor(domElement, width, height, fov = FOV.initial) {
    this.domElement = domElement;
    this.aspect = Math.max(0.2, width / Math.max(1, height));
    this.mode = 'perspective'; // 'perspective' | 'orthographic'
    this.orthoHalfH = 12;

    this.persp = new THREE.PerspectiveCamera(THREE.MathUtils.clamp(fov, FOV.min, FOV.max), this.aspect, 0.35, 180);
    this.persp.position.set(18, 14, 22);

    this.ortho = new THREE.OrthographicCamera(
      -this.orthoHalfH * this.aspect,
      this.orthoHalfH * this.aspect,
      this.orthoHalfH,
      -this.orthoHalfH,
      -200,
      400
    );
    this.ortho.position.copy(this.persp.position);

    // Room names live on a layer of their own (roomLabels.js).
    this.persp.layers.enable(LABEL_LAYER);
    this.ortho.layers.enable(LABEL_LAYER);

    this.active = this.persp;
    this.controls = new OrbitControls(this.active, domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.minDistance = 0.35;
    this.controls.maxDistance = 120;
    this.controls.autoRotateSpeed = 1.6;

    this._tween = null;
    this._onTweenCancel = () => { this._tween = null; };
    this.controls.addEventListener('start', this._onTweenCancel);

    // Pre-allocated scratch vectors to avoid per-frame allocations
    this._tmpDir = new THREE.Vector3();
    this._tmpCenter = new THREE.Vector3();
    this._tmpSize = new THREE.Vector3();
    this._tmpFront = new THREE.Vector3();
    this._tmpRight = new THREE.Vector3();
    this._tmpPos = new THREE.Vector3();
    this._tmpTarget = new THREE.Vector3();
    this._upVec = new THREE.Vector3(0, 1, 0);
  }

  resize(width, height) {
    this.aspect = Math.max(0.2, width / Math.max(1, height));
    this.persp.aspect = this.aspect;
    this.persp.updateProjectionMatrix();
    this._updateOrthoFrustum();
  }

  _updateOrthoFrustum() {
    this.ortho.left = -this.orthoHalfH * this.aspect;
    this.ortho.right = this.orthoHalfH * this.aspect;
    this.ortho.top = this.orthoHalfH;
    this.ortho.bottom = -this.orthoHalfH;
    this.ortho.updateProjectionMatrix();
  }

  setProjection(mode) {
    if (mode === this.mode) return;
    const prevPos = this.active.position.clone();
    const prevTarget = this.controls.target.clone();
    const prevAuto = this.controls.autoRotate;
    const prevMaxPolar = this.controls.maxPolarAngle;

    if (mode === 'orthographic') {
      const dist = prevPos.distanceTo(prevTarget);
      this.orthoHalfH = Math.max(2.0, dist * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2)));
      this._updateOrthoFrustum();
      this.ortho.position.copy(prevPos);
      this.active = this.ortho;
    } else {
      this.persp.position.copy(prevPos);
      this.active = this.persp;
    }

    this.mode = mode;
    this.controls.object = this.active;
    this.controls.target.copy(prevTarget);
    this.controls.autoRotate = prevAuto;
    this.controls.maxPolarAngle = prevMaxPolar;
    this.controls.update();
  }

  setAutoRotate(on) {
    this.controls.autoRotate = Boolean(on);
  }

  /** Changes only the lens: the camera stays where it is, so the picture never jumps. */
  setFov(fovDeg) {
    const next = THREE.MathUtils.clamp(Number(fovDeg) || FOV.initial, FOV.min, FOV.max);
    if (Math.abs(this.persp.fov - next) < 0.01) return;
    this.persp.fov = next;
    this.persp.updateProjectionMatrix();
  }

  setInteriorLimits(isInterior) {
    if (isInterior) {
      this.controls.minDistance = 0.05;
      this.controls.maxDistance = 0.25;
      this.controls.maxPolarAngle = Math.PI * 0.92;
      this.controls.minPolarAngle = Math.PI * 0.08;
      this.controls.enablePan = false;
      this.controls.rotateSpeed = -0.34; // calm controlled interior look-around drag
    } else {
      this.controls.minDistance = 0.4;
      this.controls.maxDistance = 120;
      this.controls.maxPolarAngle = Math.PI * 0.495;
      this.controls.minPolarAngle = 0.02;
      this.controls.enablePan = true;
      this.controls.rotateSpeed = 0.65;
    }
  }

  /**
   * Smoothly transition camera position & target.
   */
  transitionTo(pos, target, durationMs = 520, orthoHalfH = null) {
    this._tween = {
      startTime: performance.now(),
      durationMs,
      fromPos: this.active.position.clone(),
      toPos: pos.clone(),
      fromTarget: this.controls.target.clone(),
      toTarget: target.clone(),
      fromOrtho: this.orthoHalfH,
      toOrtho: orthoHalfH ?? this.orthoHalfH,
    };
  }

  /**
   * Compute canonical camera preset relative to a bounding box & house road-facing direction.
   * Defaults to a classic low architectural three-quarter exterior view framing facade,
   * entrance door, porch/car, windows, staircase, and roof without a steep rooftop angle.
   */
  goToPreset(preset, box, facing = 'south', instant = false, fitFactor = 1.24, opts = {}) {
    const center = this._tmpCenter;
    const size = this._tmpSize;
    box.getCenter(center);
    box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z, 2.0);
    const fovRad = THREE.MathUtils.degToRad(this.persp.fov);
    const vTan = Math.tan(fovRad / 2);
    // Keep desktop framing unchanged while ensuring portrait phones do not clip left/right
    const effTan = Math.min(vTan, vTan * Math.max(0.45, this.aspect));
    let fitDist = (maxDim / (2 * effTan)) * fitFactor;
    if (preset === 'iso') {
      // A three-quarter view sees the box corner-on, so fit its diagonal silhouette.
      const wide = (size.x + size.z) * 0.72;
      const hTan = vTan * Math.max(0.42, this.aspect);
      fitDist = Math.max(wide / (2 * hTan), (size.y + wide * 0.32) / (2 * vTan)) * fitFactor + wide * 0.18;
    }

    // Front unit vector points FROM house center TOWARD road!
    const fVec = this._tmpFront;
    if (facing === 'north') fVec.set(0, 0, -1);
    else if (facing === 'east') fVec.set(1, 0, 0);
    else if (facing === 'west') fVec.set(-1, 0, 0);
    else fVec.set(0, 0, 1);

    const rightVec = this._tmpRight.crossVectors(this._upVec, fVec).normalize();

    const pos = this._tmpPos;
    const target = this._tmpTarget.copy(center);
    const targetYFrac = Number.isFinite(opts.targetYFrac) ? opts.targetYFrac : 0.36;
    const elevFactor = Number.isFinite(opts.elevFactor) ? opts.elevFactor : 0.34;
    let orthoH = Math.max(size.y, size.x, size.z) * 0.65;

    switch (preset) {
      case 'front':
        target.y = box.min.y + size.y * 0.42;
        pos.copy(target).addScaledVector(fVec, fitDist);
        pos.y = Math.max(box.min.y + 1.2, target.y + maxDim * 0.16);
        break;
      case 'back':
        target.y = box.min.y + size.y * 0.42;
        pos.copy(target).addScaledVector(fVec, -fitDist);
        pos.y = Math.max(box.min.y + 1.2, target.y + maxDim * 0.16);
        break;
      case 'left':
        target.y = box.min.y + size.y * 0.42;
        pos.copy(target).addScaledVector(rightVec, -fitDist);
        pos.y = Math.max(box.min.y + 1.2, target.y + maxDim * 0.16);
        break;
      case 'right':
        target.y = box.min.y + size.y * 0.42;
        pos.copy(target).addScaledVector(rightVec, fitDist);
        pos.y = Math.max(box.min.y + 1.2, target.y + maxDim * 0.16);
        break;
      case 'top':
        pos.copy(center);
        pos.y += fitDist * 1.18;
        pos.z += 0.05;
        orthoH = Math.max(size.x, size.z) * 0.62;
        break;
      case 'iso':
      default:
        // Classic architectural three-quarter exterior shot facing the front road corner
        target.y = box.min.y + size.y * targetYFrac;
        pos.copy(target)
          .addScaledVector(fVec, fitDist * (opts.frontFactor ?? 0.78))
          .addScaledVector(rightVec, fitDist * (opts.sideFactor ?? 0.62));
        pos.y = Math.max(box.min.y + 1.2, target.y + fitDist * elevFactor);
        break;
    }

    if (opts.exactFit) this._fitBoxExactly(box, pos, target, opts);

    if (instant) {
      this._tween = null;
      this.active.position.copy(pos);
      this.controls.target.copy(target);
      this.orthoHalfH = orthoH;
      this._updateOrthoFrustum();
      this.controls.update();
    } else {
      this.transitionTo(pos, target, 540, orthoH);
    }
  }

  /**
   * Keep the viewing direction but slide the camera until the box, or `opts.points` on it, fills the
   * clear part of the screen on any aspect ratio (see fitPoints).
   */
  _fitBoxExactly(box, pos, target, opts = {}) {
    const dir = pos.clone().sub(target).normalize();
    const { min: a, max: b } = box;
    const points = opts.points || [a.x, b.x].flatMap((x) => [a.y, b.y].flatMap((y) => [a.z, b.z].map((z) => new THREE.Vector3(x, y, z))));
    const { depth, position } = fitPoints(points, dir, this.persp.fov, this.aspect, opts);
    pos.copy(position);
    // Orbit around the point the camera looks at, at the depth of the house centre.
    const centreDepth = depth - box.getCenter(new THREE.Vector3()).dot(dir);
    target.copy(pos).addScaledVector(dir, -centreDepth);
  }

  /**
   * Camera pose that fits `box` seen from `azimuth` (0 = from the road, growing to the right) and
   * `polar` (0 = straight down), both in radians.
   */
  poseForDirection(box, facing, azimuth, polar, opts) {
    const front = { north: [0, -1], east: [1, 0], west: [-1, 0] }[facing] || [0, 1];
    const f = Math.cos(azimuth) * Math.sin(polar);
    const r = Math.sin(azimuth) * Math.sin(polar);
    const target = box.getCenter(new THREE.Vector3());
    const position = target.clone().add(new THREE.Vector3(
      front[0] * f + front[1] * r, Math.cos(polar), front[1] * f - front[0] * r
    ));
    this._fitBoxExactly(box, position, target, opts);
    return { position, target };
  }

  /** Put the camera somewhere at once. */
  place({ position, target }) {
    this._tween = null;
    this.active.position.copy(position);
    this.controls.target.copy(target);
    this.active.lookAt(target);
  }

  /** Rise, without turning, until the camera looks into rooms that have just lost their roof. */
  lookInside(polar = 0.62) {
    const off = this.active.position.clone().sub(this.controls.target);
    const s = new THREE.Spherical().setFromVector3(off);
    if (s.phi <= polar + 0.12) return;
    s.phi = polar;
    this.transitionTo(off.setFromSpherical(s).add(this.controls.target), this.controls.target, 900);
  }

  zoomBy(factor) {
    this._tween = null;
    if (this.mode === 'orthographic') {
      this.orthoHalfH = THREE.MathUtils.clamp(this.orthoHalfH * factor, 1.5, 65);
      this._updateOrthoFrustum();
      return;
    }
    const dir = this._tmpDir.copy(this.active.position).sub(this.controls.target);
    const nextLen = THREE.MathUtils.clamp(dir.length() * factor, this.controls.minDistance, this.controls.maxDistance);
    dir.setLength(nextLen);
    this.active.position.copy(this.controls.target).add(dir);
    this.controls.update();
  }

  update() {
    if (this._tween) {
      const elapsed = performance.now() - this._tween.startTime;
      const tRaw = Math.min(1, elapsed / this._tween.durationMs);
      // Cubic ease-out
      const t = 1 - Math.pow(1 - tRaw, 3);
      this.active.position.lerpVectors(this._tween.fromPos, this._tween.toPos, t);
      this.controls.target.lerpVectors(this._tween.fromTarget, this._tween.toTarget, t);
      if (this.mode === 'orthographic') {
        this.orthoHalfH = THREE.MathUtils.lerp(this._tween.fromOrtho, this._tween.toOrtho, t);
        this._updateOrthoFrustum();
      }
      if (tRaw >= 1) this._tween = null;
    }
    this.controls.update();
  }

  getHeadingDegrees() {
    this.active.getWorldDirection(this._tmpDir);
    // Compass rotation so North (-Z) points UP (0 deg) when looking toward -Z
    return THREE.MathUtils.radToDeg(Math.atan2(this._tmpDir.x, -this._tmpDir.z));
  }

  dispose() {
    this.controls.removeEventListener('start', this._onTweenCancel);
    this.controls.dispose();
  }
}
