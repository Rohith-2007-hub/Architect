/** Viewer controls, field of view, house walkthrough, size of the house on screen, ceiling height and room sizes. */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import * as THREE from '../src/vendor/three/three.module.js';
import { generateFloorPlans } from '../src/engine/floorPlanEngine.js';
import { STAIR_CONFIG } from '../src/engine/config/floorBhkConfig.js';
import { formatDims } from '../src/engine/config/units.js';
import { ARCH_CONSTANTS_FT, adaptFloorPlanTo3D } from '../src/viewer3d/floorPlanDataAdapter.js';
import { CameraController, FOV, houseOutline, houseView } from '../src/viewer3d/cameraController.js';
import { CinematicPreview, TOUR } from '../src/viewer3d/cinematicPreview.js';
import { HouseBuilder } from '../src/viewer3d/webhouse/houseBuilder.js';
import { cleanBrief } from '../src/engine/planner/brief.js';
import { planHouse } from '../src/engine/planner/index.js';
import { buildingBoxFor } from '../src/viewer3d/gltfHouseLoader.js';
import { LEVELS, PictureLoad, firstLevel } from '../src/viewer3d/pictureLoad.js';
import { clearSpot, roomSizeText } from '../src/viewer3d/roomLabels.js';

const base = { unit: 'ft', buildingType: 'individual', parking: 'single_car', hasPooja: true, hasDrawing: true };
const PLANS = [
  { plotWidth: 30, plotLength: 50, facing: 'north', floors: 'G', bhk: 2 },
  { plotWidth: 40, plotLength: 60, facing: 'east', floors: 'G+1', bhk: 4 },
  { plotWidth: 40, plotLength: 60, facing: 'south', floors: 'G+2', bhk: 6 },
].map((p) => {
  const plan = generateFloorPlans({ ...base, ...p }).candidates[0];
  const before = JSON.stringify(plan.floors);
  const scene = adaptFloorPlanTo3D(plan);
  assert.equal(JSON.stringify(plan.floors), before, 'Making the 3D scene must not touch the plan');
  return { plan, scene };
});

const cameraStub = () => {
  const persp = new THREE.PerspectiveCamera(FOV.initial, 1.7, 0.35, 180);
  persp.position.set(14, 9, 12);
  return {
    persp, active: persp, aspect: 1.7, controls: { target: new THREE.Vector3(0, 3, 0) },
    place({ position, target }) {
      persp.position.copy(position);
      this.controls.target.copy(target);
    },
  };
};

test('The viewer offers no quality, Picture or Whole house controls', () => {
  const ui = fs.readFileSync(new URL('../src/viewer3d/viewerUI.js', import.meta.url), 'utf8');
  for (const gone of ['data-quality', 'Picture quality', '>Picture<', '>Whole house<', '>Fast<', '>Balanced<', '>Best<', 'v3dPreviewBtn', 'v3dFit', 'v3dReset']) {
    assert.ok(!ui.includes(gone), `${gone} must be gone`);
  }
  for (const kept of ['Play Walkthrough', 'Pause Walkthrough', 'Replay Walkthrough', 'Field of View (FOV)']) assert.ok(ui.includes(kept), kept);
});

test('The field of view stays between 75 and 85 degrees and never moves the camera', () => {
  assert.deepEqual({ ...FOV }, { min: 75, max: 85, initial: 80 });
  const persp = new THREE.PerspectiveCamera(80, 1.6, 0.35, 180);
  persp.position.set(5, 6, 7);
  const set = (v) => CameraController.prototype.setFov.call({ persp }, v);
  for (const [asked, got] of [[60, 75], [77.5, 77.5], [99, 85], [80, 80]]) {
    set(asked);
    assert.equal(persp.fov, got);
    assert.ok(Math.abs(persp.projectionMatrix.elements[5] - 1 / Math.tan((got * Math.PI) / 360)) < 1e-9);
  }
  assert.deepEqual(persp.position.toArray(), [5, 6, 7]);
});

test('3D ceilings are 5 to 8 per cent higher everywhere while the plan keeps its storey height', () => {
  assert.equal(STAIR_CONFIG.floorToFloorHeight, 10);
  const rise = ARCH_CONSTANTS_FT.clearWallHeight / 9.5;
  assert.ok(rise >= 1.05 && rise <= 1.08, `rise ${rise}`);
  assert.equal(ARCH_CONSTANTS_FT.floorToFloor, ARCH_CONSTANTS_FT.clearWallHeight + ARCH_CONSTANTS_FT.slabThickness);
  for (const { scene } of PLANS) {
    for (const fl of scene.floors) {
      for (const r of fl.rooms) if (r.type !== 'open_terrace') assert.equal(r.wallHeightFt, ARCH_CONSTANTS_FT.clearWallHeight, r.name);
    }
  }
});

test('Room labels carry the sizes of the plan and stand inside their room', () => {
  for (const { plan, scene } of PLANS) {
    scene.floors.forEach((fl, i) => {
      for (const r of fl.rooms) {
        const at = clearSpot(r);
        assert.ok(r.parts.some(({ bounds: b }) => at.x > b.minXM && at.x < b.maxXM && at.z > b.minZM && at.z < b.maxZM), r.name);
        if (r.type === 'open_terrace') continue;
        const drawn = plan.floors[i].rooms.map((p) => formatDims(p.w, p.h, 'ft'));
        assert.ok(drawn.includes(roomSizeText(r, 'ft').split(' (')[0]), `${r.name}: ${roomSizeText(r, 'ft')}`);
      }
    });
  }
});

test('A larger plot is shown larger, and the house stays on the screen', () => {
  for (const aspect of [1.6, 0.5]) {
    const perWall = [];
    for (const [plotWidth, plotLength, floors, bhk] of [[25, 40, 'G', 2], [30, 50, 'G', 2], [40, 60, 'G', 3], [45, 70, 'G', 3]]) {
      const plan = generateFloorPlans({ ...base, hasDrawing: false, hasPooja: false, parking: plotWidth < 30 ? 'bike' : 'single_car', plotWidth, plotLength, facing: 'east', floors, bhk }).candidates[0];
      const scene = adaptFloorPlanTo3D(plan);
      const house = buildingBoxFor(scene);
      const cam = Object.assign(Object.create(CameraController.prototype), { persp: new THREE.PerspectiveCamera(FOV.initial, aspect, 0.35, 180), aspect });
      const v = houseView(scene, aspect);
      const polar = Math.atan2(Math.hypot(v.sideFactor, v.frontFactor), v.elevFactor);
      const { position, target } = cam.poseForDirection(house, scene.facing, v.azimuth, polar, { ...v, points: houseOutline(scene, house) });
      cam.persp.position.copy(position);
      cam.persp.lookAt(target);
      cam.persp.updateMatrixWorld(true);
      const e = scene.envelope.outerBounds;
      const middle = new THREE.Vector3((e.minXM + e.maxXM) / 2, 2, (e.minZM + e.maxZM) / 2);
      const depth = -middle.clone().applyMatrix4(cam.persp.matrixWorldInverse).z;
      perWall.push(depth / Math.sqrt(plotWidth * plotLength)); // the same for all plots when each just fills the screen
      for (const x of [e.minXM, e.maxXM]) {
        for (const z of [e.minZM, e.maxZM]) {
          const at = new THREE.Vector3(x, scene.envelope.totalHeightM, z).project(cam.persp);
          assert.ok(Math.abs(at.x) < 1.03 && Math.abs(at.y) < 1.03, `${plotWidth}x${plotLength} roof corner ${at.x.toFixed(2)}, ${at.y.toFixed(2)}`);
        }
      }
    }
    for (let i = 1; i < perWall.length; i++) assert.ok(perWall[i] < perWall[i - 1] * 0.99, `plot ${i} at ${aspect}: ${perWall.map((p) => p.toFixed(3))}`);
  }
});

const turnBetween = (a, b) => THREE.MathUtils.radToDeg(a.angleTo(b));
const lookOf = (camera) => camera.controls.target.clone().sub(camera.persp.position).normalize();

/** Rooms one goes into; halls and passages are walked through, terraces and stairs as well. */
const SHOWN = /living|lounge|bed|bath|kitchen|dining|drawing|pooja|utility|store/;
const planned = (category, own, more) => {
  const { brief } = cleanBrief({ category, plotWidth: 40, plotLength: 60, facing: 'south', car: true, vastu: 'prefer', [category]: own, ...more });
  return { scene: adaptFloorPlanTo3D(planHouse(brief).options[0].candidate) };
};

test('The walkthrough goes in at the front door and into every room of every floor in one smooth move', () => {
  const houses = [
    ...PLANS,
    planned('duplex', { bedrooms: 3, attached: 'master', dining: true, pooja: true }, { floors: 'G+1' }),
    planned('rental', { floors: [[2], [2], [1, 1]].map((list) => ({ homes: list.map((bhk) => ({ use: 'rent', bhk })) })) }, { floors: 'G+2' }),
  ];
  for (const { scene } of houses) {
    const camera = cameraStub();
    const seen = [];
    let opened = 0;
    const house = new HouseBuilder(scene).house().manifest;
    const cine = new CinematicPreview(camera, buildingBoxFor(scene), scene, { house, onPlace: (r) => r && seen.push(r), onOpen: () => { opened += 1; } });
    cine.replay();
    const { track, route } = cine;
    const rooms = scene.floors.flatMap((f) => f.rooms).filter((r) => SHOWN.test(r.type));
    assert.deepEqual(rooms.filter((r) => !route.stops.some((s) => s.room === r)).map((r) => `${r.floorIndex} ${r.name}`), [], 'rooms left out');
    assert.equal(route.top, scene.floors.at(-1));
    assert.ok(track.seconds > 19 && track.seconds < 30 + rooms.length * 6, `${track.seconds} s for ${rooms.length} rooms`);
    // Through the real front door, at eye height.
    const door = scene.mainEntrance;
    let nearest = 9;
    let last = camera.persp.position.clone();
    let look = lookOf(camera);
    for (let t = 1 / 60; cine.playing && t < 300; t += 1 / 60) {
      cine.update(1 / 60);
      const { position } = camera.persp;
      const indoors = t > TOUR.arrive + 0.5 && t < track.open;
      if (t < TOUR.arrive + 1) nearest = Math.min(nearest, Math.hypot(position.x - door.cxM, position.z - door.czM));
      if (t < 1 && cine.fade > 0.9) { // the picture is covered while the camera takes its first place
        last = position.clone();
        look = lookOf(camera);
        continue;
      }
      assert.ok(position.distanceTo(last) * 60 < (indoors ? 3.2 : 16), `speed at ${t.toFixed(1)}: ${position.distanceTo(last) * 60}`);
      assert.ok(turnBetween(lookOf(camera), look) * 60 < 110, `turn at ${t.toFixed(1)}: ${turnBetween(lookOf(camera), look) * 60}`);
      if (indoors) {
        if (Math.round(t * 60) % 6 === 0) {
          const near = route.points.reduce((a, p) => {
            const d = Math.hypot(p.x - position.x, p.z - position.z, p.y + 1.6 - position.y);
            return d < a.d ? { d, y: p.y } : a;
          }, { d: Infinity });
          assert.ok(route.clearance(position.x, position.z, near.y, true) > 0.05, `at a wall or furniture at ${t.toFixed(1)}`);
          const eye = position.y - near.y;
          assert.ok(eye > 1.1 && eye < 2.6, `eye height ${eye} at ${t.toFixed(1)}`); // the step down to the garden is smoothed out
        }
      }
      last = position.clone();
      look = lookOf(camera);
    }
    assert.equal(cine.state, 'ended');
    assert.ok(nearest < 0.3, `passes the door at ${nearest} m`);
    assert.equal(opened, 1);
    assert.ok(seen.some((r) => r.type === 'living') && scene.floors.every((f) => seen.some((r) => f.rooms.includes(r) && /bed/.test(r.type))), seen.map((r) => r.name).join());
    // It ends above the open house, all of it in view.
    camera.persp.lookAt(camera.controls.target);
    camera.persp.updateMatrixWorld(true);
    const e = scene.envelope.outerBounds;
    for (const x of [e.minXM, e.maxXM]) {
      for (const z of [e.minZM, e.maxZM]) {
        const at = new THREE.Vector3(x, scene.floors[0].baseElevM, z).project(camera.persp);
        assert.ok(Math.abs(at.x) < 1 && Math.abs(at.y) < 1);
      }
    }
  }
});

test('Pause keeps the place, a grab stops at once, and Replay starts again', () => {
  const camera = cameraStub();
  const states = [];
  const { scene } = PLANS[0];
  const cine = new CinematicPreview(camera, buildingBoxFor(scene), scene, { onState: (s) => states.push(s) });
  const run = (s) => { for (let t = 0; t < s; t += 1 / 60) cine.update(1 / 60); };
  cine.play();
  run(1);
  const start = camera.persp.position.clone();
  run(8);
  cine.pause();
  run(1.5);
  const held = camera.persp.position.clone();
  const { progress } = cine;
  run(2);
  assert.ok(held.equals(camera.persp.position));
  cine.play();
  run(0.2);
  assert.ok(camera.persp.position.distanceTo(held) < 0.5, 'Goes on from the same place');
  assert.ok(cine.progress >= progress);
  cine.pause(true);
  held.copy(camera.persp.position);
  run(1);
  assert.ok(held.equals(camera.persp.position));
  cine.replay();
  assert.ok(cine.progress < 0.02);
  run(1);
  assert.ok(camera.persp.position.distanceTo(start) < 0.5, 'Replay begins where the first round began');
  cine.stop();
  assert.deepEqual(states, ['playing', 'paused', 'playing', 'paused', 'playing', 'idle']);
});

test('The picture gets lighter on a slow device, finer again on a fast one, and never swings back and forth', () => {
  const pc = { mobile: false, memoryGB: 8, cores: 8, maxTexture: 16384, dpr: 2, pixels: 1366 * 768 };
  assert.equal(firstLevel(pc), 0);
  assert.equal(firstLevel({ ...pc, memoryGB: null, cores: null }), 0, 'Unknown is not the same as weak');
  assert.equal(firstLevel({ ...pc, memoryGB: 2 }), 2);
  assert.equal(firstLevel({ ...pc, pixels: 3840 * 2160 }), 1);
  assert.equal(firstLevel({ ...pc, mobile: true, memoryGB: 4, pixels: 390 * 800 }), 1);
  assert.equal(firstLevel({ ...pc, maxTexture: 2048 }), 3);

  const calls = [];
  const load = new PictureLoad(pc, (s, level) => calls.push(level));
  // `beat`: how long an empty frame takes, which is what the viewer tries before it lowers anything.
  const feed = (l, ms, seconds, { climb, beat = 16.7 } = {}) => {
    for (let t = 0; t < seconds * 1000; t += ms) {
      if (l.asking) l.hear(beat);
      else l.measure(ms, climb);
    }
  };
  const draw = (ms, seconds) => feed(load, ms, seconds);
  draw(16.7, 30);
  assert.deepEqual(calls, []);
  // A picture with fewer points is drawn faster, as on a weak graphics chip.
  const weak = (l, ms, seconds, beat) => { for (let t = 0; t < seconds; t += 0.5) feed(l, ms * [1, 0.7, 0.55, 0.45, 0.3][l.level], 0.5, { beat }); };
  weak(load, 120, 60);
  assert.equal(load.level, 3, 'The coarsest picture is only for computers without a graphics chip');
  draw(16.7, 120);
  assert.equal(load.level, 3, 'A level that was too heavy is not tried again');

  const jerky = new PictureLoad(pc, () => {});
  weak(jerky, 70, 60);
  assert.equal(jerky.level, 2, 'Never coarser than the screen while it still moves');

  // A browser that saves battery shows 30 pictures a second, whatever is drawn.
  for (const device of [pc, { ...pc, mobile: true, dpr: 3, pixels: 390 * 760 }]) {
    const saving = new PictureLoad(device, () => assert.fail('the picture must stay sharp'));
    feed(saving, 33.4, 120, { beat: 33.4 });
    assert.equal(saving.level, 0);
    feed(saving, 16.7, 20);
    assert.ok(saving.beat < 17, 'with the charger back in, the usual pace is expected again');
  }
  const both = new PictureLoad(pc, () => {});
  weak(both, 66.8, 60, 33.4);
  assert.ok(both.level > 0, 'really slow is still noticed while saving battery');
  const work = new PictureLoad(pc, () => {});
  feed(work, 90, 60);
  assert.equal(work.level, 0, 'a coarser picture that is no faster is taken back');
  const busy = new PictureLoad(pc, () => {});
  feed(busy, 48, 60, { beat: 50 });
  assert.equal(busy.level, 0, 'a page busy with other work is not made blurry');

  const crawl = new PictureLoad(pc, () => {});
  weak(crawl, 1200, 90);
  assert.equal(crawl.level, 3, 'Two pictures a second is a slow device, not a pause');
  const paused = new PictureLoad(pc, () => {});
  for (let i = 0; i < 900; i++) paused.measure(i % 90 === 0 ? 2000 : 16.7);
  assert.equal(paused.level, 0);
  assert.equal(firstLevel({ ...pc, noChip: true }), LEVELS.length - 1);

  const noChip = new PictureLoad({ ...pc, noChip: true }, () => {});
  assert.equal(noChip.level, LEVELS.length - 1);
  const phone = new PictureLoad({ ...pc, mobile: true, dpr: 3, pixels: 390 * 760 }, () => {});
  assert.ok(phone.ratio > 2 && phone.full >= 2.5, 'phones get a finer picture');

  const guess = new PictureLoad({ ...pc, memoryGB: 2 }, () => {});
  for (let t = 0; t < 40000; t += 16.7) guess.measure(16.7, false);
  assert.equal(guess.level, 2, 'Nothing changes during a walkthrough');
  for (let t = 0; t < 40000; t += 16.7) guess.measure(16.7, true);
  assert.equal(guess.level, 0);
  assert.equal(new PictureLoad({ ...pc, dpr: 1 }, () => {}).ratio, 1);
});
