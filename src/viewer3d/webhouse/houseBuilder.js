/**
 * Builds the whole 3D house, or one room of it, from the plan alone, with nothing installed:
 * the browser counterpart of blender/generate_house.py. Runs in a background worker
 * (houseWorker.js), on the page itself in very old browsers, and in the tests.
 */

import { TEXTURES, buildHouseScene, buildMaterialLibrary, buildRoomScene, sealWallJunctions, styleRooms } from './houseRules.js';
import { clearScene, get_or_make_collection as collection, readModels, sceneObjects, useModels } from './parts.js';
import { assemble } from './assemble.js';
import { SoftLight } from './softLight.js';

const names = (...lists) => lists.flat().map((m) => m.nodeName).filter(Boolean);

export class HouseBuilder {
  /** models: contents of assets/models/web/models.bin; without them simpler shapes are used.
   *  light: settings for SoftLight, or null for a house lit only by the viewer's own lamps. */
  constructor(sceneData, models = null, { detail = 1, light = null } = {}) {
    // A copy without empty fields, exactly what the plan looks like after travelling as JSON.
    this.data = JSON.parse(JSON.stringify({ ...sceneData, roomsById: undefined, allRooms: undefined }));
    this.detail = detail;
    this.lightSettings = light;
    const shapes = models ? readModels(models) : null;
    this.tones = shapes?.tones || {};
    useModels(shapes);
    this.mats = buildMaterialLibrary(TEXTURES);
    sealWallJunctions(this.data);
    styleRooms(this.data);
  }

  house() {
    const { data } = this;
    clearScene();
    const built = buildHouseScene(data, this.mats);
    const model = assemble(sceneObjects(), { moving: names(built.doors, built.windows), detail: this.detail });
    clearScene();
    if (this.lightSettings) {
      this.light = new SoftLight(model, data, this.tones, this.lightSettings);
      this.light.apply(model);
    }
    const env = data.envelope;
    const manifest = {
      version: 'web-v1',
      lighting: this.light ? 'baked-v1' : 'live',
      facing: data.facing,
      floorCount: data.floors.length,
      input: data.input,
      plotBounds: data.plot.bounds,
      buildingBounds: env.outerBounds,
      frontWingOuterBounds: env.frontWingOuterBounds || null,
      frontCeilingSlab: env.frontCeilingSlab || null,
      plinthHeightM: env.plinthHeightM,
      totalHeightM: env.totalHeightM,
      includeWaterTank: Boolean(data.includeWaterTank),
      mainEntrance: data.mainEntrance || null,
      f1Entry: data.f1Entry || null,
      floors: data.floors.map((fl) => ({
        floorIndex: fl.floorIndex, floorName: fl.floorName, baseElevM: fl.baseElevM, clearWallHeightM: fl.clearWallHeightM,
        floorToFloorM: fl.floorToFloorM ?? 3.048, isTopFloor: Boolean(fl.isTopFloor),
      })),
      rooms: data.floors.flatMap((fl) => (fl.rooms || []).map((rm) => ({
        id: rm.id, name: rm.name, type: rm.type, floorIndex: Number(rm.floorIndex), floorName: rm.floorName, zone: rm.zone || '',
        areaSqFt: rm.areaSqFt || 0, isMergedShape: Boolean(rm.isMergedShape), hasCeiling: rm.hasCeiling ?? true,
        wallHeightM: rm.wallHeightM ?? 2.8956, bbox: rm.bbox,
      }))),
      doors: built.doors,
      windows: built.windows,
      colliders: built.colliders,
      stairWalkZones: built.stairWalkZones,
      previewUrl: null,
    };
    return { manifest, model };
  }

  /** One room on its own, centred at zero, with the same parts as in the house. */
  room(id) {
    const rm = this.data.floors.flatMap((fl) => fl.rooms || []).find((r) => r.id === id);
    if (!rm) throw new Error('This room is not part of the plan.');
    clearScene();
    const info = buildRoomScene(rm, this.mats, collection(`ROOM_${id}`));
    const origin = [rm.bbox.cxM, -rm.bbox.czM, rm.baseElevM];
    const model = assemble(sceneObjects(), { moving: names(info.doors, info.windows), origin, detail: this.detail });
    clearScene();
    this.light?.apply(model, [origin[0], origin[2], -origin[1]]);
    return { info, model };
  }
}
