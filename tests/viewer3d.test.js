/**
 * Automated verification for the 2D-to-3D deterministic conversion pipeline,
 * Vastu cardinal orientation fidelity, geometry validation, and Three.js
 * house/individual-room scene construction & disposal.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { generateFloorPlans } from '../src/engine/floorPlanEngine.js';
import { adaptFloorPlanTo3D } from '../src/viewer3d/floorPlanDataAdapter.js';
import { validate3DSceneData } from '../src/viewer3d/geometryValidator3d.js';
import { MaterialManager } from '../src/viewer3d/materialManager.js';
import { buildHouseScene, buildRoomIsolatedModel, disposeObject3D } from '../src/viewer3d/builders/sceneBuilder.js';

const MATRIX = [
  { name: 'East G 2BHK 35x55 single_car pooja', plotWidth: 35, plotLength: 55, facing: 'east', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
  { name: 'West G 3BHK 30x50 bike pooja+drawing', plotWidth: 30, plotLength: 50, facing: 'west', floors: 'G', bhk: 3, parking: 'bike', hasPooja: true, hasDrawing: true },
  { name: 'North G 2BHK 30x50 single_car pooja', plotWidth: 30, plotLength: 50, facing: 'north', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
  { name: 'South G 2BHK 30x50 single_car pooja', plotWidth: 30, plotLength: 50, facing: 'south', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
  { name: 'West G+1 4BHK 40x65 single_car pooja', plotWidth: 40, plotLength: 65, facing: 'west', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false },
  { name: 'East G+1 5BHK 50x65 two_car pooja+drawing', plotWidth: 50, plotLength: 65, facing: 'east', floors: 'G+1', bhk: 5, parking: 'two_car', hasPooja: true, hasDrawing: true },
  { name: 'North G+2 6BHK 45x60 single_car no-pooja', plotWidth: 45, plotLength: 60, facing: 'north', floors: 'G+2', bhk: 6, parking: 'single_car', hasPooja: false, hasDrawing: false },
  { name: 'South G+2 9BHK 55x70 two_car pooja+drawing', plotWidth: 55, plotLength: 70, facing: 'south', floors: 'G+2', bhk: 9, parking: 'two_car', hasPooja: true, hasDrawing: true },
];

for (const cfg of MATRIX) {
  test(`3D adapter + validator + builders: ${cfg.name}`, () => {
    const res = generateFloorPlans({
      unit: 'ft',
      buildingType: 'individual',
      ...cfg,
    });
    assert.equal(res.feasible, true, `Expected feasible plan for ${cfg.name}`);
    assert.ok(res.candidates.length >= 1, 'Expected at least 1 candidate');

    for (let ci = 0; ci < res.candidates.length; ci++) {
      const cand = res.candidates[ci];
      const sceneData = adaptFloorPlanTo3D(cand);
      const val = validate3DSceneData(sceneData, cand);

      assert.equal(
        val.valid,
        true,
        `Option ${ci + 1} (${cfg.name}) failed 3D validation: ${val.errors.join('; ')}`
      );

      // True-North vector must always point to -Z
      assert.deepEqual(sceneData.cardinals.north, { x: 0, z: -1 });
      assert.deepEqual(sceneData.cardinals.south, { x: 0, z: 1 });
      assert.deepEqual(sceneData.cardinals.east, { x: 1, z: 0 });
      assert.deepEqual(sceneData.cardinals.west, { x: -1, z: 0 });

      // Floor elevations strictly ascending
      for (let fi = 1; fi < sceneData.floors.length; fi++) {
        assert.ok(
          sceneData.floors[fi].baseElevM > sceneData.floors[fi - 1].baseElevM,
          `Floor ${fi} elevation must exceed floor ${fi - 1}`
        );
      }

      // Every non-passage source room part must appear inside some logical room
      const coveredPartIds = new Set(sceneData.allRooms.flatMap((r) => r.partIds));
      for (const fp of cand.floors) {
        for (const rm of fp.rooms) {
          if (rm.type === 'passage') continue;
          assert.ok(
            coveredPartIds.has(rm.id),
            `Source room ${rm.id} (${rm.name}) missing from 3D logical rooms`
          );
        }
      }

      // Vastu orientation fidelity in 3D world space (relative to building inner center)
      const envCx = sceneData.envelope.innerBounds.cxM;
      const envCz = sceneData.envelope.innerBounds.czM;
      const gf = sceneData.floors[0];
      const kitchen = gf.rooms.find((r) => r.type === 'kitchen');
      assert.ok(kitchen, `Kitchen expected on ground floor for ${cfg.name}`);
      assert.ok(
        kitchen.bbox.cxM > envCx - 0.5 && kitchen.bbox.czM > envCz - 0.5,
        `Kitchen must remain in SE quadrant (+X,+Z) for ${cfg.name} Opt ${ci + 1}, got (${kitchen.bbox.cxM}, ${kitchen.bbox.czM}) vs env center (${envCx}, ${envCz})`
      );

      if (cfg.hasPooja) {
        const pooja = gf.rooms.find((r) => r.type === 'pooja');
        assert.ok(pooja, `Pooja expected on ground floor for ${cfg.name}`);
        assert.ok(
          pooja.bbox.cxM > envCx - 0.5 && pooja.bbox.czM < envCz + 0.5,
          `Pooja must remain in NE quadrant (+X,-Z) for ${cfg.name} Opt ${ci + 1}, got (${pooja.bbox.cxM}, ${pooja.bbox.czM}) vs env center (${envCx}, ${envCz})`
        );
      } else {
        const pooja = gf.rooms.find((r) => r.type === 'pooja');
        assert.equal(pooja, undefined, `Pooja must not be generated when disabled for ${cfg.name}`);
      }

      // Build full house & every independent room model only for Option 1 (keeps suite snappy while covering every config!)
      if (ci === 0) {
        const mats = new MaterialManager();
        const house = buildHouseScene(sceneData, mats);
        assert.ok(house.root.children.length > 0, 'Full house scene must not be empty');
        assert.equal(house.floorHandles.length, sceneData.floorCount, 'Must build a handle for every floor');
        assert.ok(house.colliders.length > 0, 'Full house must expose wall colliders for walkthrough');

        for (const room of sceneData.allRooms) {
          const rmModel = buildRoomIsolatedModel(sceneData, room.id, mats);
          assert.ok(rmModel.root.children.length > 0, `Isolated 3D model empty for ${room.id}`);
          assert.ok(rmModel.room.bbox.wM > 0.2 && rmModel.room.bbox.dM > 0.2, `Isolated 3D room bbox invalid for ${room.id}`);
          disposeObject3D(rmModel.root, mats);
        }

        disposeObject3D(house.root, mats);
        mats.dispose();
      }
    }
  });
}

test('3D room model matches source house coordinates & dimensions identically', () => {
  const res = generateFloorPlans({
    unit: 'ft',
    buildingType: 'individual',
    plotWidth: 40,
    plotLength: 65,
    facing: 'west',
    floors: 'G+1',
    bhk: 4,
    parking: 'single_car',
    hasPooja: true,
    hasDrawing: false,
  });
  assert.equal(res.feasible, true);
  const cand = res.candidates[0];
  const sceneData = adaptFloorPlanTo3D(cand);

  for (const room of sceneData.allRooms) {
    const srcParts = cand.floors[room.floorIndex].rooms.filter((r) => room.partIds.includes(r.id));
    const expectedArea = srcParts.reduce((s, p) => s + p.w * p.h, 0);
    assert.ok(
      Math.abs(room.areaSqFt - expectedArea) < 0.05,
      `Area mismatch for ${room.id}: 3D=${room.areaSqFt}, 2D=${expectedArea}`
    );
    const expectedWM = (Math.max(...srcParts.map((p) => p.x + p.w)) - Math.min(...srcParts.map((p) => p.x))) * 0.3048;
    const expectedDM = (Math.max(...srcParts.map((p) => p.y + p.h)) - Math.min(...srcParts.map((p) => p.y))) * 0.3048;
    assert.ok(Math.abs(room.bbox.wM - expectedWM) < 0.005, `Width mismatch for ${room.id}`);
    assert.ok(Math.abs(room.bbox.dM - expectedDM) < 0.005, `Depth mismatch for ${room.id}`);
  }
});

test('Open-plan dining, kitchen access, door-free passages, and grounded TV units hold on ALL 4 facings', () => {
  const configs = [
    { plotWidth: 35, plotLength: 55, facing: 'east', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { plotWidth: 40, plotLength: 65, facing: 'west', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { plotWidth: 30, plotLength: 50, facing: 'north', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { plotWidth: 30, plotLength: 50, facing: 'south', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
  ];

  for (const cfg of configs) {
    const cand = generateFloorPlans({ unit: 'ft', buildingType: 'individual', ...cfg }).candidates[0];
    const sd = adaptFloorPlanTo3D(cand);

    for (const fl of sd.floors) {
      const partType = new Map(fl.parts.map((p) => [p.id, p.type]));
      // 1. No internal walls boxing in dining, blocking kitchen access, or cutting passages
      for (const w of fl.walls) {
        if (w.kind !== 'internal') continue;
        const tA = partType.get(w.roomA);
        const tB = partType.get(w.roomB);
        const badDining = (tA === 'dining' && ['living', 'kitchen', 'passage', 'dining', 'family_lounge'].includes(tB))
          || (tB === 'dining' && ['living', 'kitchen', 'passage', 'dining', 'family_lounge'].includes(tA));
        const badKitchen = (tA === 'kitchen' && ['living', 'dining', 'passage', 'family_lounge'].includes(tB))
          || (tB === 'kitchen' && ['living', 'dining', 'passage', 'family_lounge'].includes(tA));
        const badPassage = (tA === 'passage' && ['living', 'dining', 'passage', 'family_lounge'].includes(tB))
          || (tB === 'passage' && ['living', 'dining', 'passage', 'family_lounge'].includes(tA));
        assert.equal(badDining, false, `${cfg.facing} F${fl.floorIndex} still has wall between ${w.roomA}(${tA}) and ${w.roomB}(${tB})`);
        assert.equal(badKitchen, false, `${cfg.facing} F${fl.floorIndex} still blocks kitchen between ${w.roomA}(${tA}) and ${w.roomB}(${tB})`);
        assert.equal(badPassage, false, `${cfg.facing} F${fl.floorIndex} still has wall/door on passage between ${w.roomA}(${tA}) and ${w.roomB}(${tB})`);
      }

      // 2. Every TV unit must either be backed by a real solid wall or explicitly flagged as stand-panel
      for (const rm of fl.rooms) {
        for (const f of rm.furniture) {
          if (f.kind === 'tv_unit') {
            assert.equal(
              Boolean(f.mountedOnSolidWall || f.needsStandPanel),
              true,
              `${cfg.facing} ${rm.id} TV unit must never float unanchored`
            );
          }
        }
      }

      // 3. No window/ventilator may ever overlap a door on the same external wall
      for (const w of fl.walls) {
        const ops = w.openings;
        for (let i = 0; i < ops.length; i++) {
          for (let j = i + 1; j < ops.length; j++) {
            const a = ops[i];
            const b = ops[j];
            const oneDoor = (a.kind !== 'window' && a.kind !== 'ventilator') || (b.kind !== 'window' && b.kind !== 'ventilator');
            const oneWin = (a.kind === 'window' || a.kind === 'ventilator') || (b.kind === 'window' || b.kind === 'ventilator');
            if (!oneDoor || !oneWin) continue;
            const ov = Math.min(a.localEndM, b.localEndM) - Math.max(a.localStartM, b.localStartM);
            assert.ok(ov <= 0.05, `${cfg.facing} F${fl.floorIndex} wall ${w.id}: ${a.id} overlaps ${b.id} by ${ov.toFixed(2)}m`);
          }
        }
      }
    }
  }
});
