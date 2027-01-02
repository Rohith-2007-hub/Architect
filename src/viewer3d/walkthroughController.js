/**
 * WalkthroughController — first-person whole-house walkthrough with:
 *   - The viewer's own camera, with the field of view the user chose
 *   - Human eye-level camera (1.62 m above active floor/stair tread)
 *   - Laptop: WASD / Arrow movement + mouse drag / pointer-lock look
 *   - Mobile: lower-left virtual joystick + dedicated right-side touch-look surface
 *   - Smart automatic proximity-based door opening with hysteresis (zero E key / clicks!)
 *   - Real cylinder-vs-AABB wall collision + staircase climbing across G, G+1, and G+2
 */

import * as THREE from '../vendor/three/three.module.js';

export const DOOR_OPEN_THRESHOLD_M = 2.05;
export const DOOR_CLOSE_THRESHOLD_M = 2.95;

const LOOK_SENS = Object.freeze({
  dragMouse: 0.0016,
  dragTouch: 0.0024,
  pointerLock: 0.0011,
});

const SKIP_FURNITURE_COLLISION_RE = /^(rug|carpet|mat|door_mat|ceiling_fan|fan|lamp|floor_lamp|wall_art|curtain|mirror|decor|clock|tv_screen|shower|shower_area)$/i;
const TALL_FURNITURE_RE = /^(wardrobe|fridge|pooja_altar|almirah|cupboard)$/i;
const MID_FURNITURE_RE = /^(dining_table|kitchen_counter|stove|sink|washbasin|washing_machine|tv_unit|desk|study_table)$/i;
const LOW_FURNITURE_RE = /^(sofa|bed|wc|armchair|bench)$/i;

function estimateFurnitureHeightM(kind) {
  if (TALL_FURNITURE_RE.test(kind)) return 1.8;
  if (MID_FURNITURE_RE.test(kind)) return 0.9;
  if (LOW_FURNITURE_RE.test(kind)) return 0.78;
  return 0.62;
}

export class WalkthroughController {
  constructor(camera, domElement, sceneData, houseBuild, opts = {}) {
    this.camera = camera;
    this.domElement = domElement;
    this.lookSurface = opts.lookSurface || domElement;
    this.onUserNavigate = typeof opts.onUserNavigate === 'function' ? opts.onUserNavigate : null;
    this.sceneData = sceneData;
    this.house = houseBuild;

    this.active = false;
    this.eyeHeight = 1.62;
    this.radius = 0.17;
    this.speed = 2.45; // m/s calm residential walking pace
    this.yaw = 0;
    this.pitch = 0;
    this._targetYaw = 0;
    this._targetPitch = 0;
    this._velX = 0;
    this._velZ = 0;
    this.footY = 0;
    this._hasNavigated = false;
    this._prevNear = null;
    this._listenersAttached = false;
    this._furnitureColliders = this._buildFurnitureColliders();

    this._keys = new Set();
    this._moveVec = { strafe: 0, fwd: 0 };
    this._dragging = false;
    this._lookPointerId = null;
    this._activeSurface = null;
    this._onCanvasMouseDown = null;
    this._lastX = 0;
    this._lastY = 0;
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');

    this._onKeyDown = (e) => {
      if (!this.active) return;
      // With Alt, Ctrl or the Windows key the system may take over, and the release is never told to the page.
      if (e.altKey || e.ctrlKey || e.metaKey) return this.letGo();
      this._keys.add(e.code);
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
        this._markNavigated();
      }
    };
    this._onKeyUp = (e) => {
      this._keys.delete(e.code);
    };
    // A notification or another window takes the keyboard: keys released meanwhile are never told to the page.
    this._onAway = () => this.letGo();
    this._onPointerDown = (e) => {
      if (!this.active) return;
      if (e.pointerType !== 'touch' && e.button !== 0) return;
      if (this._lookPointerId !== null) return;
      this._dragging = true;
      this._lookPointerId = e.pointerId;
      this._lastX = e.clientX;
      this._lastY = e.clientY;
      this._activeSurface = e.currentTarget || this.lookSurface;
      this._activeSurface?.setPointerCapture?.(e.pointerId);
    };
    this._onPointerMove = (e) => {
      if (!this.active) return;
      if (typeof document !== 'undefined' && document.pointerLockElement === this.domElement) {
        if (Math.abs(e.movementX) > 1 || Math.abs(e.movementY) > 1) this._markNavigated();
        this._targetYaw -= e.movementX * LOOK_SENS.pointerLock;
        this._targetPitch = THREE.MathUtils.clamp(this._targetPitch - e.movementY * LOOK_SENS.pointerLock, -1.15, 1.15);
      } else if (this._dragging && e.pointerId === this._lookPointerId) {
        const dx = e.clientX - this._lastX;
        const dy = e.clientY - this._lastY;
        this._lastX = e.clientX;
        this._lastY = e.clientY;
        if (Math.hypot(dx, dy) > 2) this._markNavigated();
        const sens = e.pointerType === 'touch' ? LOOK_SENS.dragTouch : LOOK_SENS.dragMouse;
        this._targetYaw -= dx * sens;
        this._targetPitch = THREE.MathUtils.clamp(this._targetPitch - dy * sens, -1.15, 1.15);
      }
    };
    this._onPointerUp = (e) => {
      if (e.pointerId === this._lookPointerId) {
        this._dragging = false;
        this._lookPointerId = null;
        if (this._activeSurface?.hasPointerCapture?.(e.pointerId)) {
          this._activeSurface.releasePointerCapture?.(e.pointerId);
        }
        this._activeSurface = null;
      }
    };
  }

  /** Stand still, as if every key, the stick and the mouse were released. */
  letGo() {
    this._keys.clear();
    this._moveVec.strafe = 0;
    this._moveVec.fwd = 0;
    this._velX = 0;
    this._velZ = 0;
    if (this._lookPointerId !== null && this._activeSurface?.hasPointerCapture?.(this._lookPointerId)) {
      try { this._activeSurface.releasePointerCapture?.(this._lookPointerId); } catch { /* ignore */ }
    }
    this._dragging = false;
    this._lookPointerId = null;
    this._activeSurface = null;
  }

  _markNavigated() {
    if (this._hasNavigated) return;
    this._hasNavigated = true;
    this.onUserNavigate?.();
  }

  setLookSurface(el) {
    if (this.active) {
      this._detachLookListeners();
    }
    this.lookSurface = el || this.domElement;
    if (this.active) {
      this._attachLookListeners();
    }
  }

  _buildFurnitureColliders() {
    const out = [];
    const seen = new Set();
    for (const fl of this.sceneData?.floors || []) {
      const fi = Number(fl.floorIndex || 0);
      const baseY = Number(fl.baseElevM || 0);
      for (const rm of fl.rooms || []) {
        for (const f of rm.furniture || []) {
          if (!f?.bounds || !f.kind) continue;
          const dedupeKey = f.id ? `${fi}:${f.id}` : `${fi}:${f.kind}:${f.bounds.minXM}:${f.bounds.minZM}`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);

          const kind = String(f.kind);
          if (SKIP_FURNITURE_COLLISION_RE.test(kind)) continue;
          const b = f.bounds;
          const wM = Number(b.wM ?? (b.maxXM - b.minXM));
          const dM = Number(b.dM ?? (b.maxZM - b.minZM));
          if (!Number.isFinite(wM) || !Number.isFinite(dM)) continue;
          // Skip tiny floor-flush or negligible decor props
          if (wM < 0.22 && dM < 0.22) continue;

          const inset = Math.min(0.04, wM * 0.12, dM * 0.12);
          const minX = b.minXM + inset;
          const maxX = b.maxXM - inset;
          const minZ = b.minZM + inset;
          const maxZ = b.maxZM - inset;
          if (maxX <= minX || maxZ <= minZ) continue;

          out.push({
            minX,
            maxX,
            minZ,
            maxZ,
            minY: baseY,
            maxY: baseY + estimateFurnitureHeightM(kind),
            floorIndex: fi,
            kind,
          });
        }
      }
    }
    return out;
  }

  _isFurnitureVisible(floorIndex) {
    const handles = this.house?.floorHandles;
    if (!Array.isArray(handles)) return true;
    const fh = handles.find((h) => h.floorIndex === floorIndex);
    return fh ? fh.furnitureGroup?.visible !== false : true;
  }

  _findSafeSpawn(prefX, prefZ, intoX, intoZ, footY, baseAnchorX = prefX, baseAnchorZ = prefZ) {
    if (!this._collides(prefX, prefZ, footY)) return { x: prefX, z: prefZ };
    if (intoX !== 0 || intoZ !== 0) {
      for (const dist of [0.9, 1.15, 1.8, 2.2, 0.65, 2.6]) {
        const cx = baseAnchorX + intoX * dist;
        const cz = baseAnchorZ + intoZ * dist;
        if (!this._collides(cx, cz, footY)) return { x: cx, z: cz };
      }
    }
    for (const rad of [0.28, 0.55, 0.85, 1.2, 1.6]) {
      for (let i = 0; i < 8; i++) {
        const ang = (i * Math.PI) / 4;
        const cx = prefX + Math.cos(ang) * rad;
        const cz = prefZ + Math.sin(ang) * rad;
        if (!this._collides(cx, cz, footY)) return { x: cx, z: cz };
      }
    }
    return { x: prefX, z: prefZ };
  }

  _attachLookListeners() {
    this._detachLookListeners();
    this.lookSurface?.addEventListener?.('pointerdown', this._onPointerDown);
    if (this.domElement && this.domElement !== this.lookSurface) {
      // On desktop/mouse users can also drag anywhere on the canvas to look around
      this._onCanvasMouseDown = (e) => {
        if (e.pointerType === 'touch') return;
        this._onPointerDown(e);
      };
      this.domElement.addEventListener('pointerdown', this._onCanvasMouseDown);
    }
  }

  _detachLookListeners() {
    this.lookSurface?.removeEventListener?.('pointerdown', this._onPointerDown);
    if (this._onCanvasMouseDown) {
      this.domElement?.removeEventListener?.('pointerdown', this._onCanvasMouseDown);
      this._onCanvasMouseDown = null;
    }
  }

  _attachAllListeners() {
    this._detachAllListeners();
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this._onKeyDown);
      window.addEventListener('keyup', this._onKeyUp);
      window.addEventListener('pointermove', this._onPointerMove);
      window.addEventListener('pointerup', this._onPointerUp);
      window.addEventListener('pointercancel', this._onPointerUp);
      window.addEventListener('blur', this._onAway);
      document.addEventListener('visibilitychange', this._onAway);
    }
    this._attachLookListeners();
    this._listenersAttached = true;
  }

  _detachAllListeners() {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this._onKeyDown);
      window.removeEventListener('keyup', this._onKeyUp);
      window.removeEventListener('pointermove', this._onPointerMove);
      window.removeEventListener('pointerup', this._onPointerUp);
      window.removeEventListener('pointercancel', this._onPointerUp);
      window.removeEventListener('blur', this._onAway);
      document.removeEventListener('visibilitychange', this._onAway);
    }
    this._detachLookListeners();
    this._listenersAttached = false;
  }

  setMoveVector(strafe = 0, fwd = 0) {
    const sx = THREE.MathUtils.clamp(Number(strafe) || 0, -1, 1);
    const fy = THREE.MathUtils.clamp(Number(fwd) || 0, -1, 1);
    this._moveVec.strafe = sx;
    this._moveVec.fwd = fy;
    if (Math.hypot(sx, fy) > 0.12) this._markNavigated();
  }

  enter(startRoom = null) {
    const wasActive = this.active;
    this.active = true;
    this._hasNavigated = false;
    this.letGo();

    // Capture exterior camera state only on initial transition into walkthrough
    if (!wasActive) {
      this._prevNear = this.camera.near ?? 0.18;
    }
    this.camera.near = 0.08;
    this.camera.updateProjectionMatrix();

    const fl0 = this.sceneData.floors[0];
    if (startRoom) {
      const p = startRoom.parts.find((x) => !x.isExtension) || startRoom.parts[0];
      this.footY = startRoom.baseElevM;
      const safe = this._findSafeSpawn(p.bounds.cxM, p.bounds.czM, 0, 0, this.footY);
      this.camera.position.set(safe.x, this.footY + this.eyeHeight, safe.z);
    } else if (this.sceneData.mainEntrance) {
      // Spawn cleanly inside the main entrance facing inward, checking wall & furniture clearance
      const me = this.sceneData.mainEntrance;
      const into = {
        north: { x: 0, z: 1.0, yaw: Math.PI },
        south: { x: 0, z: -1.0, yaw: 0 },
        east: { x: -1.0, z: 0, yaw: Math.PI / 2 },
        west: { x: 1.0, z: 0, yaw: -Math.PI / 2 },
      }[me.side] || { x: 0, z: -1.0, yaw: 0 };
      this.footY = fl0.baseElevM;
      const safe = this._findSafeSpawn(
        me.cxM + into.x * 1.4,
        me.czM + into.z * 1.4,
        into.x,
        into.z,
        this.footY,
        me.cxM,
        me.czM
      );
      this.camera.position.set(safe.x, this.footY + this.eyeHeight, safe.z);
      this.yaw = into.yaw;
      this.pitch = -0.02;
    } else {
      const r0 = fl0.rooms[0];
      this.footY = fl0.baseElevM;
      const safe = this._findSafeSpawn(r0.bbox.cxM, r0.bbox.czM, 0, 0, this.footY);
      this.camera.position.set(safe.x, this.footY + this.eyeHeight, safe.z);
      this.yaw = 0;
      this.pitch = 0;
    }
    this._targetYaw = this.yaw;
    this._targetPitch = this.pitch;

    this._syncCamera();
    this._updateAutoDoors();
    this._attachAllListeners();
  }

  exit() {
    this.active = false;
    this.letGo();
    // Close all doors smoothly back to clean architectural exterior state
    for (const d of this.house?.doorInteractables || []) {
      d.isOpen = false;
      d.targetAngle = d.closedAngle;
    }
    if (this._prevNear !== null) {
      this.camera.near = this._prevNear;
      this._prevNear = null;
    }
    this.camera.updateProjectionMatrix();
    if (typeof document !== 'undefined' && document.pointerLockElement === this.domElement) {
      document.exitPointerLock?.();
    }
    this._detachAllListeners();
  }

  _syncCamera() {
    this._euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(this._euler);
  }

  /**
   * Smart automatic proximity-based door opening with separate open/close thresholds
   * (hysteresis) so nearby doors operate independently with zero flickering and never
   * close while the user is passing through.
   */
  _updateAutoDoors() {
    const px = this.camera.position.x;
    const py = this.footY + 1.05;
    const pz = this.camera.position.z;
    for (const d of this.house.doorInteractables || []) {
      const wc = d.worldCenter;
      if (!wc) continue;
      if (Math.abs(wc.y - py) > 1.85) {
        if (d.isOpen) {
          d.isOpen = false;
          d.targetAngle = d.closedAngle;
        }
        continue;
      }
      const dist = Math.hypot(wc.x - px, wc.z - pz);
      if (!d.isOpen && dist <= DOOR_OPEN_THRESHOLD_M) {
        d.isOpen = true;
        d.targetAngle = d.openAngle;
      } else if (d.isOpen && dist >= DOOR_CLOSE_THRESHOLD_M) {
        d.isOpen = false;
        d.targetAngle = d.closedAngle;
      }
    }
  }

  /**
   * Sample valid floor / stair height at (x, z) nearest to current footY.
   */
  _sampleSupportY(x, z, curFootY) {
    const zones = this.house.stairWalkZones || [];
    let bestY = null;
    let bestDelta = 1.15;

    for (const zInfo of zones) {
      if (x < zInfo.minX - 0.15 || x > zInfo.maxX + 0.15 || z < zInfo.minZ - 0.15 || z > zInfo.maxZ + 0.15) continue;
      let y = zInfo.yStart;
      const topInset = 0.24;
      if (zInfo.direction === 'south') {
        const span = Math.max(0.01, (zInfo.maxZ - topInset) - zInfo.minZ);
        const t = THREE.MathUtils.clamp((z - zInfo.minZ) / span, 0, 1);
        y = THREE.MathUtils.lerp(zInfo.yStart, zInfo.yEnd, t);
      } else if (zInfo.direction === 'north') {
        const span = Math.max(0.01, zInfo.maxZ - (zInfo.minZ + topInset));
        const t = THREE.MathUtils.clamp((zInfo.maxZ - z) / span, 0, 1);
        y = THREE.MathUtils.lerp(zInfo.yStart, zInfo.yEnd, t);
      } else if (zInfo.direction === 'east') {
        const span = Math.max(0.01, (zInfo.maxX - topInset) - zInfo.minX);
        const t = THREE.MathUtils.clamp((x - zInfo.minX) / span, 0, 1);
        y = THREE.MathUtils.lerp(zInfo.yStart, zInfo.yEnd, t);
      } else if (zInfo.direction === 'west') {
        const span = Math.max(0.01, zInfo.maxX - (zInfo.minX + topInset));
        const t = THREE.MathUtils.clamp((zInfo.maxX - x) / span, 0, 1);
        y = THREE.MathUtils.lerp(zInfo.yStart, zInfo.yEnd, t);
      }
      const delta = Math.abs(y - curFootY);
      if (delta < bestDelta) {
        bestDelta = delta;
        bestY = y;
      }
    }
    if (bestY !== null) return bestY;

    for (const fl of this.sceneData.floors) {
      if (fl.floorIndex === 0) continue;
      if (Math.abs(fl.baseElevM - curFootY) > 0.9) continue;
      for (const p of fl.parts) {
        const b = p.bounds;
        if (x >= b.minXM - 0.3 && x <= b.maxXM + 0.3 && z >= b.minZM - 0.3 && z <= b.maxZM + 0.3) {
          return fl.baseElevM;
        }
      }
      for (const tb of fl.terraceBridges || []) {
        const b = tb.bounds;
        if (x >= b.minXM - 0.3 && x <= b.maxXM + 0.3 && z >= b.minZM - 0.3 && z <= b.maxZM + 0.3) {
          return fl.baseElevM;
        }
      }
      for (const b of fl.passageSlabs || []) {
        if (x >= b.minXM - 0.25 && x <= b.maxXM + 0.25 && z >= b.minZM - 0.25 && z <= b.maxZM + 0.25) return fl.baseElevM;
      }
      for (const ob of this._upperFrontSlabs()) {
        if (x >= ob.minXM - 0.25 && x <= ob.maxXM + 0.25 && z >= ob.minZM - 0.25 && z <= ob.maxZM + 0.25) {
          return fl.baseElevM;
        }
      }
    }

    const f0 = this.sceneData.floors[0];
    const nFloors = this.sceneData.floorCount;
    const roofElevM = this.sceneData.envelope.plinthHeightM + nFloors * (f0?.floorToFloorM || 3.048);
    if (Math.abs(roofElevM - curFootY) <= 0.9) {
      for (const rb of this.sceneData.floors[nFloors - 1].roofPlates || []) {
        if (x >= rb.minXM - 0.25 && x <= rb.maxXM + 0.25 && z >= rb.minZM - 0.25 && z <= rb.maxZM + 0.25) {
          return roofElevM;
        }
      }
    }

    const ob = this.sceneData.envelope.outerBounds;
    const wb = this.sceneData.envelope.frontWingOuterBounds;
    const onMain = (this.sceneData.envelope.footprintBounds || [ob]).some((b) => x >= b.minXM - 0.4 && x <= b.maxXM + 0.4 && z >= b.minZM - 0.4 && z <= b.maxZM + 0.4);
    const onWing = wb && x >= wb.minXM - 0.4 && x <= wb.maxXM + 0.4 && z >= wb.minZM - 0.4 && z <= wb.maxZM + 0.4;
    return (onMain || onWing) ? this.sceneData.envelope.plinthHeightM : 0.04;
  }

  _upperFrontSlabs() {
    const fcs = this.sceneData.envelope?.frontCeilingSlab;
    return fcs?.upperOuterBoundsList?.length ? fcs.upperOuterBoundsList : (fcs?.outerBoundsList || []);
  }

  _hitsCircleAabb(px, pz, rSq, c) {
    const nearX = Math.max(c.minX, Math.min(px, c.maxX));
    const nearZ = Math.max(c.minZ, Math.min(pz, c.maxZ));
    const dx = px - nearX;
    const dz = pz - nearZ;
    return dx * dx + dz * dz < rSq;
  }

  _collides(nx, nz, footY, curX = null, curZ = null) {
    const rSq = this.radius * this.radius;
    const headY = footY + this.eyeHeight;
    const waistY = footY + 0.55;
    for (const c of this.house.colliders || []) {
      if (c.maxY < waistY || c.minY > headY) continue;
      if (this._hitsCircleAabb(nx, nz, rSq, c)) return true;
    }
    // Only closed doors block; once proximity triggers auto-open, pass straight through smoothly!
    for (const d of this.house.doorInteractables || []) {
      if (d.isOpen) continue;
      const progress = Math.abs((d.currentAngle ?? 0) - (d.closedAngle ?? 0)) / Math.max(0.01, Math.abs((d.openAngle ?? 1) - (d.closedAngle ?? 0)));
      if (progress > 0.25) continue;
      const c = d.collider;
      if (!c || c.maxY < waistY || c.minY > headY) continue;
      if (this._hitsCircleAabb(nx, nz, rSq, c)) return true;
    }
    // Lightweight solid furniture AABBs (allows walking out if already overlapping so user is never trapped!)
    const hasCurrentPos = curX !== null && curZ !== null;
    for (const c of this._furnitureColliders) {
      if (c.maxY < waistY || c.minY > headY) continue;
      if (!this._isFurnitureVisible(c.floorIndex)) continue;
      if (hasCurrentPos && this._hitsCircleAabb(curX, curZ, rSq, c)) continue;
      if (this._hitsCircleAabb(nx, nz, rSq, c)) return true;
    }
    const pb = this.sceneData.plot.bounds;
    if (nx < pb.minXM - 4.0 || nx > pb.maxXM + 4.0 || nz < pb.minZM - 4.0 || nz > pb.maxZM + 6.0) return true;
    return false;
  }

  update(dtSec = 0.016) {
    if (!this.active) return;
    const dt = Math.min(0.08, Math.max(0.001, dtSec));

    const rotSmooth = Math.min(1, dt * 16);
    this.yaw += (this._targetYaw - this.yaw) * rotSmooth;
    this.pitch += (this._targetPitch - this.pitch) * rotSmooth;

    // Some popups take the keyboard without telling the page first.
    if (this._keys.size && typeof document !== 'undefined' && document.hasFocus?.() === false) this.letGo();
    let fwd = this._moveVec.fwd;
    let strafe = this._moveVec.strafe;
    if (this._keys.has('KeyW') || this._keys.has('ArrowUp')) fwd += 1;
    if (this._keys.has('KeyS') || this._keys.has('ArrowDown')) fwd -= 1;
    if (this._keys.has('KeyD') || this._keys.has('ArrowRight')) strafe += 1;
    if (this._keys.has('KeyA') || this._keys.has('ArrowLeft')) strafe -= 1;

    const len = Math.hypot(fwd, strafe);
    if (len > 1) {
      fwd /= len;
      strafe /= len;
    }

    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const targetVx = (-sinY * fwd + cosY * strafe) * this.speed;
    const targetVz = (-cosY * fwd - sinY * strafe) * this.speed;
    const accel = (Math.abs(fwd) > 0.02 || Math.abs(strafe) > 0.02) ? 10 : 12;
    const blend = Math.min(1, dt * accel);
    this._velX += (targetVx - this._velX) * blend;
    this._velZ += (targetVz - this._velZ) * blend;

    const dx = this._velX * dt;
    const dz = this._velZ * dt;
    let nx = this.camera.position.x;
    let nz = this.camera.position.z;

    if (Math.abs(dx) > 0.0001 || Math.abs(dz) > 0.0001) {
      if (!this._collides(nx + dx, nz, this.footY, nx, nz)) nx += dx;
      else this._velX = 0;
      if (!this._collides(nx, nz + dz, this.footY, nx, nz)) nz += dz;
      else this._velZ = 0;
    }

    const nextY = this._sampleSupportY(nx, nz, this.footY);
    this.footY += (nextY - this.footY) * Math.min(1, dt * 12);
    this.camera.position.set(nx, this.footY + this.eyeHeight, nz);
    this._syncCamera();
    this._updateAutoDoors();
  }

  currentFloorIndex() {
    return Math.max(0,
      Math.round((this.footY - this.sceneData.envelope.plinthHeightM) / (this.sceneData.floors[0]?.floorToFloorM || 3.048)));
  }

  getCurrentFloorLabel() {
    const idx = this.currentFloorIndex();
    if (idx >= this.sceneData.floorCount) return 'Roof';
    return this.sceneData.floors[idx]?.floorName || 'Ground Floor';
  }

  dispose() {
    this.exit();
  }
}
