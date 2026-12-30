/** "Design it yourself": hand-placed rooms become a plan that can be drawn, saved and built in 3D. */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { cleanDesign } from '../src/engine/custom/design.js';
import { dragRoom, guidesFor, moveSide, newRoom, sidesOf, splitSide, turnRoom } from '../src/engine/custom/edit.js';
import { toView, toWorld } from '../src/engine/custom/frame.js';
import { buildCustomPlan } from '../src/engine/custom/plan.js';
import { boxOf, isGoodOutline, outlineArea, rectPoints } from '../src/engine/custom/shapes.js';
import { tidyDesign } from '../src/engine/custom/tidy.js';
import { wallRect } from '../src/engine/custom/walls.js';
import { renderFloorPlanSvg } from '../src/renderer/svgPlanRenderer.js';
import { cleanPlan } from '../src/server/platform/validate.js';
import { adaptFloorPlanTo3D } from '../src/viewer3d/floorPlanDataAdapter.js';
import { validate3DSceneData } from '../src/viewer3d/geometryValidator3d.js';
import { HouseBuilder } from '../src/viewer3d/webhouse/houseBuilder.js';

const FACINGS = ['north', 'south', 'east', 'west'];
const plot = (facing = 'south', plotWidth = 40, plotLength = 55) => ({ facing, plotWidth, plotLength });
const empty = () => ({ v: 1, setbacks: { front: 5, rear: 3, left: 3, right: 3 }, rooms: [], openings: {} });
const input = (p, floors) => ({ ...p, floors, unit: 'ft', bhk: 2 });

function house(p, floors) {
  const d = empty();
  const add = (list, floor) => list.forEach((type) => {
    const { room, fits } = newRoom(d, type, floor, p);
    if (fits) d.rooms.push(room);
  });
  add(['living', 'stairs', 'car', 'dining', 'master_bedroom', 'attached_bath', 'kitchen', 'other_bedroom', 'common_bath'], 0);
  if (floors !== 'G') add(['living', 'master_bedroom', 'attached_bath', 'open_terrace'], 1);
  if (floors === 'G+2') add(['living', 'other_bedroom'], 2);
  return d;
}

function check3d(plan, label) {
  assert.ok(plan.canBuild, `${label}: ${plan.problems.filter((x) => x.stops3d).map((x) => x.text)}`);
  const scene = adaptFloorPlanTo3D(plan.candidate);
  const v = validate3DSceneData(scene, plan.candidate);
  assert.ok(v.valid, `${label}: ${JSON.stringify(v.errors.slice(0, 2))}`);
  return scene;
}

test('An empty plot can be drawn, and says that rooms are missing', () => {
  const { candidate, canBuild } = buildCustomPlan(empty(), input(plot(), 'G+1'));
  assert.equal(canBuild, false);
  assert.doesNotMatch(renderFloorPlanSvg(candidate, 0) + renderFloorPlanSvg(candidate, 1), /NaN|undefined|null/);
});

for (const facing of FACINGS) {
  test(`Rooms placed by hand become a complete house: ${facing}`, () => {
    for (const floors of ['G', 'G+1', 'G+2']) {
      const p = plot(facing);
      const d = house(p, floors);
      assert.deepEqual(cleanDesign(JSON.parse(JSON.stringify(d)), p.plotWidth, p.plotLength), d);
      const plan = buildCustomPlan(d, input(p, floors));
      check3d(plan, `${facing} ${floors}`);
      const ground = plan.candidate.floors[0];
      assert.ok(ground.connectivity.mainEntrance, 'a main door');
      assert.ok(ground.windows.length > 4 && ground.rooms.some((r) => r.furniture.length), 'windows and furniture');
      for (const [i] of plan.candidate.floors.entries()) assert.doesNotMatch(renderFloorPlanSvg(plan.candidate, i), /NaN|undefined|nullBHK/);
      // Every room keeps the size it was given.
      for (const r of d.rooms.filter((q) => ground.rooms.some((o) => o.room === q.id))) {
        const area = ground.rooms.filter((o) => o.room === r.id).reduce((s, o) => s + o.w * o.h, 0);
        assert.ok(Math.abs(area - outlineArea(r.pts)) < outlineArea(r.pts) * 0.06, `${r.type}: ${area} instead of ${outlineArea(r.pts)}`);
      }
    }
  });
}

test('A hand-drawn L-shaped house is built on the customer’s own device', () => {
  const file = fs.readFileSync(new URL('../assets/models/web/models.bin', import.meta.url));
  const models = file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
  const p = plot('east');
  const d = house(p, 'G+1');
  const hall = d.rooms.find((r) => r.type === 'living');
  const half = splitSide(hall.pts, 0, boxOf(hall.pts).x + 6, true);
  hall.pts = moveSide(half.pts, half.i, boxOf(hall.pts).y + 3);
  assert.equal(hall.pts.length, 6);
  const scene = check3d(buildCustomPlan(d, input(p, 'G+1')), 'L shape');
  const { manifest } = new HouseBuilder(scene, models, { detail: 1.5, light: { cells: 1e5, rays: 4 } }).house();
  assert.equal(manifest.floors.length, 2);
  assert.ok(manifest.doors.length >= 6);
});

test('Gaps between rooms become floor without a name, gaps outside stay open ground', () => {
  const p = plot();
  const d = empty();
  d.rooms = [['r1', 'living', 5, 20, 12, 15], ['r2', 'kitchen', 5, 8, 9, 8.5], ['r3', 'other_bedroom', 21, 8, 11, 12]]
    .map(([id, type, x, y, w, h]) => ({ id, type, floor: 0, pts: rectPoints(x, y, w, h) }));
  const { candidate } = buildCustomPlan(d, input(p, 'G'));
  const spaces = candidate.floors[0].rooms.filter((r) => r.isSpace);
  assert.ok(spaces.length > 0 && spaces.every((r) => r.type === 'passage' && r.name === ''));
  assert.doesNotMatch(renderFloorPlanSvg(candidate, 0), />Passage</);
  const box = { x: 21, y: 22, w: 11, h: 12 }; // the empty corner of the L
  assert.ok(!candidate.floors[0].rooms.some((r) => r.x < box.x + box.w && r.x + r.w > box.x + 1 && r.y < box.y + box.h && r.y + r.h > box.y + 1));
});

test('No bit of wall is left standing where open rooms meet', () => {
  for (const facing of FACINGS) {
    const { candidate } = buildCustomPlan(house(plot(facing), 'G+1'), input(plot(facing), 'G+1'));
    for (const f of candidate.floors) {
      const indoor = f.rooms.filter((r) => r.type !== 'open_terrace');
      // An outer wall piece this short may only stand where there is no room right behind it.
      const short = f.connectivity.externalWalls.filter((w) => w.length < 0.76 && indoor.some((r) => r.id === w.roomId)).filter((w) => {
        const b = wallRect(w);
        return indoor.filter((r) => r.id !== w.roomId && r.x < b.x + b.w - 0.01 && r.x + r.w > b.x + 0.01 && r.y < b.y + b.h - 0.01 && r.y + r.h > b.y + 0.01).length
          || indoor.filter((r) => r.x <= b.x + b.w + 0.01 && r.x + r.w >= b.x - 0.01 && r.y <= b.y + b.h + 0.01 && r.y + r.h >= b.y - 0.01).length > 2;
      });
      assert.deepEqual(short.map((w) => `${facing} ${f.floorName} ${w.roomId} ${w.length}`), []);
    }
  }
});

test('Rooms tapped in one after the other can nearly always be entered', () => {
  let [rooms, shut] = [0, 0];
  for (const [w, l] of [[30, 50], [40, 60], [50, 60]]) {
    for (const facing of FACINGS) {
      const p = plot(facing, w, l);
      const d = empty();
      const add = (list, floor) => list.forEach((type) => {
        const { room, fits } = newRoom(d, type, floor, p);
        if (fits) d.rooms.push(room);
      });
      add(['living', 'stairs', 'car', 'dining', 'master_bedroom', 'attached_bath', 'kitchen', 'common_bath'], 0);
      add(['living', 'master_bedroom', 'attached_bath', 'other_bedroom', 'common_bath'], 1);
      rooms += d.rooms.length;
      shut += buildCustomPlan(d, input(p, 'G+1')).problems.filter((x) => x.id.startsWith('reach')).length;
    }
  }
  assert.ok(rooms > 130 && shut <= rooms * 0.03, `${shut} of ${rooms} rooms have no way in`);
});

test('Overlaps can be drawn and saved, stop only 3D, and Tidy settles them', () => {
  for (const facing of FACINGS) {
    const p = plot(facing);
    const d = house(p, 'G+1');
    let n = 7;
    const messy = { ...d, rooms: d.rooms.map((r) => {
      n = (n * 37 + 11) % 101;
      const [dx, dy] = [(n % 7) / 2 - 1.5, (n % 5) / 2 - 1];
      return { ...r, pts: r.pts.map(([x, y]) => [x + dx, y + dy]) };
    }) };
    const plan = buildCustomPlan(messy, input(p, 'G+1'));
    assert.equal(plan.canBuild, false);
    assert.doesNotMatch(renderFloorPlanSvg(plan.candidate, 0), /NaN|undefined/);
    const saved = cleanPlan({ input: { ...input(p, 'G+1'), design: messy }, result: { feasible: true, candidates: [plan.candidate] } });
    assert.equal(saved.plan.input.design.rooms.length, messy.rooms.length);
    check3d(buildCustomPlan(tidyDesign(messy, p), input(p, 'G+1')), `tidy ${facing}`);
  }
});

test('Doors and windows stay where the customer moves them, and can be removed', () => {
  const p = plot('west');
  const d = house(p, 'G');
  const before = buildCustomPlan(d, input(p, 'G')).candidate.floors[0];
  const door = before.connectivity.mainEntrance;
  const hall = d.rooms.find((r) => r.type === 'living');
  const win = before.windows.find((w) => w.key.includes(hall.id));
  const moved = { ...d, openings: { '0:main': { room: hall.id, fx: 0.2, fy: 1 }, [`0:${win.key}`]: { off: true } } };
  assert.ok(cleanDesign(moved, p.plotWidth, p.plotLength));
  const after = buildCustomPlan(moved, input(p, 'G')).candidate.floors[0];
  assert.notDeepEqual([after.connectivity.mainEntrance.x, after.connectivity.mainEntrance.y], [door.x, door.y]);
  assert.equal(after.windows.length, before.windows.length - 1);
});

test('Editing keeps rooms square and lets neighbours share one wall', () => {
  for (const facing of FACINGS) {
    const r = { x: 3, y: 7, w: 5, h: 9 };
    assert.deepEqual(toView(toWorld(r, plot(facing)), plot(facing)), r);
  }
  const p = plot();
  const d = empty();
  d.rooms.push({ id: 'r1', type: 'living', floor: 0, pts: rectPoints(10, 10, 12, 15) });
  const bed = { id: 'r2', type: 'other_bedroom', floor: 0, pts: rectPoints(23, 11, 10, 10) };
  const { pts } = dragRoom(bed, 0.1, 0, guidesFor(d, bed, p), 1);
  assert.equal(boxOf(pts).x, 22.375, 'one 4.5 inch wall between the rooms');
  assert.ok(isGoodOutline(turnRoom(pts)));
  assert.deepEqual(sidesOf(rectPoints(0, 0, 4, 3)).map((s) => [s.axis, s.out]), [['y', -1], ['x', 1], ['y', 1], ['x', -1]]);
});

test('The server refuses designs that are not real designs', () => {
  const p = plot();
  const good = house(p, 'G');
  const plan = buildCustomPlan(good, input(p, 'G'));
  const send = (design, more = {}) => () => cleanPlan({ input: { ...input(p, 'G'), ...more, design }, result: { feasible: true, candidates: [plan.candidate] } });
  assert.equal(send(good, { bhk: null })().summary.bhk, null);
  const change = (fn) => {
    const d = JSON.parse(JSON.stringify(good));
    fn(d);
    return d;
  };
  for (const bad of [
    null, [], 'x', change((d) => { d.v = 2; }), change((d) => { d.rooms[0].id = '<img>'; }), change((d) => { d.rooms[1].id = d.rooms[0].id; }),
    change((d) => { d.rooms[0].type = '__proto__'; }), change((d) => { d.rooms[0].type = 'constructor'; }), change((d) => { d.rooms[0].floor = 7; }),
    change((d) => { d.rooms[0].pts = [[0, 0], [9, 9], [0, 9], [9, 0]]; }), change((d) => { d.rooms[0].pts[0][0] = 1e9; }), change((d) => { d.rooms[0].pts[0][0] = '4'; }),
    change((d) => { d.rooms = Array.from({ length: 200 }, (_, i) => ({ ...d.rooms[0], id: `r${i}` })); }),
    change((d) => { d.openings = { 'x"><script>': { off: true } }; }), change((d) => { d.setbacks.front = -4; }),
  ]) assert.throws(send(bad), /could not be read/);
  // Anything unknown is dropped instead of being stored.
  const kept = send(change((d) => { d.rooms[0].html = '<b>'; d.note = 'x'; }))().plan.input.design;
  assert.deepEqual(kept, good);
});
