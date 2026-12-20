/**
 * RoomExplorer — manages independent 3D room inspection models built directly
 * from the exact same `sceneData` geometry used in the full 3D house.
 *
 * Supports all 5 mandatory room view modes:
 *   - 'complete'  : Complete Room View (all walls + floor + ceiling + openings + furniture)
 *   - 'interior'  : Interior Perspective View (human eye-level 1.62 m inside room, 360° look)
 *   - 'orbit360'  : 360-Degree Room Inspection (smooth orbit + auto-rotate)
 *   - 'cutaway'   : Cutaway View (ceiling hidden + smart hiding of walls nearest camera!)
 *   - 'top'       : Top View (3D overhead room & furniture arrangement)
 *
 * Also lazily renders cached real 3D mini-thumbnails for every room card.
 */

import * as THREE from '../vendor/three/three.module.js';
import { buildRoomIsolatedModel, disposeObject3D } from './builders/sceneBuilder.js';

export class RoomExplorer {
  constructor(sceneData, materialManager) {
    this.sceneData = sceneData;
    this.mats = materialManager;
    this.roomScene = new THREE.Scene();
    this.roomScene.background = new THREE.Color(0xf1f5f9);
    this._addLights(this.roomScene);

    this.currentRoomModel = null;
    this.currentRoomId = null;
    this.roomViewMode = 'cutaway'; // default crisp architectural cutaway
    this.showFurniture = true;
    this._thumbnails = new Map();
  }

  _addLights(scene) {
    const hemi = new THREE.HemisphereLight(0xffffff, 0xd8d3cb, 1.05);
    scene.add(hemi);
    const key = new THREE.DirectionalLight(0xfff7ea, 1.25);
    key.position.set(8, 12, 9);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 35;
    key.shadow.camera.left = -8;
    key.shadow.camera.right = 8;
    key.shadow.camera.top = 8;
    key.shadow.camera.bottom = -8;
    key.shadow.bias = -0.0005;
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xe0ecff, 0.45);
    fill.position.set(-7, 6, -6);
    scene.add(fill);
  }

  openRoom(roomId, cameraController, mode = 'cutaway') {
    if (this.currentRoomModel) {
      this.roomScene.remove(this.currentRoomModel.root);
      disposeObject3D(this.currentRoomModel.root, this.mats);
      this.currentRoomModel = null;
    }

    this.currentRoomModel = buildRoomIsolatedModel(this.sceneData, roomId, this.mats);
    this.currentRoomId = roomId;
    this.currentRoomModel.furnitureGroup.visible = this.showFurniture;
    this.roomScene.add(this.currentRoomModel.root);
    this.setRoomViewMode(mode, cameraController, true);
    return this.currentRoomModel.room;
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

    // Reset all walls visible before applying mode rules
    for (const we of m.wallEntries) we.group.visible = true;

    if (mode === 'complete') {
      m.ceilingGroup.visible = m.room.hasCeiling;
      cameraController.setProjection('perspective');
      cameraController.goToPreset('iso', m.roomBox, this.sceneData.facing, instant);
    } else if (mode === 'cutaway') {
      m.ceilingGroup.visible = false;
      cameraController.setProjection('perspective');
      cameraController.goToPreset('iso', m.roomBox, this.sceneData.facing, instant);
      this.updateCutawayWalls(cameraController.active);
    } else if (mode === 'top') {
      m.ceilingGroup.visible = false;
      cameraController.setProjection('orthographic');
      cameraController.goToPreset('top', m.roomBox, this.sceneData.facing, instant);
    } else if (mode === 'orbit360') {
      m.ceilingGroup.visible = false;
      cameraController.setProjection('perspective');
      cameraController.goToPreset('iso', m.roomBox, this.sceneData.facing, instant);
      cameraController.setAutoRotate(true);
    } else if (mode === 'interior') {
      m.ceilingGroup.visible = m.room.hasCeiling;
      cameraController.setProjection('perspective');
      cameraController.setInteriorLimits(true);
      const a = m.interiorAnchor.clone();
      const target = a.clone().add(new THREE.Vector3(0.15, -0.05, -0.15));
      cameraController.transitionTo(a, target, instant ? 1 : 480);
      if (instant) {
        cameraController.active.position.copy(a);
        cameraController.controls.target.copy(target);
        cameraController.controls.update();
      }
    }
  }

  /**
   * Automatically hide exterior/bounding walls lying directly between the orbit camera
   * and the room center during Cutaway & 360° Orbit modes so furniture is NEVER occluded!
   */
  updateCutawayWalls(camera) {
    const m = this.currentRoomModel;
    if (!m) return;
    if (this.roomViewMode !== 'cutaway' && this.roomViewMode !== 'orbit360') {
      for (const we of m.wallEntries) we.group.visible = true;
      return;
    }

    const camDir = camera.position.clone().normalize();
    for (const we of m.wallEntries) {
      if (we.wall.isParapet) {
        we.group.visible = true;
        continue;
      }
      // Compute dot product from room center (0,0,0) toward wall center vs camera direction
      const wLen = Math.hypot(we.cx, we.cz);
      if (wLen < 0.25) {
        we.group.visible = true;
        continue;
      }
      const dot = (we.cx / wLen) * camDir.x + (we.cz / wLen) * camDir.z;
      we.group.visible = dot < 0.42;
    }
  }

  /**
   * Lazily render a crisp real 3D cutaway thumbnail dataURL for a room card.
   */
  getThumbnail(roomId, renderer) {
    if (this._thumbnails.has(roomId)) return this._thumbnails.get(roomId);
    if (!renderer) return null;

    const prevSize = new THREE.Vector2();
    renderer.getSize(prevSize);
    const prevPixelRatio = renderer.getPixelRatio();

    const thumbScene = new THREE.Scene();
    thumbScene.background = new THREE.Color(0xf1f5f9);
    const hemi = new THREE.HemisphereLight(0xffffff, 0xd8d3cb, 1.15);
    thumbScene.add(hemi);
    const dir = new THREE.DirectionalLight(0xfff7ea, 1.15);
    dir.position.set(6, 10, 7);
    thumbScene.add(dir);

    const model = buildRoomIsolatedModel(this.sceneData, roomId, this.mats);
    model.ceilingGroup.visible = false;
    // Hide the two front-facing walls (+X and +Z) for an instant clear architectural cutaway thumbnail
    for (const we of model.wallEntries) {
      const wLen = Math.hypot(we.cx, we.cz) || 1;
      const dot = (we.cx / wLen) * 0.65 + (we.cz / wLen) * 0.76;
      we.group.visible = dot < 0.4 || we.wall.isParapet;
    }
    thumbScene.add(model.root);

    const sz = new THREE.Vector3();
    model.roomBox.getSize(sz);
    const maxD = Math.max(sz.x, sz.y, sz.z, 2.2);
    const cam = new THREE.PerspectiveCamera(42, 16 / 10, 0.1, 80);
    cam.position.set(maxD * 0.92, maxD * 0.88, maxD * 1.05);
    cam.lookAt(0, sz.y * 0.34, 0);

    renderer.setPixelRatio(1);
    renderer.setSize(224, 140, false);
    renderer.render(thumbScene, cam);
    const dataUrl = renderer.domElement.toDataURL('image/jpeg', 0.82);

    // Restore renderer size & dispose temp thumbnail model
    renderer.setPixelRatio(prevPixelRatio);
    renderer.setSize(prevSize.x, prevSize.y, false);
    disposeObject3D(model.root, this.mats);

    this._thumbnails.set(roomId, dataUrl);
    return dataUrl;
  }

  getRoomListByFloor() {
    return this.sceneData.floors.map((fl) => ({
      floorIndex: fl.floorIndex,
      floorName: fl.floorName,
      rooms: fl.rooms,
    }));
  }

  getAdjacentRoomId(offset = 1) {
    const list = this.sceneData.allRooms;
    if (list.length === 0) return null;
    const idx = list.findIndex((r) => r.id === this.currentRoomId);
    const nextIdx = (idx + offset + list.length) % list.length;
    return list[nextIdx].id;
  }

  dispose() {
    if (this.currentRoomModel) {
      this.roomScene.remove(this.currentRoomModel.root);
      disposeObject3D(this.currentRoomModel.root, this.mats);
      this.currentRoomModel = null;
    }
    this._thumbnails.clear();
  }
}
