/** Ready plans, links that share a plan, and the lists in the builder's PDF. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { buildCustomPlan } from '../src/engine/custom/plan.js';
import { generateFloorPlans } from '../src/engine/floorPlanEngine.js';
import { applyModificationProposal } from '../src/engine/modificationPlanner.js';
import { openingSchedule, roomSchedule } from '../src/engine/schedules.js';
import { builderLists, planSheets } from '../src/ui/builderPdf.js';
import { buildPdf } from '../src/ui/exportUtils.js';
import { adaptFloorPlanTo3D } from '../src/viewer3d/floorPlanDataAdapter.js';
import { validate3DSceneData } from '../src/viewer3d/geometryValidator3d.js';
import { READY_PLANS, readyPlan } from '../src/web/readyPlans.js';
import { packPlan, unpackPlan } from '../src/web/shareLink.js';

const drawn = new Map(READY_PLANS.map((p) => [p.id, generateFloorPlans(p.input)]));
const shown = (p) => drawn.get(p.id).candidates[p.option];
const code = (data) => deflateRawSync(JSON.stringify(data)).toString('base64url');
const room = (id, type, x, y, w, h, more = {}) => ({ id, type, floor: 0, pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], ...more });
const design = {
  v: 1, setbacks: { front: 5, rear: 3, left: 2, right: 2 }, openings: {},
  rooms: [room('a1', 'living', 3, 30, 14, 14), room('a2', 'kitchen', 17, 30, 9, 10), room('a3', 'master_bedroom', 3, 18, 14, 12, { name: 'Grandma' })],
};
const ownInput = { unit: 'ft', plotWidth: 30, plotLength: 50, facing: 'east', floors: 'G', buildingType: 'individual', bhk: 1 };

test('there are nine ready plans, and each is a sound house in 2D and in 3D', () => {
  assert.equal(READY_PLANS.length, 9);
  assert.equal(new Set(READY_PLANS.map((p) => p.id)).size, 9);
  for (const size of ['30x40', '30x50', '40x60']) for (const f of ['east', 'north', 'west']) assert.ok(readyPlan(`${size}-${f}`), `${size}-${f}`);
  assert.equal(readyPlan('30x40-south'), null);
  assert.equal(readyPlan(null), null);
  for (const p of READY_PLANS) {
    const c = shown(p);
    assert.ok(c?.hardPassed, p.id);
    const { valid, errors } = validate3DSceneData(adaptFloorPlanTo3D(c), c);
    assert.ok(valid, `${p.id}: ${errors}`);
  }
});

test('the pictures of the ready plans show the plans that open', () => {
  for (const p of READY_PLANS) {
    const svg = fs.readFileSync(new URL(`../assets/site/plans/${p.id}.svg`, import.meta.url), 'utf8');
    const inside = planSheets(shown(p), 'ft', {}, { marks: [] })[0].svg;
    const labels = (s) => [...s.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    const inSheet = new Set(labels(inside));
    const missing = labels(svg).filter((t) => !inSheet.has(t));
    assert.deepEqual(missing, [], `${p.id}: run node scripts/make-ready-plans.mjs`);
  }
});

test('a shared link gives the same plan again', async () => {
  const p = readyPlan('30x50-west');
  const link = await packPlan({ input: { ...p.input, name: 'Asha', email: 'a@example.test' }, option: p.option });
  assert.match(link, /^[\w-]+$/);
  assert.ok(link.length < 400, `${link.length} letters`);
  const back = await unpackPlan(link);
  assert.deepEqual(back, { input: { ...p.input }, option: p.option });
  assert.deepEqual(generateFloorPlans(back.input).candidates[back.option].floors, shown(p).floors);

  const own = await unpackPlan(await packPlan({ input: { ...ownInput, design } }));
  assert.equal(own.input.design.rooms[2].name, 'Grandma');
  assert.deepEqual(buildCustomPlan(own.input.design, own.input).candidate.floors, buildCustomPlan(design, ownInput).candidate.floors);

  const metres = await unpackPlan(await packPlan({ input: { ...ownInput, unit: 'm', plotWidth: 9.144, plotLength: 15.24, design } }));
  assert.ok(Math.abs(metres.input.plotWidth - 30) < 0.01, 'a hand-drawn house is kept in feet');
});

test('a plan the assistant changed can be drawn again from its details', async () => {
  const p = readyPlan('30x50-east');
  const got = applyModificationProposal({ currentInput: p.input, currentCandidate: shown(p), modifications: [{ action: 'improve_ventilation', target: 'kitchen' }] });
  assert.ok(got.applied, got.reason);
  const back = await unpackPlan(await packPlan({ input: got.updatedInput }));
  assert.ok(back.input.aiPreferences.maximizeVentilation);
  assert.deepEqual(generateFloorPlans(back.input).candidates[0].floors, got.result.candidates[0].floors);
});

test('a broken or harmful link is refused', async () => {
  const good = { v: 1, input: { ...ownInput, design }, option: 0 };
  assert.ok(await unpackPlan(code(good)));
  const withInput = (more) => code({ ...good, input: { ...good.input, ...more } });
  const bad = {
    nothing: '', short: 'abc', noise: 'abcdefghijk', 'not letters': '<script>alert(1)</script>', 'too long': 'a'.repeat(30000),
    'cut in half': code(good).slice(0, 60),
    'a huge file in a small link': deflateRawSync(Buffer.alloc(5e6, 32)).toString('base64url'),
    'other version': code({ ...good, v: 2 }), 'no details': code({ v: 1 }), list: code([]), 'null': code(null),
    'odd unit': withInput({ unit: 'px' }), 'odd side': withInput({ facing: '<b>' }), 'odd floors': withInput({ floors: 'G+9' }),
    'huge plot': withInput({ plotWidth: 900 }), 'no plot': withInput({ plotLength: null }),
    'odd room': withInput({ design: { ...design, rooms: [room('a1', 'pool_of_fire', 3, 30, 14, 14)] } }),
    'no rooms': withInput({ design: { ...design, rooms: [] } }),
  };
  for (const [what, c] of Object.entries(bad)) assert.equal(await unpackPlan(c), null, what);
  const named = await unpackPlan(withInput({ design: { ...design, rooms: [room('a1', 'living', 3, 30, 14, 14, { name: '<img src=x>' })] } }));
  assert.doesNotMatch(JSON.stringify(named), /[<>]/);
});

test('every door and window is counted once and marked on its plan', () => {
  for (const p of READY_PLANS) {
    const c = shown(p);
    const { rows, marks } = openingSchedule(c);
    c.floors.forEach((f, i) => {
      const all = [...f.connectivity.doors.filter((d) => d.kind !== 'open_arch'), ...f.windows];
      assert.equal(rows.reduce((s, r) => s + r.counts[i], 0), all.length, `${p.id} floor ${i}`);
      for (const o of all) assert.equal(rows.find((r) => r.mark === marks[i].get(o.id)).widthFt, Math.round(o.width * 12) / 12);
    });
    assert.equal(new Set(rows.map((r) => r.mark)).size, rows.length);
    assert.equal(rows.filter((r) => r.mark === 'MD').reduce((s, r) => s + r.total, 0), 1, 'one main door');
  }
});

test('the PDF begins with two plan pages, even for one floor, and then has the lists', () => {
  const two = shown(readyPlan('30x40-north'));
  assert.deepEqual(planSheets(two, 'ft').map((s) => s.title), ['Ground Floor plan', 'First Floor plan']);
  const { candidate: one } = buildCustomPlan(design, ownInput);
  const sheets = planSheets(one, 'ft');
  assert.equal(sheets.length, 2);
  assert.notEqual(sheets[0].svg, sheets[1].svg);

  for (const [c, unit] of [[two, 'ft'], [one, 'ft'], [one, 'm']]) {
    const pages = builderLists(c, unit).map((p) => ({ ...p, body: p.ops.join('\n') }));
    const pdf = new TextDecoder('latin1').decode(buildPdf(pages, 'Made for a test'));
    for (const part of ['Rooms', 'Doors and windows', 'Materials and cost', 'Before you build', 'Cement']) assert.ok(pdf.includes(part), part);
    assert.doesNotMatch(pdf, /undefined|NaN|null|\[object/);
    for (const f of c.floors) for (const r of roomSchedule(c, f, unit)) assert.ok(pdf.includes(r.area), r.name);
    // Nothing is drawn below the footer or above the title.
    for (const m of pages.flatMap((p) => [...p.body.matchAll(/ ([\d.-]+) Td/g)])) assert.ok(Number(m[1]) > 40 && Number(m[1]) < 770, m[1]);
  }
});
