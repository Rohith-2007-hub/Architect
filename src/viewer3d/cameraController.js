/**
 * CameraController — manages Perspective & Orthographic cameras, OrbitControls,
 * smooth preset transitions (respecting true road-facing cardinal orientation),
 * zoom/fit/reset, and 360° continuous orbit inspection.
 */

import * as THREE from '../vendor/three/three.module.js';
import { OrbitControls } from '../vendor/three/controls/OrbitControls.js';

export class CameraController {
  constructor(domElement, width, height) {
    this.domElement = domElement;
    this.aspect = Math.max(0.2, width / Math.max(1, height));
    this.mode = 'perspective'; // 'perspective' | 'orthographic'
    this.orthoHalfH = 12;

    this.persp = new THREE.PerspectiveCamera(45, this.aspect, 0.18, 220);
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

  setFov(fovDeg) {
    const next = THREE.MathUtils.clamp(Number(fovDeg) || 45, 32, 85);
    if (Math.abs(this.persp.fov - next) < 0.01) return;
    this.persp.fov = next;
    this.persp.updateProjectionMatrix();
  }

  setInteriorLimits(isInterior) {
    if (isInterior) {
      this.setFov(62); // comfortable natural human-eye perspective (zero fisheye or tunnel zoom)
      this.controls.minDistance = 0.05;
      this.controls.maxDistance = 0.25;
      this.controls.maxPolarAngle = Math.PI * 0.92;
      this.controls.minPolarAngle = Math.PI * 0.08;
      this.controls.enablePan = false;
      this.controls.rotateSpeed = -0.34; // calm controlled interior look-around drag
    } else {
      this.setFov(45); // crisp architectural exterior/cutaway perspective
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
   */
  goToPreset(preset, box, facing = 'south', instant = false, fitFactor = 1.38) {
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z, 2.0);
    const fovRad = THREE.MathUtils.degToRad(this.persp.fov);
    const vTan = Math.tan(fovRad / 2);
    // Keep desktop framing unchanged while ensuring portrait phones do not clip left/right
    const effTan = Math.min(vTan, vTan * Math.max(0.45, this.aspect));
    const fitDist = (maxDim / (2 * effTan)) * fitFactor;

    // Front unit vector points FROM house center TOWARD road!
    const frontVecMap = {
      north: new THREE.Vector3(0, 0, -1),
      south: new THREE.Vector3(0, 0, 1),
      east: new THREE.Vector3(1, 0, 0),
      west: new THREE.Vector3(-1, 0, 0),
    };
    const fVec = (frontVecMap[facing] || frontVecMap.south).clone();
    const rightVec = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), fVec).normalize();

    const pos = new THREE.Vector3();
    const target = center.clone();
    let orthoH = Math.max(size.y, size.x, size.z) * 0.65;

    switch (preset) {
      case 'front':
        pos.copy(center).addScaledVector(fVec, fitDist).add(new THREE.Vector3(0, maxDim * 0.22, 0));
        break;
      case 'back':
        pos.copy(center).addScaledVector(fVec, -fitDist).add(new THREE.Vector3(0, maxDim * 0.22, 0));
        break;
      case 'left':
        pos.copy(center).addScaledVector(rightVec, -fitDist).add(new THREE.Vector3(0, maxDim * 0.22, 0));
        break;
      case 'right':
        pos.copy(center).addScaledVector(rightVec, fitDist).add(new THREE.Vector3(0, maxDim * 0.22, 0));
        break;
      case 'top':
        pos.copy(center).add(new THREE.Vector3(0, fitDist * 1.18, 0.05));
        orthoH = Math.max(size.x, size.z) * 0.62;
        break;
      case 'iso':
      default:
        // Three-quarter architectural hero shot facing road corner!
        pos.copy(center)
          .addScaledVector(fVec, fitDist * 0.78)
          .addScaledVector(rightVec, fitDist * 0.62)
          .add(new THREE.Vector3(0, fitDist * 0.56, 0));
        break;
    }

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

  zoomBy(factor) {
    this._tween = null;
    if (this.mode === 'orthographic') {
      this.orthoHalfH = THREE.MathUtils.clamp(this.orthoHalfH * factor, 1.5, 65);
      this._updateOrthoFrustum();
      return;
    }
    const dir = this.active.position.clone().sub(this.controls.target);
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
    const dir = new THREE.Vector3();
    this.active.getWorldDirection(dir);
    // Compass rotation so North (-Z) points UP (0 deg) when looking toward -Z
    return THREE.MathUtils.radToDeg(Math.atan2(dir.x, -dir.z));
  }

  dispose() {
    this.controls.removeEventListener('start', this._onTweenCancel);
    this.controls.dispose();
  }
}
