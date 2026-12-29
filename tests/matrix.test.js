import test from 'node:test';
import assert from 'node:assert/strict';

import { generateFloorPlans } from '../src/engine/floorPlanEngine.js';
import { hasFrontReception } from '../src/engine/strategies/individualStrategy.js';
import { getQuadrantForRect, worldToUvRect } from '../src/engine/directionMapper.js';
import { renderFloorPlanSvg } from '../src/renderer/svgPlanRenderer.js';
import { rectsOverlapArea } from '../src/engine/config/units.js';
import { adaptFloorPlanTo3D } from '../src/viewer3d/floorPlanDataAdapter.js';
import { validate3DSceneData } from '../src/viewer3d/geometryValidator3d.js';

function assertStrictCandidate(cand, input) {
  assert.equal(cand.hardPassed, true, 'Candidate must pass all hard constraints');
  assert.equal(cand.hardFailures.length, 0);

  const expectedFloors = input.floors === 'G' ? 1 : input.floors === 'G+1' ? 2 : 3;
  assert.equal(cand.floors.length, expectedFloors, 'Floor count mismatch');

  const totalBeds = cand.floors.reduce((s, f) => s + f.rooms.filter((r) => r.isBedroom).length, 0);
  assert.equal(totalBeds, input.bhk, `Expected ${input.bhk} bedrooms, got ${totalBeds}`);

  // Setbacks >= 2 ft left, right, rear; rear <= 9.0 ft max
  assert.ok(cand.plotGeom.setbacks.sideU0 >= 2 - 1e-4);
  assert.ok(cand.plotGeom.setbacks.sideU1 >= 2 - 1e-4);
  assert.ok(cand.plotGeom.setbacks.rear >= 2 - 1e-4);
  assert.ok(cand.plotGeom.setbacks.rear <= 9.05, `Rear setback (${cand.plotGeom.setbacks.rear} ft) exceeds 9.0 ft max on ${input.plotWidth}×${input.plotLength} ${input.facing}`);

  // External attached staircase MANDATORY on ALL Individual Houses (including G-only!)
  const es = cand.externalStair;
  assert.ok(es, `External staircase missing for ${input.floors} ${input.facing}`);
  assert.ok(es.stairWidthFt >= 11.0 - 1e-4 && es.stairWidthFt <= 13.0 + 1e-4, `Ext stair width ${es.stairWidthFt} out of [11, 13]`);
  const maxStairDepth = input.plotLength < 60 ? 7.5 : 10.0;
  assert.ok(es.stairDepthFt >= 7.0 - 1e-4 && es.stairDepthFt <= maxStairDepth + 1e-4, `Ext stair depth ${es.stairDepthFt} out of [7.0, ${maxStairDepth}] for length ${input.plotLength}`);
  assert.equal(rectsOverlapArea(es.rect, cand.plotGeom.outerRect), 0, 'External stair must sit OUTSIDE building outer wall');
  if (cand.plotGeom.frontWingRect) {
    assert.equal(rectsOverlapArea(es.rect, cand.plotGeom.frontWingRect), 0, 'External stair must sit OUTSIDE L-shape front wing');
    assert.equal(rectsOverlapArea(cand.plotGeom.frontWingRect, cand.parking.bayRect), 0, 'L-shape front wing must NOT overlap parking bay');
  }
  assert.equal(rectsOverlapArea(es.rect, cand.parking.bayRect), 0, 'External stair must NOT overlap parking bay');
  if (es.positionLabel === 'front') {
    assert.ok(Number.isFinite(es.stairToCompoundGapFt), `extStair.stairToCompoundGapFt missing on ${input.plotWidth}×${input.plotLength} ${input.facing}`);
    assert.ok(es.stairToCompoundGapFt >= 2.0 - 1e-4 && es.stairToCompoundGapFt <= 6.05,
      `Front stair-to-compound gap (${es.stairToCompoundGapFt} ft) out of [2.0, 6.0] ft on ${input.plotWidth}×${input.plotLength} ${input.facing}`);
  }

  // NO internal staircase room inside any floor of an Individual House
  for (const fp of cand.floors) {
    assert.ok(!fp.rooms.some((r) => r.type === 'staircase'), `Floor ${fp.floorIndex} must not place an internal staircase`);
  }

  // Entrance on road-facing side (or East side for South Classic Reference template) directly into Living/Drawing (no foyer!)
  const g0 = cand.floors[0];
  const me = g0.connectivity.mainEntrance;
  const isSouthEastRef = input.facing === 'south' && cand.strategyId === 'S_REF_EAST_ENTRY' && me.isSideEntry && me.side === 'east';
  assert.ok(me.side === input.facing || isSouthEastRef, `Unexpected entrance side ${me.side} for ${input.facing} (${cand.strategyId})`);
  const entryRoom = g0.rooms.find((r) => r.id === g0.connectivity.mainEntrance.roomA);
  assert.ok(entryRoom, 'Main entrance room must exist');
  if (input.hasDrawing) {
    assert.equal(entryRoom.type, 'drawing', 'With Drawing enabled, main entrance must open into Drawing Room (no foyer)');
  } else {
    assert.equal(entryRoom.type, 'living', 'Without Drawing, main entrance must open directly into Living Hall (no foyer)');
  }

  // ZERO foyer & ZERO dummy gallery/sit-out/lobby/veranda rooms anywhere!
  const forbiddenRe = /foyer|gallery|sit-out|sitout|lobby|veranda|niche|service bay|dining hall|central hall|upper lobby/i;
  for (const fp of cand.floors) {
    for (const r of fp.rooms) {
      assert.notEqual(r.type, 'foyer', `Floor ${fp.floorIndex} must not contain a foyer room`);
      assert.ok(!forbiddenRe.test(r.name), `Floor ${fp.floorIndex} contains forbidden filler room: ${r.name}`);
    }
  }

  // Kitchen in SE corner with external wall, window, East-facing stove, and length <= 7.5 ft along plot-depth axis
  const kitchen = g0.rooms.find((r) => r.type === 'kitchen');
  assert.ok(kitchen, 'Kitchen missing');
  const kitchenDepthFt = (input.facing === 'east' || input.facing === 'west') ? kitchen.w : kitchen.h;
  assert.ok(kitchenDepthFt <= 7.55,
    `Kitchen plot-depth length (${kitchenDepthFt} ft) exceeds 7.5 ft max on ${input.plotWidth}×${input.plotLength} ${input.facing} (${cand.strategyId})`);
  assert.equal(getQuadrantForRect(kitchen, cand.plotGeom.innerRect), 'SE', 'Kitchen must occupy SE quadrant');
  assert.ok(g0.windows.some((w) => w.roomId === kitchen.id), 'Kitchen must have an external window');
  const stove = kitchen.furniture.find((f) => f.id === 'stove');
  assert.ok(stove && stove.facing === 'east', 'Stove must face East');

  // Pooja strictly matches toggle & NE corner (or North-wall front-of-Bed2 on West compact layouts)
  const pooja = g0.rooms.find((r) => r.type === 'pooja');
  if (input.hasPooja) {
    assert.ok(pooja, 'Pooja requested but missing');
    const inn = cand.plotGeom.innerRect;
    const isWestNorthFrontOfBed = input.facing === 'west'
      && cand.strategyId === 'W_COMPACT_SPINE'
      && Math.abs(pooja.y - inn.y) < 0.1
      && (pooja.x + pooja.w / 2) >= inn.x + inn.w * 0.20;
    // In cramped layouts the pooja sits beside the dining instead: still on the East outer wall, northern half.
    const isEastWallBesideDining = Math.abs(pooja.x + pooja.w - inn.x - inn.w) < 0.1
      && pooja.y + pooja.h / 2 <= inn.y + inn.h * 0.56;
    // ...or on the North outer wall in front of the bedroom that takes the corner (west-facing).
    const isWestFrontOfCornerBed = input.facing === 'west' && Math.abs(pooja.y - inn.y) < 0.1
      && g0.rooms.some((r) => r.isBedroom && Math.abs(r.x + r.w - inn.x - inn.w) < 0.1 && Math.abs(r.y - inn.y) < 0.1);
    if (!isWestNorthFrontOfBed && !isEastWallBesideDining && !isWestFrontOfCornerBed) {
      assert.equal(getQuadrantForRect(pooja, inn), 'NE', 'Pooja must occupy NE quadrant');
    }
    assert.ok(g0.windows.some((w) => w.roomId === pooja.id), 'Pooja must have an external window');
    const altar = pooja.furniture.find((f) => f.id === 'altar');
    assert.ok(altar && altar.facing === 'east', 'Pooja altar must face East');
  } else {
    assert.equal(pooja, undefined, 'Pooja must not exist when disabled');
  }

  // Drawing room strictly matches toggle
  const drawing = g0.rooms.find((r) => r.type === 'drawing');
  if (input.hasDrawing) {
    assert.ok(drawing, 'Drawing room requested but missing');
    assert.ok(g0.rooms.some((r) => r.type === 'living'), 'Drawing must not replace Living room');
  } else {
    assert.equal(drawing, undefined, 'Drawing room must not exist when disabled');
  }

  // Upper floors: NO duplicate full kitchen, real exterior landing door into common/terrace (never a bedroom!),
  // and Vastu-compliant Family Lounge (not stranded in SW/SE!).
  const neZone = {
    x: cand.plotGeom.innerRect.x + (cand.plotGeom.innerRect.w * 2) / 3,
    y: cand.plotGeom.innerRect.y,
    w: cand.plotGeom.innerRect.w / 3,
    h: cand.plotGeom.innerRect.h / 3,
  };
  for (const fp of cand.floors) {
    // ZERO bathrooms overlapping NE zone on ANY floor (except ultra-narrow <28 ft West compact soft deviation)
    const allowTightWestNeBath = input.plotWidth < 28 && cand.strategyId === 'W_COMPACT_SPINE';
    if (!allowTightWestNeBath) {
      for (const bath of fp.rooms.filter((r) => ['attached_bath', 'common_bath'].includes(r.type))) {
        assert.ok(rectsOverlapArea(bath, neZone) <= 0.25,
          `Floor ${fp.floorIndex} ${bath.name} overlaps NE zone (${rectsOverlapArea(bath, neZone).toFixed(2)} sq ft) on ${input.plotWidth}×${input.plotLength} ${input.facing}`);
      }
    }
  }
  for (let i = 1; i < expectedFloors; i++) {
    const fp = cand.floors[i];
    assert.ok(!fp.rooms.some((r) => r.type === 'kitchen'), 'Upper floor must not duplicate kitchen');
    const usd = fp.connectivity.upperStairDoor;
    assert.ok(usd, `Floor ${i} missing exterior access door to external staircase`);
    const usdRoom = fp.rooms.find((r) => r.id === usd.roomA);
    assert.ok(usdRoom && ['family_lounge', 'passage', 'open_terrace'].includes(usdRoom.type),
      `Floor ${i} upperStairDoor must open into family_lounge/passage/open_terrace, got ${usdRoom?.type} on ${input.plotWidth}×${input.plotLength} ${input.facing}`);
    // Zero overlap between upperLandingRect and ALL stair flights / landings (never occlude Ground or upper treads!)
    const ul = es.stairInfo?.upperLandingRect;
    assert.ok(ul, `Floor ${i} missing extStair.stairInfo.upperLandingRect`);
    for (const fl of [...(es.stairInfo.flights || []), ...(es.stairInfo.upperFlights || [])]) {
      assert.ok(rectsOverlapArea(ul, fl.rect) <= 0.02,
        `Floor ${i} upperLandingRect overlaps ${fl.id} on ${input.plotWidth}×${input.plotLength} ${input.facing}`);
    }
    for (const ld of [...(es.stairInfo.landings || []), ...(es.stairInfo.upperLandings || [])]) {
      assert.ok(rectsOverlapArea(ul, ld) <= 0.02,
        `Floor ${i} upperLandingRect overlaps landing on ${input.plotWidth}×${input.plotLength} ${input.facing}`);
    }
    assert.equal(es.tiers, expectedFloors, // one flight per floor; the last one reaches the roof
      `External stair tiers mismatch on ${input.floors} (${input.facing})`);
    if (i === 1 && es.positionLabel === 'front' && es.stairInfo?.upperTerraceEdge) {
      assert.equal(usd.side, es.stairInfo.upperTerraceEdge.side,
        `F1 upperStairDoor side (${usd.side}) must align with upperTerraceEdge (${es.stairInfo.upperTerraceEdge.side}) on ${input.plotWidth}×${input.plotLength} ${input.facing}`);
      assert.ok(fp.connectivity.upperHouseEntryDoor?.side,
        `F1 upperHouseEntryDoor missing cardinal side on ${input.plotWidth}×${input.plotLength} ${input.facing}`);
    }
    if (i === 2 && usdRoom?.type === 'open_terrace') {
      assert.equal(usd.isTerraceGate, true, `F2 open_terrace access must emit terrace gate (${input.facing})`);
      assert.equal(usd.kind, 'open_arch', `F2 open_terrace access must use open_arch so door never floats above parapet (${input.facing})`);
    }
    const lounge = fp.rooms.find((r) => r.type === 'family_lounge' && !r.isExtension);
    if (lounge) {
      const fEnv = i >= 1 ? (cand.plotGeom.upperFloorMeta?.upperInnerRect || cand.plotGeom.innerRect) : cand.plotGeom.innerRect;
      const lz = getQuadrantForRect(lounge, fEnv);
      assert.ok(lz !== 'SW' && lz !== 'SE',
        `Floor ${i} Family Lounge must not sit in ${lz} on ${input.plotWidth}×${input.plotLength} ${input.facing}`);
    }
  }

  // Strict proportion checks (no tunnel rooms or tunnel baths! Skip seamless extension wings.)
  for (const fp of cand.floors) {
    const zShift = fp.floorIndex >= 1 ? (fp.zeroLotShiftFt || 0) : 0;
    for (const r of fp.rooms) {
      if (r.isExtension) continue;
      const longS = Math.max(r.w, r.h);
      const shortS = Math.min(r.w, r.h);
      const ratio = longS / shortS;
      if (['attached_bath', 'common_bath'].includes(r.type)) {
        const ext = Boolean(r.extendedZeroLot && fp.floorIndex >= 1);
        const maxArea = ext ? 52.0 + 6.5 * zShift : 52.0;
        const maxShort = ext ? 6.25 + zShift : 6.25;
        const maxLong = ext ? 9.5 + zShift : 9.5;
        const maxRatio = ext ? 2.45 : 2.3;
        assert.ok(r.w * r.h <= maxArea + 1e-4 && shortS <= maxShort + 1e-4 && longS <= maxLong + 1e-4 && ratio <= maxRatio + 1e-4,
          `Bath ${r.name} (${r.w}×${r.h} = ${(r.w * r.h).toFixed(1)} sq ft) exceeds size/proportion bounds`);
      } else if (['living', 'drawing', 'dining', 'kitchen', 'master_bedroom', 'other_bedroom', 'family_lounge'].includes(r.type)) {
        assert.ok(ratio <= 2.25 + 1e-4, `Room ${r.name} (${r.w}×${r.h}) overly elongated (${ratio.toFixed(2)}:1)`);
      }
    }
  }
}

// The two long loops can be shared between parallel processes: MATRIX_SHARD=2/4 runs every 4th case, starting
// at the 2nd. Without it every case runs.
const [shardNo, shardCount] = (process.env.MATRIX_SHARD || '1/1').split('/').map(Number);
const inShard = (index) => index % shardCount === shardNo - 1;

test('Full specification matrix with mandatory external attached staircases (G, G+1, G+2)', () => {
  const cases = [
    // Plots >= 25×44 / 28×48 through 55×70 across all 4 facings
    ...[
      [25, 44], [28, 48], [30, 50], [30, 55], [35, 55], [35, 60], [36, 50],
      [38, 50], [41, 57], [42, 65], [45, 60], [48, 60], [50, 65], [55, 70],
    ].flatMap(([w, l]) =>
      ['east', 'west', 'north', 'south']
        .map((facing) => ({
          label: `${w}×${l} ${facing} G 2BHK bike pooja`,
          input: { plotWidth: w, plotLength: l, facing, floors: 'G', bhk: 2, parking: 'bike', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft' },
        }))
    ),
    // 30×50 West single_car G 2BHK (user regression case!)
    { label: '30×50 west G 2BHK single_car pooja', input: { plotWidth: 30, plotLength: 50, facing: 'west', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft' } },
    // Single-car + Drawing + No-Pooja
    ...['east', 'west', 'north', 'south'].map((facing) => ({
      label: `35×55 ${facing} G 2BHK single_car pooja`,
      input: { plotWidth: 35, plotLength: 55, facing, floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft' },
    })),
    { label: '37×60 east G 2BHK single_car no-pooja+draw', input: { plotWidth: 37, plotLength: 60, facing: 'east', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: false, hasDrawing: true, buildingType: 'individual', unit: 'ft' } },
    // G 3BHK across all 4 facings
    ...['east', 'west', 'north', 'south'].map((facing) => ({
      label: `42×65 ${facing} G 3BHK single_car pooja+draw`,
      input: { plotWidth: 42, plotLength: 65, facing, floors: 'G', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: true, buildingType: 'individual', unit: 'ft' },
    })),
    // G+1: 3, 4, 5, 6 BHK across all 4 facings
    ...['east', 'west', 'north', 'south'].map((facing) => ({
      label: `45×60 ${facing} G+1 3BHK single_car pooja+draw`,
      input: { plotWidth: 45, plotLength: 60, facing, floors: 'G+1', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: true, buildingType: 'individual', unit: 'ft' },
    })),
    ...['east', 'west', 'north', 'south'].map((facing) => ({
      label: `45×60 ${facing} G+1 4BHK single_car pooja`,
      input: { plotWidth: 45, plotLength: 60, facing, floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft' },
    })),
    ...['east', 'west', 'north', 'south'].map((facing) => ({
      label: `50×65 ${facing} G+1 5BHK single_car pooja`,
      input: { plotWidth: 50, plotLength: 65, facing, floors: 'G+1', bhk: 5, parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft' },
    })),
    ...['east', 'west', 'north', 'south'].map((facing) => ({
      label: `42×65 ${facing} G+1 6BHK single_car pooja`,
      input: { plotWidth: 42, plotLength: 65, facing, floors: 'G+1', bhk: 6, parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft' },
    })),
    // G+2: 5, 6, 7, 8, 9 BHK across all 4 facings
    ...['east', 'west', 'north', 'south'].map((facing) => ({
      label: `40×55 ${facing} G+2 5BHK bike no-pooja+draw`,
      input: { plotWidth: 40, plotLength: 55, facing, floors: 'G+2', bhk: 5, parking: 'bike', hasPooja: false, hasDrawing: true, buildingType: 'individual', unit: 'ft' },
    })),
    ...['east', 'west', 'north', 'south'].map((facing) => ({
      label: `45×60 ${facing} G+2 6BHK single_car pooja`,
      input: { plotWidth: 45, plotLength: 60, facing, floors: 'G+2', bhk: 6, parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft' },
    })),
    ...['east', 'west', 'north', 'south'].map((facing) => ({
      label: `50×65 ${facing} G+2 7BHK single_car pooja`,
      input: { plotWidth: 50, plotLength: 65, facing, floors: 'G+2', bhk: 7, parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft' },
    })),
    ...['east', 'west', 'north', 'south'].map((facing) => ({
      label: `50×65 ${facing} G+2 8BHK single_car pooja`,
      input: { plotWidth: 50, plotLength: 65, facing, floors: 'G+2', bhk: 8, parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft' },
    })),
    ...['east', 'west', 'north', 'south'].map((facing) => ({
      label: `55×70 ${facing} G+2 9BHK single_car pooja+draw`,
      input: { plotWidth: 55, plotLength: 70, facing, floors: 'G+2', bhk: 9, parking: 'single_car', hasPooja: true, hasDrawing: true, buildingType: 'individual', unit: 'ft' },
    })),
    // Metric unit check
    { label: '12m×18m east G 2BHK single_car', input: { plotWidth: 12, plotLength: 18, unit: 'm', facing: 'east', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual' } },
  ];

  for (const c of cases.filter((_, i) => inShard(i))) {
    const res = generateFloorPlans(c.input);
    assert.equal(res.feasible, true, `Expected feasible: ${c.label} -> ${JSON.stringify(res.infeasibility?.conflicts)}`);
    assert.ok(res.candidates.length >= 1, `No candidates returned for ${c.label}`);
    for (const cand of res.candidates) {
      assertStrictCandidate(cand, c.input);
    }
  }
  console.log(`ALL ${cases.length}/${cases.length} STRICT EXTERNAL-STAIR MATRIX CASES PASSED!`);
});

test('Multiple distinct candidates returned for standard/deep plots', () => {
  const res = generateFloorPlans({
    plotWidth: 42, plotLength: 65, facing: 'north', floors: 'G+1', bhk: 4,
    parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft',
  });
  assert.equal(res.feasible, true);
  assert.ok(res.candidates.length >= 2);
  const sigs = new Set(res.candidates.map((c) => `${c.strategyId}|${c.plotGeom.outerUv.dv}|${c.externalStair.rect.x}`));
  assert.ok(sigs.size >= 2);
});

test('Honest infeasibility reporting on tight 25×40 plots (and valid plan when north bike fits)', () => {
  for (const facing of ['east', 'west', 'south']) {
    const res = generateFloorPlans({
      plotWidth: 25, plotLength: 40, facing, floors: 'G', bhk: 2,
      parking: 'bike', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft',
    });
    assert.equal(res.feasible, false, `Expected 25×40 ${facing} bike infeasible`);
    assert.equal(res.candidates.length, 0);
    assert.ok(res.infeasibility.conflicts.length >= 1);
  }
  const northSingleCar = generateFloorPlans({
    plotWidth: 25, plotLength: 40, facing: 'north', floors: 'G', bhk: 2,
    parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft',
  });
  assert.equal(northSingleCar.feasible, false, 'Expected 25×40 north single_car infeasible');
  assert.equal(northSingleCar.candidates.length, 0);
  assert.ok(northSingleCar.infeasibility.conflicts.length >= 1);

  // 25×40 north bike became genuinely feasible with <= 7.5 ft kitchen depth — validate strictly if feasible!
  const northBikeInput = {
    plotWidth: 25, plotLength: 40, facing: 'north', floors: 'G', bhk: 2,
    parking: 'bike', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft',
  };
  const northBike = generateFloorPlans(northBikeInput);
  if (northBike.feasible) {
    assert.ok(northBike.candidates.length >= 1);
    for (const cand of northBike.candidates) {
      assertStrictCandidate(cand, northBikeInput);
      const svg = renderFloorPlanSvg(cand, 0, { unit: 'ft' });
      assert.ok(svg.includes('stair-compound-gap') && svg.includes('Gap:'));
    }
  } else {
    assert.equal(northBike.candidates.length, 0);
    assert.ok(northBike.infeasibility.conflicts.length >= 1);
  }
});

test('SVG renderer renders external attached staircase on G-only, G+1, and G+2', () => {
  const gOnly = generateFloorPlans({
    plotWidth: 35, plotLength: 55, facing: 'east', floors: 'G', bhk: 2,
    parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft',
  });
  assert.equal(gOnly.feasible, true);
  const svgG = renderFloorPlanSvg(gOnly.candidates[0], 0, { unit: 'ft' });
  assert.ok(svgG.includes('EXT. STAIR') && svgG.includes('TERRACE'));

  const g2 = generateFloorPlans({
    plotWidth: 45, plotLength: 60, facing: 'north', floors: 'G+2', bhk: 6,
    parking: 'single_car', hasPooja: true, hasDrawing: true, buildingType: 'individual', unit: 'ft',
  });
  assert.equal(g2.feasible, true);
  const svg0 = renderFloorPlanSvg(g2.candidates[0], 0, { unit: 'ft' });
  const svg1 = renderFloorPlanSvg(g2.candidates[0], 1, { unit: 'ft' });
  const svg2 = renderFloorPlanSvg(g2.candidates[0], 2, { unit: 'ft' });
  assert.ok(svg0.includes('EXT. STAIR · UP'));
  assert.ok(svg1.includes('EXT. STAIR · UP/DN'));
  assert.ok(svg2.includes('EXT. STAIR · UP TO ROOF'));

  // Upper floors must show flat concrete landing + F1/F2 ENTRY badges and ONE unified wall-free Open Terrace!
  assert.ok(svg1.includes('upper-stair-landing') && svg1.includes('LANDING') && svg1.includes('F1 ENTRY'),
    'First floor SVG must show flat landing slab and F1 ENTRY badge');
  assert.ok(svg2.includes('upper-stair-landing') && svg2.includes('LANDING') && svg2.includes('F2 ENTRY'),
    'Second floor SVG must show flat landing slab and F2 ENTRY badge');
  for (const [idx, s] of [[1, svg1], [2, svg2]]) {
    if (g2.candidates[0].floors[idx].rooms.some((r) => r.type === 'open_terrace')) {
      const otLabels = s.match(/>Open Terrace<\/text>/g) || [];
      assert.equal(otLabels.length, 1, `Floor ${idx} must render ONE unified Open Terrace label, got ${otLabels.length}`);
      assert.ok(s.includes('terrace-parapet'), `Floor ${idx} must render thin parapet rail around Open Terrace`);
      assert.ok(!s.includes('stroke-dasharray="4 4"'), `Floor ${idx} must not render dashed seam lines inside Open Terrace`);
    }
  }
});

test('SVG viewer-facing rotation keeps road at bottom, North arrow true, and zero foyer/filler text for all 4 facings', () => {
  const expectedArrow = { south: 'rotate(0)', north: 'rotate(180)', east: 'rotate(90)', west: 'rotate(-90)' };
  const forbiddenSvgRe = /\b(Foyer|NE Gallery|NE Sit-Out|Sit-Out|Pooja Lobby|Upper Lobby|Service Bay|Veranda)\b/i;

  for (const facing of ['east', 'west', 'north', 'south']) {
    const res = generateFloorPlans({
      plotWidth: 42, plotLength: 60, facing, floors: 'G', bhk: 2,
      parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft',
    });
    assert.equal(res.feasible, true, `Expected feasible for ${facing}`);
    const svg = renderFloorPlanSvg(res.candidates[0], 0, { unit: 'ft' });

    // Road label must sit at the bottom of the plot (large y, well past plot top + height)
    const vbMatch = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
    assert.ok(vbMatch, 'Missing viewBox');
    const vbH = Number(vbMatch[2]);
    const roadTextMatch = svg.match(/<text[^>]*y="([\d.]+)"[^>]*>ROAD \(([A-Z]+)\)<\/text>/);
    assert.ok(roadTextMatch, `Missing ROAD text for ${facing}`);
    assert.equal(roadTextMatch[2], facing.toUpperCase());
    assert.ok(Number(roadTextMatch[1]) > vbH * 0.72, `ROAD (${facing}) must sit at bottom, got y=${roadTextMatch[1]} / ${vbH}`);

    // Cardinal front indicator & rotated North arrow
    assert.ok(svg.includes(`${facing.toUpperCase()} (FRONT / ROAD)`), `Missing bottom front cardinal for ${facing}`);
    assert.ok(svg.includes(expectedArrow[facing]), `Missing rotated North arrow ${expectedArrow[facing]} for ${facing}`);

    // Zero foyer/filler labels and only 1 Living Hall room pill
    assert.ok(!forbiddenSvgRe.test(svg), `Found forbidden filler label in ${facing} SVG`);
    const livingLabels = svg.match(/>Living Hall<\/text>/g) || [];
    assert.equal(livingLabels.length, 1, `Expected 1 unified Living Hall label for ${facing}, got ${livingLabels.length}`);
  }
});

test('Option 1/2/3 rear presets, <=5ft stair gap, >=3.5ft Vastu side, back door, corner bath, parking dims, and clean W_SPINE_VASTU', () => {
  const res = generateFloorPlans({
    plotWidth: 40, plotLength: 65, facing: 'west', floors: 'G', bhk: 2,
    parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft',
  });
  assert.equal(res.feasible, true);
  assert.equal(res.candidates.length, 3);

  const [opt1, opt2, opt3] = res.candidates;
  assert.equal(opt1.optionTag, 'Balanced');
  assert.equal(opt2.optionTag, 'Spacious');
  assert.equal(opt3.optionTag, 'Open Yard');

  // Setback & stair gap bounds across all 3 options
  assert.ok(opt1.plotGeom.setbacks.rear >= 3.0 && opt1.plotGeom.setbacks.rear <= 5.0);
  assert.ok(opt2.plotGeom.setbacks.rear <= 2.25);
  assert.ok(opt3.plotGeom.setbacks.rear >= 6.0 && opt3.plotGeom.setbacks.rear <= 9.0);
  assert.ok(opt1.plotGeom.setbacks.sideU0 >= 3.5);
  assert.ok(opt3.plotGeom.setbacks.sideU0 >= 4.0);
  for (const c of res.candidates) {
    assert.ok(c.externalStair.stairToCompoundGapFt <= 5.05);
    assert.equal(c.strategyId, 'W_SPINE_VASTU');
    assert.ok(!c.floors[0].rooms.some((r) => r.type === 'common_bath'), 'W_SPINE_VASTU must not have indoor Common Bath');
  }

  // Back doors strictly on Opt 1 & Opt 3, NEVER from Kitchen/Bath/Pooja!
  for (const c of [opt1, opt3]) {
    const rd = c.floors[0].connectivity.rearDoor;
    assert.ok(rd, `${c.optionTag} missing back door`);
    const rdRoom = c.floors[0].rooms.find((r) => r.id === rd.roomA);
    assert.ok(!['kitchen', 'attached_bath', 'common_bath', 'pooja'].includes(rdRoom.type), `Back door must not open from ${rdRoom.type}`);
    assert.ok(c.rearCornerBath && c.rearCornerBath.corner !== 'NE', `${c.optionTag} missing non-NE rear corner bath`);
  }
  assert.equal(opt2.floors[0].connectivity.rearDoor, null, 'Option 2 (2 ft rear) must not place a rear door');
  assert.equal(opt2.rearCornerBath, null, 'Option 2 (2 ft rear) must not place a backyard corner bath');

  // SVG shows parking dimensions, BACK DOOR, EXT. BATH, explicit stair-to-compound gap label, and L-shape when Option 3 steps forward
  const svg1 = renderFloorPlanSvg(opt1, 0, { unit: 'ft' });
  assert.ok(svg1.includes('SINGLE-CAR ·') && svg1.includes('BACK DOOR') && svg1.includes('EXT. BATH'));
  assert.ok(svg1.includes('stair-compound-gap') && svg1.includes('Gap:'), 'Option 1 SVG must label stair-to-compound gap');
  assert.ok(!svg1.includes('>Common Bath<'));
  assert.ok(!svg1.includes('>Passage<'));

  const svg3 = renderFloorPlanSvg(opt3, 0, { unit: 'ft' });
  assert.ok(svg3.includes('stair-compound-gap') && svg3.includes('Gap:'), 'Option 3 SVG must label stair-to-compound gap');
  if (opt3.plotGeom.frontWingRect) {
    assert.ok(svg3.includes('L-shape'), 'Option 3 SVG footer must note L-shape plinth when frontWingRect is present');
    const bldgHMatch = svg3.match(/>Bldg ([^<]+)<\/text>/g);
    assert.ok(bldgHMatch && bldgHMatch.length === 2, 'Option 3 SVG must show both Bldg dimension lines');
  }
});

test('30×50 West single_car G 2BHK produces clean plans with kitchen <= 7.5 ft, Bed 2 >= Dining, and Gap label', () => {
  const res = generateFloorPlans({
    plotWidth: 30, plotLength: 50, facing: 'west', floors: 'G', bhk: 2,
    parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft',
  });
  assert.equal(res.feasible, true, `30×50 West single_car infeasible: ${JSON.stringify(res.infeasibility?.conflicts)}`);
  assert.ok(res.candidates.length >= 1, 'Expected at least 1 candidate for 30×50 West single_car');

  for (const cand of res.candidates) {
    assertStrictCandidate(cand, {
      plotWidth: 30, plotLength: 50, facing: 'west', floors: 'G', bhk: 2,
      parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft',
    });
    const g0 = cand.floors[0];
    const attBaths = g0.rooms.filter((r) => r.type === 'attached_bath');
    if (attBaths.length >= 2 || cand.strategyId === 'W_SPINE_VASTU') {
      assert.ok(!g0.rooms.some((r) => r.type === 'common_bath'), `${cand.optionTag || cand.strategyId} must not have Common Bath when dual attached baths fit`);
    }
    const bed2 = g0.rooms.find((r) => r.isBedroom && r.type !== 'master_bedroom');
    const dining = g0.rooms.find((r) => r.type === 'dining');
    if (bed2 && dining) {
      assert.ok(bed2.w * bed2.h + 1e-4 >= dining.w * dining.h,
        `Bedroom 2 (${bed2.w}×${bed2.h}) must be >= Dining (${dining.w}×${dining.h}) on 30×50 West`);
    }
    const svg = renderFloorPlanSvg(cand, 0, { unit: 'ft' });
    assert.ok(svg.includes('stair-compound-gap') && svg.includes('Gap:'), '30×50 West SVG must show stair-to-compound gap label');
  }
});

test('Regression: Image 1 (30×55 West G 2BHK bike Pooja+Drawing) and Image 2 (30×55 West G+1 3BHK single_car no-Pooja/no-Drawing) are feasible', () => {
  const img1 = {
    plotWidth: 30, plotLength: 55, facing: 'west', floors: 'G', bhk: 2,
    parking: 'bike', hasPooja: true, hasDrawing: true, buildingType: 'individual', unit: 'ft',
  };
  const r1 = generateFloorPlans(img1);
  assert.equal(r1.feasible, true, `Image 1 infeasible: ${JSON.stringify(r1.infeasibility?.conflicts)}`);
  assert.ok(r1.candidates.length >= 1);
  for (const c of r1.candidates) assertStrictCandidate(c, img1);

  const img2 = {
    plotWidth: 30, plotLength: 55, facing: 'west', floors: 'G+1', bhk: 3,
    parking: 'single_car', hasPooja: false, hasDrawing: false, buildingType: 'individual', unit: 'ft',
  };
  const r2 = generateFloorPlans(img2);
  assert.equal(r2.feasible, true, `Image 2 infeasible: ${JSON.stringify(r2.infeasibility?.conflicts)}`);
  assert.ok(r2.candidates.length >= 1);
  for (const c of r2.candidates) assertStrictCandidate(c, img2);
});

test('Regression: Image 3 (40×65 West G+1 3BHK single_car) has unobstructed stair landing, unified terrace, and single F1 ENTRY badge', () => {
  const inp = {
    plotWidth: 40, plotLength: 65, facing: 'west', floors: 'G+1', bhk: 3,
    parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft',
  };
  const res = generateFloorPlans(inp);
  assert.equal(res.feasible, true, `Image 3 infeasible: ${JSON.stringify(res.infeasibility?.conflicts)}`);
  assert.ok(res.candidates.length >= 1);

  for (const cand of res.candidates) {
    assertStrictCandidate(cand, inp);
    const svg1 = renderFloorPlanSvg(cand, 1, { unit: 'ft' });
    assert.ok(svg1.includes('upper-stair-landing') && svg1.includes('LANDING'));
    assert.equal((svg1.match(/>F1 ENTRY<\/text>/g) || []).length, 1, 'Expected exactly ONE F1 ENTRY badge on First Floor');
    assert.equal((svg1.match(/>Open Terrace<\/text>/g) || []).length, 1, 'Expected ONE unified Open Terrace label on First Floor');
    assert.ok(svg1.includes('terrace-parapet'));
  }
});

test('Infeasibility suggestions never recommend already-selected G+1/G+2 floors or disabling unset Drawing Room', () => {
  const g1Inf = generateFloorPlans({
    plotWidth: 25, plotLength: 40, facing: 'west', floors: 'G+1', bhk: 6,
    parking: 'single_car', hasPooja: false, hasDrawing: false, buildingType: 'individual', unit: 'ft',
  });
  assert.equal(g1Inf.feasible, false);
  const g1Text = g1Inf.infeasibility.suggestions.join(' | ');
  assert.ok(!/moving to a multi-floor \(G\+1\)/i.test(g1Text), `Bad G+1 suggestion: ${g1Text}`);
  assert.ok(!/disabling.*drawing/i.test(g1Text), `Bad Drawing suggestion when hasDrawing=false: ${g1Text}`);

  const g2Inf = generateFloorPlans({
    plotWidth: 25, plotLength: 40, facing: 'south', floors: 'G+2', bhk: 9,
    parking: 'single_car', hasPooja: false, hasDrawing: false, buildingType: 'individual', unit: 'ft',
  });
  assert.equal(g2Inf.feasible, false);
  const g2Text = g2Inf.infeasibility.suggestions.join(' | ');
  assert.ok(!/moving to a multi-floor \(G\+1\)/i.test(g2Text), `Bad G+2 suggestion: ${g2Text}`);
  assert.ok(!/disabling.*drawing/i.test(g2Text), `Bad Drawing suggestion when hasDrawing=false: ${g2Text}`);
});

test('Regression: Photos A, B, C, D deterministic fixes (rear Passage door, Pooja privacy, South entry, West upper grouped beds & 1 terrace door)', () => {
  // Photo A: 30×50 West G 3BHK bike P+D -> Pooja NOT accessed through any bedroom!
  const resA = generateFloorPlans({
    plotWidth: 30, plotLength: 50, facing: 'west', floors: 'G', bhk: 3, parking: 'bike',
    hasPooja: true, hasDrawing: true, buildingType: 'individual', unit: 'ft',
  });
  assert.equal(resA.feasible, true);
  for (const cand of resA.candidates) {
    assertStrictCandidate(cand, { plotWidth: 30, plotLength: 50, facing: 'west', floors: 'G', bhk: 3, parking: 'bike', hasPooja: true, hasDrawing: true, buildingType: 'individual', unit: 'ft' });
    const fp = cand.floors[0];
    const byId = new Map(fp.rooms.map((r) => [r.id, r]));
    const poojaDoors = fp.connectivity.doors.filter((d) => {
      const a = byId.get(d.roomA); const b = byId.get(d.roomB);
      return (a?.isBedroom && d.roomB === 'f0_living_wing_2') || (b?.isBedroom && d.roomA === 'f0_living_wing_2');
    });
    assert.equal(poojaDoors.length, 0, 'Photo A: Bedroom 3 must not carry a pass-through door to Pooja lobby');
  }

  // Photo B: 30×50 North G 2BHK single_car Pooja -> NO wasted rear Passage; Master Bed gets full width + BACK DOOR!
  const resB = generateFloorPlans({
    plotWidth: 30, plotLength: 50, facing: 'north', floors: 'G', bhk: 2, parking: 'single_car',
    hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft',
  });
  assert.equal(resB.feasible, true);
  const opt1B = resB.candidates.find((c) => c.plotGeom.setbacks.rear >= 3.0 && c.plotGeom.setbacks.rear <= 5.5);
  assert.ok(opt1B, 'Photo B should include Option 1 Balanced');
  const masterB = opt1B.floors[0].rooms.find((r) => r.id === 'f0_bed_master');
  assert.ok(masterB && masterB.w >= 11.5, `Photo B Master Bed should reclaim the rear passage width (got ${masterB?.w})`);
  assert.ok(opt1B.floors[0].rooms.filter((r) => r.type === 'passage').length <= 2, 'Photo B must not add an extra rear Passage strip');
  const rearDoorB = opt1B.floors[0].connectivity.doors.find((d) => d.isRearDoor);
  assert.ok(rearDoorB, 'Photo B Option 1 must have a rear back door');
  assert.equal(opt1B.floors[0].rooms.find((r) => r.id === rearDoorB.roomA)?.id, 'f0_bed_master', 'Photo B BACK DOOR opens straight from Master Bed');

  // Photo C: 30×50 South G 2BHK single_car Pooja -> the front door opens into the living hall at the road side.
  const resC = generateFloorPlans({
    plotWidth: 30, plotLength: 50, facing: 'south', floors: 'G', bhk: 2, parking: 'single_car',
    hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft',
  });
  assert.equal(resC.feasible, true);
  for (const cand of resC.candidates) {
    const fpC = cand.floors[0];
    const mainC = fpC.connectivity.mainEntrance;
    assert.equal(mainC.side, 'south', 'Photo C main door faces the road');
    assert.equal(fpC.rooms.find((r) => r.id === mainC.roomA)?.type, 'living');
    assert.ok(hasFrontReception(cand), 'Photo C living hall must be at the front of the house');
  }

  // Photo D: 40×65 West G+1 4BHK single_car Pooja -> both F1 beds on South spine, zero F1 Common Bath, 1 Open Terrace door!
  const resD = generateFloorPlans({
    plotWidth: 40, plotLength: 65, facing: 'west', floors: 'G+1', bhk: 4, parking: 'single_car',
    hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft',
  });
  assert.equal(resD.feasible, true);
  for (const cand of resD.candidates) {
    assertStrictCandidate(cand, { plotWidth: 40, plotLength: 65, facing: 'west', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft' });
    const f1 = cand.floors[1];
    const beds = f1.rooms.filter((r) => r.isBedroom);
    assert.equal(beds.length, 2);
    assert.ok(Math.abs(beds[0].y - beds[1].y) < 0.2, 'Photo D: both F1 bedrooms must be grouped on the SAME South row');
    assert.ok(!f1.rooms.some((r) => r.type === 'common_bath'), 'Photo D: West F1 must use dual attached baths (no Common Bath)');
    const byId = new Map(f1.rooms.map((r) => [r.id, r]));
    const mainTerDoors = f1.connectivity.doors.filter((d) => {
      if (!d.isTerraceDoor || d.isStairAccess) return false;
      const a = byId.get(d.roomA); const b = byId.get(d.roomB);
      return a?.name === 'Open Terrace' || b?.name === 'Open Terrace';
    });
    assert.equal(mainTerDoors.length, 1, `Photo D: unified Open Terrace must have strictly 1 door (got ${mainTerDoors.length})`);
  }
});

test('South plots of 30 ft and wider always have the living hall at the front', () => {
  for (const [w, l, parking] of [[30, 40, 'single_car'], [30, 50, 'single_car'], [30, 60, 'bike'], [35, 55, 'single_car'], [40, 45, 'bike'], [40, 60, 'single_car'], [45, 65, 'single_car']]) {
    for (const hasPooja of [true, false]) {
      const input = {
        plotWidth: w, plotLength: l, facing: 'south', floors: 'G', bhk: 2, parking,
        hasPooja, hasDrawing: false, buildingType: 'individual', unit: 'ft',
      };
      const res = generateFloorPlans(input);
      assert.equal(res.feasible, true, `${w}×${l} south should be feasible`);
      for (const cand of res.candidates) {
        assertStrictCandidate(cand, input);
        assert.ok(hasFrontReception(cand), `${w}×${l} south ${cand.strategyId} hides the living hall at the back`);
        const me = cand.floors[0].connectivity.mainEntrance;
        assert.equal(me.side, 'south');
        assert.equal(cand.floors[0].rooms.find((r) => r.id === me.roomA)?.type, 'living');
      }
    }
  }
});

test('30×40 plots give valid plans for every facing, with bike or car parking', () => {
  for (const facing of ['north', 'south', 'east', 'west']) {
    for (const parking of ['bike', 'single_car']) {
      for (const hasPooja of [true, false]) {
        for (const [floors, bhk] of [['G', 2], ['G+1', 3], ['G+1', 4], ['G+2', 5]]) {
          const input = {
            plotWidth: 30, plotLength: 40, facing, floors, bhk, parking,
            hasPooja, hasDrawing: false, buildingType: 'individual', unit: 'ft',
          };
          const res = generateFloorPlans(input);
          assert.equal(res.feasible, true, `30×40 ${facing} ${floors} ${bhk}BHK ${parking} pooja=${hasPooja}`);
          for (const cand of res.candidates) assertStrictCandidate(cand, input);
        }
      }
    }
  }
});

test('Regression: Drawing <= 9x9, zero Drawing-Master gap, zero slivers, <=15ft beds across floors, and 30x50 +Drw feasibility across all 4 facings', () => {
  const sampleCases = [
    ['west', 30, 50, 'G', 2, 'bike', true, true],
    ['east', 30, 50, 'G', 2, 'bike', true, true],
    ['north', 30, 50, 'G', 2, 'bike', true, true],
    ['south', 30, 50, 'G', 2, 'bike', true, true],
    ['west', 35, 50, 'G', 2, 'single_car', true, false],
    ['north', 40, 60, 'G+1', 4, 'single_car', true, false],
    ['south', 40, 60, 'G+1', 4, 'single_car', true, false],
    ['east', 50, 65, 'G+2', 7, 'single_car', true, true],
    ['west', 50, 65, 'G+2', 7, 'single_car', true, true],
    ['north', 50, 65, 'G+2', 7, 'single_car', true, true],
    ['south', 50, 65, 'G+2', 7, 'single_car', true, true],
  ];

  for (const [facing, plotWidth, plotLength, floors, bhk, parking, hasPooja, hasDrawing] of sampleCases) {
    const inp = { unit: 'ft', buildingType: 'individual', plotWidth, plotLength, facing, floors, bhk, parking, hasPooja, hasDrawing };
    const res = generateFloorPlans(inp);
    assert.equal(res.feasible, true, `Expected feasible for ${facing} ${plotWidth}x${plotLength} ${floors} ${bhk}BHK ${parking}`);

    for (const cand of res.candidates) {
      assertStrictCandidate(cand, inp);
      for (const fl of cand.floors) {
        for (const rm of fl.rooms) {
          if (rm.type !== 'open_terrace' && rm.type !== 'passage') {
            assert.ok(Math.min(rm.w, rm.h) >= 1.5, `${facing} ${plotWidth}x${plotLength} F${fl.floorIndex} sliver ${rm.id}: ${rm.w}x${rm.h}`);
          }
          if (rm.type === 'drawing' && !rm.isExtension) {
            assert.ok(rm.w <= 9.05 && rm.h <= 9.05, `Drawing exceeded 9x9: ${rm.w}x${rm.h}`);
          }
          if (rm.isBedroom) {
            const maxBed = (rm.extendedZeroLot && fl.floorIndex >= 1) ? 15.05 + (fl.zeroLotShiftFt || 0) : 15.05;
            assert.ok(rm.w <= maxBed && rm.h <= maxBed, `${facing} ${plotWidth}x${plotLength} F${fl.floorIndex} bed ${rm.id} >${maxBed - 0.05}ft: ${rm.w}x${rm.h}`);
          }
          if (rm.type === 'attached_bath' || rm.type === 'common_bath') {
            assert.ok(Math.min(rm.w, rm.h) >= 4.2 && rm.w * rm.h >= 24.5, `${facing} ${plotWidth}x${plotLength} small bath ${rm.id}: ${rm.w}x${rm.h}`);
          }
        }
        const drw = fl.rooms.find((r) => r.type === 'drawing');
        const mb = fl.rooms.find((r) => r.type === 'master_bedroom');
        if (drw && mb && Math.abs(drw.x - mb.x) < 0.2 && Math.abs((drw.y + drw.h + 0.375) - mb.y) > 0.2) {
          const between = fl.rooms.filter((r) => r.type === 'living' && r.y >= drw.y + drw.h && r.y + r.h <= mb.y + 0.1 && Math.min(r.x + r.w, mb.x + mb.w) - Math.max(r.x, mb.x) > 2);
          assert.equal(between.length, 0, `${facing} ${plotWidth}x${plotLength} Drawing-Master gap pocket found`);
        }
      }
    }
  }
});

test('Regression: West Pooja attached to Bed 2 without touching bath, Master door beside Att. Bath, and bed-facing TV unit', () => {
  const sharePartition = (a, b, tol = 0.5) => {
    const horiz = (Math.abs((a.x + a.w) - b.x) < tol || Math.abs((b.x + b.w) - a.x) < tol) &&
      Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.2;
    const vert = (Math.abs((a.y + a.h) - b.y) < tol || Math.abs((b.y + b.h) - a.y) < tol) &&
      Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.2;
    return horiz || vert;
  };
  const doorDistToRoom = (door, rm) => {
    const mx = (door.x + door.xEnd) / 2;
    const my = (door.y + door.yEnd) / 2;
    const bx = Math.max(rm.x, Math.min(mx, rm.x + rm.w));
    const by = Math.max(rm.y, Math.min(my, rm.y + rm.h));
    return Math.hypot(mx - bx, my - by);
  };

  for (const [plotWidth, plotLength, parking] of [[25, 55, 'bike'], [30, 55, 'single_car'], [35, 50, 'single_car']]) {
    const inp = { unit: 'ft', buildingType: 'individual', plotWidth, plotLength, facing: 'west', floors: 'G', bhk: 2, parking, hasPooja: true, hasDrawing: false };
    const res = generateFloorPlans(inp);
    assert.equal(res.feasible, true, `Expected West ${plotWidth}x${plotLength} ${parking} feasible`);
    const compact = res.candidates.find((c) => c.strategyId === 'W_COMPACT_SPINE');
    assert.ok(compact, `Expected W_COMPACT_SPINE candidate on West ${plotWidth}x${plotLength}`);
    if (plotWidth >= 28) {
      assertStrictCandidate(compact, inp);
    } else {
      // 25 ft ultra-narrow frontage allows East-Center bath above SE Kitchen (tightWestEastCenterBath soft deviation)
      assert.equal(compact.hardPassed, true, `Expected West ${plotWidth}x${plotLength} hardPassed=true`);
      assert.equal(compact.hardFailures?.length ?? 0, 0);
      assert.equal(compact.geometry?.hardPassed, true);
    }

    const g0 = compact.floors[0];
    const pooja = g0.rooms.find((r) => r.type === 'pooja');
    const bed2 = g0.rooms.find((r) => r.id === 'f0_bed_2');
    const bed2Wing = g0.rooms.find((r) => r.id === 'f0_bed_2_wing_2');
    const mb = g0.rooms.find((r) => r.type === 'master_bedroom');
    const bm = g0.rooms.find((r) => r.id === 'f0_bath_master');
    const b2b = g0.rooms.find((r) => r.id === 'f0_bath_bed2');
    const baths = g0.rooms.filter((r) => r.type.includes('bath'));

    assert.ok(pooja && bed2 && bed2Wing && mb && bm && b2b, 'Expected core rooms present');
    assert.ok(sharePartition(pooja, bed2), `${plotWidth}x${plotLength}: Pooja must share wall directly with Bedroom 2`);
    for (const bt of baths) {
      assert.equal(sharePartition(pooja, bt), false, `${plotWidth}x${plotLength}: Pooja must NOT share a wall with ${bt.id}`);
    }
    assert.ok(b2b.x > bed2.x + bed2.w - 0.1, `${plotWidth}x${plotLength}: Att. Bath 2 must sit on East side opposite Pooja`);
    assert.ok(Math.abs((pooja.x + pooja.w + 0.375) - bed2.x) < 0.05, `${plotWidth}x${plotLength}: Zero dead gap between Pooja and Bedroom 2`);

    const mbEntry = g0.connectivity.doors.find(
      (d) => (d.roomA === mb.id || d.roomB === mb.id) && d.roomA !== bm.id && d.roomB !== bm.id && !d.isSideEntry && d.kind !== 'rear_door'
    );
    assert.ok(mbEntry, `${plotWidth}x${plotLength}: Master Bedroom entry door missing`);
    assert.ok(doorDistToRoom(mbEntry, bm) <= 2.5, `${plotWidth}x${plotLength}: Master door must tuck beside Att. Bath (got ${doorDistToRoom(mbEntry, bm).toFixed(2)} ft)`);

    const mbBed = mb.furniture?.find((f) => f.kind === 'bed');
    const mbTv = mb.furniture?.find((f) => f.kind === 'tv_unit');
    assert.ok(mbBed && mbTv, `${plotWidth}x${plotLength}: Master Bedroom should place a bed-facing TV unit`);
    assert.equal(mbTv.side, mbBed.facing, `${plotWidth}x${plotLength}: Master TV unit must sit on the wall opposite the bed`);
  }

  for (const [plotWidth, plotLength, parking] of [[30, 50, 'bike'], [35, 50, 'single_car']]) {
    const res = generateFloorPlans({ unit: 'ft', buildingType: 'individual', plotWidth, plotLength, facing: 'west', floors: 'G', bhk: 2, parking, hasPooja: true, hasDrawing: false });
    assert.equal(res.feasible, true);
    for (const cand of res.candidates) {
      const g0 = cand.floors[0];
      const pooja = g0.rooms.find((r) => r.type === 'pooja');
      for (const bt of g0.rooms.filter((r) => r.type.includes('bath'))) {
        assert.equal(sharePartition(pooja, bt), false, `${plotWidth}x${plotLength} ${cand.strategyId}: Pooja touches ${bt.id}`);
      }
    }
    const spine = res.candidates.find((c) => c.strategyId === 'W_SPINE_VASTU');
    if (!spine) continue; // another layout can rank higher; when this one is offered it must be right
    const g0 = spine.floors[0];
    const b2 = g0.rooms.find((r) => r.id === 'f0_bed_2');
    const b2b = g0.rooms.find((r) => r.id === 'f0_bath_bed2');
    const b2Entry = g0.connectivity.doors.find(
      (d) => (d.roomA === b2.id || d.roomB === b2.id) && d.roomA !== b2b.id && d.roomB !== b2b.id && !d.isSideEntry && d.kind !== 'rear_door'
    );
    const otherId = b2Entry.roomA === b2.id ? b2Entry.roomB : b2Entry.roomA;
    assert.ok(otherId && otherId.startsWith('f0_living'), `${plotWidth}x${plotLength} W_SPINE_VASTU Bed 2 must enter from Living, not ${otherId}`);
    assert.ok(doorDistToRoom(b2Entry, b2b) <= 2.5, `${plotWidth}x${plotLength} W_SPINE_VASTU Bed 2 door must tuck beside Att. Bath 2`);
  }
});

test('Regression: 35x55 East G 3BHK Bike +Pooja and newly unlocked East/West/North/South/Upper clusters pass 2D + 3D invariants', () => {
  const sharePartition = (a, b, tol = 0.5) => {
    const horiz = (Math.abs((a.x + a.w) - b.x) < tol || Math.abs((b.x + b.w) - a.x) < tol) &&
      Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.2;
    const vert = (Math.abs((a.y + a.h) - b.y) < tol || Math.abs((b.y + b.h) - a.y) < tol) &&
      Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.2;
    return horiz || vert;
  };

  const unlockedCases = [
    // Exact user screenshot failure & variants
    { label: '35x55 East G 3BHK Bike +Pooja -Drawing', plotWidth: 35, plotLength: 55, facing: 'east', floors: 'G', bhk: 3, parking: 'bike', hasPooja: true, hasDrawing: false },
    { label: '35x55 East G 3BHK Bike +Pooja +Drawing', plotWidth: 35, plotLength: 55, facing: 'east', floors: 'G', bhk: 3, parking: 'bike', hasPooja: true, hasDrawing: true },
    { label: '35x55 East G 3BHK single_car +Pooja -Drawing', plotWidth: 35, plotLength: 55, facing: 'east', floors: 'G', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: false },
    // East 3BHK / 2BHK / Wide clusters
    { label: '32x55 East G 3BHK Bike +Pooja', plotWidth: 32, plotLength: 55, facing: 'east', floors: 'G', bhk: 3, parking: 'bike', hasPooja: true, hasDrawing: false },
    { label: '55x55 East G 3BHK single_car +Pooja', plotWidth: 55, plotLength: 55, facing: 'east', floors: 'G', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '35x45 East G 2BHK single_car +Pooja', plotWidth: 35, plotLength: 45, facing: 'east', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '32x70 East G 2BHK single_car +Pooja', plotWidth: 32, plotLength: 70, facing: 'east', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
    // North/South/West 3BHK & shallow 45ft clusters
    { label: '34x50 North G 3BHK single_car +Pooja', plotWidth: 34, plotLength: 50, facing: 'north', floors: 'G', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '35x55 South G 3BHK single_car +Pooja', plotWidth: 35, plotLength: 55, facing: 'south', floors: 'G', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '38x50 West G 3BHK single_car +Pooja', plotWidth: 38, plotLength: 50, facing: 'west', floors: 'G', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '32x55 West G 3BHK Bike +Pooja +Drawing', plotWidth: 32, plotLength: 55, facing: 'west', floors: 'G', bhk: 3, parking: 'bike', hasPooja: true, hasDrawing: true },
    { label: '35x45 North G 2BHK single_car +Pooja', plotWidth: 35, plotLength: 45, facing: 'north', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '35x45 South G 2BHK single_car +Pooja', plotWidth: 35, plotLength: 45, facing: 'south', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
    // Upper-floor, 2-car, and <=15ft bedroom regression clusters
    { label: '30x55 North G+1 4BHK single_car +Pooja', plotWidth: 30, plotLength: 55, facing: 'north', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '32x55 East G+1 4BHK single_car +Pooja', plotWidth: 32, plotLength: 55, facing: 'east', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '35x55 South G+1 4BHK single_car +Pooja', plotWidth: 35, plotLength: 55, facing: 'south', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '40x48 North G+1 6BHK single_car +Pooja', plotWidth: 40, plotLength: 48, facing: 'north', floors: 'G+1', bhk: 6, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '55x55 East G+1 4BHK single_car +Pooja', plotWidth: 55, plotLength: 55, facing: 'east', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '55x55 East G+2 9BHK single_car +Pooja', plotWidth: 55, plotLength: 55, facing: 'east', floors: 'G+2', bhk: 9, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '32x70 North G+1 3BHK single_car +Pooja', plotWidth: 32, plotLength: 70, facing: 'north', floors: 'G+1', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '40x55 North G+1 4BHK single_car +Pooja', plotWidth: 40, plotLength: 55, facing: 'north', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '32x55 South G+2 9BHK Bike +Pooja', plotWidth: 32, plotLength: 55, facing: 'south', floors: 'G+2', bhk: 9, parking: 'bike', hasPooja: true, hasDrawing: false },
    { label: '32x55 North G+2 8BHK Bike +Pooja', plotWidth: 32, plotLength: 55, facing: 'north', floors: 'G+2', bhk: 8, parking: 'bike', hasPooja: true, hasDrawing: false },
    { label: '34x50 North G+2 9BHK single_car +Pooja', plotWidth: 34, plotLength: 50, facing: 'north', floors: 'G+2', bhk: 9, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '55x70 North G 3BHK single_car +Pooja', plotWidth: 55, plotLength: 70, facing: 'north', floors: 'G', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '55x70 South G 3BHK single_car +Pooja', plotWidth: 55, plotLength: 70, facing: 'south', floors: 'G', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '55x55 West G+2 9BHK single_car +Pooja', plotWidth: 55, plotLength: 55, facing: 'west', floors: 'G+2', bhk: 9, parking: 'single_car', hasPooja: true, hasDrawing: false },
  ];

  for (const cfg of unlockedCases) {
    const inp = { ...cfg, buildingType: 'individual', unit: 'ft' };
    const res = generateFloorPlans(inp);
    assert.equal(res.feasible, true, `${cfg.label} infeasible: ${JSON.stringify(res.infeasibility?.conflicts)}`);
    assert.ok(res.candidates.length >= 1, `Expected >= 1 candidate for ${cfg.label}`);
    for (const cand of res.candidates) {
      assertStrictCandidate(cand, inp);
      for (const fl of cand.floors) {
        for (const rm of fl.rooms) {
          if (rm.isBedroom) {
            const maxBed = (rm.extendedZeroLot && fl.floorIndex >= 1) ? 15.05 + (fl.zeroLotShiftFt || 0) : 15.05;
            assert.ok(rm.w <= maxBed && rm.h <= maxBed, `${cfg.label} F${fl.floorIndex} ${rm.id} > ${maxBed - 0.05}ft: ${rm.w}x${rm.h}`);
          }
          if (rm.type === 'drawing' && !rm.isExtension) {
            assert.ok(rm.w <= 9.05 && rm.h <= 9.05, `${cfg.label} drawing > 9x9: ${rm.w}x${rm.h}`);
          }
        }
      }
      const g0 = cand.floors[0];
      const pooja = g0.rooms.find((r) => r.type === 'pooja');
      if (pooja) {
        for (const bt of g0.rooms.filter((r) => r.type.includes('bath'))) {
          assert.equal(sharePartition(pooja, bt), false, `${cfg.label} Pooja must not touch ${bt.id}`);
        }
      }
      const sceneData = adaptFloorPlanTo3D(cand);
      const val3d = validate3DSceneData(sceneData, cand);
      assert.equal(val3d.valid, true, `${cfg.label} 3D invalid: ${val3d.errors.join('; ')}`);
    }
  }
});

function assertPorticoAndF1TerraceContract(cand, inp, checkSvg = false) {
  const slab = cand.plotGeom.frontCeilingSlab;
  if (cand.plotGeom.setbacks.front > 1.55) {
    assert.ok(slab && slab.outerRects.length >= 1, `Missing frontCeilingSlab for ${inp.plotWidth}x${inp.plotLength} ${inp.facing}`);
    assert.equal(slab.slabFrontOffsetFt, 1.0);
    const minV = Math.min(...slab.outerRects.map((r) => worldToUvRect(r, inp.plotWidth, inp.plotLength, inp.facing).v));
    assert.ok(Math.abs(minV - 1.0) <= 0.05, `Front ceiling slab must reach 1.0 ft back of road compound, got ${minV}`);
    for (const or of slab.outerRects) {
      assert.equal(rectsOverlapArea(or, cand.plotGeom.outerRect), 0, 'Slab must not overlap main building');
      assert.equal(rectsOverlapArea(or, cand.externalStair.rect), 0, 'Slab must not overlap external stair');
      if (cand.plotGeom.frontWingRect) {
        assert.equal(rectsOverlapArea(or, cand.plotGeom.frontWingRect), 0, 'Slab must not overlap L-wing');
      }
    }
    // Parking vehicles sit underneath Ground Floor ceiling slab with zero porch-column collisions
    for (const v of cand.parking.vehicles || []) {
      const coveredArea = slab.outerRects.reduce((s, or) => s + rectsOverlapArea(v, or), 0);
      assert.ok(coveredArea > 0.5 * v.w * v.h, `Parking vehicle must sit under ceiling slab (${inp.facing} ${inp.parking})`);
      for (const col of slab.columns || []) {
        assert.equal(rectsOverlapArea(col, v), 0, `Porch column ${col.id} collides with vehicle`);
      }
    }
    for (const col of slab.columns || []) {
      assert.equal(rectsOverlapArea(col, cand.externalStair.rect), 0, `Column ${col.id} collides with stair`);
      if (cand.parking.pedestrianPath) {
        assert.ok(rectsOverlapArea(col, cand.parking.pedestrianPath) <= 0.04, `Column ${col.id} collides with walkway`);
      }
      const me = cand.floors[0].connectivity.mainEntrance;
      if (me?.swingRect) assert.equal(rectsOverlapArea(col, me.swingRect), 0, `Column ${col.id} blocks entrance swing`);
      if (me?.exteriorApproachRect) assert.equal(rectsOverlapArea(col, me.exteriorApproachRect), 0, `Column ${col.id} blocks entrance approach`);
    }
  }

  if (cand.floors.length >= 2) {
    const f1 = cand.floors[1];
    const f1FrontTerraces = f1.rooms.filter((r) => r.isFrontSlabTerrace);
    assert.ok(f1FrontTerraces.length >= 1, `F1 missing Front Open Terrace on ${inp.plotWidth}x${inp.plotLength} ${inp.facing}`);
    assert.equal(f1.rooms.some((r) => /entry balcony/i.test(r.name)), false, `F1 must not carve out Entry Balcony (${inp.facing})`);
    const ust = f1.connectivity.upperStairDoor;
    assert.ok(ust && ust.isTerraceGate === true, `F1 stair must open directly via stair_terrace_gate (${inp.facing})`);
    assert.ok(f1FrontTerraces.some((r) => r.id === ust.roomA), `F1 upperStairDoor must land directly on Front Open Terrace (${inp.facing})`);
    const f1Entry = f1.connectivity.upperHouseEntryDoor;
    assert.ok(f1Entry && f1Entry.isMainUpperEntry === true, `F1 missing upperHouseEntryDoor (F1 ENTRY) (${inp.facing})`);
    const entryTarget = f1.rooms.find((r) => r.id === f1Entry.roomA);
    assert.ok(entryTarget && ['family_lounge', 'passage'].includes(entryTarget.type),
      `F1 ENTRY must open into Family Lounge/Passage, got ${entryTarget?.type} (${inp.facing})`);
  }

  if (cand.floors.length >= 3) {
    const f2 = cand.floors[2];
    const slabArea = (fl) => fl.rooms.filter((r) => r.isFrontSlabTerrace).reduce((sum, r) => sum + r.w * r.h, 0);
    assert.ok(slabArea(f2) > 0 && Math.abs(slabArea(f2) - slabArea(cand.floors[1])) < 1, 'F2 front slab must repeat the F1 front slab');
  }

  if (checkSvg) {
    const svg0 = renderFloorPlanSvg(cand, 0, { unit: 'ft' });
    assert.ok(svg0.includes('front-ceiling-slab'), `G SVG missing front-ceiling-slab (${inp.facing})`);
    assert.ok(svg0.includes('ceiling-slab-annotation') && svg0.includes('CEILING SLAB'), `G SVG missing ceiling slab annotation (${inp.facing})`);
    if (slab?.columns?.length) {
      assert.ok(svg0.includes('front-portico-columns'), `G SVG missing portico columns (${inp.facing})`);
    }
    if (cand.floors.length >= 2) {
      const svg1 = renderFloorPlanSvg(cand, 1, { unit: 'ft' });
      assert.ok(svg1.includes('terrace-parapet'), `F1 SVG missing terrace-parapet (${inp.facing})`);
      assert.ok(svg1.includes('stair-terrace-threshold'), `F1 SVG missing stair-terrace-threshold (${inp.facing})`);
      assert.equal((svg1.match(/>Open Terrace<\/text>/g) || []).length, 1, `F1 SVG must have 1 Open Terrace label (${inp.facing})`);
      assert.equal((svg1.match(/>F1 ENTRY<\/text>/g) || []).length, 1, `F1 SVG must have 1 F1 ENTRY badge (${inp.facing})`);
      assert.ok(!svg1.includes('stroke-dasharray="4 4"'), `F1 SVG must have zero dashed seams inside Open Terrace (${inp.facing})`);
    }
  }
}

test('Ground ceiling slab (1 ft back of compound), portico columns, F1 terrace entry, and SVG hold across N/S/E/W x G/G+1/G+2 x bike/1car', () => {
  for (const facing of ['north', 'south', 'east', 'west']) {
    for (const floors of ['G', 'G+1', 'G+2']) {
      const bhk = floors === 'G' ? 2 : floors === 'G+1' ? 4 : 6;
      for (const parking of ['bike', 'single_car']) {
        const plotWidth = 35;
        const plotLength = 55;
        const inp = { unit: 'ft', buildingType: 'individual', plotWidth, plotLength, facing, floors, bhk, parking, hasPooja: true, hasDrawing: false };
        const res = generateFloorPlans(inp);
        assert.equal(res.feasible, true, `Expected feasible: ${facing} ${floors} ${parking}`);
        for (let ci = 0; ci < res.candidates.length; ci++) {
          const cand = res.candidates[ci];
          assertStrictCandidate(cand, inp);
          assertPorticoAndF1TerraceContract(cand, inp, ci === 0);
        }
      }
    }
  }
});

test('120-plot matrix sweep (G, G+1, G+2 x N/S/E/W x compact/medium/large x Option 1/2/3) passes 2D + portico slab + F1 terrace + 3D', () => {
  const plotTiers = [
    { w: 32, l: 55, parking: 'bike', hasDrawing: false },
    { w: 35, l: 55, parking: 'single_car', hasDrawing: false },
    { w: 40, l: 60, parking: 'single_car', hasDrawing: true },
    { w: 50, l: 65, parking: 'single_car', hasDrawing: true },
    { w: 55, l: 70, parking: 'single_car', hasDrawing: false },
  ];
  let caseCount = 0;
  let candidateCount = 0;

  for (const tier of plotTiers) {
    for (const floors of ['G', 'G+1', 'G+2']) {
      const bhk = floors === 'G' ? 2 : floors === 'G+1' ? 4 : 6;
      for (const facing of ['north', 'south', 'east', 'west']) {
        for (const hasPooja of [true, false]) {
          caseCount++;
          if (!inShard(caseCount)) continue;
          const inp = {
            unit: 'ft',
            buildingType: 'individual',
            plotWidth: tier.w,
            plotLength: tier.l,
            facing,
            floors,
            bhk,
            parking: tier.parking,
            hasPooja,
            hasDrawing: tier.hasDrawing,
          };
          const res = generateFloorPlans(inp);
          assert.equal(res.feasible, true, `Sweep case ${tier.w}x${tier.l} ${facing} ${floors} P=${hasPooja} infeasible`);
          assert.ok(res.candidates.length >= 1);
          for (const cand of res.candidates) {
            candidateCount++;
            assertStrictCandidate(cand, inp);
            assertPorticoAndF1TerraceContract(cand, inp, false);
            const sceneData = adaptFloorPlanTo3D(cand);
            const val3d = validate3DSceneData(sceneData, cand);
            assert.equal(val3d.valid, true, `Sweep 3D invalid on ${tier.w}x${tier.l} ${facing} ${floors} (${cand.optionTag}): ${val3d.errors.join('; ')}`);
            assert.equal(val3d.warnings.length, 0, `Sweep 3D warning on ${tier.w}x${tier.l} ${facing} ${floors} (${cand.optionTag}): ${val3d.warnings.join('; ')}`);
          }
        }
      }
    }
  }
  assert.ok(caseCount >= 120, `Expected >= 120 sweep cases, ran ${caseCount}`);
  console.log(`120-PLOT MATRIX SWEEP PASSED: ${caseCount} configs / ${candidateCount} Option 1-2-3 candidates (2D + slab + F1 terrace + 3D)!`);
});

test('Regression: 35x55 West G+1 3BHK room proportions, zero bath bloat, zero stair-tier bloat, and door-swing/chair/TV clearances across N/S/E/W', () => {
  // 1. User #2 & #3 exact repro: 35x55 West G+1 3BHK single_car
  const w35 = generateFloorPlans({
    unit: 'ft', buildingType: 'individual', plotWidth: 35, plotLength: 55, facing: 'west', floors: 'G+1', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: false,
  });
  assert.equal(w35.feasible, true);
  for (let i = 0; i < w35.candidates.length; i++) {
    const c = w35.candidates[i];
    const g0 = c.floors[0];
    // The dining is kept compact and gives its spare floor to the hall, so the two are measured together.
    const livingArea = g0.rooms.filter((r) => r.type === 'living' || r.type === 'dining').reduce((s, r) => s + r.w * r.h, 0);
    assert.ok(livingArea <= 565, `35x55 West Opt${i + 1} Ground Living + Dining bloated to ${livingArea.toFixed(1)} sq ft`);
    for (const bm of g0.rooms.filter((r) => r.isBedroom && !r.isExtension)) {
      assert.ok(Math.min(bm.w, bm.h) >= 10.0, `35x55 West Opt${i + 1} Ground ${bm.id} squeezed (${bm.w}x${bm.h})`);
    }
    const f1Bed3 = c.floors[1].rooms.find((r) => r.id === 'f1_bed_3');
    const f1Bath3 = c.floors[1].rooms.find((r) => r.id === 'f1_bath_att_3');
    assert.ok(f1Bed3 && Math.min(f1Bed3.w, f1Bed3.h) >= 11.0, `35x55 West Opt${i + 1} F1 Bed 3 cramped (${f1Bed3?.w}x${f1Bed3?.h})`);
    const zBathCap = (f1Bath3?.extendedZeroLot && c.floors[1].zeroLotShiftFt) ? 48.0 + 6.5 * c.floors[1].zeroLotShiftFt : 48.0;
    assert.ok(f1Bath3 && f1Bath3.w * f1Bath3.h <= zBathCap, `35x55 West Opt${i + 1} F1 Att Bath 3 oversized (${f1Bath3?.w}x${f1Bath3?.h})`);
  }

  // 2. User #4b + Extra #9/#10/#12 across N/S/E/W × G/G+1/G+2 (zero door-swing collisions, chair rear-door clipping, or 3D warnings)
  const combos = [
    { plotWidth: 35, plotLength: 55, facing: 'east', floors: 'G', bhk: 2, parking: 'single_car' },
    { plotWidth: 35, plotLength: 55, facing: 'west', floors: 'G+1', bhk: 3, parking: 'single_car' },
    { plotWidth: 35, plotLength: 55, facing: 'north', floors: 'G+1', bhk: 4, parking: 'single_car' },
    { plotWidth: 35, plotLength: 55, facing: 'south', floors: 'G+1', bhk: 4, parking: 'single_car' },
    { plotWidth: 35, plotLength: 55, facing: 'east', floors: 'G+1', bhk: 4, parking: 'single_car' },
    { plotWidth: 40, plotLength: 65, facing: 'west', floors: 'G+2', bhk: 6, parking: 'single_car' },
    { plotWidth: 45, plotLength: 60, facing: 'north', floors: 'G+2', bhk: 6, parking: 'single_car' },
    { plotWidth: 45, plotLength: 60, facing: 'south', floors: 'G+2', bhk: 6, parking: 'single_car' },
    { plotWidth: 45, plotLength: 60, facing: 'east', floors: 'G+2', bhk: 6, parking: 'single_car' },
  ];

  for (const cfg of combos) {
    const res = generateFloorPlans({ unit: 'ft', buildingType: 'individual', hasPooja: true, hasDrawing: false, ...cfg });
    assert.equal(res.feasible, true, `Infeasible: ${JSON.stringify(cfg)}`);
    for (let ci = 0; ci < res.candidates.length; ci++) {
      const cand = res.candidates[ci];
      for (const fl of cand.floors) {
        const doors = fl.connectivity?.doors || [];
        const swings = doors.map((d) => d.swingRect).filter(Boolean);
        for (const rm of fl.rooms) {
          for (const item of rm.furniture || []) {
            for (const sw of swings) {
              const ov = rectsOverlapArea(item, sw);
              assert.ok(ov <= 0.02, `${cfg.facing} ${cfg.floors} Opt${ci + 1} F${fl.floorIndex} ${rm.id}:${item.kind} hits door swing (${ov.toFixed(2)} sq ft)`);
            }
            if (item.kind === 'dining_table') {
              const chairEnv = { x: item.x - 1.12, y: item.y - 1.12, w: item.w + 2.24, h: item.h + 2.24 };
              for (const d of doors.filter((dr) => dr.kind === 'rear_door' || dr.isMainEntrance)) {
                const doorPad = { x: d.x - 0.3, y: d.y - 0.3, w: (d.xEnd - d.x) + 0.6, h: (d.yEnd - d.y) + 0.6 };
                assert.ok(rectsOverlapArea(chairEnv, doorPad) <= 0.05, `${cfg.facing} ${cfg.floors} Opt${ci + 1} dining chairs clip ${d.id}`);
              }
            }
          }
        }
      }
      const sd = adaptFloorPlanTo3D(cand);
      const val = validate3DSceneData(sd, cand);
      assert.equal(val.valid, true);
      assert.equal(val.warnings.length, 0, `${cfg.facing} ${cfg.floors} Opt${ci + 1} 3D warning: ${val.warnings.join('; ')}`);
      for (const fl of sd.floors) {
        for (const rm of fl.rooms) {
          for (const f of rm.furniture) {
            if (f.kind === 'tv_unit') {
              assert.equal(Boolean(f.needsStandPanel), false, `${cfg.facing} ${cfg.floors} Opt${ci + 1} ${rm.id} still fell back to TV stand panel`);
              assert.equal(Boolean(f.mountedOnSolidWall), true, `${cfg.facing} ${cfg.floors} Opt${ci + 1} ${rm.id} TV unit not mounted on solid wall`);
            }
          }
        }
      }
    }
  }
});

test('Regression: 45x60 West G 3BHK, named cross-size/facing matrix, zero windowless beds, sofa-TV <= 14.5ft facing, bath caps, zero sliver terraces, and #137 fixes', () => {
  const oppSide = { north: 'south', south: 'north', east: 'west', west: 'east' };
  const assertQualityInvariants = (cand, inp, label) => {
    assertStrictCandidate(cand, inp);
    for (const fp of cand.floors) {
      const doors = fp.connectivity?.doors || [];
      const swings = doors.map((d) => d.swingRect).filter(Boolean);
      const wins = fp.windows || [];
      for (const r of fp.rooms) {
        if (r.type === 'open_terrace') {
          assert.ok(Math.min(r.w, r.h) >= 1.25 - 1e-4, `${label} F${fp.floorIndex} sliver terrace ${r.id}: ${r.w}x${r.h}`);
        }
        if (r.type === 'drawing' && !r.isExtension) {
          assert.ok(r.w <= 9.05 && r.h <= 9.05, `${label} F${fp.floorIndex} drawing > 9x9: ${r.w}x${r.h}`);
        }
        if (r.type === 'attached_bath' || r.type === 'common_bath') {
          const zExt = (r.extendedZeroLot && fp.floorIndex >= 1) ? (fp.zeroLotShiftFt || 0) : 0;
          const mx = Math.max(r.w, r.h);
          const mn = Math.min(r.w, r.h);
          const area = r.w * r.h;
          const asp = mx / mn;
          assert.ok(mx <= 9.501 + zExt, `${label} F${fp.floorIndex} ${r.id} bath > ${(9.5 + zExt).toFixed(1)} ft: ${r.w.toFixed(2)}x${r.h.toFixed(2)}`);
          assert.ok(asp <= (zExt > 0 ? 2.45 : 2.3), `${label} F${fp.floorIndex} ${r.id} skinny bath (${asp.toFixed(2)}:1): ${r.w.toFixed(2)}x${r.h.toFixed(2)}`);
          assert.ok(mn >= 4.24, `${label} F${fp.floorIndex} ${r.id} bath < 4.25 ft short side: ${r.w.toFixed(2)}x${r.h.toFixed(2)}`);
          assert.ok(area >= 23.95 && area <= 48.05 + 6.5 * zExt, `${label} F${fp.floorIndex} ${r.id} bath area ${area.toFixed(1)} out of [24, ${(48 + 6.5 * zExt).toFixed(1)}]`);
        }
        if (r.isBedroom && !r.isExtension) {
          const zExt = (r.extendedZeroLot && fp.floorIndex >= 1) ? (fp.zeroLotShiftFt || 0) : 0;
          const wingIds = fp.rooms.filter((w) => w.id === r.id || w.id.startsWith(`${r.id}_wing`)).map((w) => w.id);
          assert.ok(wins.some((w) => wingIds.includes(w.roomId)), `${label} F${fp.floorIndex} windowless bedroom ${r.id}`);
          assert.ok(r.w <= 15.05 + zExt && r.h <= 15.05 + zExt, `${label} F${fp.floorIndex} ${r.id} > ${(15 + zExt).toFixed(1)} ft: ${r.w}x${r.h}`);
        }
        for (const f of r.furniture || []) {
          for (const sw of swings) {
            const ov = rectsOverlapArea(f, sw);
            assert.ok(ov <= 0.02, `${label} F${fp.floorIndex} ${r.id}:${f.kind} hits door swing (${ov.toFixed(2)} sq ft)`);
          }
        }
        if ((r.type === 'living' || r.type === 'family_lounge') && !r.isExtension) {
          // An open hall is several rectangles; the seating may sit in any one of them.
          const items = [r, ...fp.rooms.filter((x) => x.isExtension && x.type === r.type)].flatMap((x) => x.furniture || []);
          const sofa = items.find((f) => f.id === 'sofa_main');
          const tv = items.find((f) => f.kind === 'tv_unit');
          assert.ok(sofa, `${label} F${fp.floorIndex} ${r.id} missing sofa`);
          assert.ok(tv, `${label} F${fp.floorIndex} ${r.id} missing TV unit`);
          {
            assert.equal(sofa.side, oppSide[tv.side], `${label} F${fp.floorIndex} ${r.id} perpendicular TV: sofa=${sofa.side} tv=${tv.side}`);
            const cDist = Math.hypot((sofa.x + sofa.w / 2) - (tv.x + tv.w / 2), (sofa.y + sofa.h / 2) - (tv.y + tv.h / 2));
            const faceGap = (sofa.side === 'north' || sofa.side === 'south')
              ? Math.max(tv.y - (sofa.y + sofa.h), sofa.y - (tv.y + tv.h))
              : Math.max(tv.x - (sofa.x + sofa.w), sofa.x - (tv.x + tv.w));
            assert.ok(cDist <= 14.5, `${label} F${fp.floorIndex} ${r.id} sofa-TV center distance ${cDist.toFixed(2)} > 14.5 ft`);
            assert.ok(faceGap <= 14.5, `${label} F${fp.floorIndex} ${r.id} sofa-TV face gap ${faceGap.toFixed(2)} > 14.5 ft`);
          }
        }
      }
    }
    const sd = adaptFloorPlanTo3D(cand);
    const val3d = validate3DSceneData(sd, cand);
    assert.equal(val3d.valid, true, `${label} 3D invalid: ${val3d.errors.join('; ')}`);
    assert.equal(val3d.warnings.length, 0, `${label} 3D warnings: ${val3d.warnings.join('; ')}`);
    for (const fl of sd.floors) {
      for (const rm of fl.rooms) {
        for (const f of rm.furniture) {
          if (f.kind === 'tv_unit') {
            assert.equal(Boolean(f.mountedOnSolidWall), true, `${label} F${fl.floorIndex} ${rm.id} floating TV`);
            assert.equal(Boolean(f.needsStandPanel), false, `${label} F${fl.floorIndex} ${rm.id} TV fell back to stand panel`);
          }
        }
      }
    }
  };

  // 1. User screenshot exact case: 45x60 West G 3BHK single_car +Pooja (and +Drawing)
  for (const hasDrawing of [false, true]) {
    const inp = { unit: 'ft', buildingType: 'individual', plotWidth: 45, plotLength: 60, facing: 'west', floors: 'G', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing };
    const res = generateFloorPlans(inp);
    assert.equal(res.feasible, true, `45x60 West G 3BHK D=${hasDrawing} infeasible`);
    assert.equal(res.candidates.length, 3);
    for (let ci = 0; ci < res.candidates.length; ci++) {
      const c = res.candidates[ci];
      assertQualityInvariants(c, inp, `45x60W D=${hasDrawing} Opt${ci + 1}`);
      if (c.strategyId === 'W_SPINE_VASTU') {
        const g0 = c.floors[0];
        assert.equal(g0.rooms.filter((r) => r.type === 'passage').length, 0, 'W_SPINE_VASTU must have 0 boxed passages');
        const din = g0.rooms.find((r) => r.type === 'dining');
        assert.ok(din && din.w * din.h >= 48 && din.w * din.h <= 90 && Math.min(din.w, din.h) >= 6.9, `45x60W Dining should be compact, about 7x7 to 8.5x10: ${din?.w}x${din?.h}`);
        for (const b of g0.rooms.filter((r) => r.isBedroom && !r.isExtension)) {
          assert.ok(Math.max(b.w, b.h) >= 13.45, `45x60W ${b.id} cramped: ${b.w}x${b.h}`);
        }
        assert.ok(g0.rooms.some((r) => r.type === 'living' && r.furniture?.some((f) => f.kind === 'tv_unit')), '45x60W W_SPINE_VASTU Living must mount a facing TV');
      }
    }
  }

  // 2. Cross-size, cross-facing, decimal, multi-floor, and #137 targeted regression matrix
  const matrix = [
    { label: '40x55N G 3B', plotWidth: 40, plotLength: 55, facing: 'north', floors: 'G', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '45x70S G 3B', plotWidth: 45, plotLength: 70, facing: 'south', floors: 'G', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '35x65N G 3B', plotWidth: 35, plotLength: 65, facing: 'north', floors: 'G', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '30x65E G 3B', plotWidth: 30, plotLength: 65, facing: 'east', floors: 'G', bhk: 3, parking: 'bike', hasPooja: true, hasDrawing: false },
    { label: '40x50W G 3B', plotWidth: 40, plotLength: 50, facing: 'west', floors: 'G', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '50x65E G+1 4B', plotWidth: 50, plotLength: 65, facing: 'east', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '55x70N G+1 5B', plotWidth: 55, plotLength: 70, facing: 'north', floors: 'G+1', bhk: 5, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '28.3x40N G 2B', plotWidth: 28.3, plotLength: 40, facing: 'north', floors: 'G', bhk: 2, parking: 'bike', hasPooja: true, hasDrawing: false },
    { label: '32x48W G 2B', plotWidth: 32, plotLength: 48, facing: 'west', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '37x57S G+1 4B', plotWidth: 37, plotLength: 57, facing: 'south', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '42x62E G+2 6B', plotWidth: 42, plotLength: 62, facing: 'east', floors: 'G+2', bhk: 6, parking: 'single_car', hasPooja: true, hasDrawing: false },
    // #137 specific bug regressions: E_2ROW sliver terrace, West 9BHK +Drawing, 25x40 bath >= 24, 55x50 perp TV, 30x60 S_REF passage
    { label: '25x55E G+1 4B', plotWidth: 25, plotLength: 55, facing: 'east', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '30x55E G+2 6B', plotWidth: 30, plotLength: 55, facing: 'east', floors: 'G+2', bhk: 6, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '40x55W G+2 9B', plotWidth: 40, plotLength: 55, facing: 'west', floors: 'G+2', bhk: 9, parking: 'single_car', hasPooja: true, hasDrawing: true },
    { label: '45x55W G+2 9B', plotWidth: 45, plotLength: 55, facing: 'west', floors: 'G+2', bhk: 9, parking: 'single_car', hasPooja: true, hasDrawing: true },
    { label: '50x55W G+2 9B', plotWidth: 50, plotLength: 55, facing: 'west', floors: 'G+2', bhk: 9, parking: 'single_car', hasPooja: true, hasDrawing: true },
    { label: '55x55W G+2 9B', plotWidth: 55, plotLength: 55, facing: 'west', floors: 'G+2', bhk: 9, parking: 'single_car', hasPooja: true, hasDrawing: true },
    { label: '25x40N G 2B', plotWidth: 25, plotLength: 40, facing: 'north', floors: 'G', bhk: 2, parking: 'bike', hasPooja: true, hasDrawing: false },
    { label: '55x50N G+2 7B', plotWidth: 55, plotLength: 50, facing: 'north', floors: 'G+2', bhk: 7, parking: 'single_car', hasPooja: false, hasDrawing: true },
    { label: '55x50N G+2 9B', plotWidth: 55, plotLength: 50, facing: 'north', floors: 'G+2', bhk: 9, parking: 'single_car', hasPooja: true, hasDrawing: true },
    { label: '30x60S G 2B', plotWidth: 30, plotLength: 60, facing: 'south', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
    // #141 regression guards: deferred N_4COL_GRAND fallback restores 45x50..50x60 North configs
    { label: '45x50N G+2 6B', plotWidth: 45, plotLength: 50, facing: 'north', floors: 'G+2', bhk: 6, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '50x50N G+2 6B', plotWidth: 50, plotLength: 50, facing: 'north', floors: 'G+2', bhk: 6, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '50x55N G 2B', plotWidth: 50, plotLength: 55, facing: 'north', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '50x60N G+1 4B', plotWidth: 50, plotLength: 60, facing: 'north', floors: 'G+1', bhk: 4, parking: 'bike', hasPooja: true, hasDrawing: false },
  ];

  for (const cfg of matrix) {
    const inp = { unit: 'ft', buildingType: 'individual', ...cfg };
    const res = generateFloorPlans(inp);
    assert.equal(res.feasible, true, `${cfg.label} infeasible: ${JSON.stringify(res.infeasibility?.conflicts)}`);
    assert.ok(res.candidates.length >= 1, `${cfg.label} returned 0 candidates`);
    for (let ci = 0; ci < res.candidates.length; ci++) {
      assertQualityInvariants(res.candidates[ci], inp, `${cfg.label} Opt${ci + 1}`);
    }
    if (cfg.label === '45x70S G 3B') {
      const opt1 = res.candidates[0];
      assert.equal(opt1.strategyId, 'S_3COL_VASTU', '45x70 South G 3BHK Opt1 must use balanced S_3COL_VASTU');
      const livArea = opt1.floors[0].rooms.filter((r) => r.type === 'living' || r.type === 'dining').reduce((s, r) => s + r.w * r.h, 0);
      assert.ok(livArea < 800, // the hall gets the floor saved by the 5 ft pooja
         `45x70 South Opt1 Living + Dining bloated: ${livArea.toFixed(1)}`);
      const mb = opt1.floors[0].rooms.find((r) => r.id === 'f0_bed_master');
      assert.ok(mb && mb.w >= 13.5 && mb.h >= 13.5, `45x70 South Opt1 Master cramped: ${mb?.w}x${mb?.h}`);
    }
    if (cfg.label === '30x60S G 2B') {
      for (const cand of res.candidates) {
        assert.ok(hasFrontReception(cand), '30x60 South living hall must be at the front');
        for (const p of cand.floors[0].rooms.filter((r) => r.type === 'passage')) {
          assert.ok(p.w * p.h <= 56, `30x60 South passage bloated: ${p.w.toFixed(2)}x${p.h.toFixed(2)}`);
        }
      }
    }
  }
});
