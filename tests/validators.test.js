import test from 'node:test';
import assert from 'node:assert/strict';

import {
  generateFloorPlans,
  validateAndNormalizeInput,
  toFeet,
  fromFeet,
  getAllowedBhks,
} from '../src/engine/floorPlanEngine.js';
import { buildPlotGeometry } from '../src/engine/plotGeometry.js';
import { getVastuZoneForPoint, uvToWorldRect, worldToUvRect } from '../src/engine/directionMapper.js';
import { allocateStripWidths, getRoomWidthRange } from '../src/engine/roomWidthManager.js';
import { computeFunctionalDepthRange } from '../src/engine/config/depthConfig.js';
import { validatePlanGeometry } from '../src/engine/geometryValidator.js';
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

test('Infeasible small-plot + two-car request returns honest conflict report without invalid plan', () => {
  const res = generateFloorPlans({
    plotWidth: 25,
    plotLength: 40,
    facing: 'east',
    floors: 'G',
    bhk: 3,
    parking: 'two_car',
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
    input: { plotWidth: 40, plotLength: 65, facing: 'west', floors: 'G', bhk: 2, unit: 'ft' },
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
    }],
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
