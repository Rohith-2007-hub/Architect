import test from 'node:test';
import assert from 'node:assert/strict';

import { generateFloorPlans, validateAndNormalizeRentalInput } from '../src/engine/floorPlanEngine.js';
import { renderFloorPlanSvg } from '../src/renderer/svgPlanRenderer.js';
import { rectsOverlapArea } from '../src/engine/config/units.js';

test('Rental input validation accepts valid multi-floor heterogeneous config', () => {
  const res = validateAndNormalizeRentalInput({
    unit: 'ft',
    plotWidth: 40,
    plotLength: 60,
    facing: 'east',
    rentalFloors: 3,
    unitsPerFloor: 2,
    stairConfig: 'internal_common',
    entranceConfig: 'common',
    parking: 'single_car',
    rentalFloorConfigs: [
      { units: [{ unitType: '1bhk' }, { unitType: '1bhk' }] },
      { units: [{ unitType: '2bhk' }, { unitType: '2bhk' }] },
      { units: [{ unitType: '3bhk' }] },
    ],
  });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(res.normalized.totalUnits, 5);
  assert.equal(res.normalized.floorCount, 3);
});

test('Rental input validation rejects overcrowded floors with clear message', () => {
  const res = validateAndNormalizeRentalInput({
    unit: 'ft',
    plotWidth: 26,
    plotLength: 40,
    facing: 'north',
    rentalFloors: 2,
    unitsPerFloor: 4,
    stairConfig: 'internal_common',
    entranceConfig: 'common',
    parking: 'bike',
    rentalFloorConfigs: [
      { units: [{ unitType: '3bhk' }, { unitType: '3bhk' }, { unitType: '3bhk' }, { unitType: '3bhk' }] },
      { units: [{ unitType: '2bhk' }, { unitType: '2bhk' }] },
    ],
  });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.code === 'FLOOR_UNITS_EXCEED_CAPACITY'));
});

test('Rental Building generates valid non-overlapping plans across floors & facings', () => {
  for (const facing of ['north', 'east', 'south', 'west']) {
    const res = generateFloorPlans({
      unit: 'ft',
      plotWidth: 45,
      plotLength: 65,
      facing,
      buildingType: 'rental',
      rentalFloors: 3,
      unitsPerFloor: 2,
      stairConfig: 'internal_common',
      entranceConfig: 'separate',
      parking: 'single_car',
      rentalFloorConfigs: [
        { units: [{ unitType: '1bhk' }, { unitType: '1bhk' }] },
        { units: [{ unitType: '2bhk' }, { unitType: '2bhk' }] },
        { units: [{ unitType: '3bhk' }] },
      ],
    });
    assert.equal(res.ok, true, `Failed for ${facing}: ${JSON.stringify(res.validationErrors || res.infeasibility)}`);
    assert.equal(res.feasible, true);
    assert.ok(res.candidates.length >= 1, `Expected at least 1 candidate for ${facing}`);

    const cand = res.candidates[0];
    assert.equal(cand.floors.length, 3);

    for (const fp of cand.floors) {
      // Zero room overlaps
      for (let i = 0; i < fp.rooms.length; i++) {
        for (let j = i + 1; j < fp.rooms.length; j++) {
          const ov = rectsOverlapArea(fp.rooms[i], fp.rooms[j]);
          assert.ok(ov <= 0.05, `${facing} ${fp.floorName}: overlap ${fp.rooms[i].name} & ${fp.rooms[j].name} (${ov})`);
        }
      }
      // Every unit has entrance, kitchen, bath, and required bedrooms
      for (const u of fp.units) {
        assert.equal(u.hasEntrance, true, `${facing} ${fp.floorName} ${u.unitLabel}: missing entrance`);
        assert.ok(u.rooms.some((r) => r.type === 'kitchen'), `${facing} ${fp.floorName} ${u.unitLabel}: missing kitchen`);
        assert.ok(u.rooms.some((r) => r.type === 'common_bath' || r.type === 'attached_bath'), `${facing} ${fp.floorName} ${u.unitLabel}: missing bath`);
      }
    }

    // SVG renderer produces valid rental markup with unit boundaries & badges
    const svg = renderFloorPlanSvg(cand, 0, { unit: 'ft' });
    assert.ok(svg.includes('rental-unit-boundary'));
    assert.ok(svg.includes('rental-unit-badge'));
    assert.ok(svg.includes('RENTAL BUILDING'));
  }
});

test('Rental Building supports external_common and rear_common staircase modes', () => {
  for (const stairConfig of ['external_common', 'rear_common']) {
    const res = generateFloorPlans({
      unit: 'ft',
      plotWidth: 42,
      plotLength: 60,
      facing: 'south',
      buildingType: 'rental',
      rentalFloors: 2,
      unitsPerFloor: 2,
      stairConfig,
      entranceConfig: 'common',
      parking: 'bike',
      rentalFloorConfigs: [
        { units: [{ unitType: 'studio' }, { unitType: '1bhk' }] },
        { units: [{ unitType: '2bhk' }] },
      ],
    });
    assert.equal(res.ok, true, `Failed for ${stairConfig}: ${JSON.stringify(res.validationErrors || res.infeasibility)}`);
    assert.ok(res.candidates.length >= 1);
    const svg = renderFloorPlanSvg(res.candidates[0], 1, { unit: 'ft' });
    assert.ok(svg.includes('UNIT B1 · 2BHK'));
  }
});

test('All 4 required Rental Building scenarios generate valid, non-overlapping plans', () => {
  const scenarios = [
    {
      name: 'Scenario 1: 30x50 Ground, Two 1BHK',
      input: {
        unit: 'ft', plotWidth: 30, plotLength: 50, facing: 'east',
        buildingType: 'rental', rentalFloors: 1, unitsPerFloor: 2,
        stairConfig: 'external_common', entranceConfig: 'separate', parking: 'bike',
        rentalFloorConfigs: [{ units: [{ unitType: '1bhk' }, { unitType: '1bhk' }] }],
      },
      expectedFloors: 1, expectedUnits: 2,
    },
    {
      name: 'Scenario 2: 35x55 G+1, Two 1BHK per floor',
      input: {
        unit: 'ft', plotWidth: 35, plotLength: 55, facing: 'north',
        buildingType: 'rental', rentalFloors: 2, unitsPerFloor: 2,
        stairConfig: 'external_common', entranceConfig: 'separate', parking: 'bike',
        rentalFloorConfigs: [
          { units: [{ unitType: '1bhk' }, { unitType: '1bhk' }] },
          { units: [{ unitType: '1bhk' }, { unitType: '1bhk' }] },
        ],
      },
      expectedFloors: 2, expectedUnits: 4,
    },
    {
      name: 'Scenario 3: 40x60 G+2, Mixed BHK per floor',
      input: {
        unit: 'ft', plotWidth: 40, plotLength: 60, facing: 'south',
        buildingType: 'rental', rentalFloors: 3, unitsPerFloor: 2,
        stairConfig: 'external_common', entranceConfig: 'separate', parking: 'single_car',
        rentalFloorConfigs: [
          { units: [{ unitType: '1bhk' }, { unitType: '1bhk' }] },
          { units: [{ unitType: '2bhk' }, { unitType: '2bhk' }] },
          { units: [{ unitType: '3bhk' }] },
        ],
      },
      expectedFloors: 3, expectedUnits: 5,
    },
    {
      name: 'Scenario 4: 40x70 G+3, Mixed 1BHK & 2BHK with Lift',
      input: {
        unit: 'ft', plotWidth: 40, plotLength: 70, facing: 'west',
        buildingType: 'rental', rentalFloors: 4, unitsPerFloor: 2,
        stairConfig: 'external_common', entranceConfig: 'separate', parking: 'single_car',
        hasLift: true,
        rentalFloorConfigs: [
          { units: [{ unitType: '1bhk' }, { unitType: '1bhk' }] },
          { units: [{ unitType: '2bhk' }, { unitType: '1bhk' }] },
          { units: [{ unitType: '2bhk' }, { unitType: '2bhk' }] },
          { units: [{ unitType: '2bhk' }] },
        ],
      },
      expectedFloors: 4, expectedUnits: 7,
    },
  ];

  for (const sc of scenarios) {
    const res = generateFloorPlans(sc.input);
    assert.equal(res.ok, true, `${sc.name} failed: ${JSON.stringify(res.validationErrors || res.infeasibility)}`);
    assert.equal(res.feasible, true, `${sc.name} infeasible`);
    assert.ok(res.candidates.length >= 1, `${sc.name} returned 0 candidates`);

    const cand = res.candidates[0];
    assert.equal(cand.floors.length, sc.expectedFloors, sc.name);
    const totalUnits = cand.floors.reduce((s, f) => s + f.units.length, 0);
    assert.equal(totalUnits, sc.expectedUnits, sc.name);

    for (const fp of cand.floors) {
      // Zero overlaps
      for (let i = 0; i < fp.rooms.length; i++) {
        for (let j = i + 1; j < fp.rooms.length; j++) {
          const ov = rectsOverlapArea(fp.rooms[i], fp.rooms[j]);
          assert.ok(ov <= 0.05, `${sc.name} ${fp.floorName}: overlap ${fp.rooms[i].name} & ${fp.rooms[j].name}`);
        }
      }
      // Every unit has entrance, kitchen, bath
      for (const u of fp.units) {
        assert.equal(u.hasEntrance, true, `${sc.name} ${fp.floorName} ${u.unitLabel}: missing entrance`);
        assert.ok(u.rooms.some((r) => r.type === 'kitchen'), `${sc.name} ${fp.floorName} ${u.unitLabel}: missing kitchen`);
        assert.ok(u.rooms.some((r) => r.type === 'common_bath' || r.type === 'attached_bath'), `${sc.name} ${fp.floorName} ${u.unitLabel}: missing bath`);
      }
      if (sc.input.hasLift && fp.units.length === 2) {
        assert.ok(fp.rooms.some((r) => r.type === 'lift'), `${sc.name} ${fp.floorName}: missing aligned lift`);
      }
    }
  }
});

test('Single-unit 2BHK Rental Building reuses exact Individual House 2BHK layout', () => {
  const ind = generateFloorPlans({
    unit: 'ft', plotWidth: 35, plotLength: 55, facing: 'east',
    buildingType: 'individual', floors: 'G', bhk: 2,
    parking: 'single_car', hasPooja: false, hasDrawing: false,
  });
  const rent = generateFloorPlans({
    unit: 'ft', plotWidth: 35, plotLength: 55, facing: 'east',
    buildingType: 'rental', rentalFloors: 1, unitsPerFloor: 1,
    stairConfig: 'external_common', entranceConfig: 'separate', parking: 'single_car',
    rentalFloorConfigs: [{ floorIndex: 0, floorName: 'Ground Floor', units: [{ unitType: '2bhk' }] }],
  });

  assert.equal(ind.feasible, true);
  assert.equal(rent.feasible, true);
  assert.equal(rent.candidates[0].buildingType, 'rental');
  assert.equal(rent.candidates[0].strategyId, ind.candidates[0].strategyId);
  const indGeom = ind.candidates[0].floors[0].rooms.map((r) => `${r.name}:${r.x},${r.y},${r.w}x${r.h}`);
  const rentGeom = rent.candidates[0].floors[0].rooms.map((r) => `${r.name}:${r.x},${r.y},${r.w}x${r.h}`);
  assert.deepEqual(rentGeom, indGeom);
  assert.equal(rent.candidates[0].floors[0].units[0].unitLabel, 'Unit A1');
  assert.equal(rent.candidates[0].floors[0].units[0].typeLabel, '2BHK');
});
