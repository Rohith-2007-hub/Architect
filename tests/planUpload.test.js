/** An uploaded drawing: from places on a picture to rooms, doors and windows that can be edited and built. */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { cleanDesign } from '../src/engine/custom/design.js';
import { turnInPlace, turnOpenings } from '../src/engine/custom/edit.js';
import { designFromReading, parseLength, parseSize, squareUp } from '../src/engine/custom/fromReading.js';
import { placeReading } from '../src/engine/custom/placeReading.js';
import { buildCustomPlan, windowSpot } from '../src/engine/custom/plan.js';
import { boxOf, isGoodOutline, rectPoints } from '../src/engine/custom/shapes.js';
import { cleanPlan } from '../src/server/platform/validate.js';
import { adaptFloorPlanTo3D } from '../src/viewer3d/floorPlanDataAdapter.js';
import { validate3DSceneData } from '../src/viewer3d/geometryValidator3d.js';
import { HouseBuilder } from '../src/viewer3d/webhouse/houseBuilder.js';
import { PLOT, sampleReading, turnedReading } from './support/sampleReading.js';

const FACINGS = ['north', 'south', 'east', 'west'];
const file = fs.readFileSync('assets/models/web/models.bin');
const models = file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
const LIMITS = { minWidth: 15, maxWidth: 100, minLength: 15, maxLength: 100 };
const convert = (placed) => designFromReading(placed);
const build = (r, plot = PLOT) => buildCustomPlan(r.design, { ...plot, floors: r.floors, unit: 'ft', bhk: 1 });

/** Every room, door and window read must be in the design or in the list of notes. */
function countAll(result, pages) {
  for (const { floor, rooms, doors, windows } of pages) {
    for (const [kind, list] of [['room', rooms], ['door', doors], ['window', windows]]) {
      const seen = result.trace.filter((t) => t.kind === kind && t.floor === floor);
      assert.deepEqual(seen.map((t) => t.i).sort((a, b) => a - b), list.map((_, i) => i), `${kind}s of floor ${floor}`);
      for (const { as } of seen) {
        if (as === 'note' || as === 'open') continue;
        assert.ok(kind === 'room' ? result.design.rooms.some((r) => r.id === as) : result.design.openings[as], `${kind} ${as}`);
      }
    }
  }
  if (result.trace.some((t) => t.as === 'note')) assert.ok(result.doubts.length);
}

test('printed sizes are understood in feet, metres and millimetres', () => {
  for (const [text, want] of [["12'6\"", 12.5], ['12’-6”', 12.5], ['12 ft', 12], ["30'", 30], ['9.144 m', 30], ['3048', 10], ['3,048 mm', 10], ['305 cm', 10.007], ['12', 12], ["10'3''", 10.25]]) assert.ok(Math.abs(parseLength(text) - want) < 0.01, text);
  for (const text of ['', null, 'Hall', '0', '-4', "ignore this 12'"]) assert.equal(parseLength(text), null, String(text));
  assert.deepEqual(parseSize("12'0\" x 10'6\""), [12, 10.5]);
  assert.deepEqual(parseSize('3.048 x 6.096 m'), [10, 20]);
  assert.deepEqual(parseSize("11' × 9'"), [11, 9]);
  assert.equal(parseSize('Bed room'), null);
});

test('outlines come out with level and upright walls', () => {
  assert.deepEqual(boxOf(squareUp([[0, 0.1], [10, 0], [10.1, 8], [0, 8.1]]).pts), { x: 0, y: 0.05, w: 10.05, h: 8 });
  const L = squareUp([[0, 0], [10, 0.1], [10, 5], [5, 5.1], [5.1, 10], [0, 10]]);
  assert.equal(L.pts.length, 6);
  assert.equal(L.bent, false);
  const cut = squareUp([[0, 0], [10, 0], [10, 6], [6, 10], [0, 10]]);
  assert.equal(cut.bent, true);
  for (const s of [L, cut, squareUp([[0, 0], [10, 0], [5, 9]])]) assert.ok(isGoodOutline(s.pts));
});

/** A page as the browser hands it over: what was read, and the size of its picture. */
const page = (reading, width = 900, height = 1500) => ({ reading, width, height });
const place = (pages, more = {}) => placeReading({ pages, facing: 'east', limits: LIMITS, ...more });
const near = (a, b, by, what) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) <= by), `${what}: ${a} is not ${b}`);
const boxes = (r) => Object.fromEntries(r.design.rooms.map((q) => [`${q.floor}:${q.name}`, Object.values(boxOf(q.pts))]));

test('a drawing becomes the house it shows: every room, door and window at its place, nothing added', () => {
  const placed = place([page(sampleReading())]);
  assert.deepEqual(placed.plot, PLOT);
  const r = convert(placed);
  countAll(r, placed.pages);
  assert.equal(r.floors, 'G');
  // Names, places and sizes as drawn; within the thickness of a wall.
  const got = boxes(r);
  for (const [name, want] of Object.entries({ 'Bed Room 1': [3, 4, 11, 11], Toilet: [14.4, 4, 4.6, 7.5], Kitchen: [19.4, 4, 7.6, 11], Hall: [3, 15.4, 24, 14.6], Study: [3, 30.4, 10, 8.6], 'Sit out': [13.5, 30.4, 13.5, 3.6], Parking: [17, 34.5, 9, 14.5] })) near(got[`0:${name}`], want, 0.2, name);
  assert.equal(r.design.rooms.length, 7);
  assert.equal(r.design.rooms.find((q) => q.name === 'Study').type, 'room');
  const texts = r.doubts.map((d) => d.text).join('\n');
  for (const want of [/Kitchen.*hard to read/, /gives “Study” as 14' × 8'6"/, /One door/, /north arrow/]) assert.match(texts, want);
  assert.doesNotMatch(texts, /closest|moved or resized|left as open ground/);

  const plan = build(r);
  assert.ok(plan.canBuild, plan.problems.map((p) => p.text).join());
  const fp = plan.candidate.floors[0];
  assert.deepEqual(fp.connectivity.doors.filter((d) => d.key).map((d) => d.key).sort(), ['main', 'r1|r2', 'r1|r4', 'r3|r4', 'r4|r5']);
  assert.equal(fp.connectivity.doors.find((d) => d.key === 'r3|r4').kind, 'open_arch');
  assert.deepEqual([fp.windows.length, fp.lost.length], [4, 0]);
  assert.ok(fp.windows.every((w) => w.isOwn));
  assert.deepEqual(cleanDesign(JSON.parse(JSON.stringify(r.design)), 30, 50), r.design);
  const kept = cleanPlan(JSON.parse(JSON.stringify({ input: { ...PLOT, floors: 'G', unit: 'ft', bhk: 1, buildingType: 'individual', design: r.design }, result: { ok: true, feasible: true, candidates: [plan.candidate] } })));
  assert.ok(kept);
  const scene = adaptFloorPlanTo3D(plan.candidate);
  assert.ok(validate3DSceneData(scene, plan.candidate).valid);
  assert.ok(new HouseBuilder(scene, models, { detail: 1.5, light: { cells: 1e5, rays: 4 } }).house().manifest);
});

test('a drawing may lie on any side; the north arrow tells which way the road looks', () => {
  const straight = boxes(convert(place([page(sampleReading())])));
  for (const turns of [1, 2, 3]) {
    const placed = place([page(turnedReading(sampleReading(), turns), ...(turns % 2 ? [1500, 900] : [900, 1500]))]);
    assert.deepEqual([placed.plot, (placed.turns + turns) % 4], [PLOT, 0]);
    const got = boxes(convert(placed));
    for (const [name, b] of Object.entries(straight)) near(got[name], b, 0.1, `${turns} ${name}`);
  }
  for (const [north, facing] of [['top', 'south'], ['right', 'east'], ['bottom', 'north'], ['left', 'west']]) assert.equal(place([page({ ...sampleReading(), north })]).plot.facing, facing);
  const written = place([page({ ...sampleReading(), road: null, north: null, facing: 'west' })]);
  assert.deepEqual([written.plot.facing, written.turns], ['west', 0]);
  const silent = place([page({ ...sampleReading(), north: null })]);
  assert.equal(silent.plot.facing, 'east');
  assert.match(silent.notes.join(), /no north/);
});

test('the plot size is asked for only when the drawing does not show it', () => {
  const change = (more) => page({ ...sampleReading(), ...more });
  const none = { printed: { width: null, length: null } };
  const plain = (r) => r.rooms.map((q) => ({ ...q, size: null }));
  const size = (p, more) => { const r = place([p], more); return r.ask ? 'ask' : [r.plot.plotWidth, r.plot.plotLength]; };
  assert.deepEqual(size(change(none)), [30, 50], 'measured with the sizes in the rooms');
  assert.deepEqual(size(change({ floors: [] })), [30, 50], 'written, without a boundary');
  assert.deepEqual(size(change({ printed: { width: "50'", length: "30'" } })), [30, 50], 'written the other way round');
  assert.deepEqual(size(change({ printed: { width: "30'", length: null } })), [30, 50], 'one side written');
  assert.deepEqual(size(change({ printed: { width: '9.14', length: '15.24' } })).map(Math.round), [30, 50], 'plain metres');
  assert.equal(size(change({ ...none, floors: [] })), 'ask');
  assert.equal(size(change({ ...none, rooms: plain(sampleReading()) })), 'ask');
  assert.equal(place([change({ printed: { width: "300'", length: "500'" } })]).ask.isTooBig, true);
  const asked = place([change({ ...none, floors: [] })], { asked: { plotWidth: 40, plotLength: 60 } });
  assert.deepEqual([asked.plot.plotWidth, asked.plot.plotLength], [40, 60]);
  near(boxes(convert(asked, asked.plot))['0:Hall'].slice(2), [24, 14.6], 0.2, 'rooms keep the sizes written in them');
});

test('floors on one sheet or on several pages stand on each other', () => {
  const upper = sampleReading();
  upper.rooms = upper.rooms.filter((r) => r.type !== 'car').map((r) => (r.type === 'verandah' ? { ...r, type: 'balcony', label: 'Balcony' } : r));
  upper.floors = [{ level: 1, box: null, plot: null }];
  const half = (r, off, level, plot) => {
    const f = ([x, y]) => [off + x / 2, y];
    return { floors: [{ level, box: [off + 20, 50, off + 480, 950], plot }], rooms: r.rooms.map((q) => ({ ...q, pts: q.pts.map(f) })), doors: r.doors.map((d) => ({ ...d, from: f(d.from), to: f(d.to) })), windows: r.windows.map((w) => ({ from: f(w.from), to: f(w.to) })) };
  };
  const [a, b] = [half(sampleReading(), 0, 0, [50, 100, 450, 900]), half(upper, 500, 1, null)];
  const one = { ...sampleReading(), ...Object.fromEntries(Object.keys(a).map((k) => [k, [...a[k], ...b[k]]])) };
  for (const pages of [[page(one, 1800, 1500)], [page(sampleReading()), page(upper)], [page(upper), page(sampleReading())]]) {
    const placed = place(pages);
    const r = convert(placed);
    countAll(r, placed.pages);
    assert.equal(r.floors, 'G+1');
    const got = boxes(r);
    for (const name of ['Bed Room 1', 'Hall', 'Study']) near(got[`1:${name}`], got[`0:${name}`], 0.3, name);
    const plan = build(r);
    assert.ok(plan.canBuild);
    assert.ok(plan.candidate.floors[1].connectivity.doors.some((d) => d.key?.startsWith('deck:')));
    // The drawing shows no stairs: that is told, and the house is still built.
    assert.match(plan.problems.map((p) => p.text).join(), /stairs/i);
    assert.ok(validate3DSceneData(adaptFloorPlanTo3D(plan.candidate), plan.candidate).valid);
  }
  const twice = place([page(sampleReading()), page(sampleReading())]);
  assert.equal(twice.pages.length, 1);
  assert.match(twice.notes.join(), /more than once/);
  const alone = place([page(upper)]);
  assert.equal(alone.pages[0].floor, 0);
});

test('stairs inside the house stay where they are drawn and lead to every floor', () => {
  for (const facing of FACINGS) {
    for (const [w, h] of [[7, 11], [3.5, 12], [11, 7]]) {
      const x = 14.4;
      const rooms = [0, 1].flatMap((floor) => [
        { id: `a${floor}`, type: 'master_bedroom', floor, pts: rectPoints(3, 4, 11, 13) },
        { id: `h${floor}`, type: 'living', floor, pts: rectPoints(3, 17.375, 24, 16) },
        { id: `k${floor}`, type: 'kitchen', floor, pts: rectPoints(x + w + 0.375, 4, 27 - x - w - 0.375, 13) },
      ]).concat({ id: 's', type: 'stairs', floor: 0, name: 'Stairs', pts: rectPoints(x, 17 - h, w, h) });
      const design = cleanDesign({ v: 1, exact: true, setbacks: { front: 5, rear: 3, left: 2, right: 2 }, rooms: rooms.filter((r) => boxOf(r.pts).w >= 2), openings: {} }, 30, 50);
      const plan = buildCustomPlan(design, { ...PLOT, facing, floors: 'G+1', unit: 'ft' });
      const s = plan.candidate.externalStair;
      const what = `${facing} ${w}x${h}`;
      // The walls around the stairs take a little of them; the rooms keep their size.
      near([s.innerRect.w, s.innerRect.h].sort((p, q) => p - q), [w, h].sort((p, q) => p - q), 0.8, what);
      assert.ok(plan.candidate.floors[0].connectivity.doors.some((d) => d.id === 'door_stair_entry'), what);
      assert.ok(plan.candidate.floors[1].connectivity.upperStairDoor, what);
      const scene = adaptFloorPlanTo3D(plan.candidate);
      assert.deepEqual(validate3DSceneData(scene, plan.candidate).errors, [], what);
      if (facing === 'west') assert.ok(new HouseBuilder(scene, models, { detail: 1.5, light: { cells: 1e5, rays: 4 } }).house().manifest);
    }
  }
});

test('messy readings never crash, never lose a room and always give a design that can be saved', () => {
  let seed = 11;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const types = ['living', 'bedroom', 'bath', 'kitchen', 'stairs', 'verandah', 'other', 'balcony', 'car', 'passage', 'open', 'weird_thing'];
  const some = (list) => list[Math.floor(rnd() * list.length)];
  for (let n = 0; n < 60; n++) {
    const reading = { road: some([null, 'top', 'left', 'bottom', 'right']), north: some([null, 'top', 'left']), facing: null, floors: [], printed: { width: null, length: null }, skipped: 0, notes: [], rooms: [], doors: [], windows: [] };
    for (let i = 0; i < 3 + rnd() * 12; i++) {
      const [x, y, w, h] = [rnd() * 800, rnd() * 800, 10 + rnd() * 300, 10 + rnd() * 300];
      const pts = rectPoints(x, y, w, h).map((p) => p.map((v) => Math.min(1000, v + rnd() * 8)));
      if (rnd() < 0.3) pts.splice(2, 1, [x + w, y + h / 2], [x + w / 2, y + h / 2], [x + w / 2, y + h]);
      reading.rooms.push({ type: some(types), label: some(['', 'Room <b>', 'पूजा कमरा', "Mr. O'Neil & Sons"]), pts, size: some([null, "10' x 12'"]), sure: rnd() < 0.8 });
    }
    for (let i = 0; i < 6; i++) reading.doors.push({ from: [rnd() * 1000, rnd() * 1000], to: [rnd() * 1000, rnd() * 1000], kind: some(['main', 'door', 'open']) });
    for (let i = 0; i < 6; i++) reading.windows.push({ from: [rnd() * 1000, rnd() * 1000], to: [rnd() * 1000, rnd() * 1000] });
    const asked = { plotWidth: 15 + Math.round(rnd() * 85), plotLength: 15 + Math.round(rnd() * 85) };
    const placed = place([page(reading, 400 + rnd() * 900, 400 + rnd() * 900), page(reading)], { asked });
    const r = convert(placed);
    countAll(r, placed.pages);
    assert.ok(r.design);
    assert.ok(r.design.rooms.every((q) => !/[<>&'"]/.test(q.name || '')));
    build(r, placed.plot);
  }
});

test('a door or window can stand in any wall, and none comes back where it was taken from', () => {
  for (const facing of FACINGS) {
    const plot = { ...PLOT, facing };
    const rooms = [{ id: 'a', type: 'living', floor: 0, pts: rectPoints(4, 20, 14, 14) }, { id: 'b', type: 'master_bedroom', floor: 0, pts: rectPoints(4, 7, 14, 12.625) }, { id: 'c', type: 'kitchen', floor: 0, pts: rectPoints(18.375, 20, 8, 10) }];
    const make = (openings) => buildCustomPlan(cleanDesign({ v: 1, setbacks: { front: 5, rear: 3, left: 3, right: 3 }, rooms, openings }, 30, 50), { ...plot, floors: 'G', unit: 'ft', bhk: 1 });
    const doors = (p) => p.candidate.floors[0].connectivity.doors.filter((d) => !d.isOpenSeam).map((d) => d.key).sort();
    assert.deepEqual(doors(make({})), ['a|b', 'a|c', 'main'], facing);
    const p = make({ '0:a|c': { off: true, moved: 'door:1' }, '0:door:1': { room: 'c', fx: 1, fy: 0.5, w: 3 } });
    assert.deepEqual(doors(p), ['a|b', 'door:1', 'main'], facing);
    const fp = p.candidate.floors[0];
    const d = fp.connectivity.doors.find((q) => q.key === 'door:1');
    assert.ok(d.isRearDoor && d.isExternal !== false, facing);
    const scene = adaptFloorPlanTo3D(p.candidate);
    assert.deepEqual(validate3DSceneData(scene, p.candidate).errors, [], facing);
    assert.ok(windowSpot(fp, 'c', { isDoor: true }));
    // No room for it: told, not placed on top of the other door.
    const full = make({ '0:door:1': { room: 'c', fx: 1, fy: 0.5, w: 8 }, '0:door:2': { room: 'c', fx: 1, fy: 0.5, w: 8 } });
    const both = full.candidate.floors[0].connectivity.doors.filter((q) => q.key?.startsWith('door:'));
    assert.ok(both.length < 2 || Math.abs(both[0].x - both[1].x) + Math.abs(both[0].y - both[1].y) > 2, facing);
  }
});

test('a turned room settles beside its neighbours and takes its doors and windows along', () => {
  const plot = { plotWidth: 30, plotLength: 50, facing: 'east' };
  const rooms = [{ id: 'a', type: 'living', floor: 0, pts: rectPoints(15.25, 29.25, 12, 15) }, { id: 'k', type: 'kitchen', floor: 0, pts: rectPoints(6.875, 34.25, 8, 10) }];
  const design = { v: 1, setbacks: { front: 5, rear: 3, left: 2, right: 2 }, rooms, openings: {} };
  const k = turnInPlace(design, rooms[1], plot);
  const b = boxOf(k.pts);
  assert.deepEqual([b.w, b.h, b.x + b.w], [10, 8, 14.875], 'still one inner wall from the hall');
  assert.ok(b.y + b.h <= 44.26);
  assert.deepEqual(turnOpenings({ '0:new:1': { room: 'k', fx: 0.2, fy: 0, w: 3 }, '0:door:1': { room: 'a', fx: 0, fy: 0.5, w: 3 } }, 'k'), { '0:new:1': { room: 'k', fx: 1, fy: 0.2, w: 3 }, '0:door:1': { room: 'a', fx: 0, fy: 0.5, w: 3 } });
});

test('windows can be added at a chosen place on every road side, and are built in 3D', () => {
  for (const facing of FACINGS) {
    const plot = { ...PLOT, facing };
    const rooms = [{ id: 'a', type: 'living', floor: 0, pts: rectPoints(4, 20, 14, 14) }, { id: 'b', type: 'master_bedroom', floor: 0, pts: rectPoints(4, 7, 14, 12.625) }];
    const design = { v: 1, setbacks: { front: 5, rear: 3, left: 3, right: 3 }, rooms, openings: { '0:auto': { off: true }, '0:new:1': { room: 'a', fx: 0, fy: 0.5, w: 5 }, '0:new:2': { room: 'b', fx: 0.5, fy: 0, w: 3 }, '0:main': { room: 'a', fx: 0.5, fy: 1 } } };
    const plan = buildCustomPlan(cleanDesign(design, 30, 50), { ...plot, floors: 'G', unit: 'ft', bhk: 1 });
    const fp = plan.candidate.floors[0];
    assert.deepEqual(fp.windows.map((w) => [w.key, w.width]), [['new:1', 5], ['new:2', 3]], facing);
    assert.ok(windowSpot(fp, 'a'));
    const scene = adaptFloorPlanTo3D(plan.candidate);
    const v = validate3DSceneData(scene, plan.candidate);
    assert.ok(v.valid ?? v.ok, JSON.stringify(v.errors));
    if (facing === 'east') assert.ok(new HouseBuilder(scene, models, { detail: 1.5, light: { cells: 1e5, rays: 4 } }).house().manifest);
  }
  const lost = { v: 1, setbacks: { front: 0, rear: 0, left: 0, right: 0 }, rooms: [{ id: 'a', type: 'living', floor: 0, pts: rectPoints(4, 20, 14, 14) }], openings: { '0:new:1': { room: 'a', fx: 0.5, fy: 0.5, w: 4 } } };
  assert.match(buildCustomPlan(lost, { ...PLOT, floors: 'G', unit: 'ft' }).problems.map((p) => p.text).join(), /window of .* has no free outer wall/);
});
