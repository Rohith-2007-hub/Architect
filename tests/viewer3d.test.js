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
import { WalkthroughController } from '../src/viewer3d/walkthroughController.js';

const MATRIX = [
  { name: 'East G 2BHK 35x55 single_car pooja', plotWidth: 35, plotLength: 55, facing: 'east', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
  { name: 'West G 3BHK 30x50 bike pooja+drawing', plotWidth: 30, plotLength: 50, facing: 'west', floors: 'G', bhk: 3, parking: 'bike', hasPooja: true, hasDrawing: true },
  { name: 'North G 2BHK 30x50 single_car pooja', plotWidth: 30, plotLength: 50, facing: 'north', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
  { name: 'South G 2BHK 30x50 single_car pooja', plotWidth: 30, plotLength: 50, facing: 'south', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
  { name: 'West G+1 4BHK 40x65 single_car pooja', plotWidth: 40, plotLength: 65, facing: 'west', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false },
  { name: 'East G+1 5BHK 50x65 single_car pooja+drawing', plotWidth: 50, plotLength: 65, facing: 'east', floors: 'G+1', bhk: 5, parking: 'single_car', hasPooja: true, hasDrawing: true },
  { name: 'North G+2 6BHK 45x60 single_car no-pooja', plotWidth: 45, plotLength: 60, facing: 'north', floors: 'G+2', bhk: 6, parking: 'single_car', hasPooja: false, hasDrawing: false },
  { name: 'South G+2 9BHK 55x70 single_car pooja+drawing', plotWidth: 55, plotLength: 70, facing: 'south', floors: 'G+2', bhk: 9, parking: 'single_car', hasPooja: true, hasDrawing: true },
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

test('3D frontCeilingSlab, portico columns, F1 open terrace roof rules, and validator negative checks', () => {
  for (const facing of ['north', 'south', 'east', 'west']) {
    for (const floors of ['G', 'G+1', 'G+2']) {
      const bhk = floors === 'G' ? 2 : floors === 'G+1' ? 4 : 6;
      const cand = generateFloorPlans({
        unit: 'ft',
        buildingType: 'individual',
        plotWidth: 40,
        plotLength: 65,
        facing,
        floors,
        bhk,
        parking: 'single_car',
        hasPooja: true,
        hasDrawing: false,
      }).candidates[0];
      const sd = adaptFloorPlanTo3D(cand);
      const val = validate3DSceneData(sd, cand);
      assert.equal(val.valid, true, `${facing} ${floors} 3D invalid: ${val.errors.join('; ')}`);
      assert.ok(sd.envelope.frontCeilingSlab?.outerBoundsList?.length >= 1);
      assert.equal(sd.envelope.frontCeilingSlab.slabFrontOffsetFt, 1.0);

      const mats = new MaterialManager();
      const house = buildHouseScene(sd, mats);
      if (sd.envelope.frontCeilingSlab.columns.length > 0) {
        assert.ok(house.root.getObjectByName('portico_columns'), `${facing} ${floors} missing portico_columns group`);
      }
      if (floors !== 'G') {
        assert.ok(sd.f1Entry, `${facing} ${floors} missing normalized f1Entry`);
        assert.ok(sd.externalStair?.stairTerraceGate?.bounds, `${facing} ${floors} missing stairTerraceGate`);
        const f1Handle = house.floorHandles[1];
        if (floors === 'G+2') {
          assert.equal(f1Handle.roofGroup.children.length, 0, `${facing} G+2 F1 must not carry a top roof`);
        }
        // Top floor roof slabs must cover ONLY enclosed rooms, leaving F1 Front Open Terrace genuinely open-to-sky
        const topHandle = house.floorHandles[house.floorHandles.length - 1];
        const roofMat = mats.get('roof');
        for (const child of topHandle.roofGroup.children) {
          if (child.material !== roofMat) continue;
          const params = child.geometry?.parameters;
          if (!params || !Number.isFinite(params.width) || !Number.isFinite(params.depth)) continue;
          const rMinX = child.position.x - params.width / 2;
          const rMaxX = child.position.x + params.width / 2;
          const rMinZ = child.position.z - params.depth / 2;
          const rMaxZ = child.position.z + params.depth / 2;
          for (const tb of sd.envelope.frontCeilingSlab.clearTerraceBoundsList) {
            const ovX = Math.min(rMaxX, tb.maxXM) - Math.max(rMinX, tb.minXM);
            const ovZ = Math.min(rMaxZ, tb.maxZM) - Math.max(rMinZ, tb.minZM);
            assert.ok(ovX <= 0.05 || ovZ <= 0.05, `${facing} ${floors} top roof slab covers F1 Front Open Terrace`);
          }
        }
        const f1HasParapet = sd.floors[1].walls.some((w) => w.isParapet);
        assert.equal(f1HasParapet, true, `${facing} ${floors} F1 Front Open Terrace must emit perimeter parapet walls`);
      }
      disposeObject3D(house.root, mats);
      mats.dispose();
    }
  }

  // Negative 3D validator checks: slab encroaching < 1 ft & portico column overlapping car
  const sampleCand = generateFloorPlans({
    unit: 'ft', buildingType: 'individual', plotWidth: 35, plotLength: 55, facing: 'north', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false,
  }).candidates[0];
  const badSlab3d = adaptFloorPlanTo3D(sampleCand);
  badSlab3d.envelope.frontCeilingSlab.outerBoundsList[0].minZM = badSlab3d.plot.bounds.minZM + 0.05;
  assert.equal(validate3DSceneData(badSlab3d, sampleCand).valid, false);

  const badCol3d = adaptFloorPlanTo3D(sampleCand);
  const veh = badCol3d.parking.vehicles[0].bounds;
  badCol3d.envelope.frontCeilingSlab.columns = [{ id: 'bad_col', bounds: { ...veh, wM: 0.23, dM: 0.23, minXM: veh.cxM - 0.11, maxXM: veh.cxM + 0.11, minZM: veh.czM - 0.11, maxZM: veh.czM + 0.11 } }];
  assert.equal(validate3DSceneData(badCol3d, sampleCand).valid, false);
});

test('WalkthroughController climbs Ground EXT. STAIR -> F1 Front Open Terrace -> F1 ENTRY -> Family Lounge on ALL 4 facings', () => {
  for (const facing of ['north', 'south', 'east', 'west']) {
    const cand = generateFloorPlans({
      unit: 'ft',
      buildingType: 'individual',
      plotWidth: 40,
      plotLength: 65,
      facing,
      floors: 'G+1',
      bhk: 4,
      parking: 'single_car',
      hasPooja: true,
      hasDrawing: false,
    }).candidates[0];
    const sd = adaptFloorPlanTo3D(cand);
    const mats = new MaterialManager();
    const house = buildHouseScene(sd, mats);
    const cam = {
      fov: 45,
      near: 0.1,
      position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
      quaternion: { setFromEuler() {} },
      updateProjectionMatrix() {},
    };
    const wc = new WalkthroughController(cam, null, sd, house);
    wc.enter();

    const es = sd.externalStair;
    const f1Elev = sd.floors[1].baseElevM;
    const f1FrontPart = sd.floors[1].parts.find((p) => p.isFrontSlabTerrace);
    const f1Entry = sd.f1Entry;
    const lounge = sd.floors[1].rooms.find((r) => r.type === 'family_lounge');
    assert.ok(es && f1FrontPart && f1Entry && lounge, `${facing} missing walkthrough F1 targets`);

    const yF1 = wc._sampleSupportY(es.flights[0].bounds.cxM, es.flights[0].bounds.czM, wc.footY);
    const yMid = wc._sampleSupportY(es.landings[0].cxM, es.landings[0].czM, yF1);
    const yF2 = wc._sampleSupportY(es.flights[1].bounds.cxM, es.flights[1].bounds.czM, yMid);
    const yUL = wc._sampleSupportY(es.upperLandingBounds.cxM, es.upperLandingBounds.czM, Math.max(yF2, f1Elev - 0.15));
    const yGate = wc._sampleSupportY(es.stairTerraceGate.bounds.cxM, es.stairTerraceGate.bounds.czM, yUL);
    const yTer = wc._sampleSupportY(f1FrontPart.bounds.cxM, f1FrontPart.bounds.czM, yGate);
    const yEnt = wc._sampleSupportY(f1Entry.cxM, f1Entry.czM, yTer);
    const yLounge = wc._sampleSupportY(lounge.parts[0].bounds.cxM, lounge.parts[0].bounds.czM, yEnt);

    assert.ok(yMid > yF1 && yF2 > yMid, `${facing} stair elevations did not ascend`);
    assert.ok(Math.abs(yUL - f1Elev) < 0.05, `${facing} upper landing elevation mismatch (${yUL} vs ${f1Elev})`);
    assert.ok(Math.abs(yGate - f1Elev) < 0.05, `${facing} gate elevation mismatch`);
    assert.ok(Math.abs(yTer - f1Elev) < 0.05, `${facing} terrace elevation mismatch`);
    assert.ok(Math.abs(yEnt - f1Elev) < 0.05, `${facing} F1 ENTRY elevation mismatch`);
    assert.ok(Math.abs(yLounge - f1Elev) < 0.05, `${facing} Family Lounge elevation mismatch`);

    assert.equal(wc._collides(es.stairTerraceGate.bounds.cxM, es.stairTerraceGate.bounds.czM, f1Elev), false, `${facing} stairTerraceGate blocked by wall collider`);
    // Approach F1 ENTRY from outside so smart auto-door opens automatically before crossing
    const savedPos = { x: cam.position.x, y: cam.position.y, z: cam.position.z };
    const savedFootY = wc.footY;
    wc.footY = f1Elev;
    cam.position.set(f1Entry.cxM, f1Elev + wc.eyeHeight, f1Entry.czM);
    wc._updateAutoDoors();
    assert.equal(wc._collides(f1Entry.cxM, f1Entry.czM, f1Elev), false, `${facing} F1 ENTRY door blocked by wall collider`);
    wc.footY = savedFootY;
    cam.position.set(savedPos.x, savedPos.y, savedPos.z);
    wc._updateAutoDoors();
    if (es.entryEdge) {
      const eOff = { north: { dx: 0, dz: -0.4 }, south: { dx: 0, dz: 0.4 }, east: { dx: 0.4, dz: 0 }, west: { dx: -0.4, dz: 0 } }[es.entryEdge.side];
      const eCx = es.entryEdge.orientation === 'h'
        ? (es.entryEdge.startM + es.entryEdge.endM) / 2
        : es.entryEdge.wallPosM + eOff.dx;
      const eCz = es.entryEdge.orientation === 'h'
        ? es.entryEdge.wallPosM + eOff.dz
        : (es.entryEdge.startM + es.entryEdge.endM) / 2;
      assert.equal(wc._collides(eCx, eCz, wc.footY), false, `${facing} Ground EXT. STAIR entry gap blocked by collider`);
    }

    // Simulate walking cleanly through F1 ENTRY from terrace side inward into Family Lounge
    const entryDoor2d = cand.floors[1].connectivity.upperHouseEntryDoor;
    const inwardDir = entryDoor2d?.swingDir
      || ({ north: 'south', south: 'north', east: 'west', west: 'east' }[f1Entry.side || facing]);
    const stepVec = {
      south: { dx: 0, dz: 1, yaw: Math.PI },
      north: { dx: 0, dz: -1, yaw: 0 },
      west: { dx: -1, dz: 0, yaw: Math.PI / 2 },
      east: { dx: 1, dz: 0, yaw: -Math.PI / 2 },
    }[inwardDir];
    assert.ok(stepVec, `${facing} could not resolve inward walkthrough vector`);
    wc.footY = f1Elev;
    cam.position.set(f1Entry.cxM - stepVec.dx * 0.65, f1Elev + wc.eyeHeight, f1Entry.czM - stepVec.dz * 0.65);
    wc.yaw = stepVec.yaw;
    wc.setMoveVector(0, 1);
    for (let s = 0; s < 14; s++) wc.update(0.05);
    const movedDist = Math.hypot(
      cam.position.x - (f1Entry.cxM - stepVec.dx * 0.65),
      cam.position.z - (f1Entry.czM - stepVec.dz * 0.65)
    );
    assert.ok(movedDist > 1.0, `${facing} walkthrough failed to cross F1 ENTRY smoothly (moved ${movedDist.toFixed(2)}m)`);
    assert.equal(wc.getCurrentFloorLabel(), 'First Floor');

    wc.dispose();
    disposeObject3D(house.root, mats);
    mats.dispose();
  }
});

test('3D external stair tiers (G=1, G+1=1, G+2=2), clear headroom >= 2.0m, continuous roof parapet, G roof walk, and 0 F2 warnings', () => {
  const boxesOverlap2D = (a, b, tol = 0.02) =>
    Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX) > tol &&
    Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ) > tol;

  const inspectStairMeshes = (house, sd, label) => {
    const extGroup = house.root.getObjectByName('external_staircase');
    assert.ok(extGroup, `${label}: missing external_staircase group`);
    const tierGroups = extGroup.children.filter((ch) => ch.name && ch.name.startsWith('ext_stair_tier_'));
    const expectedTiers = sd.floorCount > 1 ? sd.floorCount - 1 : 1;
    assert.equal(tierGroups.length, expectedTiers, `${label}: expected ${expectedTiers} stair tier(s), got ${tierGroups.length}`);

    const floorToFloorM = sd.floors[0].floorToFloorM || 3.048;
    for (let ti = 0; ti < tierGroups.length; ti++) {
      const tg = tierGroups[ti];
      const flights = ti === 0 ? sd.externalStair.flights : sd.externalStair.upperFlights;
      const f1 = flights[0];
      const f2 = flights[1];
      const y0 = sd.externalStair.baseElevM + ti * floorToFloorM;
      const f1Box = { minX: f1.bounds.minXM, maxX: f1.bounds.maxXM, minZ: f1.bounds.minZM, maxZ: f1.bounds.maxZM };
      const f2Box = { minX: f2.bounds.minXM, maxX: f2.bounds.maxXM, minZ: f2.bounds.minZM, maxZ: f2.bounds.maxZM };
      // Compute intermediate portion of flight_2 (first 80% of run before final top step)
      const f2Steps = Math.max(4, Number(f2.treads) || 7);
      const frac = (f2Steps - 1) / f2Steps;
      const f2MidBox = { ...f2Box };
      if (f2.direction === 'north') f2MidBox.minZ = f2.bounds.maxZM - f2.bounds.dM * frac;
      else if (f2.direction === 'south') f2MidBox.maxZ = f2.bounds.minZM + f2.bounds.dM * frac;
      else if (f2.direction === 'west') f2MidBox.minX = f2.bounds.maxXM - f2.bounds.wM * frac;
      else f2MidBox.maxX = f2.bounds.minXM + f2.bounds.wM * frac;

      // Inspect flat slabs (landing / arrival / bridge concrete meshes) in this tier
      const flatSlabs = [];
      for (const m of tg.children) {
        const p = m.geometry?.parameters;
        if (!p || !Number.isFinite(p.width) || !Number.isFinite(p.height) || !Number.isFinite(p.depth)) continue;
        // Landing/bridge concrete slabs have height ~ 0.2m and area > 0.2m^2
        if (p.height >= 0.17 && p.height <= 0.24 && p.width * p.depth > 0.25 && m.position.y > y0 + 0.5) {
          flatSlabs.push({
            minX: m.position.x - p.width / 2,
            maxX: m.position.x + p.width / 2,
            minZ: m.position.z - p.depth / 2,
            maxZ: m.position.z + p.depth / 2,
            minY: m.position.y - p.height / 2,
            maxY: m.position.y + p.height / 2,
          });
        }
      }

      // No flat landing/arrival slab in the same tier may overlap Flight 1 or intermediate Flight 2 steps
      for (const sl of flatSlabs) {
        assert.equal(boxesOverlap2D(sl, f1Box, 0.04), false, `${label} tier ${ti}: flat landing slab overlaps Flight 1!`);
        assert.equal(boxesOverlap2D(sl, f2MidBox, 0.04), false, `${label} tier ${ti}: flat landing slab overlaps intermediate Flight 2 treads!`);
      }

      // Headroom check: on G+2 (2 tiers), every step tread on tier 0 must have >= 2.0m clear headroom under tier 1 soffit/slabs
      if (ti + 1 < tierGroups.length) {
        const upperTier = tierGroups[ti + 1];
        const upperBoxes = upperTier.children
          .filter((m) => Number.isFinite(m.geometry?.parameters?.width) && Number.isFinite(m.geometry?.parameters?.height) && Number.isFinite(m.geometry?.parameters?.depth))
          .map((m) => {
            const p = m.geometry.parameters;
            return {
              minX: m.position.x - p.width / 2,
              maxX: m.position.x + p.width / 2,
              minZ: m.position.z - p.depth / 2,
              maxZ: m.position.z + p.depth / 2,
              minY: m.position.y - p.height / 2,
            };
          });
        // Sample tread tops on tier 0 flights
        for (const fl of [f1, f2]) {
          const steps = Math.max(4, Number(fl.treads) || 7);
          const fStartY = fl === f1 ? y0 : y0 + floorToFloorM / 2;
          const rise = (floorToFloorM / 2) / steps;
          const isZ = fl.direction === 'north' || fl.direction === 'south';
          const treadLen = (isZ ? fl.bounds.dM : fl.bounds.wM) / steps;
          for (let si = 0; si < steps; si++) {
            const treadTopY = fStartY + (si + 1) * rise;
            const cx = isZ ? fl.bounds.cxM : (fl.direction === 'east' ? fl.bounds.minXM + (si + 0.5) * treadLen : fl.bounds.maxXM - (si + 0.5) * treadLen);
            const cz = !isZ ? fl.bounds.czM : (fl.direction === 'south' ? fl.bounds.minZM + (si + 0.5) * treadLen : fl.bounds.maxZM - (si + 0.5) * treadLen);
            for (const ub of upperBoxes) {
              if (cx >= ub.minX + 0.04 && cx <= ub.maxX - 0.04 && cz >= ub.minZ + 0.04 && cz <= ub.maxZ - 0.04) {
                const clearance = ub.minY - treadTopY;
                assert.ok(clearance >= 2.0, `${label} tier 0 ${fl.id} step ${si + 1} headroom ${clearance.toFixed(2)}m < 2.0m`);
              }
            }
          }
        }
      }
    }
  };

  // 1. Check all 4 facings × G / G+1 / G+2 on 35×55 (repro East G 2BHK, West G+1 3BHK, N/S/E/W G+1 & G+2)
  for (const facing of ['north', 'south', 'east', 'west']) {
    for (const floors of ['G', 'G+1', 'G+2']) {
      const bhk = floors === 'G' ? 2 : floors === 'G+1' ? 3 : 5;
      const res = generateFloorPlans({
        unit: 'ft', buildingType: 'individual', plotWidth: 35, plotLength: 55, facing, floors, bhk, parking: 'single_car', hasPooja: true, hasDrawing: false,
      });
      assert.equal(res.feasible, true, `${facing} ${floors} 35x55 infeasible`);
      const cand = res.candidates[0];
      const sd = adaptFloorPlanTo3D(cand);
      const val = validate3DSceneData(sd, cand);
      assert.equal(val.valid, true, `${facing} ${floors} 3D error: ${val.errors.join('; ')}`);
      assert.equal(val.warnings.length, 0, `${facing} ${floors} 3D warning (F2 floating door?): ${val.warnings.join('; ')}`);

      // Zero isolated <= 1.25 ft interior parapet stubs or surrounded parapet corner pillars on Open Terrace decks (#116)
      for (const fl of sd.floors) {
        const terraceStubs = fl.walls.filter(
          (w) => w.isParapet && Math.max(w.bounds.wFt, w.bounds.dFt) <= 1.25 && !w.id.startsWith('parapet_front') && !w.id.startsWith('external_seal')
        );
        assert.equal(terraceStubs.length, 0, `${facing} ${floors} F${fl.floorIndex} emitted isolated terrace parapet stub(s): ${terraceStubs.map((s) => s.id).join(', ')}`);
        const openTerraceParts = fl.parts.filter((p) => p.type === 'open_terrace');
        for (const pcp of fl.parapetCornerPillars || []) {
          const hitCount = [
            [pcp.cxM - 0.25, pcp.czM], [pcp.cxM + 0.25, pcp.czM],
            [pcp.cxM, pcp.czM - 0.25], [pcp.cxM, pcp.czM + 0.25],
          ].filter(([px, pz]) =>
            openTerraceParts.some((op) => px >= op.bounds.minXM - 0.05 && px <= op.bounds.maxXM + 0.05 && pz >= op.bounds.minZM - 0.05 && pz <= op.bounds.maxZM + 0.05)
          ).length;
          assert.ok(hitCount < 3, `${facing} ${floors} F${fl.floorIndex} parapetCornerPillar (${pcp.xFt},${pcp.zFt}) sits interior to Open Terrace`);
        }
      }

      const mats = new MaterialManager();
      const house = buildHouseScene(sd, mats);
      inspectStairMeshes(house, sd, `35x55 ${facing} ${floors}`);

      // Verify top roof parapet has ZERO castellated 0.30..0.55m slots between collinear parapet segments
      const topHandle = house.floorHandles[house.floorHandles.length - 1];
      const parapetMat = mats.get('parapet');
      const parapetBoxes = [];
      for (const ch of topHandle.roofGroup.children) {
        if (ch.material !== parapetMat) continue;
        const p = ch.geometry?.parameters;
        if (!p || !Number.isFinite(p.width) || !Number.isFinite(p.depth)) continue;
        parapetBoxes.push({
          minX: ch.position.x - p.width / 2,
          maxX: ch.position.x + p.width / 2,
          minZ: ch.position.z - p.depth / 2,
          maxZ: ch.position.z + p.depth / 2,
          w: p.width,
          d: p.depth,
        });
      }
      assert.ok(parapetBoxes.length >= 4, `${facing} ${floors}: expected top roof parapets`);
      for (let i = 0; i < parapetBoxes.length; i++) {
        for (let j = i + 1; j < parapetBoxes.length; j++) {
          const a = parapetBoxes[i];
          const b = parapetBoxes[j];
          const aH = a.w >= a.d;
          const bH = b.w >= b.d;
          if (aH !== bH) continue;
          if (aH && Math.abs((a.minZ + a.maxZ) / 2 - (b.minZ + b.maxZ) / 2) < 0.05) {
            const gap = Math.max(b.minX - a.maxX, a.minX - b.maxX);
            if (gap > 0.05 && gap < 0.6) {
              assert.fail(`${facing} ${floors} castellated roof parapet notch (${gap.toFixed(2)}m) found on horizontal run`);
            }
          } else if (!aH && Math.abs((a.minX + a.maxX) / 2 - (b.minX + b.maxX) / 2) < 0.05) {
            const gap = Math.max(b.minZ - a.maxZ, a.minZ - b.maxZ);
            if (gap > 0.05 && gap < 0.6) {
              assert.fail(`${facing} ${floors} castellated roof parapet notch (${gap.toFixed(2)}m) found on vertical run`);
            }
          }
        }
      }

      // Verify G-only roof parapet colliders & walkable roof terrace (house roof + portico slab roof!)
      if (floors === 'G') {
        const roofElevM = sd.envelope.plinthHeightM + sd.floors[0].floorToFloorM;
        const roofParapetColliders = (house.colliders || []).filter((c) => c.floorIndex === 0 && c.minY >= roofElevM - 0.1);
        assert.ok(roofParapetColliders.length >= 3, `${facing} G missing top roof parapet colliders`);

        const cam = { fov: 45, near: 0.1, position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, quaternion: { setFromEuler() {} }, updateProjectionMatrix() {} };
        const wc = new WalkthroughController(cam, null, sd, house);
        wc.enter();
        const es = sd.externalStair;
        const yF1 = wc._sampleSupportY(es.flights[0].bounds.cxM, es.flights[0].bounds.czM, wc.footY);
        const yMid = wc._sampleSupportY(es.landings[0].cxM, es.landings[0].czM, yF1);
        const yF2 = wc._sampleSupportY(es.flights[1].bounds.cxM, es.flights[1].bounds.czM, yMid);
        const yRoofMain = wc._sampleSupportY(sd.envelope.outerBounds.cxM, sd.envelope.outerBounds.czM, yF2);
        const slabB = sd.envelope.frontCeilingSlab.outerBoundsList[0];
        const yRoofPortico = wc._sampleSupportY(slabB.cxM, slabB.czM, yRoofMain);
        const yOffPlot = wc._sampleSupportY(sd.plot.bounds.maxXM + 3.0, sd.plot.bounds.maxZM + 3.0, yRoofMain);
        assert.ok(Math.abs(yRoofMain - roofElevM) < 0.05, `${facing} G main roof walkable elevation mismatch`);
        assert.ok(Math.abs(yRoofPortico - roofElevM) < 0.05, `${facing} G portico roof walkable elevation mismatch`);
        assert.ok(yOffPlot < 0.2, `${facing} G stepping off roof should fall to yard, got ${yOffPlot}`);
        wc.dispose();
      }

      // Verify 35x55 G+1 Walkthrough across all 4 facings climbs cleanly to F1 Front Open Terrace -> F1 ENTRY -> Family Lounge
      if (floors === 'G+1') {
        const cam = { fov: 45, near: 0.1, position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, quaternion: { setFromEuler() {} }, updateProjectionMatrix() {} };
        const wc = new WalkthroughController(cam, null, sd, house);
        wc.enter();
        const es = sd.externalStair;
        const f1Elev = sd.floors[1].baseElevM;
        const f1FrontPart = sd.floors[1].parts.find((p) => p.isFrontSlabTerrace);
        const yF1 = wc._sampleSupportY(es.flights[0].bounds.cxM, es.flights[0].bounds.czM, wc.footY);
        const yMid = wc._sampleSupportY(es.landings[0].cxM, es.landings[0].czM, yF1);
        const yF2 = wc._sampleSupportY(es.flights[1].bounds.cxM, es.flights[1].bounds.czM, yMid);
        const yUL = wc._sampleSupportY(es.upperLandingBounds.cxM, es.upperLandingBounds.czM, Math.max(yF2, f1Elev - 0.15));
        const yGate = wc._sampleSupportY(es.stairTerraceGate.bounds.cxM, es.stairTerraceGate.bounds.czM, yUL);
        const yTer = wc._sampleSupportY(f1FrontPart.bounds.cxM, f1FrontPart.bounds.czM, yGate);
        const yEnt = wc._sampleSupportY(sd.f1Entry.cxM, sd.f1Entry.czM, yTer);
        assert.ok(Math.abs(yUL - f1Elev) < 0.05 && Math.abs(yGate - f1Elev) < 0.05 && Math.abs(yTer - f1Elev) < 0.05 && Math.abs(yEnt - f1Elev) < 0.05);
        assert.equal(wc._collides(es.stairTerraceGate.bounds.cxM, es.stairTerraceGate.bounds.czM, f1Elev), false);
        wc.footY = f1Elev;
        cam.position.set(sd.f1Entry.cxM, f1Elev + wc.eyeHeight, sd.f1Entry.czM);
        wc._updateAutoDoors();
        assert.equal(wc._collides(sd.f1Entry.cxM, sd.f1Entry.czM, f1Elev), false);
        wc.dispose();
      }

      disposeObject3D(house.root, mats);
      mats.dispose();
    }
  }
});

test('Upgraded 3D realism, dynamic scaling, fixed 75° walkthrough FOV, and smart automatic doors', () => {
  // 1. Larger plot footprints produce strictly larger 3D building bounding boxes (no fixed-box stretching!)
  const sizes = [];
  for (const [plotWidth, plotLength, bhk, parking] of [[30, 50, 2, 'single_car'], [40, 60, 3, 'single_car'], [55, 70, 3, 'single_car']]) {
    const res = generateFloorPlans({ unit: 'ft', buildingType: 'individual', plotWidth, plotLength, facing: 'east', floors: 'G', bhk, parking, hasPooja: true, hasDrawing: false });
    assert.equal(res.feasible, true);
    const sd = adaptFloorPlanTo3D(res.candidates[0]);
    sizes.push(sd.envelope.outerBounds.wM * sd.envelope.outerBounds.dM);
  }
  assert.ok(sizes[1] > sizes[0] * 1.35, `Expected 40x60 building (${sizes[1].toFixed(1)}m²) > 30x50 (${sizes[0].toFixed(1)}m²)`);
  assert.ok(sizes[2] > sizes[1] * 1.35, `Expected 55x70 building (${sizes[2].toFixed(1)}m²) > 40x60 (${sizes[1].toFixed(1)}m²)`);

  // 2. Doors/windows/fans emitted on full house & isolated rooms; all doors start closed cleanly
  const res = generateFloorPlans({ unit: 'ft', buildingType: 'individual', plotWidth: 35, plotLength: 55, facing: 'west', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false });
  assert.equal(res.feasible, true);
  const sd = adaptFloorPlanTo3D(res.candidates[0]);
  const mats = new MaterialManager();
  const house = buildHouseScene(sd, mats);
  assert.ok(house.doorInteractables.length >= 4, 'Expected automatic hinged doors');
  assert.ok(house.windowInteractables.length >= 2, 'Expected interactive sliding windows');
  assert.ok(house.fanRotors.length >= 3, 'Expected ceiling fan rotors in major rooms');
  assert.ok(house.doorInteractables.every((d) => !d.isOpen), 'All doors start cleanly closed outside walkthrough');

  // 3. Fixed 75° walkthrough FOV + smart proximity hysteresis (auto-open <= 2.05m, stay open through doorway, close >= 2.95m)
  const targetDoor = house.doorInteractables.find((d) => d.label === 'Door');
  assert.ok(targetDoor, 'Expected at least one interior door');

  const cam = {
    fov: 45,
    near: 0.1,
    position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    quaternion: { setFromEuler() {} },
    updateProjectionMatrix() {},
  };
  let navTriggered = false;
  const wc = new WalkthroughController(cam, null, sd, house, { onUserNavigate: () => { navTriggered = true; } });
  wc.enter();
  assert.equal(wc.fov, 75, 'Walkthrough FOV must be fixed at 75°');
  assert.equal(cam.fov, 75);
  assert.equal(typeof wc.setFov, 'undefined', 'FOV must not be adjustable');
  assert.equal(typeof wc.setSensitivity, 'undefined', 'Sensitivity selector must be removed');
  assert.equal(typeof wc.interactNearest, 'undefined', 'Doors must not require E-key interaction');

  // Place far from target door (> 3.2m) -> stays closed & blocks collision
  wc.footY = targetDoor.collider.minY;
  cam.position.set(targetDoor.worldCenter.x + 4.5, targetDoor.collider.minY + wc.eyeHeight, targetDoor.worldCenter.z);
  wc._updateAutoDoors();
  assert.equal(targetDoor.isOpen, false);
  const dcx = (targetDoor.collider.minX + targetDoor.collider.maxX) / 2;
  const dcz = (targetDoor.collider.minZ + targetDoor.collider.maxZ) / 2;
  assert.equal(wc._collides(dcx, dcz, targetDoor.collider.minY + 0.01), true, 'Far closed door blocks collision');

  // Approach within open threshold (1.5m) -> opens automatically & clears walkthrough path!
  cam.position.set(targetDoor.worldCenter.x + 1.5, targetDoor.collider.minY + wc.eyeHeight, targetDoor.worldCenter.z);
  wc._updateAutoDoors();
  assert.equal(targetDoor.isOpen, true, 'Door must auto-open when approaching');
  assert.equal(targetDoor.targetAngle, targetDoor.openAngle);
  assert.equal(wc._collides(dcx, dcz, targetDoor.collider.minY + 0.01), false, 'Auto-opened door must clear walkthrough path');

  // Hysteresis check: pause inside doorway zone (2.4m, between 2.05m and 2.95m) -> stays open (no flicker!)
  cam.position.set(targetDoor.worldCenter.x + 2.4, targetDoor.collider.minY + wc.eyeHeight, targetDoor.worldCenter.z);
  wc._updateAutoDoors();
  assert.equal(targetDoor.isOpen, true, 'Door must stay open inside hysteresis band');

  // Walk away (>= 3.2m) -> closes automatically!
  cam.position.set(targetDoor.worldCenter.x + 3.2, targetDoor.collider.minY + wc.eyeHeight, targetDoor.worldCenter.z);
  wc._updateAutoDoors();
  assert.equal(targetDoor.isOpen, false, 'Door must auto-close once user walks away');

  // Moving joystick fires onUserNavigate (auto-dismisses first-walkthrough instructions)
  wc.setMoveVector(0, 0.5);
  assert.equal(navTriggered, true);
  wc.dispose();

  // Isolated room view carries the EXACT same fan & door/window contract
  const living = sd.floors[0].rooms.find((r) => r.type === 'living');
  const isoModel = buildRoomIsolatedModel(sd, living.id, mats);
  assert.ok(isoModel.fanRotors.length >= 1, 'Isolated living room should include ceiling fan');
  assert.ok(isoModel.doorInteractables.length >= 1, 'Isolated living room should include hinged door');
  disposeObject3D(isoModel.root, mats);
  disposeObject3D(house.root, mats);
  mats.dispose();
});
