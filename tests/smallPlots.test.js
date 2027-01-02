import test from 'node:test';
import assert from 'node:assert/strict';
import { generateFloorPlans } from '../src/engine/floorPlanEngine.js';
import { houseSize } from '../src/engine/schedules.js';
import { adaptFloorPlanTo3D } from '../src/viewer3d/floorPlanDataAdapter.js';
import { validate3DSceneData } from '../src/viewer3d/geometryValidator3d.js';

const SIDES = ['north', 'south', 'east', 'west'];
const plan = (plotWidth, plotLength, facing, floors, bhk, parking = 'bike') => generateFloorPlans({
  unit: 'ft', buildingType: 'individual', plotWidth, plotLength, facing, floors, bhk, parking, hasPooja: true, hasDrawing: false,
});

test('Small plots get a plan on every road side with bikes, and its 3D house is right', () => {
  for (const facing of SIDES) {
    for (const [w, l, floors, bhk] of [[25, 40, 'G', 2], [25, 40, 'G+1', 4], [30, 40, 'G', 3], [30, 50, 'G', 3]]) {
      const label = `${w}x${l} ${facing} ${floors} ${bhk} BHK`;
      const [best] = plan(w, l, facing, floors, bhk).candidates;
      assert.ok(best, `${label}: no plan`);
      const beds = best.floors.flatMap((f) => f.rooms.filter((r) => r.isBedroom && !r.isExtension));
      assert.equal(beds.length, bhk, label);
      assert.ok(beds.every((r) => r.w * r.h >= 84), `${label}: a bedroom is too small`);
      assert.equal(validate3DSceneData(adaptFloorPlanTo3D(best), best).valid, true, label);
    }
  }
});

test('What to change, when nothing fits, really gives a plan', () => {
  for (const facing of SIDES) {
    const { candidates, infeasibility } = plan(25, 40, facing, 'G', 2, 'single_car');
    assert.equal(candidates.length, 0);
    assert.ok(infeasibility.suggestions.includes('Choose Bikes only for parking.'), facing);
    for (const s of infeasibility.suggestions) {
      const length = Number(s.match(/plot that is (\d+)'/)?.[1]);
      if (length) assert.ok(plan(25, length, facing, 'G', 2, 'single_car').candidates.length, `${facing}: ${s}`);
    }
  }
});

test('On a 30x50 south plot the front door stands left and the kitchen is wide enough', () => {
  const [best] = plan(30, 50, 'south', 'G', 2).candidates;
  const kitchen = best.floors[0].rooms.find((r) => r.type === 'kitchen');
  const door = best.floors[0].connectivity.doors.find((d) => d.isMainEntrance);
  assert.ok(kitchen.w >= 7, `kitchen ${kitchen.w}`);
  assert.ok(door.x + door.width / 2 < kitchen.x - 1.5, 'the door is clear of the kitchen');
});

test('The size of the house is along the road by front to back, with the front wing', () => {
  const [best] = plan(30, 50, 'east', 'G', 3, 'single_car').candidates;
  const [across, deep] = houseSize(best);
  assert.ok(across < 30 && deep > across && deep < 50, `${across} x ${deep}`);
});

test('Every large terrace upstairs can be reached', () => {
  const { floors } = plan(30, 40, 'east', 'G+2', 5).candidates[0];
  for (const f of floors.slice(1)) {
    const deck = f.rooms.find((r) => r.id.endsWith('terrace_k'));
    assert.ok(f.connectivity.doors.some((d) => d.kind === 'door' && [d.roomA, d.roomB].includes(deck.id)), `floor ${f.floorIndex}`);
  }
});
