/**
 * Automated verification for the Blender-powered 2D-to-3D pipeline:
 *   - 2D-to-3D deterministic adapter & Vastu cardinal orientation fidelity
 *   - 3D geometry validator & negative boundary checks
 *   - Blender 5.x detection, public status redaction, and input/bundle validation
 *   - End-to-end Blender generation (`house.blend`, `house.glb`, `floors/*.glb`,
 *     `rooms/*.glb`, `preview.png`, `manifest.json`) & SHA-256 caching
 *   - HTTP `/api/3d/*` routes including strict `.blend` & path-traversal blocking
 *   - WalkthroughController keeps the chosen field of view, smart auto-door hysteresis, and
 *     multi-floor stair climbing using real Blender-exported manifest geometry
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { generateFloorPlans } from '../src/engine/floorPlanEngine.js';
import { adaptFloorPlanTo3D } from '../src/viewer3d/floorPlanDataAdapter.js';
import { validate3DSceneData } from '../src/viewer3d/geometryValidator3d.js';
import { WalkthroughController } from '../src/viewer3d/walkthroughController.js';
import { BlenderExecutableManager } from '../src/server/blender/blenderExecutableManager.js';
import {
  validateSceneInputForBlender,
  validateGlbFile,
  validateExportedBundle,
} from '../src/server/blender/modelValidationService.js';
import {
  ModelGenerationJobManager,
  MODEL_CACHE_VERSION,
  computeSceneGeometryHash,
} from '../src/server/blender/modelGenerationJobManager.js';
import {
  parseGlbJsonChunk,
} from '../src/server/blender/modelValidationService.js';
import { HouseBuilder } from '../src/viewer3d/webhouse/houseBuilder.js';
import { createAppServer } from '../server.js';

const MATRIX = [
  { name: 'Tight feasible North G 2BHK 25x40 bike no-pooja', plotWidth: 25, plotLength: 40, facing: 'north', floors: 'G', bhk: 2, parking: 'bike', hasPooja: false, hasDrawing: false },
  { name: 'North G 2BHK 30x50 single_car pooja', plotWidth: 30, plotLength: 50, facing: 'north', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
  { name: 'South G 2BHK 30x50 single_car pooja', plotWidth: 30, plotLength: 50, facing: 'south', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
  { name: 'East G 2BHK 35x55 single_car pooja', plotWidth: 35, plotLength: 55, facing: 'east', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
  { name: 'Intermediate South G+1 4BHK 37x58 single_car pooja', plotWidth: 37, plotLength: 58, facing: 'south', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false },
  { name: 'East G 3BHK 40x60 single_car pooja', plotWidth: 40, plotLength: 60, facing: 'east', floors: 'G', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: false },
  { name: 'West G+1 4BHK 40x65 single_car pooja', plotWidth: 40, plotLength: 65, facing: 'west', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false },
  { name: 'East G+1 5BHK 50x65 single_car pooja+drawing', plotWidth: 50, plotLength: 65, facing: 'east', floors: 'G+1', bhk: 5, parking: 'single_car', hasPooja: true, hasDrawing: true },
  { name: 'North G+2 6BHK 45x60 single_car no-pooja', plotWidth: 45, plotLength: 60, facing: 'north', floors: 'G+2', bhk: 6, parking: 'single_car', hasPooja: false, hasDrawing: false },
  { name: 'South G+2 9BHK 55x70 single_car pooja+drawing', plotWidth: 55, plotLength: 70, facing: 'south', floors: 'G+2', bhk: 9, parking: 'single_car', hasPooja: true, hasDrawing: true },
];

for (const cfg of MATRIX) {
  test(`3D adapter + validator + Blender input check: ${cfg.name}`, () => {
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

      const bVal = validateSceneInputForBlender(sceneData);
      assert.equal(
        bVal.valid,
        true,
        `Option ${ci + 1} (${cfg.name}) failed Blender input validation: ${bVal.errors.join('; ')}`
      );

      assert.deepEqual(sceneData.cardinals.north, { x: 0, z: -1 });
      assert.deepEqual(sceneData.cardinals.south, { x: 0, z: 1 });
      assert.deepEqual(sceneData.cardinals.east, { x: 1, z: 0 });
      assert.deepEqual(sceneData.cardinals.west, { x: -1, z: 0 });

      for (let fi = 1; fi < sceneData.floors.length; fi++) {
        assert.ok(
          sceneData.floors[fi].baseElevM > sceneData.floors[fi - 1].baseElevM,
          `Floor ${fi} elevation must exceed floor ${fi - 1}`
        );
      }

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

      const envCx = sceneData.envelope.innerBounds.cxM;
      const envCz = sceneData.envelope.innerBounds.czM;
      const gf = sceneData.floors[0];
      const kitchen = gf.rooms.find((r) => r.type === 'kitchen');
      assert.ok(kitchen, `Kitchen expected on ground floor for ${cfg.name}`);
      assert.ok(
        kitchen.bbox.cxM > envCx - 0.5 && kitchen.bbox.czM > envCz - 0.5,
        `Kitchen must remain in SE quadrant (+X,+Z) for ${cfg.name} Opt ${ci + 1}`
      );

      if (cfg.hasPooja) {
        const pooja = gf.rooms.find((r) => r.type === 'pooja');
        assert.ok(pooja, `Pooja expected on ground floor for ${cfg.name}`);
        assert.ok(
          pooja.bbox.cxM > envCx - 0.5 && pooja.bbox.czM < envCz + 0.5,
          `Pooja must remain in NE quadrant (+X,-Z) for ${cfg.name} Opt ${ci + 1}`
        );
      } else {
        assert.equal(gf.rooms.find((r) => r.type === 'pooja'), undefined);
      }
    }
  });
}

test('3D room dimensions & areas match source 2D coordinates identically', () => {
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
    assert.ok(Math.abs(room.areaSqFt - expectedArea) < 0.05, `Area mismatch for ${room.id}`);
    const expectedWM = (Math.max(...srcParts.map((p) => p.x + p.w)) - Math.min(...srcParts.map((p) => p.x))) * 0.3048;
    const expectedDM = (Math.max(...srcParts.map((p) => p.y + p.h)) - Math.min(...srcParts.map((p) => p.y))) * 0.3048;
    assert.ok(Math.abs(room.bbox.wM - expectedWM) < 0.005, `Width mismatch for ${room.id}`);
    assert.ok(Math.abs(room.bbox.dM - expectedDM) < 0.005, `Depth mismatch for ${room.id}`);
  }
});

test('Open-plan dining, kitchen access, door-free passages, grounded TV units, and non-overlapping openings', () => {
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
        assert.equal(badDining, false, `${cfg.facing} F${fl.floorIndex} boxed dining`);
        assert.equal(badKitchen, false, `${cfg.facing} F${fl.floorIndex} blocked kitchen`);
        assert.equal(badPassage, false, `${cfg.facing} F${fl.floorIndex} blocked passage`);
      }

      for (const rm of fl.rooms) {
        for (const f of rm.furniture) {
          if (f.kind === 'tv_unit') {
            assert.equal(Boolean(f.mountedOnSolidWall || f.needsStandPanel), true);
          }
        }
      }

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
            assert.ok(ov <= 0.05, `${cfg.facing} F${fl.floorIndex} wall ${w.id}: ${a.id} overlaps ${b.id}`);
          }
        }
      }
    }
  }
});

test('Validator negative checks and GLB integrity verification', () => {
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

  assert.equal(validateSceneInputForBlender(null).valid, false);
  const badFacing = adaptFloorPlanTo3D(sampleCand);
  badFacing.facing = 'diagonal';
  assert.equal(validateSceneInputForBlender(badFacing).valid, false);

  // Corrupt GLB rejected
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glb_test_'));
  const badGlb = path.join(tmpDir, 'bad.glb');
  fs.writeFileSync(badGlb, Buffer.alloc(400, 0x41));
  assert.equal(validateGlbFile(badGlb).valid, false);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Dynamic building scaling holds across plot sizes (30x50 < 40x60 < 55x70)', () => {
  const sizes = [];
  for (const [plotWidth, plotLength, bhk] of [[30, 50, 2], [40, 60, 3], [55, 70, 3]]) {
    const res = generateFloorPlans({ unit: 'ft', buildingType: 'individual', plotWidth, plotLength, facing: 'east', floors: 'G', bhk, parking: 'single_car', hasPooja: true, hasDrawing: false });
    assert.equal(res.feasible, true);
    const sd = adaptFloorPlanTo3D(res.candidates[0]);
    sizes.push(sd.envelope.outerBounds.wM * sd.envelope.outerBounds.dM);
  }
  assert.ok(sizes[1] > sizes[0] * 1.35, `Expected 40x60 (${sizes[1].toFixed(1)}m²) > 30x50 (${sizes[0].toFixed(1)}m²)`);
  assert.ok(sizes[2] > sizes[1] * 1.35, `Expected 55x70 (${sizes[2].toFixed(1)}m²) > 40x60 (${sizes[1].toFixed(1)}m²)`);
});

test('Blender detection, 3-plan end-to-end generation, caching, security, and WalkthroughController', { timeout: 360000 }, async (t) => {
  const bm = new BlenderExecutableManager();
  const info = await bm.detect();
  if (!info.available) {
    t.skip('This computer has no Blender. The browser-built house is covered by webHouse.test.js.');
    return;
  }

  assert.equal(MODEL_CACHE_VERSION, 'b53_v30', 'Cache version must match b53_v30');

  // Public status omits local executable path
  const pub = bm.getPublicStatus(info);
  assert.equal(pub.available, true);
  assert.equal(pub.gltfExport, true);
  assert.equal('executable' in pub, false);

  const jobMgr = new ModelGenerationJobManager({ rootDir: process.cwd(), blenderManager: bm });
  const server = createAppServer({ rootDir: process.cwd(), blenderManager: bm, blenderJobManager: jobMgr });
  server.keepAliveTimeout = 0; // drawing plans here can stall this process past the usual 5 seconds
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const rawGetStatus = (reqPath) => new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: reqPath }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });

  const generateViaApi = async (cfg) => {
    const res = generateFloorPlans({ unit: 'ft', buildingType: 'individual', ...cfg });
    assert.equal(res.feasible, true, `Expected feasible plan for ${cfg.label}`);
    const sd = adaptFloorPlanTo3D(res.candidates[0]);
    const payload = { ...sd };
    delete payload.roomsById;
    delete payload.allRooms;

    const genRes = await fetch(`${baseUrl}/api/3d/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sceneData: payload }),
    });
    assert.ok(genRes.status === 200 || genRes.status === 202);
    let job = await genRes.json();
    assert.equal(job.ok, true);

    while (job.status !== 'ready') {
      assert.notEqual(job.status, 'failed', `Blender job failed for ${cfg.label}: ${job.error}`);
      await new Promise((r) => setTimeout(r, 900));
      const pRes = await fetch(`${baseUrl}/api/3d/jobs/${encodeURIComponent(job.jobId)}`);
      assert.equal(pRes.status, 200);
      job = await pRes.json();
    }
    return { sd, payload, job };
  };

  const made = [];
  try {
    // 1. GET /api/3d/status
    const stRes = await fetch(`${baseUrl}/api/3d/status`);
    assert.equal(stRes.status, 200);
    const stJson = await stRes.json();
    assert.equal(stJson.ok, true);
    assert.equal(stJson.available, true);
    assert.equal('executable' in stJson, false);

    // 2. Generate 3 distinct real Blender plans (30x50 N G 2BHK, 40x65 W G+1 4BHK, 55x70 S G+2 9BHK)
    const plans = [
      { label: '30x50 North G 2BHK', plotWidth: 30, plotLength: 50, facing: 'north', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
      { label: '40x65 West G+1 4BHK', plotWidth: 40, plotLength: 65, facing: 'west', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false },
      { label: '55x70 South G+2 9BHK', plotWidth: 55, plotLength: 70, facing: 'south', floors: 'G+2', bhk: 9, parking: 'single_car', hasPooja: true, hasDrawing: true },
    ];

    const exportedFootprints = [];
    let midResult = null;
    for (const cfg of plans) {
      const r = await generateViaApi(cfg);
      const { sd, job } = r;
      const m = job.manifest;
      assert.ok(m && m.houseUrl && m.previewUrl);
      assert.equal(m.floors.length, sd.floors.length, `${cfg.label} floor count mismatch`);
      assert.equal(m.rooms.length, sd.allRooms.length, `${cfg.label} room count mismatch`);
      assert.ok(m.doors.length >= 4);
      assert.ok(m.windows.length >= 4);
      const moving = [...m.doors, ...m.windows].map((d) => d.nodeName);
      assert.equal(new Set(moving).size, moving.length, `${cfg.label} doors/windows share a node name`);

      const outDir = path.join(process.cwd(), 'generated-houses', m.modelHash);
      const bVal = validateExportedBundle(outDir, sd);
      assert.equal(bVal.valid, true, `${cfg.label} bundle invalid: ${bVal.errors.join('; ')}`);

      // Strict GLB JSON check: zero water_tank nodes when includeWaterTank is false
      const parsed = parseGlbJsonChunk(path.join(outDir, 'house.glb'));
      assert.equal(parsed.valid, true, `${cfg.label} house.glb JSON parse failed`);
      const nodeNames = (parsed.json.nodes || []).map((n) => n.name || '');
      // Merged meshes keep the viewer responsive (a G+2 house once needed 3,455 draw calls).
      const prims = (parsed.json.meshes || []).flatMap((m) => m.primitives);
      assert.ok(prims.length < 500, `Too many draw calls: ${prims.length}`);
      const shaded = prims.filter((q) => q.attributes.COLOR_0 !== undefined).length;
      assert.ok(shaded > prims.length * 0.4, `Baked contact shading missing (${shaded}/${prims.length})`);
      made.push({ label: cfg.label, sd, m, nodeNames });
      const tankNodes = nodeNames.filter((n) => /water_tank/i.test(n));
      assert.equal(tankNodes.length, 0, `${cfg.label} leaked water_tank nodes: ${tankNodes.join(', ')}`);

      // Check real GLB exported building footprint from slab_f0 accessors
      const slabNodes = (parsed.json.nodes || []).filter((n) => /^(?:nc_|m_)?slab_f0/i.test(n.name || '') && n.mesh !== undefined);
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const sn of slabNodes) {
        const mesh = parsed.json.meshes[sn.mesh];
        for (const prim of (mesh?.primitives || [])) {
          const acc = parsed.json.accessors[prim.attributes?.POSITION];
          if (!acc?.min || !acc?.max) continue;
          const tx = sn.translation ? sn.translation[0] : 0;
          const tz = sn.translation ? sn.translation[2] : 0;
          minX = Math.min(minX, acc.min[0] + tx);
          maxX = Math.max(maxX, acc.max[0] + tx);
          minZ = Math.min(minZ, acc.min[2] + tz);
          maxZ = Math.max(maxZ, acc.max[2] + tz);
        }
      }
      assert.ok(Number.isFinite(minX) && maxX > minX && maxZ > minZ, `${cfg.label} slab_f0 bounds missing`);
      exportedFootprints.push((maxX - minX) * (maxZ - minZ));

      // Verify manifest.json is served with no-cache
      const mRes = await fetch(`${baseUrl}/api/3d/models/${m.modelHash}/manifest.json`);
      assert.equal(mRes.status, 200);
      assert.match(mRes.headers.get('cache-control') || '', /no-cache/i);

      if (cfg.label === '40x65 West G+1 4BHK') {
        midResult = r;
      }
    }

    assert.ok(
      exportedFootprints[0] < exportedFootprints[1] && exportedFootprints[1] < exportedFootprints[2],
      `Exported GLB footprints must scale strictly (30x50 < 40x65 < 55x70): ${exportedFootprints.map((v) => v.toFixed(1)).join(' < ')}`
    );

    const { sd, payload, job } = midResult;
    const m = job.manifest;
    assert.ok(m.stairWalkZones.length >= 4);

    // 3. Repeat request returns cached model immediately (HTTP 200, cached: true)
    const cacheRes = await fetch(`${baseUrl}/api/3d/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sceneData: payload }),
    });
    assert.equal(cacheRes.status, 200);
    const cacheJob = await cacheRes.json();
    assert.equal(cacheJob.cached, true);
    assert.equal(cacheJob.manifest.modelHash, computeSceneGeometryHash(sd, MODEL_CACHE_VERSION));
    assert.notEqual(
      computeSceneGeometryHash({ ...sd, includeWaterTank: true }, MODEL_CACHE_VERSION),
      cacheJob.manifest.modelHash,
      'includeWaterTank flag must affect cache hash'
    );

    // 4. Serving GLB, room GLB, and preview PNG works; .blend, traversal & malformed URI are BLOCKED
    const hRes = await fetch(`${baseUrl}${m.houseUrl}`);
    assert.equal(hRes.status, 200);
    assert.equal(hRes.headers.get('content-type'), 'model/gltf-binary');
    const hBytes = Buffer.from(await hRes.arrayBuffer());
    assert.equal(hBytes.toString('ascii', 0, 4), 'glTF');

    const rRes = await fetch(`${baseUrl}${m.rooms[0].url}`);
    assert.equal(rRes.status, 200);
    const rBytes = Buffer.from(await rRes.arrayBuffer());
    assert.equal(rBytes.toString('ascii', 0, 4), 'glTF');

    const pImgRes = await fetch(`${baseUrl}${m.previewUrl}`);
    assert.equal(pImgRes.status, 200);
    assert.equal(pImgRes.headers.get('content-type'), 'image/png');

    assert.equal(await rawGetStatus(`/api/3d/models/${m.modelHash}/house.blend`), 404, '.blend source file must never be exposed');
    const travDotDot = await rawGetStatus(`/api/3d/models/${m.modelHash}/../${m.modelHash}/house.glb`);
    const travEncoded = await rawGetStatus(`/api/3d/models/${m.modelHash}/%2e%2e/${m.modelHash}/house.glb`);
    const malformedUri = await rawGetStatus(`/api/3d/models/${m.modelHash}/%E0%A4%A`);
    assert.ok([400, 403, 404].includes(travDotDot), `Expected .. block, got ${travDotDot}`);
    assert.ok([400, 403, 404].includes(travEncoded), `Expected %2e%2e block, got ${travEncoded}`);
    assert.equal(malformedUri, 400, `Expected malformed URI 400, got ${malformedUri}`);

    // 5. WalkthroughController on REAL Blender-exported manifest geometry
    const houseProxy = {
      colliders: m.colliders,
      stairWalkZones: m.stairWalkZones,
      floorHandles: sd.floors.map((f) => ({ floorIndex: f.floorIndex, furnitureGroup: { visible: true } })),
      doorInteractables: m.doors.map((d) => ({
        ...d,
        currentAngle: d.closedAngle,
        targetAngle: d.closedAngle,
        isOpen: false,
      })),
    };
    const cam = {
      fov: 80,
      near: 0.1,
      position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
      quaternion: { setFromEuler() {} },
      updateProjectionMatrix() {},
    };
    let navTriggered = false;
    const wc = new WalkthroughController(cam, null, sd, houseProxy, { onUserNavigate: () => { navTriggered = true; } });
    wc.enter();
    assert.equal(cam.fov, 80, 'The walkthrough keeps the field of view the user chose');
    assert.equal(typeof wc.setFov, 'undefined');
    assert.equal(typeof wc.setSensitivity, 'undefined');
    assert.equal(typeof wc.interactNearest, 'undefined');

    // Verify spawn does NOT trap the user inside furniture or walls
    assert.equal(
      wc._collides(cam.position.x, cam.position.z, wc.footY),
      false,
      'Walkthrough spawn must not start trapped in collision geometry'
    );

    // Verify solid waist-height furniture collision blocks walking straight into bed/sofa
    const solidFurn = sd.floors[0].rooms
      .flatMap((rm) => rm.furniture || [])
      .find((f) => ['sofa', 'bed', 'wardrobe'].includes(f.kind) && f.bounds);
    assert.ok(solidFurn, 'Expected at least one solid ground-floor furniture item');
    assert.equal(
      wc._collides(solidFurn.bounds.cxM, solidFurn.bounds.czM, 0.4572),
      true,
      `Expected ${solidFurn.kind} interior to block walkthrough collision`
    );

    // Auto-door proximity hysteresis (2.05m open / 2.95m close)
    const targetDoor = houseProxy.doorInteractables.find((d) => d.label === 'Door') || houseProxy.doorInteractables[0];
    wc.footY = targetDoor.collider.minY;
    cam.position.set(targetDoor.worldCenter.x + 4.5, targetDoor.collider.minY + wc.eyeHeight, targetDoor.worldCenter.z);
    wc._updateAutoDoors();
    assert.equal(targetDoor.isOpen, false);

    cam.position.set(targetDoor.worldCenter.x + 1.5, targetDoor.collider.minY + wc.eyeHeight, targetDoor.worldCenter.z);
    wc._updateAutoDoors();
    assert.equal(targetDoor.isOpen, true);
    assert.equal(targetDoor.targetAngle, targetDoor.openAngle);

    cam.position.set(targetDoor.worldCenter.x + 2.4, targetDoor.collider.minY + wc.eyeHeight, targetDoor.worldCenter.z);
    wc._updateAutoDoors();
    assert.equal(targetDoor.isOpen, true, 'Door must stay open inside hysteresis band');

    cam.position.set(targetDoor.worldCenter.x + 3.2, targetDoor.collider.minY + wc.eyeHeight, targetDoor.worldCenter.z);
    wc._updateAutoDoors();
    assert.equal(targetDoor.isOpen, false, 'Door must auto-close once user leaves');

    // Stair climbing from Ground -> F1 Open Terrace -> F1 ENTRY -> Family Lounge
    const es = sd.externalStair;
    const f1Elev = sd.floors[1].baseElevM;
    const f1FrontPart = sd.floors[1].parts.find((p) => p.isFrontSlabTerrace);
    const yF1 = wc._sampleSupportY(es.flights[0].bounds.cxM, es.flights[0].bounds.czM, 0.4572);
    const yMid = wc._sampleSupportY(es.landings[0].cxM, es.landings[0].czM, yF1);
    const yF2 = wc._sampleSupportY(es.flights[1].bounds.cxM, es.flights[1].bounds.czM, yMid);
    const yUL = wc._sampleSupportY(es.upperLandingBounds.cxM, es.upperLandingBounds.czM, Math.max(yF2, f1Elev - 0.15));
    const yTer = wc._sampleSupportY(f1FrontPart.bounds.cxM, f1FrontPart.bounds.czM, yUL);
    assert.ok(yMid > yF1 && yF2 > yMid, 'Stair elevations must ascend cleanly');
    assert.ok(Math.abs(yUL - f1Elev) < 0.05 && Math.abs(yTer - f1Elev) < 0.05);

    wc.setMoveVector(0, 0.5);
    assert.equal(navTriggered, true);
    wc.dispose();

    // Verify no legacy procedural builders directory remains
    assert.equal(fs.existsSync(path.join(process.cwd(), 'src', 'viewer3d', 'builders')), false);
    assert.equal(fs.existsSync(path.join(process.cwd(), 'src', 'viewer3d', 'materialManager.js')), false);
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    if (typeof server.dispose === 'function') server.dispose();
  }

  // After the server is closed: these builds take seconds, long enough for its idle connections to expire.
  for (const { label, sd, m, nodeNames } of made) {
    // The house a browser builds by itself has the same parts, doors, windows and walking space.
    const own = new HouseBuilder(sd).house();
    const rounded = (v) => JSON.parse(JSON.stringify(v, (k, q) => (typeof q === 'number' ? Math.round(q * 1000) / 1000 + 0 : q)));
    for (const key of ['doors', 'windows', 'colliders', 'stairWalkZones']) assert.deepEqual(rounded(own.manifest[key]), rounded(m[key]), `${label}: ${key} differ in the browser-built house`);
    const ownNames = new Set([...own.model.nodes, ...own.model.meshes].map((n) => n.name));
    const lacking = nodeNames.filter((n) => /^(nc_|m_|floor_|roof_|ceiling_|furniture_)/.test(n) && !/Decor/.test(n) && !ownNames.has(n.replace(/\.\d+$/, '')));
    assert.deepEqual(lacking, [], `${label}: parts missing in the browser-built house`);
  }
});

/** Whether a person can walk on one level from one spot to another, past everything that stands there. */
function canWalk(colliders, area, y, from, to) {
  const near = colliders.filter((c) => c.maxY > y + 0.35 && c.minY < y + 1.6);
  const [step, body] = [0.06, 0.17];
  const free = (x, z) => x > area.minXM && x < area.maxXM && z > area.minZM && z < area.maxZM
    && !near.some((c) => x > c.minX - body && x < c.maxX + body && z > c.minZ - body && z < c.maxZ + body);
  const key = (i, j) => `${i},${j}`;
  const queue = [[0, 0]];
  const seen = new Set([key(0, 0)]);
  while (queue.length) {
    const [i, j] = queue.pop();
    const [x, z] = [from.x + i * step, from.z + j * step];
    if (Math.hypot(x - to.x, z - to.z) < 0.15) return true;
    for (const [a, b] of [[i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]]) {
      if (!seen.has(key(a, b)) && free(from.x + a * step, from.z + b * step)) { seen.add(key(a, b)); queue.push([a, b]); }
    }
  }
  return false;
}

for (const facing of ['north', 'south', 'east', 'west']) {
  test(`Stairs, side passage, roof and steel steps are right for ${facing} facing houses`, () => {
    for (const [floors, bhk, w, l] of [['G', 2, 35, 50], ['G+1', 3, 30, 50], ['G+1', 4, 40, 60], ['G+2', 5, 35, 55]]) {
      const res = generateFloorPlans({ unit: 'ft', buildingType: 'individual', plotWidth: w, plotLength: l, facing, floors, bhk, parking: 'single_car', hasPooja: true, hasDrawing: false });
      for (const cand of res.candidates) {
        const sd = adaptFloorPlanTo3D(cand);
        const label = `${facing} ${w}x${l} ${floors} ${cand.strategyId}`;
        const top = sd.floors[sd.floorCount - 1];
        const { colliders } = new HouseBuilder(sd).house().manifest;
        const plot = sd.plot.bounds;

        const es = sd.externalStair;
        const mid = (b) => ({ x: (b.minXM + b.maxXM) / 2, z: (b.minZM + b.maxZM) / 2 });
        const hits = (p, q) => Math.min(p.maxXM, q.maxXM) - Math.max(p.minXM, q.minXM) > 0.03 && Math.min(p.maxZM, q.maxZM) - Math.max(p.minZM, q.minZM) > 0.03;
        if (floors === 'G') {
          // The staircase itself leads to the roof, which is open above it. Steel steps are for taller houses.
          assert.equal(sd.roofSteps, null, `${label}: a house of one floor has no steel steps`);
          assert.ok(es?.isOpenToSky && es.flightTiers === 1, `${label}: no stairs to the roof`);
          assert.ok(top.roofPlates.every((p) => !hits(p, es.innerBounds)), `${label}: the roof covers the stairs`);
          assert.ok(es.towerWalls.some((t) => t.side === facing) && es.towerWalls.some((t) => t.glass), `${label}: the stairs need an outer wall and glass`);
          assert.ok(es.towerWalls.every((t) => t.y1M > top.baseElevM + top.floorToFloorM + 0.8), `${label}: nothing guards the top of the stairs`);
          const largest = [...top.roofPlates].sort((p, q) => q.wM * q.dM - p.wM * p.dM)[0];
          const roofTop = top.baseElevM + top.floorToFloorM;
          assert.ok(canWalk(colliders, plot, roofTop, mid(es.upperLandingBounds), mid(largest)), `${label}: the stairs do not lead onto the roof`);
          continue;
        }

        // One plain roof over the house and the stairs, with one way in from the steel steps.
        assert.equal(top.roofPlates.length, 1, `${label}: the roof has cuts`);
        const [roof] = top.roofPlates;
        const covers = (b) => roof.minXM <= b.minXM + 0.03 && roof.maxXM >= b.maxXM - 0.03 && roof.minZM <= b.minZM + 0.03 && roof.maxZM >= b.maxZM - 0.03;
        for (const s of top.enclosedSlabs || []) assert.ok(covers(s), `${label}: a room stands outside the roof`);
        const steps = sd.roofSteps;
        assert.ok(steps && steps.floorIndex === sd.floorCount - 1 && !steps.inShaft, `${label}: no steel steps`);
        const foot = mid(steps.bounds);
        const away = { north: [0, 1], south: [0, -1], east: [-1, 0], west: [1, 0] }[steps.direction];
        const along = away[0] ? 'x' : 'z';
        const half = (away[0] ? steps.bounds.wM : steps.bounds.dM) / 2;
        foot[along] += (away[0] + away[1]) * (half + 0.25);
        assert.ok(canWalk(colliders, plot, steps.topM, mid(steps.platform), mid(roof)), `${label}: the steps do not lead onto the roof`);
        assert.equal(es.flightTiers, sd.floorCount - 1, `${label}: no flight may go on to the roof`);
        assert.ok(covers(es.outerBounds), `${label}: the stairs are not under the roof`);
        sd.floors.forEach((f, i) => {
          const walls = es.towerWalls.filter((t) => t.floorIndex === i);
          assert.ok(walls.some((t) => t.side === facing), `${label}: floor ${i} stairs are open to the road`);
          assert.ok(new Set(walls.map((t) => t.side)).size >= 2 && walls.some((t) => t.glass), `${label}: floor ${i} stairs need an outer wall and glass`);
          if (!i) return;
          assert.ok(f.passageSlabs.length, `${label}: floor ${i} has no passage`);
          const edge = (side) => f.upperCompoundWalls.find((q) => q.side === side);
          const back = { north: 'south', south: 'north', east: 'west', west: 'east' }[facing];
          const wallsOut = f.upperCompoundWalls.map((q) => q.side);
          assert.ok(edge(back) && wallsOut.length >= 2, `${label}: floor ${i} needs walls at the side and the back`);
          const line = { north: ['minZM'], south: ['maxZM'], east: ['maxXM'], west: ['minXM'] }[back][0];
          assert.ok(Math.abs(edge(back).bounds[line] - plot[line]) < 0.02, `${label}: the back wall is not on the plot line`);
        });
        assert.ok(canWalk(colliders, plot, top.baseElevM, mid(es.upperLandingBounds), foot), `${label}: the steel steps cannot be reached from the stairs`);
      }
    }
  });
}
