/**
 * WalkthroughController — first-person whole-house walkthrough with:
 *   - Human eye-level camera (1.65 m above active floor/stair tread)
 *   - WASD / Arrow keyboard movement
 *   - Drag mouse-look (works reliably everywhere without forced pointer lock!)
 *     AND optional pointer-lock click inside canvas
 *   - Real cylinder-vs-AABB solid wall collision (walks straight through open doors!)
 *   - Real staircase floor-to-floor vertical elevation climbing across G, G+1, and G+2!
 */

import * as THREE from '../vendor/three/three.module.js';

export class WalkthroughController {
  constructor(camera, domElement, sceneData, houseBuild) {
    this.camera = camera;
    this.domElement = domElement;
    this.sceneData = sceneData;
    this.house = houseBuild;

    this.active = false;
    this.eyeHeight = 1.62;
    this.radius = 0.24;
    this.speed = 3.2; // m/s brisk walk
    this.yaw = 0;
    this.pitch = 0;
    this.footY = 0;

    this._keys = new Set();
    this._moveVec = { strafe: 0, fwd: 0 };
    this._dragging = false;
    this._lookPointerId = null;
    this._lastX = 0;
    this._lastY = 0;
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');

    this._onKeyDown = (e) => {
      if (!this.active) return;
      this._keys.add(e.code);
    };
    this._onKeyUp = (e) => {
      this._keys.delete(e.code);
    };
    this._onPointerDown = (e) => {
      if (!this.active) return;
      if (e.pointerType !== 'touch' && e.button !== 0) return;
      if (this._lookPointerId !== null) return;
      this._dragging = true;
      this._lookPointerId = e.pointerId;
      this._lastX = e.clientX;
      this._lastY = e.clientY;
      this.domElement.setPointerCapture?.(e.pointerId);
    };
    this._onPointerMove = (e) => {
      if (!this.active) return;
      if (document.pointerLockElement === this.domElement) {
        this.yaw -= e.movementX * 0.0024;
        this.pitch = THREE.MathUtils.clamp(this.pitch - e.movementY * 0.0024, -1.25, 1.25);
        this._syncCamera();
      } else if (this._dragging && e.pointerId === this._lookPointerId) {
        const dx = e.clientX - this._lastX;
        const dy = e.clientY - this._lastY;
        this._lastX = e.clientX;
        this._lastY = e.clientY;
        const sens = e.pointerType === 'touch' ? 0.0052 : 0.004;
        this.yaw -= dx * sens;
        this.pitch = THREE.MathUtils.clamp(this.pitch - dy * sens, -1.25, 1.25);
        this._syncCamera();
      }
    };
    this._onPointerUp = (e) => {
      if (e.pointerId === this._lookPointerId) {
        this._dragging = false;
        this._lookPointerId = null;
        if (this.domElement.hasPointerCapture?.(e.pointerId)) {
          this.domElement.releasePointerCapture?.(e.pointerId);
        }
      }
    };
  }

  setMoveVector(strafe = 0, fwd = 0) {
    this._moveVec.strafe = THREE.MathUtils.clamp(Number(strafe) || 0, -1, 1);
    this._moveVec.fwd = THREE.MathUtils.clamp(Number(fwd) || 0, -1, 1);
  }

  enter(startRoom = null) {
    this.active = true;
    this._keys.clear();
    // Save exterior FOV and switch to natural wide human-eye interior FOV (72°)
    this._prevFov = this.camera.fov || 45;
    this.camera.fov = 72;
    this.camera.near = 0.08;
    this.camera.updateProjectionMatrix();
    const fl0 = this.sceneData.floors[0];
    if (startRoom) {
      const p = startRoom.parts.find((x) => !x.isExtension) || startRoom.parts[0];
      this.footY = startRoom.baseElevM;
      this.camera.position.set(p.bounds.cxM, this.footY + this.eyeHeight, p.bounds.czM);
    } else if (this.sceneData.mainEntrance) {
      // Spawn just INSIDE the main entrance facing into the house!
      const me = this.sceneData.mainEntrance;
      const into = {
        north: { x: 0, z: 1.15, yaw: Math.PI },
        south: { x: 0, z: -1.15, yaw: 0 },
        east: { x: -1.15, z: 0, yaw: Math.PI / 2 },
        west: { x: 1.15, z: 0, yaw: -Math.PI / 2 },
      }[me.side] || { x: 0, z: -1.15, yaw: 0 };
      this.footY = fl0.baseElevM;
      this.camera.position.set(me.cxM + into.x, this.footY + this.eyeHeight, me.czM + into.z);
      this.yaw = into.yaw;
      this.pitch = 0.0;
    } else {
      const r0 = fl0.rooms[0];
      this.footY = fl0.baseElevM;
      this.camera.position.set(r0.bbox.cxM, this.footY + this.eyeHeight, r0.bbox.czM);
      this.yaw = 0;
      this.pitch = 0;
    }

    this._syncCamera();
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    this.domElement.addEventListener('pointerdown', this._onPointerDown);
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    window.addEventListener('pointercancel', this._onPointerUp);
  }

  exit() {
    this.active = false;
    this._dragging = false;
    this._lookPointerId = null;
    this._keys.clear();
    this._moveVec.strafe = 0;
    this._moveVec.fwd = 0;
    if (this._prevFov) {
      this.camera.fov = this._prevFov;
      this.camera.updateProjectionMatrix();
    }
    if (document.pointerLockElement === this.domElement) {
      document.exitPointerLock?.();
    }
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    this.domElement.removeEventListener('pointerdown', this._onPointerDown);
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    window.removeEventListener('pointercancel', this._onPointerUp);
  }

  _syncCamera() {
    this._euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(this._euler);
  }

  /**
   * Sample valid floor / stair height at (x, z) nearest to current footY.
   */
  _sampleSupportY(x, z, curFootY) {
    // 1. Check external staircase flights & landings first
    const zones = this.house.stairWalkZones || [];
    let bestY = null;
    let bestDelta = 1.15;

    for (const zInfo of zones) {
      if (x < zInfo.minX - 0.15 || x > zInfo.maxX + 0.15 || z < zInfo.minZ - 0.15 || z > zInfo.maxZ + 0.15) continue;
      let y = zInfo.yStart;
      if (zInfo.direction === 'south') {
        const t = THREE.MathUtils.clamp((z - zInfo.minZ) / Math.max(0.01, zInfo.maxZ - zInfo.minZ), 0, 1);
        y = THREE.MathUtils.lerp(zInfo.yStart, zInfo.yEnd, t);
      } else if (zInfo.direction === 'north') {
        const t = THREE.MathUtils.clamp((zInfo.maxZ - z) / Math.max(0.01, zInfo.maxZ - zInfo.minZ), 0, 1);
        y = THREE.MathUtils.lerp(zInfo.yStart, zInfo.yEnd, t);
      } else if (zInfo.direction === 'east') {
        const t = THREE.MathUtils.clamp((x - zInfo.minX) / Math.max(0.01, zInfo.maxX - zInfo.minX), 0, 1);
        y = THREE.MathUtils.lerp(zInfo.yStart, zInfo.yEnd, t);
      } else if (zInfo.direction === 'west') {
        const t = THREE.MathUtils.clamp((zInfo.maxX - x) / Math.max(0.01, zInfo.maxX - zInfo.minX), 0, 1);
        y = THREE.MathUtils.lerp(zInfo.yStart, zInfo.yEnd, t);
      }
      const delta = Math.abs(y - curFootY);
      if (delta < bestDelta) {
        bestDelta = delta;
        bestY = y;
      }
    }
    if (bestY !== null) return bestY;

    // 2. Check upper-floor slabs nearest current elevation
    for (const fl of this.sceneData.floors) {
      if (fl.floorIndex === 0) continue;
      if (Math.abs(fl.baseElevM - curFootY) > 0.9) continue;
      for (const p of fl.parts) {
        const b = p.bounds;
        if (x >= b.minXM - 0.3 && x <= b.maxXM + 0.3 && z >= b.minZM - 0.3 && z <= b.maxZM + 0.3) {
          return fl.baseElevM;
        }
      }
    }

    // 3. Ground floor slab vs exterior plot yard
    if (curFootY <= this.sceneData.envelope.plinthHeightM + 0.65) {
      const ob = this.sceneData.envelope.outerBounds;
      const wb = this.sceneData.envelope.frontWingOuterBounds;
      const onMain = x >= ob.minXM - 0.4 && x <= ob.maxXM + 0.4 && z >= ob.minZM - 0.4 && z <= ob.maxZM + 0.4;
      const onWing = wb && x >= wb.minXM - 0.4 && x <= wb.maxXM + 0.4 && z >= wb.minZM - 0.4 && z <= wb.maxZM + 0.4;
      if (onMain || onWing) return this.sceneData.envelope.plinthHeightM;
      return 0.04;
    }

    return curFootY;
  }

  _collides(nx, nz, footY) {
    const r = this.radius;
    const headY = footY + this.eyeHeight;
    const waistY = footY + 0.55;
    for (const c of this.house.colliders || []) {
      if (c.maxY < waistY || c.minY > headY) continue;
      const nearX = Math.max(c.minX, Math.min(nx, c.maxX));
      const nearZ = Math.max(c.minZ, Math.min(nz, c.maxZ));
      const dx = nx - nearX;
      const dz = nz - nearZ;
      if (dx * dx + dz * dz < r * r) return true;
    }
    // Keep within extended plot neighborhood
    const pb = this.sceneData.plot.bounds;
    if (nx < pb.minXM - 4.0 || nx > pb.maxXM + 4.0 || nz < pb.minZM - 4.0 || nz > pb.maxZM + 6.0) return true;
    return false;
  }

  update(dtSec = 0.016) {
    if (!this.active) return;

    let fwd = this._moveVec.fwd;
    let strafe = this._moveVec.strafe;
    if (this._keys.has('KeyW') || this._keys.has('ArrowUp')) fwd += 1;
    if (this._keys.has('KeyS') || this._keys.has('ArrowDown')) fwd -= 1;
    if (this._keys.has('KeyD') || this._keys.has('ArrowRight')) strafe += 1;
    if (this._keys.has('KeyA') || this._keys.has('ArrowLeft')) strafe -= 1;

    if (Math.abs(fwd) < 0.02 && Math.abs(strafe) < 0.02) return;

    const len = Math.hypot(fwd, strafe);
    if (len > 1) {
      fwd /= len;
      strafe /= len;
    }

    const step = this.speed * Math.min(0.08, dtSec);
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const dx = (-sinY * fwd + cosY * strafe) * step;
    const dz = (-cosY * fwd - sinY * strafe) * step;

    let nx = this.camera.position.x;
    let nz = this.camera.position.z;

    // Axis-separated sliding collision
    if (!this._collides(nx + dx, nz, this.footY)) nx += dx;
    if (!this._collides(nx, nz + dz, this.footY)) nz += dz;

    const nextY = this._sampleSupportY(nx, nz, this.footY);
    this.footY += (nextY - this.footY) * Math.min(1, dtSec * 14);
    this.camera.position.set(nx, this.footY + this.eyeHeight, nz);
    this._syncCamera();
  }

  getCurrentFloorLabel() {
    const idx = Math.max(0, Math.min(this.sceneData.floorCount - 1,
      Math.round((this.footY - this.sceneData.envelope.plinthHeightM) / (this.sceneData.floors[0]?.floorToFloorM || 3.048))));
    return this.sceneData.floors[idx]?.floorName || 'Ground Floor';
  }

  dispose() {
    this.exit();
  }
}
