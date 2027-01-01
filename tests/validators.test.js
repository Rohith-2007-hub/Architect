import test from 'node:test';
import assert from 'node:assert/strict';

import {
  generateFloorPlans,
  validateAndNormalizeInput,
  toFeet,
  fromFeet,
  getAllowedBhks,
} from '../src/engine/floorPlanEngine.js';
import { buildPlotGeometry, attachGroundCeilingSlab } from '../src/engine/plotGeometry.js';
import { getVastuZoneForPoint, uvToWorldRect, worldToUvRect } from '../src/engine/directionMapper.js';
import { allocateStripWidths, getRoomWidthRange } from '../src/engine/roomWidthManager.js';
import { computeFunctionalDepthRange } from '../src/engine/config/depthConfig.js';
import { validatePlanGeometry } from '../src/engine/geometryValidator.js';
import { validateMultiFloor } from '../src/engine/multiFloorValidator.js';
import { buildFloorConnectivity, validateFloorConnectivity } from '../src/engine/connectivityEngine.js';
import { renderFloorPlanSvg } from '../src/renderer/svgPlanRenderer.js';
import { formatLength } from '../src/engine/config/units.js';

test('Unit conversions round-trip accurately (ft, m, yd)', () => {
  for (const unit of ['ft', 'm', 'yd']) {
    const val = unit === 'm' ? 12.192 : unit === 'yd' ? 13.333 : 40;
    const ft = toFeet(val, unit);
    assert.ok(Math.abs(fromFeet(ft, unit) - val) < 1e-4, `Round trip failed for ${unit}`);
  }
});

test('Input validation enforces plot bounds, floor-dependent BHK, and building type', () => {
  assert.equal(validateAndNormalizeInput({ plotWidth: 20, plotLength: 40, facing: 'east', floors: 'G', bhk: 2 }).ok, false);
  assert.equal(validateAndNormalizeInput({ plotWidth: 30, plotLength: 75, facing: 'east', floors: 'G', bhk: 2 }).ok, false);
  assert.equal(validateAndNormalizeInput({ plotWidth: 30, plotLength: 50, facing: 'east', floors: 'G', bhk: 4 }).ok, false);
  assert.equal(validateAndNormalizeInput({ plotWidth: 30, plotLength: 50, facing: 'east', floors: 'G+1', bhk: 2 }).ok, false);
  assert.equal(validateAndNormalizeInput({ plotWidth: 30, plotLength: 50, facing: 'east', floors: 'G+2', bhk: 4 }).ok, false);
  assert.equal(validateAndNormalizeInput({ plotWidth: 30, plotLength: 50, facing: 'east', floors: 'G', bhk: 2, buildingType: 'rental' }).ok, false);
  assert.equal(validateAndNormalizeInput({ plotWidth: 30, plotLength: 50, facing: 'east', floors: 'G', bhk: 2, buildingType: 'duplex' }).ok, false);
  assert.deepEqual(getAllowedBhks('G'), [2, 3]);
  assert.deepEqual(getAllowedBhks('G+1'), [3, 4, 5, 6]);
  assert.deepEqual(getAllowedBhks('G+2'), [5, 6, 7, 8, 9]);

  // Meter input accepted properly (10 m × 16 m ≈ 32.81 × 52.49 ft)
  const mRes = validateAndNormalizeInput({
    plotWidth: 10, plotLength: 16, unit: 'm', facing: 'north', floors: 'G', bhk: 2, parking: 'bike', buildingType: 'individual',
  });
  assert.equal(mRes.ok, true);
  assert.ok(mRes.normalized.plotWidth > 32 && mRes.normalized.plotWidth < 33.5);
});

test('Direction mapper uv <-> world bijection holds for all 4 facings', () => {
  for (const facing of ['north', 'south', 'east', 'west']) {
    const rUv = { u: 3.5, v: 6.25, du: 8.5, dv: 11.75 };
    const wRect = uvToWorldRect(rUv.u, rUv.v, rUv.du, rUv.dv, 30, 50, facing);
    const back = worldToUvRect(wRect, 30, 50, facing);
    assert.ok(Math.abs(back.u - rUv.u) < 1e-6);
    assert.ok(Math.abs(back.v - rUv.v) < 1e-6);
    assert.ok(Math.abs(back.du - rUv.du) < 1e-6);
    assert.ok(Math.abs(back.dv - rUv.dv) < 1e-6);
  }
  const env = { x: 2, y: 2, w: 30, h: 30 };
  assert.equal(getVastuZoneForPoint(31, 3, env), 'NE');
  assert.equal(getVastuZoneForPoint(31, 31, env), 'SE');
  assert.equal(getVastuZoneForPoint(3, 31, env), 'SW');
  assert.equal(getVastuZoneForPoint(3, 3, env), 'NW');
});

test('Room width allocation respects configured [min, max] ranges independently of depth', () => {
  const slots = [
    { type: 'master_bedroom', ...getRoomWidthRange('master_bedroom', 30) },
    { type: 'kitchen', ...getRoomWidthRange('kitchen', 30) },
  ];
  const res = allocateStripWidths(slots, 21.5);
  assert.equal(res.ok, true);
  assert.ok(res.widths[0] >= 10 && res.widths[0] <= 12);
  assert.ok(res.widths[1] >= 8 && res.widths[1] <= 10);

  // Depth range derived independently from furniture, not fixed W×L pair
  const dNarrow = computeFunctionalDepthRange('attached_bath', 4.5);
  const dWide = computeFunctionalDepthRange('attached_bath', 6.5);
  assert.ok(dNarrow.min > dWide.min, 'Narrow bath needs greater depth than wide bath');
});

test('Geometry validator catches overlapping rooms and outside-envelope violations', () => {
  const geom = buildPlotGeometry(
    { plotWidth: 30, plotLength: 50, facing: 'north' },
    { front: 6, rear: 2, sideU0: 2, sideU1: 2 }
  );
  const fakeCandidate = {
    plotGeom: geom,
    parking: {
      type: 'bike',
      bayUv: { u: 0.5, v: 0.25, du: 8.5, dv: 5.5 },
      bayRect: { x: 0.5, y: 0.25, w: 8.5, h: 5.5 },
      vehicles: [{ x: 1, y: 1, w: 6.5, h: 2.3 }],
    },
    floors: [{
      floorIndex: 0,
      rooms: [
        { id: 'r1', name: 'A', type: 'living', x: geom.innerRect.x, y: geom.innerRect.y, w: 12, h: 12 },
        { id: 'r2', name: 'B', type: 'kitchen', x: geom.innerRect.x + 8, y: geom.innerRect.y, w: 12, h: 12 },
      ],
      connectivity: { internalWalls: [], doors: [] },
    }],
  };
  const v = validatePlanGeometry(fakeCandidate);
  assert.equal(v.hardPassed, false);
  assert.ok(v.hardFailures.some((f) => f.code === 'ROOM_OVERLAP'));
});

test('Connectivity validator catches isolated rooms and missing entrance', () => {
  const geom = buildPlotGeometry(
    { plotWidth: 30, plotLength: 50, facing: 'north' },
    { front: 6, rear: 2, sideU0: 2, sideU1: 2 }
  );
  const fp = {
    floorIndex: 0,
    rooms: [
      { id: 'f0_living', name: 'Living', type: 'living', x: geom.innerRect.x, y: geom.innerRect.y, w: 12, h: 12 },
      { id: 'f0_bed_2', name: 'Bedroom 2', type: 'other_bedroom', isBedroom: true, x: geom.innerRect.x + 14, y: geom.innerRect.y + 15, w: 10, h: 10 },
    ],
  };
  fp.connectivity = buildFloorConnectivity(fp, geom);
  const v = validateFloorConnectivity(fp, geom);
  assert.equal(v.hardPassed, false);
  assert.ok(v.hardFailures.some((f) => f.code === 'ISOLATED_ROOM'));
});

test('Infeasible small-plot + single-car request returns honest conflict report and two_car is removed', () => {
  const removedRes = generateFloorPlans({
    plotWidth: 45,
    plotLength: 60,
    facing: 'east',
    floors: 'G',
    bhk: 2,
    parking: 'two_car',
    hasPooja: true,
    hasDrawing: false,
    buildingType: 'individual',
    unit: 'ft',
  });
  assert.equal(removedRes.feasible, false);
  assert.ok((removedRes.validationErrors || []).some((e) => e.field === 'parking'), 'two_car must be rejected by validator');

  const res = generateFloorPlans({
    plotWidth: 25,
    plotLength: 40,
    facing: 'east',
    floors: 'G',
    bhk: 3,
    parking: 'single_car',
    hasPooja: true,
    hasDrawing: true,
    buildingType: 'individual',
    unit: 'ft',
  });
  assert.equal(res.feasible, false);
  assert.equal(res.candidates.length, 0);
  assert.ok(res.infeasibility);
  assert.ok(res.infeasibility.conflicts.length >= 1);
  assert.ok(res.infeasibility.suggestions.length >= 1);
});

test('Geometry validator rejects kitchen plot-depth length exceeding 7.5 ft', () => {
  for (const facing of ['east', 'west', 'north', 'south']) {
    const geom = buildPlotGeometry(
      { plotWidth: 35, plotLength: 55, facing },
      { front: 12, rear: 2, sideU0: 2, sideU1: 2 }
    );
    const isEW = facing === 'east' || facing === 'west';
    const kitchen = {
      id: 'k1',
      name: 'Kitchen',
      type: 'kitchen',
      x: geom.innerRect.x,
      y: geom.innerRect.y,
      w: isEW ? 8.5 : 10.0,
      h: isEW ? 10.0 : 8.5,
    };
    const fakeCandidate = {
      plotGeom: geom,
      parking: {
        type: 'bike',
        bayUv: { u: 0.5, v: 0.25, du: 8.5, dv: 5.5 },
        bayRect: { x: 0.5, y: 0.25, w: 8.5, h: 5.5 },
        vehicles: [{ x: 1, y: 1, w: 6.5, h: 2.3 }],
      },
      floors: [{ floorIndex: 0, rooms: [kitchen], connectivity: { internalWalls: [], doors: [] } }],
    };
    const v = validatePlanGeometry(fakeCandidate);
    assert.equal(v.hardPassed, false, `Expected failure for ${facing} kitchen > 7.5 ft`);
    assert.ok(v.hardFailures.some((f) => f.code === 'KITCHEN_LENGTH_TOO_LONG'), `Missing KITCHEN_LENGTH_TOO_LONG for ${facing}`);
  }
});

test('SVG renderer draws explicit stair-to-compound gap callout and seamless L-shape front wing bbox', () => {
  const geom = buildPlotGeometry(
    { plotWidth: 40, plotLength: 65, facing: 'west' },
    { front: 15, rear: 7, sideU0: 4, sideU1: 2 }
  );
  // Synthesize a West-facing Option 3 L-shape front wing stepping 3 ft forward on the south side
  const frontStepFt = 3.0;
  const wingUv = { u: 20, v: 12, du: 18, dv: frontStepFt };
  const frontWingRect = { x: 12, y: 20, w: frontStepFt, h: 18 }; // world North-up for west facing (v=12..15 -> x=12..15, u=20..38 -> y=20..38)
  const frontWingInnerRect = { x: 12.75, y: 20.75, w: frontStepFt, h: 16.5 };
  const lGeom = { ...geom, frontStepFt, frontWingUv: wingUv, frontWingRect, frontWingInnerRect };
  const cand = {
    input: { plotWidth: 40, plotLength: 65, facing: 'west', floors: 'G+1', bhk: 2, unit: 'ft' },
    strategyId: 'W_SPINE_VASTU',
    strategyLabel: 'West Spine L-Shape',
    scores: { overall: 92 },
    plotGeom: lGeom,
    externalStair: {
      id: 'ext_stair',
      name: 'External Staircase',
      attachSide: 'west',
      positionLabel: 'front',
      stairWidthFt: 12,
      stairDepthFt: 9,
      stairToCompoundGapFt: 3,
      rect: { x: 3, y: 22, w: 9, h: 12 },
      innerRect: { x: 3.5, y: 22.5, w: 8, h: 11 },
      areaSqFt: 108,
      stairInfo: {
        principalAscentDir: 'south',
        flights: [],
        landings: [],
      },
    },
    floors: [{
      floorIndex: 0,
      floorName: 'Ground Floor',
      rooms: [
        { id: 'f0_master', name: 'Master Bedroom', type: 'master_bedroom', x: geom.innerRect.x, y: 20.75, w: 14, h: 16.5 },
      ],
      connectivity: { internalWalls: [], doors: [] },
      windows: [],
    }, { floorIndex: 1, floorName: 'First Floor', rooms: [], connectivity: { internalWalls: [], doors: [] }, windows: [] }],
  };
  const svg = renderFloorPlanSvg(cand, 0, { unit: 'ft' });
  assert.ok(svg.includes('stair-compound-gap') && svg.includes(`Gap: ${formatLength(3, 'ft')}`), 'SVG must render explicit Gap: 3\' callout');
  assert.ok(svg.includes('L-shape'), 'SVG footer must label L-shape plinth');
  // True Bldg depth = 43 + 3 = 46' (not 43'!)
  assert.ok(svg.includes(`Bldg ${formatLength(46, 'ft')}`), `SVG Bldg dimension must include L-shape front wing depth (46'), got: ${svg.match(/Bldg [^<]+/g)}`);
});

test('SVG renderer draws wall-free unified Open Terrace with thin parapet, flat upper landing, and F1 ENTRY', () => {
  const geom = buildPlotGeometry(
    { plotWidth: 40, plotLength: 60, facing: 'north' },
    { front: 12, rear: 4, sideU0: 3, sideU1: 3 }
  );
  const inn = geom.innerRect;
  const cand = {
    input: { plotWidth: 40, plotLength: 60, facing: 'north', floors: 'G+1', bhk: 4, unit: 'ft' },
    strategyId: 'N_3COL_VASTU',
    strategyLabel: 'North 3-Col Upper',
    scores: { overall: 90 },
    plotGeom: geom,
    externalStair: {
      id: 'ext_stair',
      name: 'External Staircase',
      attachSide: 'north',
      positionLabel: 'front',
      stairWidthFt: 12,
      stairDepthFt: 9,
      stairToCompoundGapFt: 3,
      rect: { x: 20, y: 3, w: 12, h: 9 },
      innerRect: { x: 20.5, y: 3.5, w: 11, h: 8 },
      sharedEdge: { side: 'north', orientation: 'h', start: 20, end: 32, wallPos: 12 },
      areaSqFt: 108,
      stairInfo: {
        principalAscentDir: 'south',
        flights: [],
        landings: [],
        upperLandingRect: { x: 20.5, y: 8.5, w: 11, h: 3 },
      },
    },
    floors: [
      { floorIndex: 0, floorName: 'Ground Floor', rooms: [], connectivity: { internalWalls: [], doors: [] }, windows: [] },
      {
        floorIndex: 1,
        floorName: 'First Floor',
        rooms: [
          { id: 'f1_bed1', name: 'Master Bedroom', type: 'master_bedroom', x: inn.x, y: inn.y + 20, w: 14, h: inn.h - 20 },
          { id: 'f1_lounge', name: 'Family Lounge', type: 'family_lounge', x: inn.x, y: inn.y, w: 14, h: 19.625 },
          { id: 'f1_ot1', name: 'Open Terrace', type: 'open_terrace', x: inn.x + 14.375, y: inn.y, w: 10, h: 19.625 },
          { id: 'f1_ot2', name: 'Open Terrace', type: 'open_terrace', x: inn.x + 24.75, y: inn.y, w: inn.w - 24.75, h: 19.625 },
        ],
        connectivity: {
          internalWalls: [
            { id: 'w_ot', roomA: 'f1_ot1', roomB: 'f1_ot2', orientation: 'v', x0: inn.x + 24.375, x1: inn.x + 24.75, y0: inn.y, y1: inn.y + 19.625 },
          ],
          upperStairDoor: { id: 'd_up', kind: 'door', isStairAccess: true, roomA: 'f1_lounge', orientation: 'h', x0: inn.x + 4, x1: inn.x + 7.5, y0: inn.y - 0.75, y1: inn.y, width: 3.5, swingDir: 'south' },
          upperHouseEntryDoor: { id: 'd_up', kind: 'door', isMainUpperEntry: true, roomA: 'f1_lounge', orientation: 'h', x0: inn.x + 4, x1: inn.x + 7.5, y0: inn.y - 0.75, y1: inn.y, width: 3.5, swingDir: 'south' },
          doors: [
            { id: 'd_up', kind: 'door', isMainUpperEntry: true, isStairAccess: true, roomA: 'f1_lounge', orientation: 'h', x0: inn.x + 4, x1: inn.x + 7.5, y0: inn.y - 0.75, y1: inn.y, width: 3.5, swingDir: 'south' },
            { id: 'd_ter', kind: 'door', isTerraceDoor: true, roomA: 'f1_lounge', roomB: 'f1_ot1', orientation: 'v', x0: inn.x + 14, x1: inn.x + 14.375, y0: inn.y + 8, y1: inn.y + 11, width: 3.0, swingDir: 'west' },
          ],
        },
        windows: [],
      },
    ],
  };
  const svg = renderFloorPlanSvg(cand, 1, { unit: 'ft' });
  assert.equal((svg.match(/>Open Terrace<\/text>/g) || []).length, 1, 'Adjacent Open Terrace bays must merge into ONE label');
  assert.ok(svg.includes('terrace-parapet'), 'Open Terrace outer edges must render thin parapet rail');
  assert.ok(!svg.includes('stroke-dasharray="4 4"'), 'Open Terrace must not draw dashed internal seam lines');
  assert.ok(svg.includes('upper-stair-landing') && svg.includes('LANDING'), 'First Floor must render flat landing slab');
  assert.ok(svg.includes('F1 ENTRY'), 'First Floor must label exterior landing entry as F1 ENTRY');
  assert.ok(svg.includes('Parapet: 6"'), 'Upper-floor footer must note 6" parapet');
});

test('Geometry validator enforces Ground ceiling slab 1 ft front clearance, portico column clearance, and Front Open Terrace on upper floors only', () => {
  for (const facing of ['north', 'south', 'east', 'west']) {
    const geom = buildPlotGeometry(
      { plotWidth: 35, plotLength: 55, facing },
      { front: 15, rear: 3, sideU0: 2, sideU1: 2 }
    );
    const bayUv = { u: 2, v: 0.25, du: 11, dv: 14.75 };
    const bayRect = uvToWorldRect(bayUv.u, bayUv.v, bayUv.du, bayUv.dv, 35, 55, facing);
    const vehUv = { u: 3.5, v: 1.0, du: 6.0, dv: 13.5 };
    const vehRect = uvToWorldRect(vehUv.u, vehUv.v, vehUv.du, vehUv.dv, 35, 55, facing);
    const stairUv = { u: 16, v: 3.0, du: 12, dv: 12.0 };
    const stairRect = uvToWorldRect(stairUv.u, stairUv.v, stairUv.du, stairUv.dv, 35, 55, facing);

    attachGroundCeilingSlab(
      geom,
      { type: 'single_car', bayUv, bayRect, vehicles: [{ ...vehRect, kind: 'car' }] },
      { rect: stairRect }
    );
    assert.ok(geom.frontCeilingSlab && geom.frontCeilingSlab.outerRects.length >= 1, `${facing} missing frontCeilingSlab`);
    const minV = Math.min(...geom.frontCeilingSlab.outerRects.map((r) => worldToUvRect(r, 35, 55, facing).v));
    assert.ok(Math.abs(minV - 1.0) < 0.02, `${facing} slab must start 1.0 ft back of road compound, got ${minV}`);

    // 1. Slab closer than 1.0 ft to front road compound fails FRONT_SLAB_OUT_OF_BOUNDS
    const badSlabGeom = structuredClone(geom);
    badSlabGeom.frontCeilingSlab.outerRects = [
      { ...uvToWorldRect(2, 0.4, 11, 14.6, 35, 55, facing), uv: { u: 2, v: 0.4, du: 11, dv: 14.6 } },
    ];
    const vBadSlab = validatePlanGeometry({
      plotGeom: badSlabGeom,
      parking: { type: 'single_car', bayUv, bayRect, vehicles: [{ ...vehRect, kind: 'car' }] },
      floors: [{ floorIndex: 0, rooms: [{ id: 'r1', name: 'Living', type: 'living', ...geom.innerRect }], connectivity: { internalWalls: [], doors: [] } }],
    });
    assert.equal(vBadSlab.hardPassed, false);
    assert.ok(vBadSlab.hardFailures.some((f) => f.code === 'FRONT_SLAB_OUT_OF_BOUNDS'), `${facing} failed to catch <1 ft slab`);

    // 2. Column overlapping parked vehicle fails FRONT_SLAB_COLUMN_COLLISION
    const badColGeom = structuredClone(geom);
    badColGeom.frontCeilingSlab.columns = [{ id: 'col_bad', ...uvToWorldRect(4.5, 1.5, 0.75, 0.75, 35, 55, facing) }];
    const vBadCol = validatePlanGeometry({
      plotGeom: badColGeom,
      parking: { type: 'single_car', bayUv, bayRect, vehicles: [{ ...vehRect, kind: 'car' }] },
      floors: [{ floorIndex: 0, rooms: [{ id: 'r1', name: 'Living', type: 'living', ...geom.innerRect }], connectivity: { internalWalls: [], doors: [] } }],
    });
    assert.equal(vBadCol.hardPassed, false);
    assert.ok(vBadCol.hardFailures.some((f) => f.code === 'FRONT_SLAB_COLUMN_COLLISION'), `${facing} failed to catch column collision`);
  }

  // 3. The front slab terrace is valid on every upper floor (F1 and F2) but never on the ground floor
  const gN = buildPlotGeometry({ plotWidth: 35, plotLength: 55, facing: 'north' }, { front: 15, rear: 3, sideU0: 2, sideU1: 2 });
  attachGroundCeilingSlab(gN, { type: 'bike', bayUv: { u: 2, v: 0.25, du: 8, dv: 6 }, bayRect: uvToWorldRect(2, 0.25, 8, 6, 35, 55, 'north'), vehicles: [] }, null);
  const withTerraceOn = (floorIdx) => validatePlanGeometry({
    plotGeom: gN,
    parking: { type: 'bike', bayUv: { u: 2, v: 0.25, du: 8, dv: 6 }, bayRect: uvToWorldRect(2, 0.25, 8, 6, 35, 55, 'north'), vehicles: [] },
    floors: [
      { floorIndex: 0, rooms: [{ id: 'r0', name: 'Living', type: 'living', ...gN.innerRect }], connectivity: { internalWalls: [], doors: [] } },
      { floorIndex: 1, rooms: [{ id: 'r1', name: 'Lounge', type: 'family_lounge', ...gN.innerRect }], connectivity: { internalWalls: [], doors: [] } },
      { floorIndex: 2, rooms: [{ id: 'r2', name: 'Lounge', type: 'family_lounge', ...gN.innerRect }], connectivity: { internalWalls: [], doors: [] } },
    ].map((f) => (f.floorIndex !== floorIdx ? f : {
      ...f,
      rooms: [...f.rooms, { id: `r${floorIdx}t`, name: 'Open Terrace', type: 'open_terrace', isFrontSlabTerrace: true, ...gN.frontCeilingSlab.clearTerraceRects[0] }],
    })),
  });
  const outside = (res) => res.hardFailures.some((f) => f.code === 'ROOM_OUTSIDE_ENVELOPE');
  assert.equal(outside(withTerraceOn(0)), true);
  assert.equal(outside(withTerraceOn(1)), false);
  assert.equal(outside(withTerraceOn(2)), false);
});

test('Geometry and multi-floor validators enforce single-bath area/width caps and F1/F2 stair-landing door alignment', () => {
  const geom = buildPlotGeometry(
    { plotWidth: 35, plotLength: 55, facing: 'west' },
    { front: 15, rear: 3, sideU0: 2, sideU1: 2 }
  );
  const parking = {
    type: 'single_car',
    bayUv: { u: 2, v: 0.25, du: 11, dv: 14.75 },
    bayRect: uvToWorldRect(2, 0.25, 11, 14.75, 35, 55, 'west'),
    vehicles: [],
  };

  // 1. Oversized 8.25×9.5 (78.4 sq ft) bath rejected with BATH_TOO_LARGE
  const hugeBathVal = validatePlanGeometry({
    plotGeom: geom,
    parking,
    floors: [{
      floorIndex: 0,
      rooms: [
        { id: 'r1', name: 'Living', type: 'living', x: geom.innerRect.x, y: geom.innerRect.y, w: 12, h: 12 },
        { id: 'b1', name: 'Att. Bath 3', type: 'attached_bath', x: geom.innerRect.x + 12.375, y: geom.innerRect.y, w: 8.25, h: 9.5 },
      ],
      connectivity: { internalWalls: [], doors: [] },
    }],
  });
  assert.equal(hugeBathVal.hardPassed, false);
  assert.ok(hugeBathVal.hardFailures.some((f) => f.code === 'BATH_TOO_LARGE'));

  // 2. Over-wide short side (6.5×7.5 = 48.75 sq ft) rejected with BATH_PROPORTION_BAD
  const wideBathVal = validatePlanGeometry({
    plotGeom: geom,
    parking,
    floors: [{
      floorIndex: 0,
      rooms: [
        { id: 'r1', name: 'Living', type: 'living', x: geom.innerRect.x, y: geom.innerRect.y, w: 12, h: 12 },
        { id: 'b1', name: 'Att. Bath 3', type: 'attached_bath', x: geom.innerRect.x + 12.375, y: geom.innerRect.y, w: 6.5, h: 7.5 },
      ],
      connectivity: { internalWalls: [], doors: [] },
    }],
  });
  assert.equal(wideBathVal.hardPassed, false);
  assert.ok(wideBathVal.hardFailures.some((f) => f.code === 'BATH_PROPORTION_BAD'));

  // 3. Misaligned F1 upperStairDoor (wrong side vs upperTerraceEdge) or missing F1 ENTRY side fails validateMultiFloor
  const g1 = generateFloorPlans({
    unit: 'ft', buildingType: 'individual', plotWidth: 35, plotLength: 55, facing: 'north', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false,
  });
  assert.equal(g1.feasible, true);
  const badMf = structuredClone(g1.candidates[0]);
  const wrongSide = badMf.floors[1].connectivity.upperStairDoor.side === 'east' ? 'west' : 'east';
  badMf.floors[1].connectivity.upperStairDoor.side = wrongSide;
  const mfRes = validateMultiFloor(badMf, { floorCount: 2, floors: 'G+1', bhk: 4 });
  assert.equal(mfRes.hardPassed, false);
  assert.ok(mfRes.hardFailures.some((f) => f.code === 'UPPER_STAIR_DOOR_MISALIGNED'));

  const badEntrySide = structuredClone(g1.candidates[0]);
  delete badEntrySide.floors[1].connectivity.upperHouseEntryDoor.side;
  const mfEntryRes = validateMultiFloor(badEntrySide, { floorCount: 2, floors: 'G+1', bhk: 4 });
  assert.equal(mfEntryRes.hardPassed, false);
  assert.ok(mfEntryRes.hardFailures.some((f) => f.code === 'UPPER_ENTRY_CONTINUITY_BROKEN'));
});

test('SVG annotations (CEILING SLAB OVERHANG, Setback, Parking, ENTRY, Room pills) never collide across N/S/E/W x G/G+1/G+2', () => {
  const boxesOverlap = (a, b, tol = 0.5) =>
    Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > tol &&
    Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > tol;

  const parseSlabPill = (svg) => {
    const m = svg.match(/<g class="ceiling-slab-annotation"[^>]*>\s*<rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.-]+)" height="([\d.-]+)"/);
    return m ? { x: +m[1], y: +m[2], w: +m[3], h: +m[4] } : null;
  };
  const parseFrontSetbackPill = (svg) => {
    const m = svg.match(/<rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.-]+)" height="11" rx="2\.5" fill="rgba\(255,255,255,0\.88\)"\/>\s*<text[^>]*>[NSEW] Setback:/);
    return m ? { x: +m[1], y: +m[2], w: +m[3], h: 11 } : null;
  };
  const parseParkingPill = (svg) => {
    const m = svg.match(/<rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.-]+)" height="([\d.-]+)" rx="3" fill="rgba\(255,255,255,0\.94\)" stroke="#475569"[^>]*\/>\s*<text[^>]*>(?:SINGLE-CAR|BIKE)/);
    return m ? { x: +m[1], y: +m[2], w: +m[3], h: +m[4] } : null;
  };
  const parseEntryBadge = (svg) => {
    const m = svg.match(/<rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.-]+)" height="([\d.-]+)" rx="2\.5" fill="#15803d"\/>/);
    return m ? { x: +m[1], y: +m[2], w: +m[3], h: +m[4] } : null;
  };
  const parseRoomPills = (svg) => {
    const pills = [];
    const re = /<g pointer-events="none">\s*<rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.-]+)" height="([\d.-]+)" rx="4"/g;
    let m;
    while ((m = re.exec(svg)) !== null) {
      pills.push({ x: +m[1], y: +m[2], w: +m[3], h: +m[4] });
    }
    return pills;
  };

  const cases = [
    { plotWidth: 35, plotLength: 55, facing: 'west', floors: 'G+1', bhk: 3, parking: 'single_car' },
    { plotWidth: 35, plotLength: 55, facing: 'east', floors: 'G', bhk: 2, parking: 'single_car' },
    { plotWidth: 30, plotLength: 50, facing: 'west', floors: 'G', bhk: 2, parking: 'single_car' },
    ...['north', 'south', 'east', 'west'].flatMap((facing) =>
      ['G', 'G+1', 'G+2'].flatMap((floors) =>
        ['bike', 'single_car'].map((parking) => ({
          plotWidth: 35,
          plotLength: 55,
          facing,
          floors,
          bhk: floors === 'G' ? 2 : floors === 'G+1' ? 4 : 6,
          parking,
        }))
      )
    ),
  ];

  for (const cfg of cases) {
    const res = generateFloorPlans({ unit: 'ft', buildingType: 'individual', hasPooja: true, hasDrawing: false, ...cfg });
    assert.equal(res.feasible, true, `SVG overlap check infeasible: ${JSON.stringify(cfg)}`);
    for (let ci = 0; ci < res.candidates.length; ci++) {
      const cand = res.candidates[ci];
      for (let fi = 0; fi < cand.floors.length; fi++) {
        const svg = renderFloorPlanSvg(cand, fi, { unit: 'ft' });
        if (fi === 0) {
          const slab = parseSlabPill(svg);
          const sb = parseFrontSetbackPill(svg);
          const pk = parseParkingPill(svg);
          const ent = parseEntryBadge(svg);
          if (slab && sb) {
            assert.equal(boxesOverlap(slab, sb, 0.5), false, `${cfg.facing} ${cfg.floors} ${cfg.parking} Opt${ci + 1}: CEILING SLAB overlaps Setback`);
          }
          if (slab && pk) {
            assert.equal(boxesOverlap(slab, pk, 0.5), false, `${cfg.facing} ${cfg.floors} ${cfg.parking} Opt${ci + 1}: CEILING SLAB overlaps parking pill`);
          }
          if (slab && ent) {
            assert.equal(boxesOverlap(slab, ent, 0.5), false, `${cfg.facing} ${cfg.floors} ${cfg.parking} Opt${ci + 1}: CEILING SLAB overlaps ENTRY`);
          }
          if (pk && ent) {
            assert.equal(boxesOverlap(pk, ent, 0.5), false, `${cfg.facing} ${cfg.floors} ${cfg.parking} Opt${ci + 1}: Parking pill overlaps ENTRY`);
          }
        }
        const pills = parseRoomPills(svg);
        for (let i = 0; i < pills.length; i++) {
          for (let j = i + 1; j < pills.length; j++) {
            assert.equal(boxesOverlap(pills[i], pills[j], 0.5), false, `${cfg.facing} ${cfg.floors} Opt${ci + 1} F${fi}: Room pills collide`);
          }
        }
      }
    }
  }
});
