import test from 'node:test';
import assert from 'node:assert/strict';
import { generateFloorPlans } from '../src/engine/floorPlanEngine.js';
import { adaptFloorPlanTo3D } from '../src/viewer3d/floorPlanDataAdapter.js';
import { ConstructionTimeline, createWindows, STAGES } from '../src/viewer3d/construction/constructionTimeline.js';
import { buildConstructionModel, TONE } from '../src/viewer3d/construction/constructionModel.js';

const PLANS = [
  ['south', 25, 45, 'G+1', 3, 'bike'], ['east', 30, 40, 'G', 2, 'bike'], ['north', 35, 55, 'G+2', 6, 'single_car'],
  ['west', 40, 60, 'G+2', 7, 'single_car'], ['south', 30, 50, 'G+1', 4, 'single_car'], ['north', 30, 40, 'G+1', 3, 'bike'],
];

const sceneFor = ([facing, plotWidth, plotLength, floors, bhk, parking]) => adaptFloorPlanTo3D(generateFloorPlans({
  unit: 'ft', buildingType: 'individual', plotWidth, plotLength, facing, floors, bhk, parking, hasPooja: true, hasDrawing: false,
}).candidates[0]);

for (const plan of PLANS) {
  test(`construction model follows the plan: ${plan.join(' ')}`, () => {
    const scene = sceneFor(plan);
    const windows = createWindows(scene.floorCount);
    const { boxes, edges, rooms } = buildConstructionModel(scene, windows);
    const pb = scene.plot.bounds;
    assert.ok(boxes.length > 100 && edges.length > boxes.length);
    assert.ok(rooms.length >= 3);
    for (const b of boxes) {
      assert.ok([b.x0, b.x1, b.y0, b.y1, b.z0, b.z1, b.start, b.dur].every(Number.isFinite));
      assert.ok(b.x1 > b.x0 && b.y1 > b.y0 && b.z1 > b.z0, 'every part has a real size');
      assert.ok(b.start >= windows.foundation.start - 1e-6 && b.start + b.dur <= windows.total + 1e-6, 'every part is finished in time');
      assert.ok(b.x0 > pb.minXM - 0.7 && b.x1 < pb.maxXM + 0.7 && b.z0 > pb.minZM - 0.7 && b.z1 < pb.maxZM + 0.7, 'nothing stands off the plot');
    }
    // Each floor has walls of its own, and upper walls start after the floor below.
    const starts = scene.floors.map((f) => Math.min(...boxes
      .filter((b) => b.tone === TONE.PLASTER && b.y1 - b.y0 > 1.8 && Math.abs(b.y0 - f.baseElevM) < 0.3)
      .map((b) => b.start)));
    assert.ok(starts.every(Number.isFinite));
    for (let i = 1; i < starts.length; i++) assert.ok(starts[i] > starts[i - 1]);
  });
}

const run = (tl, seconds) => { for (let i = 0; i < seconds * 30; i++) tl.advance(1 / 30); };

test('the animation never runs ahead of the generator and never goes back', () => {
  const tl = new ConstructionTimeline(2);
  run(tl, 60);
  assert.ok(tl.t <= tl.windows.plan.end + 1e-6 && tl.t > tl.windows.plan.end - 0.5);
  tl.setServerStage('exporting');
  run(tl, 90);
  assert.ok(tl.t <= tl.windows.walls.end + 1e-6);
  assert.equal(tl.done, false);
  tl.setServerStage('preparing'); // a late reply
  const before = tl.t;
  run(tl, 1);
  assert.ok(tl.t >= before);
});

test('once the house is ready the rest plays quickly', () => {
  for (const floors of [1, 2, 3]) {
    const tl = new ConstructionTimeline(floors);
    tl.setHouseReady();
    let s = 0;
    while (!tl.done && s < 60) { tl.advance(1 / 30); s += 1 / 30; }
    assert.ok(s < 11, `took ${s.toFixed(1)}s`);
  }
  assert.equal(STAGES.length, 7);
});
