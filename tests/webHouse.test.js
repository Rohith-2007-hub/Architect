/** The 3D house that a phone or computer builds by itself, with no Blender anywhere. */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';

import { generateFloorPlans } from '../src/engine/floorPlanEngine.js';
import { adaptFloorPlanTo3D } from '../src/viewer3d/floorPlanDataAdapter.js';
import { HouseBuilder } from '../src/viewer3d/webhouse/houseBuilder.js';
import { TEXTURES } from '../src/viewer3d/webhouse/houseRules.js';
import { BlenderExecutableManager } from '../src/server/blender/blenderExecutableManager.js';
import { createAppServer } from '../server.js';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url));
const file = read('assets/models/web/models.bin');
const models = file.buffer.slice(file.byteOffset, file.byteOffset + file.length);

const PLANS = [
  { plotWidth: 30, plotLength: 50, facing: 'north', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false },
  { plotWidth: 40, plotLength: 65, facing: 'west', floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false },
  { plotWidth: 55, plotLength: 70, facing: 'south', floors: 'G+2', bhk: 9, parking: 'single_car', hasPooja: true, hasDrawing: true },
  { plotWidth: 25, plotLength: 40, facing: 'east', floors: 'G', bhk: 2, parking: 'bike', hasPooja: false, hasDrawing: false },
];
const sceneFor = (cfg) => adaptFloorPlanTo3D(generateFloorPlans({ unit: 'ft', buildingType: 'individual', ...cfg }).candidates[0]);

function checkModel(model, moving, label) {
  const names = new Set(model.nodes.map((n) => n.name));
  for (const n of moving) assert.ok(names.has(n), `${label}: ${n} cannot move`);
  assert.ok(model.meshes.length < 500, `${label}: too many pieces to draw`);
  let bright = 0;
  for (const m of model.meshes) {
    const count = m.p.length / 3;
    assert.ok(count > 0 && m.idx.length % 3 === 0, `${label}: ${m.name} is empty`);
    assert.ok(m.p.every(Number.isFinite) && m.uv.every(Number.isFinite), `${label}: ${m.name} has a broken shape`);
    assert.ok(m.idx.every((i) => i < count), `${label}: ${m.name} points outside itself`);
    assert.ok(model.materials[m.mat], `${label}: ${m.mat} is missing`);
    if (m.light?.some((v, i) => i % 4 === 0 && v > 6000)) bright++;
  }
  assert.ok(bright > model.meshes.length * 0.5, `${label}: the house is dark`);
}

for (const cfg of PLANS) {
  const label = `${cfg.plotWidth}x${cfg.plotLength} ${cfg.facing} ${cfg.floors}`;
  test(`House built without Blender: ${label}`, () => {
    const scene = sceneFor(cfg);
    const builder = new HouseBuilder(scene, models, { detail: 1.5, light: { cells: 4e5, rays: 8 } });
    const { manifest, model } = builder.house();
    assert.equal(manifest.lighting, 'baked-v1');
    assert.equal(manifest.floors.length, scene.floors.length);
    assert.equal(manifest.rooms.length, scene.allRooms.length);
    assert.ok(manifest.doors.length >= 4 && manifest.windows.length >= 4 && manifest.colliders.length > 10);
    checkModel(model, [...manifest.doors, ...manifest.windows].map((d) => d.nodeName), label);
    for (const fl of manifest.floors) for (const part of ['floor_', 'furniture_f']) assert.ok(model.nodes.some((n) => n.name === part + fl.floorIndex), `${label}: no ${part}${fl.floorIndex}`);
    for (const rm of manifest.rooms) {
      const { info, model: own } = builder.room(rm.id);
      checkModel(own, [...info.wallEntries, ...info.doors, ...info.windows].map((d) => d.nodeName), `${label} ${rm.name}`);
    }
  });
}

test('Rules and pictures used in the browser match the ones Blender uses', () => {
  const script = read('scripts/house_to_web.py').toString('utf8');
  const modules = script.match(/^MODULES = .*?^[\]})]/ms)[0].match(/\b[a-z]+_[a-z_]+\b|"[a-z]+"/g).map((m) => m.replaceAll('"', ''));
  const files = [...new Set(modules)].filter((m) => fs.existsSync(new URL(`../blender/${m}.py`, import.meta.url)));
  const hash = crypto.createHash('sha256');
  for (const f of [...files.map((m) => `blender/${m}.py`), 'scripts/house_to_web.py']) hash.update(read(f).toString('latin1').replaceAll('\r\n', '\n'), 'latin1');
  const rules = read('src/viewer3d/webhouse/houseRules.js').toString('utf8');
  assert.ok(rules.includes(`// source ${hash.digest('hex').slice(0, 16)}`), 'blender/ has changed: run  python scripts/house_to_web.py');
  for (const maps of Object.values(TEXTURES)) for (const url of Object.values(maps)) assert.ok(fs.existsSync(new URL(`..${url}`, import.meta.url)), url);
});

test('A server without Blender hands out what the browser needs, keeps source files private and never mentions installing', async () => {
  const blenderManager = new BlenderExecutableManager({ BLENDER_EXECUTABLE: '/nowhere/blender' });
  const server = createAppServer({ rootDir: process.cwd(), blenderManager });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const status = async (p) => (await fetch(base + p)).status;
    for (const p of ['/assets/models/web/models.bin', '/assets/textures/oak_wood_albedo.jpg', '/assets/textures/hd/art_0_albedo.jpg', '/src/viewer3d/webhouse/houseWorker.js']) assert.equal(await status(p), 200, p);
    for (const p of ['/assets/models/decor.blend', '/assets/models/soft_goods.npz', '/assets/textures/oak_wood_albedo.png', '/assets/models/web/', '/assets/textures/hd/..%2f..%2f..%2f.env', '/blender/shapes.py', '/scripts/house_to_web.py']) assert.notEqual(await status(p), 200, p);
    const { roomsById, allRooms, ...sceneData } = sceneFor({ ...PLANS[0], plotWidth: 31, plotLength: 53 });
    const res = await fetch(`${base}/api/3d/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sceneData }) });
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.status, 'unavailable');
    assert.doesNotMatch(JSON.stringify(body), /blender|install/i);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
    server.dispose();
  }
});
