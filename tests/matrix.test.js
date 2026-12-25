import test from 'node:test';
import assert from 'node:assert/strict';

import { generateFloorPlans } from '../src/engine/floorPlanEngine.js';
import { getQuadrantForRect } from '../src/engine/directionMapper.js';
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
    if (!isWestNorthFrontOfBed) {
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
    // ZERO bathrooms overlapping NE zone on ANY floor (Ground, First, Second!)
    for (const bath of fp.rooms.filter((r) => ['attached_bath', 'common_bath'].includes(r.type))) {
      assert.ok(rectsOverlapArea(bath, neZone) <= 0.25,
        `Floor ${fp.floorIndex} ${bath.name} overlaps NE zone (${rectsOverlapArea(bath, neZone).toFixed(2)} sq ft) on ${input.plotWidth}×${input.plotLength} ${input.facing}`);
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
    // Zero overlap between upperLandingRect and upperFlights / upperLandings (never occlude treads!)
    const ul = es.stairInfo?.upperLandingRect;
    assert.ok(ul, `Floor ${i} missing extStair.stairInfo.upperLandingRect`);
    for (const fl of es.stairInfo.upperFlights || []) {
      assert.ok(rectsOverlapArea(ul, fl.rect) <= 0.02,
        `Floor ${i} upperLandingRect overlaps upperFlight ${fl.id} on ${input.plotWidth}×${input.plotLength} ${input.facing}`);
    }
    for (const ld of es.stairInfo.upperLandings || []) {
      assert.ok(rectsOverlapArea(ul, ld) <= 0.02,
        `Floor ${i} upperLandingRect overlaps upperLanding on ${input.plotWidth}×${input.plotLength} ${input.facing}`);
    }
    const lounge = fp.rooms.find((r) => r.type === 'family_lounge');
    if (lounge) {
      const lz = getQuadrantForRect(lounge, cand.plotGeom.innerRect);
      assert.ok(lz !== 'SW' && lz !== 'SE',
        `Floor ${i} Family Lounge must not sit in ${lz} on ${input.plotWidth}×${input.plotLength} ${input.facing}`);
    }
  }

  // Strict proportion checks (no tunnel rooms or tunnel baths! Skip seamless extension wings.)
  for (const fp of cand.floors) {
    for (const r of fp.rooms) {
      if (r.isExtension) continue;
      const longS = Math.max(r.w, r.h);
      const shortS = Math.min(r.w, r.h);
      const ratio = longS / shortS;
      if (['attached_bath', 'common_bath'].includes(r.type)) {
        assert.ok(longS <= 9.5 + 1e-4 && ratio <= 2.2 + 1e-4, `Bath ${r.name} (${r.w}×${r.h}) poorly proportioned`);
      } else if (['living', 'drawing', 'dining', 'kitchen', 'master_bedroom', 'other_bedroom', 'family_lounge'].includes(r.type)) {
        assert.ok(ratio <= 2.25 + 1e-4, `Room ${r.name} (${r.w}×${r.h}) overly elongated (${ratio.toFixed(2)}:1)`);
      }
    }
  }
}

test('Full specification matrix with mandatory external attached staircases (G, G+1, G+2)', () => {
  const cases = [
    // Plots >= 25×44 / 28×48 through 55×70 across all 4 facings
    ...[
      [25, 44], [28, 48], [30, 50], [30, 55], [35, 55], [35, 60], [36, 50],
      [38, 50], [41, 57], [42, 65], [45, 60], [48, 60], [50, 65], [55, 70],
    ].flatMap(([w, l]) =>
      ['east', 'west', 'north', 'south']
        // 25×44 has only 18 ft inner depth after 3.5 ft N + 2 ft S setbacks and cannot satisfy the
        // mandatory >= 2.0 ft stair gap on east/south/west with bike + Pooja without crowding entry/rooms.
        .filter((f) => !(w === 25 && l === 44 && f !== 'north'))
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
      label: `45×60 ${facing} G+1 3BHK two_car pooja+draw`,
      input: { plotWidth: 45, plotLength: 60, facing, floors: 'G+1', bhk: 3, parking: 'two_car', hasPooja: true, hasDrawing: true, buildingType: 'individual', unit: 'ft' },
    })),
    ...['east', 'west', 'north', 'south'].map((facing) => ({
      label: `45×60 ${facing} G+1 4BHK two_car pooja`,
      input: { plotWidth: 45, plotLength: 60, facing, floors: 'G+1', bhk: 4, parking: 'two_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft' },
    })),
    ...['east', 'west', 'north', 'south'].map((facing) => ({
      label: `50×65 ${facing} G+1 5BHK single_car pooja`,
      input: { plotWidth: 50, plotLength: 65, facing, floors: 'G+1', bhk: 5, parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft' },
    })),
    ...['east', 'west', 'north', 'south'].map((facing) => ({
      label: `42×65 ${facing} G+1 6BHK two_car pooja`,
      input: { plotWidth: 42, plotLength: 65, facing, floors: 'G+1', bhk: 6, parking: 'two_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft' },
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
      label: `50×65 ${facing} G+2 8BHK two_car pooja`,
      input: { plotWidth: 50, plotLength: 65, facing, floors: 'G+2', bhk: 8, parking: 'two_car', hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft' },
    })),
    ...['east', 'west', 'north', 'south'].map((facing) => ({
      label: `55×70 ${facing} G+2 9BHK two_car pooja+draw`,
      input: { plotWidth: 55, plotLength: 70, facing, floors: 'G+2', bhk: 9, parking: 'two_car', hasPooja: true, hasDrawing: true, buildingType: 'individual', unit: 'ft' },
    })),
    // Metric unit check
    { label: '12m×18m east G 2BHK single_car', input: { plotWidth: 12, plotLength: 18, unit: 'm', facing: 'east', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false, buildingType: 'individual' } },
  ];

  for (const c of cases) {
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
  assert.ok(svg2.includes('EXT. STAIR · DN'));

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
    parking: 'two_car', hasPooja: false, hasDrawing: false, buildingType: 'individual', unit: 'ft',
  });
  assert.equal(g1Inf.feasible, false);
  const g1Text = g1Inf.infeasibility.suggestions.join(' | ');
  assert.ok(!/moving to a multi-floor \(G\+1\)/i.test(g1Text), `Bad G+1 suggestion: ${g1Text}`);
  assert.ok(!/disabling.*drawing/i.test(g1Text), `Bad Drawing suggestion when hasDrawing=false: ${g1Text}`);

  const g2Inf = generateFloorPlans({
    plotWidth: 25, plotLength: 40, facing: 'south', floors: 'G+2', bhk: 9,
    parking: 'two_car', hasPooja: false, hasDrawing: false, buildingType: 'individual', unit: 'ft',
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
  assert.equal(opt1B.floors[0].rooms.filter((r) => r.type === 'passage').length, 2, 'Photo B must not add an extra rear Passage strip');
  const rearDoorB = opt1B.floors[0].connectivity.doors.find((d) => d.isRearDoor);
  assert.ok(rearDoorB, 'Photo B Option 1 must have a rear back door');
  assert.equal(opt1B.floors[0].rooms.find((r) => r.id === rearDoorB.roomA)?.id, 'f0_bed_master', 'Photo B BACK DOOR opens straight from Master Bed');

  // Photo C: 30×50 South G 2BHK single_car Pooja -> short entry leg beside Kitchen (<= 7.5 ft) & open Living+Dining!
  const resC = generateFloorPlans({
    plotWidth: 30, plotLength: 50, facing: 'south', floors: 'G', bhk: 2, parking: 'single_car',
    hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft',
  });
  assert.equal(resC.feasible, true);
  const fpC = resC.candidates[0].floors[0];
  const mainC = fpC.connectivity.mainEntrance;
  const entryRoomC = fpC.rooms.find((r) => r.id === mainC.roomA);
  if (mainC.side === 'south') {
    assert.ok(entryRoomC && entryRoomC.h <= 7.51, `Photo C entry leg beside Kitchen should be <= 7.5 ft (got ${entryRoomC?.h})`);
  } else {
    assert.equal(mainC.side, 'east');
    assert.ok(entryRoomC && entryRoomC.type === 'living', 'Photo C East-side ref entry opens into Living Hall');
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

test('South Classic Reference Template (East-Side Entry) appears as 1 of 3 options across South 2BHK plots', () => {
  for (const [w, l, parking] of [[30, 50, 'single_car'], [35, 55, 'single_car'], [40, 60, 'single_car'], [45, 65, 'two_car']]) {
    const input = {
      plotWidth: w, plotLength: l, facing: 'south', floors: 'G', bhk: 2, parking,
      hasPooja: true, hasDrawing: false, buildingType: 'individual', unit: 'ft',
    };
    const res = generateFloorPlans(input);
    assert.equal(res.feasible, true, `${w}×${l} south should be feasible`);
    assert.equal(res.candidates.length, 3, `${w}×${l} south should return 3 options`);
    const refCand = res.candidates.find((c) => c.strategyId === 'S_REF_EAST_ENTRY');
    assert.ok(refCand, `${w}×${l} south must include S_REF_EAST_ENTRY as 1 of its 3 options`);
    assertStrictCandidate(refCand, input);
    const g0 = refCand.floors[0];
    assert.equal(g0.connectivity.mainEntrance.side, 'east');
    assert.equal(g0.connectivity.mainEntrance.isSideEntry, true);
    const kit = g0.rooms.find((r) => r.type === 'kitchen');
    assert.ok(kit.h <= 7.51, `South Ref kitchen depth must stay <= 7.5 ft (got ${kit.h})`);
    const svg = renderFloorPlanSvg(refCand, 0);
    assert.ok(svg.includes('>ENTRY</text>'));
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
    ['east', 50, 65, 'G+2', 7, 'two_car', true, true],
    ['west', 50, 65, 'G+2', 7, 'two_car', true, true],
    ['north', 50, 65, 'G+2', 7, 'two_car', true, true],
    ['south', 50, 65, 'G+2', 7, 'two_car', true, true],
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
            assert.ok(rm.w <= 15.05 && rm.h <= 15.05, `${facing} ${plotWidth}x${plotLength} F${fl.floorIndex} bed ${rm.id} >15ft: ${rm.w}x${rm.h}`);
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
    assert.ok(spine, `Expected W_SPINE_VASTU on ${plotWidth}x${plotLength}`);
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
    { label: '35x55 South G+1 4BHK two_car +Pooja', plotWidth: 35, plotLength: 55, facing: 'south', floors: 'G+1', bhk: 4, parking: 'two_car', hasPooja: true, hasDrawing: false },
    { label: '40x48 North G+1 6BHK single_car +Pooja', plotWidth: 40, plotLength: 48, facing: 'north', floors: 'G+1', bhk: 6, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '55x55 East G+1 4BHK single_car +Pooja', plotWidth: 55, plotLength: 55, facing: 'east', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '55x55 East G+2 9BHK two_car +Pooja', plotWidth: 55, plotLength: 55, facing: 'east', floors: 'G+2', bhk: 9, parking: 'two_car', hasPooja: true, hasDrawing: false },
    { label: '32x70 North G+1 3BHK single_car +Pooja', plotWidth: 32, plotLength: 70, facing: 'north', floors: 'G+1', bhk: 3, parking: 'single_car', hasPooja: true, hasDrawing: false },
    { label: '40x55 North G+1 4BHK two_car +Pooja', plotWidth: 40, plotLength: 55, facing: 'north', floors: 'G+1', bhk: 4, parking: 'two_car', hasPooja: true, hasDrawing: false },
    { label: '32x55 South G+2 9BHK Bike +Pooja', plotWidth: 32, plotLength: 55, facing: 'south', floors: 'G+2', bhk: 9, parking: 'bike', hasPooja: true, hasDrawing: false },
    { label: '32x55 North G+2 8BHK Bike +Pooja', plotWidth: 32, plotLength: 55, facing: 'north', floors: 'G+2', bhk: 8, parking: 'bike', hasPooja: true, hasDrawing: false },
    { label: '34x50 North G+2 9BHK two_car +Pooja', plotWidth: 34, plotLength: 50, facing: 'north', floors: 'G+2', bhk: 9, parking: 'two_car', hasPooja: true, hasDrawing: false },
    { label: '55x70 North G 3BHK two_car +Pooja', plotWidth: 55, plotLength: 70, facing: 'north', floors: 'G', bhk: 3, parking: 'two_car', hasPooja: true, hasDrawing: false },
    { label: '55x70 South G 3BHK two_car +Pooja', plotWidth: 55, plotLength: 70, facing: 'south', floors: 'G', bhk: 3, parking: 'two_car', hasPooja: true, hasDrawing: false },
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
            assert.ok(rm.w <= 15.05 && rm.h <= 15.05, `${cfg.label} F${fl.floorIndex} ${rm.id} > 15ft: ${rm.w}x${rm.h}`);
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
