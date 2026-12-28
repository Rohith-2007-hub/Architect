/**
 * RoomExplorer — manages standalone 3D room inspection powered directly by each
 * room's own model (`rooms/<id>.glb`, or built in the browser by webhouse/), made from the exact same
 * geometry, PBR materials, and furniture as the complete house model.
 *
 * View modes:
 *   - 'cutaway'   : Ceiling hidden + smart hiding of walls nearest camera
 *   - 'complete'  : Complete room (floor, all walls, ceiling, doors, windows, furniture)
 *   - 'interior'  : Human eye-level interior perspective inside the room
 *   - 'top'       : Orthographic top-down architectural arrangement
 */

import * as THREE from '../vendor/three/three.module.js';
import { disposeGltfTree } from './gltfHouseLoader.js';

export class RoomExplorer {
  constructor(sceneData, manifest, gltfLoader) {
    this.sceneData = sceneData;
    this.manifest = manifest;
    this.gltfLoader = gltfLoader;
    this.roomScene = new THREE.Scene();
    this.roomScene.background = new THREE.Color(0xeef3f8);
    this._addLights(this.roomScene);
    this._envTexture = null;

    this.currentRoomModel = null;
    this.currentRoomId = null;
    this.roomViewMode = 'cutaway';
    this.showFurniture = true;
    this._thumbnails = new Map();
    this._maxThumbnails = 32;
    this._loadSeq = 0;
    this._disposed = false;

    // Pre-allocated scratch vectors to avoid per-frame allocations
    this._tmpCamDir = new THREE.Vector3();
    this._tmpAnchor = new THREE.Vector3();
    this._tmpTarget = new THREE.Vector3();
    this._tmpSize = new THREE.Vector3();
    this._tmpPrevSize = new THREE.Vector2();
  }

  setEnvironment(envTexture, intensity = 0.72) {
    this._envTexture = envTexture || null;
    this.roomScene.environment = this._envTexture;
    if ('environmentIntensity' in this.roomScene) {
      this.roomScene.environmentIntensity = intensity;
    }
  }

  _addLights(scene) {
    const hemi = new THREE.HemisphereLight(0xf6faff, 0xc9c0b2, 0.62);
    scene.add(hemi);
    const key = new THREE.DirectionalLight(0xfff2de, 2.1);
    key.position.set(8, 12, 9);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 35;
    key.shadow.camera.left = -8;
    key.shadow.camera.right = 8;
    key.shadow.camera.top = 8;
    key.shadow.camera.bottom = -8;
    key.shadow.bias = -0.0008;
    key.shadow.normalBias = 0.04;
    key.shadow.radius = 1.8;
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xfff1de, 0.3);
    fill.position.set(-7, 6, -6);
    scene.add(fill);
    this._lights = { hemi, key, fill };
  }

  /** Match the house: `look` comes from the viewer, `reflections` mirrors the room in its floor. */
  /** `showing`: a room is on screen now. Reflections belong to whatever is shown, so only then capture. */
  setLook(look, reflections, showing) {
    this._look = look;
    this._reflections = reflections;
    this._thumbnails.clear();
    this.roomScene.background.set(look.roomBackground);
    this._lights.fill.visible = false;
    this._lights.hemi.intensity = look.hemi;
    this._lights.key.color.set(look.sunColor);
    this._relight(showing);
  }

  _relight(showing = true) {
    const look = this._look;
    const m = this.currentRoomModel;
    if (!look) return;
    // With the lid off, sunlight floods in from above: keep it gentle.
    const open = this.roomViewMode === 'cutaway' || this.roomViewMode === 'top';
    this._lights.key.intensity = look.sun * (open ? 0.42 : 0.7);
    if (!this._reflections || !showing) {
      this.roomScene.environment = this._envTexture;
      return;
    }
    if (this.roomViewMode === 'interior' && m) {
      const { wM, dM } = m.room.bbox;
      const h = m.room.wallHeightM || 2.9;
      this._reflections.captureNow(this.roomScene, {
        id: `room:${m.room.id}`, min: { x: -wM / 2, y: 0, z: -dM / 2 }, max: { x: wM / 2, y: h, z: dM / 2 },
      });
    } else {
      this._reflections.leave(this.roomScene);
    }
  }

  getRoomMeta(roomId) {
    return (this.manifest?.rooms || []).find((r) => r.id === roomId) || null;
  }

  async openRoom(roomId, cameraController, mode = 'cutaway') {
    const roomMeta = this.getRoomMeta(roomId);
    if (!roomMeta) throw new Error(`Room model "${roomId}" was not found in the exported bundle.`);

    const seq = ++this._loadSeq;
    const loaded = await this.gltfLoader.loadRoomModel(roomMeta);
    if (this._disposed || seq !== this._loadSeq) {
      disposeGltfTree(loaded.root);
      return null;
    }

    if (this.currentRoomModel) {
      this.roomScene.remove(this.currentRoomModel.root);
      disposeGltfTree(this.currentRoomModel.root);
      this.currentRoomModel = null;
    }

    this.currentRoomModel = loaded;
    this.currentRoomId = roomId;
    this.currentRoomModel.furnitureGroup.visible = this.showFurniture;
    this.roomScene.add(this.currentRoomModel.root);
    this.setRoomViewMode(mode, cameraController, true);
    return roomMeta;
  }

  setShowFurniture(on) {
    this.showFurniture = Boolean(on);
    if (this.currentRoomModel) {
      this.currentRoomModel.furnitureGroup.visible = this.showFurniture;
    }
  }

  setRoomViewMode(mode, cameraController, instant = false) {
    this.roomViewMode = mode;
    const m = this.currentRoomModel;
    if (!m) return;

    cameraController.setAutoRotate(false);
    cameraController.setInteriorLimits(false);

    for (const we of m.wallEntries) we.group.visible = true;
    m.ceilingGroup.visible = Boolean(m.room.hasCeiling) && mode !== 'cutaway' && mode !== 'top';
    this._relight();

    if (mode === 'complete') {
      m.ceilingGroup.visible = Boolean(m.room.hasCeiling);
      cameraController.setProjection('perspective');
      cameraController.goToPreset('iso', m.roomBox, this.sceneData.facing, instant, 1.0, { elevFactor: 0.42, targetYFrac: 0.42 });
    } else if (mode === 'cutaway') {
      m.ceilingGroup.visible = false;
      cameraController.setProjection('perspective');
      cameraController.goToPreset('iso', m.roomBox, this.sceneData.facing, instant, 1.0, { elevFactor: 0.54, targetYFrac: 0.36 });
      this.updateCutawayWalls(cameraController.active);
    } else if (mode === 'top') {
      m.ceilingGroup.visible = false;
      cameraController.setProjection('orthographic');
      cameraController.goToPreset('top', m.roomBox, this.sceneData.facing, instant, 1.02);
    } else if (mode === 'interior') {
      m.ceilingGroup.visible = Boolean(m.room.hasCeiling);
      cameraController.setProjection('perspective');
      cameraController.setInteriorLimits(true);
      const a = this._tmpAnchor.copy(m.interiorAnchor);
      const target = this._tmpTarget;
      // Look diagonally across room interior instead of always toward one fixed corner
      const lookX = Math.abs(a.x) > 0.25 ? -Math.sign(a.x) * 0.22 : 0.2;
      const lookZ = Math.abs(a.z) > 0.25 ? -Math.sign(a.z) * 0.22 : -0.2;
      target.set(a.x + lookX, a.y - 0.05, a.z + lookZ);
      cameraController.transitionTo(a, target, instant ? 1 : 480);
      if (instant) {
        cameraController.active.position.copy(a);
        cameraController.controls.target.copy(target);
        cameraController.controls.update();
      }
    }
  }

  updateCutawayWalls(camera) {
    const m = this.currentRoomModel;
    if (!m) return;
    if (this.roomViewMode !== 'cutaway') {
      for (const we of m.wallEntries) we.group.visible = true;
      return;
    }

    const camDir = this._tmpCamDir.copy(camera.position).normalize();
    for (const we of m.wallEntries) {
      if (we.wall?.isParapet) {
        we.group.visible = true;
        continue;
      }
      const wLen = Math.hypot(we.cx, we.cz);
      if (wLen < 0.25) {
        we.group.visible = true;
        continue;
      }
      const dot = (we.cx / wLen) * camDir.x + (we.cz / wLen) * camDir.z;
      we.group.visible = dot < 0.42;
    }
  }

  async getThumbnail(roomId, renderer) {
    if (this._thumbnails.has(roomId)) return this._thumbnails.get(roomId);
    if (!renderer || this._disposed) return null;
    const roomMeta = this.getRoomMeta(roomId);
    if (!roomMeta) return null;

    const model = await this.gltfLoader.loadRoomModel(roomMeta);
    if (this._disposed || !renderer) {
      disposeGltfTree(model.root);
      return null;
    }

    const prevSize = this._tmpPrevSize;
    renderer.getSize(prevSize);
    const prevPixelRatio = renderer.getPixelRatio();

    const thumbScene = new THREE.Scene();
    thumbScene.background = new THREE.Color(0xeef3f8);
    if (this._envTexture) {
      thumbScene.environment = this._envTexture;
      if ('environmentIntensity' in thumbScene) thumbScene.environmentIntensity = 0.72;
    }
    const hemi = new THREE.HemisphereLight(0xf6faff, 0xc9c0b2, 0.7);
    const dir = new THREE.DirectionalLight(0xfff2de, 2.0);
    if (this._look) {
      thumbScene.background.set(this._look.roomBackground);
      thumbScene.environmentIntensity = 1;
      hemi.intensity = this._look.hemi;
      dir.intensity = this._look.sun * 0.42;
    }
    dir.position.set(6, 10, 7);
    thumbScene.add(hemi, dir);

    model.ceilingGroup.visible = false;
    for (const we of model.wallEntries) {
      const wLen = Math.hypot(we.cx, we.cz) || 1;
      const dot = (we.cx / wLen) * 0.65 + (we.cz / wLen) * 0.76;
      we.group.visible = dot < 0.4 || Boolean(we.wall?.isParapet);
    }
    thumbScene.add(model.root);

    const sz = this._tmpSize;
    model.roomBox.getSize(sz);
    const maxD = Math.max(sz.x, sz.y, sz.z, 2.0);
    const cam = new THREE.PerspectiveCamera(44, 16 / 10, 0.1, 80);
    cam.position.set(maxD * 0.78, maxD * 0.72, maxD * 0.88);
    cam.lookAt(0, sz.y * 0.34, 0);

    let dataUrl = null;
    try {
      renderer.setPixelRatio(1);
      renderer.setSize(256, 160, false);
      renderer.render(thumbScene, cam);
      dataUrl = renderer.domElement.toDataURL('image/jpeg', 0.84);
    } finally {
      thumbScene.environment = null;
      thumbScene.clear();
      renderer.setPixelRatio(prevPixelRatio);
      renderer.setSize(prevSize.x, prevSize.y, false);
      disposeGltfTree(model.root);
    }

    if (this._disposed || !dataUrl) return null;
    if (this._thumbnails.size >= this._maxThumbnails) {
      const oldestKey = this._thumbnails.keys().next().value;
      if (oldestKey !== undefined) this._thumbnails.delete(oldestKey);
    }
    this._thumbnails.set(roomId, dataUrl);
    return dataUrl;
  }

  getRoomListByFloor() {
    return (this.manifest?.floors || []).map((fl) => ({
      floorIndex: fl.floorIndex,
      floorName: fl.floorName,
      rooms: (this.manifest?.rooms || []).filter((r) => r.floorIndex === fl.floorIndex),
    }));
  }

  getAdjacentRoomId(offset = 1) {
    const list = this.manifest?.rooms || [];
    if (list.length === 0) return null;
    const idx = list.findIndex((r) => r.id === this.currentRoomId);
    const nextIdx = (idx + offset + list.length) % list.length;
    return list[nextIdx].id;
  }

  dispose() {
    this._disposed = true;
    this._loadSeq += 1;
    if (this.currentRoomModel) {
      this.roomScene.remove(this.currentRoomModel.root);
      disposeGltfTree(this.currentRoomModel.root);
      this.currentRoomModel = null;
    }
    this.roomScene.environment = null;
    this._envTexture = null;
    this._thumbnails.clear();
  }
}
