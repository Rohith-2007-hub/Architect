/** TV, sofa and dining table: every hall, in the 2D plan and in the 3D scene. */

import test from 'node:test';
import assert from 'node:assert/strict';

import { generateFloorPlans } from '../src/engine/floorPlanEngine.js';
import { TV_DISTANCE, arrangeHall, hallDoors, isBehind, viewVector, drawingWays } from '../src/engine/hallArranger.js';
import { sharedEdge } from '../src/engine/attachedBaths.js';
import { renderFloorPlanSvg } from '../src/renderer/svgPlanRenderer.js';
import { adaptFloorPlanTo3D } from '../src/viewer3d/floorPlanDataAdapter.js';

const OPP = { north: 'south', south: 'north', east: 'west', west: 'east' };
const mid = (r) => [r.x + r.w / 2, r.y + r.h / 2];
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

// HALL_FACING=south checks one direction only, so the four can run side by side.
const FACINGS = process.env.HALL_FACING ? [process.env.HALL_FACING] : ['north', 'south', 'east', 'west'];
const halls = [];
const plans = [];
for (const [plotWidth, plotLength] of [[30, 40], [30, 50], [35, 55], [40, 60], [45, 70]]) {
  for (const facing of FACINGS) {
    for (const [floors, bhk, hasDrawing] of [['G', 2, false], ['G+1', 3, true], ['G+1', 4, false]]) {
      const input = { unit: 'ft', buildingType: 'individual', parking: 'single_car', hasPooja: true, plotWidth, plotLength, facing, floors, bhk, hasDrawing };
      const { candidates } = generateFloorPlans(input);
      candidates.forEach((plan, i) => {
        plans.push(plan);
        plan.floors.forEach((floor) => {
          for (const type of ['living', 'family_lounge']) {
            const parts = floor.rooms.filter((r) => r.type === type);
            if (!parts.length) continue;
            halls.push({ name: `${plotWidth}x${plotLength} ${facing} ${floors} ${bhk}BHK option ${i + 1} floor ${floor.floorIndex} ${type}`, floor, items: parts.flatMap((r) => r.furniture) });
          }
        });
      });
    }
  }
}

test('Every hall has one TV unit with the main sofa facing it at a proper distance', () => {
  assert.ok(halls.length >= 15 * FACINGS.length);
  for (const { name, items } of halls) {
    const tvs = items.filter((f) => f.kind === 'tv_unit');
    const sofa = items.find((f) => f.id === 'sofa_main');
    assert.equal(tvs.length, 1, `${name}: ${tvs.length} TV units`);
    assert.ok(sofa, `${name}: no sofa`);
    assert.equal(sofa.side, OPP[tvs[0].side], `${name}: sofa does not face the TV`);
    const v = viewVector(tvs[0]);
    const [dx, dy] = [mid(tvs[0])[0] - mid(sofa)[0], mid(tvs[0])[1] - mid(sofa)[1]];
    const away = dx * v[0] + dy * v[1];
    assert.ok(away >= TV_DISTANCE.snug - 0.05 && away <= TV_DISTANCE.max + 0.05, `${name}: sofa is ${away.toFixed(1)} ft from the TV`);
  }
});

test('Bedroom doors are never behind someone watching TV', () => {
  for (const { name, floor, items } of halls) {
    const v = viewVector(items.find((f) => f.kind === 'tv_unit'));
    const eye = mid(items.find((f) => f.id === 'sofa_main'));
    for (const d of hallDoors(floor).filter((x) => x.bedroom)) assert.ok(!isBehind(eye, v, d.at), `${name}: a bedroom door is behind the sofa`);
  }
});

test('There are no wooden partitions, and hall furniture and dining never collide', () => {
  for (const { name, floor, items } of halls) {
    assert.ok(!floor.rooms.some((r) => (r.furniture || []).some((f) => f.kind === 'tv_partition' || f.onPartition)), `${name}: a wooden partition`);
    const dining = floor.rooms.filter((r) => r.type === 'dining').flatMap((r) => r.furniture);
    const all = [...items, ...dining];
    const swings = (floor.connectivity?.doors || []).map((d) => d.swingRect).filter(Boolean);
    for (const a of all) assert.ok(swings.every((s) => overlap(a, s) < 0.02), `${name}: ${a.kind} is in the way of a door`);
    all.forEach((a, i) => all.slice(i + 1).forEach((b) => assert.ok(overlap(a, b) < 0.05, `${name}: ${a.kind} runs into ${b.kind}`)));
  }
});

test('The sofa stands well back from the TV: about 11 ft as a rule, less only in narrow halls', () => {
  const ground = halls.filter((h) => h.floor.floorIndex === 0).map(({ name, items }) => {
    const tv = items.find((f) => f.kind === 'tv_unit');
    const sofa = items.find((f) => f.id === 'sofa_main');
    const v = viewVector(tv);
    return { name, away: Math.abs((mid(tv)[0] - mid(sofa)[0]) * v[0] + (mid(tv)[1] - mid(sofa)[1]) * v[1]) };
  }).sort((a, b) => a.away - b.away);
  assert.ok(ground[ground.length >> 1].away >= 10.5, `half of the halls have less than ${ground[ground.length >> 1].away.toFixed(1)} ft`);
  assert.ok(ground.filter((g) => g.away >= 8).length >= ground.length * 0.8, ground.filter((g) => g.away < 8).map((g) => `${g.name} ${g.away.toFixed(1)}`).join('; '));
  for (const g of ground.filter((x) => /^(40x60|45x70)/.test(x.name))) assert.ok(g.away >= 8.5, `${g.name}: ${g.away.toFixed(1)} ft`);
});

test('A utility beside the hall becomes hall, unless the customer asked for one', () => {
  const input = { unit: 'ft', buildingType: 'individual', parking: 'single_car', hasPooja: true, hasDrawing: false, plotWidth: 40, plotLength: 60, facing: 'east', floors: 'G', bhk: 3 };
  for (const { floors: [floor] } of plans) assert.ok(!floor.rooms.some((r) => r.type === 'utility'));
  const { rooms } = generateFloorPlans(input).candidates[0].floors[0];
  const items = rooms.filter((r) => r.type === 'living').flatMap((r) => r.furniture);
  const [tv, sofa] = [items.find((f) => f.kind === 'tv_unit'), items.find((f) => f.id === 'sofa_main')];
  const bed3 = rooms.find((r) => r.id === 'f0_bed_3');
  assert.ok(Math.abs(tv.y - (bed3.y + bed3.h)) < 1 && mid(tv)[0] > bed3.x && mid(tv)[0] < bed3.x + bed3.w, 'the TV hangs on the wall of bedroom 3');
  assert.ok(mid(sofa)[1] - mid(tv)[1] >= 10.5);
  assert.ok(rooms.some((r) => /bath/.test(r.type) && r.furniture.some((f) => /wash/.test(f.kind + f.id))), 'the washing machine moved to a bath');
  const kept = generateFloorPlans({ ...input, aiPreferences: { disableUtility: false } }).candidates[0].floors[0].rooms;
  assert.ok(kept.some((r) => r.type === 'utility'));
});

test('Nothing stands inside the main door or the back door, and every hall can be walked', () => {
  for (const { name, floor, items } of halls) {
    const dining = floor.rooms.filter((r) => r.type === 'dining').flatMap((r) => r.furniture);
    for (const d of (floor.connectivity?.doors || []).filter((x) => x.isMainEntrance || x.kind === 'rear_door')) {
      const near = d.orientation === 'v' ? { x: d.x - 3.5, y: d.y, w: 7, h: d.yEnd - d.y } : { x: d.x, y: d.y - 3.5, w: d.xEnd - d.x, h: 7 };
      for (const f of [...items, ...dining]) assert.ok(overlap(f, near) < 0.05, `${name}: ${f.kind} stands in front of ${d.kind}`);
    }
    assert.equal(arrangeHall(structuredClone(floor)).lost, 0, `${name}: furniture closes off a door`);
  }
});

test('Narrow south plans seat people in the wide middle, not behind the main door', () => {
  for (const [plotWidth, plotLength] of [[30, 45], [30, 50]]) {
    const { candidates } = generateFloorPlans({ unit: 'ft', buildingType: 'individual', parking: 'single_car', hasPooja: true, hasDrawing: false, plotWidth, plotLength, facing: 'south', floors: 'G', bhk: 2 });
    for (const plan of candidates) {
      const { rooms } = plan.floors[0];
      const dining = rooms.find((r) => r.type === 'dining');
      const items = rooms.filter((r) => r.type === 'living').flatMap((r) => r.furniture);
      const sofa = items.find((f) => f.id === 'sofa_main');
      const main = plan.floors[0].connectivity.doors.find((d) => d.isMainEntrance);
      assert.ok(sofa.y + sofa.h / 2 < main.y - 8, 'the sofa stands back from the main door');
      // A small plot may leave the dining out; the table then has no room of its own.
      if (!dining && /_SMALL_PLOT$/.test(plan.strategyId)) continue;
      assert.ok(Math.min(dining.w, dining.h) >= 4.6 && dining.furniture.some((f) => f.kind === 'dining_table'));
    }
  }
});

test('With a bathroom in the backyard, both inside baths belong to a bedroom and open only to it', () => {
  let [seen, apart] = [0, 0];
  for (const plan of plans.filter((p) => p.rearCornerBath)) {
    seen++;
    const { rooms, connectivity } = plan.floors[0];
    const baths = rooms.filter((r) => /_bath$/.test(r.type));
    const label = `${plan.strategyId} ${plan.plotGeom.plotWidth}x${plan.plotGeom.plotLength}`;
    // A few big plans have a strip of hall between the bath and every free bedroom: no door is possible there.
    const common = baths.find((b) => b.type === 'common_bath');
    if (common && !rooms.some((r) => r.type === 'other_bedroom' && sharedEdge(common, r) > 3)) {
      apart++;
      continue;
    }
    assert.ok(baths.length >= 2 && baths.every((b) => b.type === 'attached_bath'), `${label}: a bath still opens to the hall`);
    assert.equal(new Set(baths.map((b) => b.attachedTo)).size, baths.length, `${label}: two baths for one bedroom`);
    for (const b of baths) {
      const doors = connectivity.doors.filter((d) => d.roomA === b.id || d.roomB === b.id);
      assert.deepEqual(doors.map((d) => (d.roomA === b.id ? d.roomB : d.roomA)), [b.attachedTo], label);
    }
  }
  assert.ok(seen >= 8 * FACINGS.length, `${seen} plans with an outside bathroom`);
  assert.ok(apart <= seen * 0.1, `${apart} of ${seen} plans keep a common bath`);
});

test('The dining is compact and stands beside the kitchen or the pooja', () => {
  let small = 0;
  for (const plan of plans) {
    const rooms = plan.floors[0].rooms;
    const dining = rooms.find((r) => r.type === 'dining');
    const kitchen = rooms.find((r) => r.type === 'kitchen');
    const pooja = rooms.find((r) => r.type === 'pooja');
    // On a small plot the dining may be left out, or be 5 x 5 ft away from the kitchen.
    if (/_SMALL_PLOT$/.test(plan.strategyId)) {
      assert.ok(!dining || Math.min(dining.w, dining.h) >= 4.9, `${plan.strategyId}: the dining is too small for a table`);
      small++;
      continue;
    }
    const label = `${plan.strategyId} ${dining.w.toFixed(1)}x${dining.h.toFixed(1)}`;
    const area = rooms.filter((r) => r.type === 'dining').reduce((sum, r) => sum + r.w * r.h, 0);
    assert.ok(area <= 80, `dining is as big as a bedroom: ${label}`);
    if (area <= 72) small++;
    assert.ok(sharedEdge(dining, kitchen) > 0 || sharedEdge(dining, pooja) > 2, `dining stands alone: ${label}`);
    // Away from the dining, the kitchen still opens to the hall.
    assert.ok(plan.floors[0].connectivity.doors.some((d) => [d.roomA, d.roomB].includes(kitchen.id)
      && [d.roomA, d.roomB].some((id) => ['dining', 'living', 'passage'].includes(rooms.find((r) => r.id === id)?.type))), label);
    assert.ok(dining.furniture.some((f) => f.kind === 'dining_table'), `no table: ${label}`);
  }
  assert.ok(small > plans.length * 0.75, `${small} of ${plans.length} are compact`);
});

test('The pooja is at most 5 ft a side, and the TV hangs on the wall of a bedroom or bath in most plans', () => {
  let home = 0;
  for (const plan of plans) {
    const { rooms } = plan.floors[0];
    const pooja = rooms.find((r) => r.type === 'pooja');
    assert.ok(Math.max(pooja.w, pooja.h) <= 5.1, `${plan.strategyId} pooja ${pooja.w}x${pooja.h}`);
    const tv = rooms.filter((r) => r.type === 'living').flatMap((r) => r.furniture).find((f) => f.kind === 'tv_unit');
    const v = viewVector(tv);
    const beyond = { x: tv.x + v[0] * 1.6 + 0.3, y: tv.y + v[1] * 1.6 + 0.3, w: tv.w - 0.6, h: tv.h - 0.6 };
    if (rooms.some((r) => /bedroom$|_bath$/.test(r.type) && overlap(r, beyond) > 0.05)) home++;
  }
  assert.ok(home >= plans.length * 0.75, `${home} of ${plans.length}`);
});

test('30x50 north and south: pooja beside the dining, TV facing the outer wall from the bedroom and bath side', () => {
  for (const facing of FACINGS.filter((f) => f === 'north' || f === 'south')) {
    const { candidates: [plan] } = generateFloorPlans({ unit: 'ft', buildingType: 'individual', parking: 'single_car', hasPooja: true, hasDrawing: false, plotWidth: 30, plotLength: 50, facing, floors: 'G', bhk: 2 });
    const { rooms } = plan.floors[0];
    const of = (type) => rooms.find((r) => r.type === type);
    assert.ok(sharedEdge(of('pooja'), of('dining')) > 2, `${facing}: pooja is away from the dining`);
    const tv = rooms.flatMap((r) => (r.type === 'living' ? r.furniture : [])).find((f) => f.kind === 'tv_unit');
    assert.equal(tv.side, 'west', facing);
  }
});

test('The 2D drawing shows every TV, and 3D keeps them exactly there', () => {
  for (const plan of plans) {
    const scene = adaptFloorPlanTo3D(plan);
    const { bounds: b0 } = scene.floors[0].rooms.flatMap((r) => r.furniture).find((f) => f.kind === 'bed');
    const [ox, oz] = [b0.cxM - (b0.xFt + b0.wFt / 2) * 0.3048, b0.czM - (b0.zFt + b0.dFt / 2) * 0.3048];
    plan.floors.forEach((floor, i) => {
      const flat = floor.rooms.flatMap((r) => r.furniture || []);
      const svg = renderFloorPlanSvg(plan, i);
      for (const [kind, mark] of [['tv_unit', 'class="tv-unit"']]) {
        const planned = flat.filter((f) => f.kind === kind);
        assert.equal(svg.split(mark).length - 1, planned.length);
        const built = scene.floors[i].rooms.flatMap((r) => r.furniture).filter((f) => f.kind === kind);
        for (const p of planned) {
          const same = built.find((b) => Math.abs(b.bounds.xFt - p.x) < 0.02 && Math.abs(b.bounds.zFt - p.y) < 0.02);
          assert.ok(same, `${kind} is missing in 3D`);
          assert.ok(Math.abs(same.bounds.cxM - (p.x + p.w / 2) * 0.3048 - ox) < 0.02 && Math.abs(same.bounds.czM - (p.y + p.h / 2) * 0.3048 - oz) < 0.02, `${kind} moved between 2D and 3D`);
          assert.equal(same.side, p.side, `${kind} is turned round in 3D`);
        }
      }
    });
  }
});

test('The drawing room sofa leaves the way from the door to the hall free', () => {
  for (const facing of FACINGS) {
    for (const [plotWidth, plotLength, floors, bhk] of [[30, 50, 'G+1', 3], [35, 55, 'G', 2]]) {
      const { candidates } = generateFloorPlans({ unit: 'ft', buildingType: 'individual', parking: 'single_car', hasPooja: true, hasDrawing: true, plotWidth, plotLength, facing, floors, bhk });
      for (const c of candidates) {
        for (const room of c.floors[0].rooms.filter((r) => r.type === 'drawing')) {
          const sofa = room.furniture.find((f) => f.kind === 'sofa');
          assert.ok(sofa, `${facing} ${c.strategyId}: no sofa`);
          for (const w of drawingWays(room, c.floors[0].connectivity.doors)) {
            const into = Math.min(sofa.x + sofa.w - w.x, w.x + w.w - sofa.x, sofa.y + sofa.h - w.y, w.y + w.h - sofa.y);
            assert.ok(into < 0.65, `${facing} ${plotWidth}x${plotLength} ${c.strategyId}: the sofa stands ${into.toFixed(1)} ft into the way`);
          }
        }
      }
    }
  }
});
