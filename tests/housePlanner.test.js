/** "Plan My House": answers become checked plans for individual, rental and duplex houses. */

import test from 'node:test';
import assert from 'node:assert/strict';

import { cleanDesign } from '../src/engine/custom/design.js';
import { buildCustomPlan } from '../src/engine/custom/plan.js';
import { rectPoints } from '../src/engine/custom/shapes.js';

const FACINGS = ['north', 'south', 'east', 'west'];
const room = (id, type, floor, x, y, w, h, more = {}) => ({ id, type, floor, pts: rectPoints(x, y, w, h), ...more });
const design = (rooms, more = {}) => ({ v: 1, setbacks: { front: 5, rear: 3, left: 2, right: 2 }, rooms, openings: {}, ...more });
const homeOf = (fp, id) => fp.rooms.find((r) => r.id === id)?.unit || 0;
/** Doors and openings that lead from one home straight into another. */
const leaks = (fp) => fp.connectivity.doors.filter((d) => d.roomA && d.roomB && homeOf(fp, d.roomA) && homeOf(fp, d.roomB) && homeOf(fp, d.roomA) !== homeOf(fp, d.roomB));

test('Two homes side by side have a wall between them and a way in each', () => {
  const d = design([
    room('a1', 'living', 0, 3, 20, 13, 14, { unit: 1 }), room('a2', 'other_bedroom', 0, 3, 8, 13, 11.625, { unit: 1 }),
    room('b1', 'living', 0, 16.375, 20, 13, 14, { unit: 2 }), room('b2', 'other_bedroom', 0, 16.375, 8, 13, 11.625, { unit: 2 }),
  ]);
  for (const facing of FACINGS) {
    const { candidate, problems } = buildCustomPlan(d, { facing, plotWidth: 33, plotLength: 42, floors: 'G', unit: 'ft', bhk: 2 });
    const [fp] = candidate.floors;
    assert.deepEqual(leaks(fp), []);
    const ways = fp.connectivity.doors.filter((x) => !x.roomB && !x.isPorchGap);
    assert.deepEqual([...new Set(ways.map((x) => homeOf(fp, x.roomA)))].sort(), [1, 2], facing);
    assert.deepEqual(problems.filter((p) => /^(reach|main|over|plot)/.test(p.id)), []);
  }
});

test('Homes upstairs are entered from the lobby at the stairs', () => {
  const d = design([
    room('g', 'living', 0, 3, 8, 27, 20),
    room('s', 'stairs', 0, 13, 28.75, 7, 10.5),
    room('l', 'passage', 1, 3, 24, 27, 4),
    room('a1', 'living', 1, 3, 8, 13.3, 15.625, { unit: 1 }), room('b1', 'living', 1, 16.675, 8, 13.325, 15.625, { unit: 2 }),
  ], { stairs: 'outside' });
  const { candidate, problems } = buildCustomPlan(d, { facing: 'north', plotWidth: 33, plotLength: 45, floors: 'G+1', unit: 'ft', bhk: 2 });
  const up = candidate.floors[1];
  assert.equal(candidate.externalStair.isInside, false);
  assert.deepEqual(leaks(up), []);
  assert.ok(up.connectivity.upperStairDoor);
  for (const u of [1, 2]) {
    const door = up.connectivity.doors.filter((x) => [x.roomA, x.roomB].some((id) => homeOf(up, id) === u) && x.roomA && x.roomB);
    assert.equal(door.length, 1);
    assert.equal(door[0].kind, 'door');
  }
  assert.deepEqual(problems.filter((p) => /^(reach|land|over|plot)/.test(p.id)), []);
});

test('The saved form keeps the home of a room and the place of the stairs, and nothing odd', () => {
  const d = design([room('a1', 'living', 0, 3, 8, 13, 15, { unit: 2 })], { stairs: 'inside' });
  assert.deepEqual(cleanDesign(d, 40, 50), d);
  assert.equal(cleanDesign(design([room('a1', 'living', 0, 3, 8, 13, 15, { unit: 99 })]), 40, 50), null);
  assert.equal(cleanDesign({ ...d, stairs: 'sideways' }, 40, 50), null);
});

// --- The guided planner ---

const { cleanBrief } = await import('../src/engine/planner/brief.js');
const { planHouse } = await import('../src/engine/planner/index.js');
const { CATEGORIES } = await import('../src/engine/planner/categories/index.js');
const { boxOf } = await import('../src/engine/custom/shapes.js');
const { poojaByBath } = await import('../src/engine/custom/poojaPlace.js');

const family = (more = {}) => ({ bedrooms: 2, attached: 'master', dining: true, ...more });
const homes = (...list) => ({ homes: list.map((bhk) => ({ use: 'rent', bhk })) });
const ask = (category, plotWidth, plotLength, floors, own, more = {}) => ({ category, plotWidth, plotLength, floors, facing: 'east', car: false, vastu: 'prefer', [category]: own, ...more });

test('the brief keeps only the answers of the chosen category', () => {
  const { brief, errors } = cleanBrief({ ...ask('individual', 30, 50, 'G', { bhk: 2 }), rental: { floors: [homes(1)] }, junk: 1 });
  assert.deepEqual(errors, []);
  assert.equal(brief.rental, undefined);
  assert.equal(brief.junk, undefined);
});

test('wrong answers are named with the step they belong to', () => {
  const big = cleanBrief(ask('duplex', 20, 30, 'G+1', family(), { sizes: { master: { w: 22, h: 22 } } }));
  assert.match(big.errors[0].message, /^Master bedroom of 22 × 22 feet is bigger/);
  assert.equal(big.errors[0].step, 'rooms');
  assert.match(cleanBrief(ask('duplex', 30, 50, 'G+1', family({ bedrooms: 3, split: [1, 1] }))).errors[0].message, /add up to 3/);
  for (const junk of [null, [], 'x', 5, { category: '__proto__' }, { category: 'rental', plotWidth: 'NaN', floors: 'G', rental: { floors: 'x' } }]) assert.ok(cleanBrief(junk).errors.length > 0);
});

test('every floor gets the bedrooms and bathrooms that were asked for', () => {
  for (const bedrooms of [1, 2, 3, 4, 5]) {
    const { brief } = cleanBrief(ask('duplex', 40, 60, 'G+1', family({ bedrooms, attached: 'all', bathrooms: bedrooms + 1 })));
    for (const p of CATEGORIES.duplex.programs(brief)) {
      const all = p.floors.flatMap((f) => f.homes[0].rooms);
      assert.equal(all.filter((r) => /bedroom/.test(r.type)).length, bedrooms);
      assert.equal(all.filter((r) => /bath/.test(r.type)).length, bedrooms + 1);
      assert.equal(all.filter((r) => r.type === 'master_bedroom').length, 1);
    }
  }
});

const own0 = (brief) => brief[brief.category];
/** What must hold for every plan that is offered. */
function checkOption(o, brief, label) {
  const { candidate, design } = o;
  const faults = o.problems.filter((p) => !['vastu'].includes(p.id.split(':')[0]));
  assert.deepEqual(faults.map((p) => `${p.id} ${p.text}`), [], label);
  for (const fp of candidate.floors) {
    assert.deepEqual(poojaByBath(fp).filter((p) => p.how === 'front').map((p) => p.bath.name), [], `${label}: a bathroom door faces the pooja`);
    // The way to inside stairs is not walled up.
    for (const d of fp.connectivity.doors.filter((x) => x.id === 'door_stair_entry' || x.isStairAccess)) {
      for (const w of fp.connectivity.externalWalls.filter((x) => x.isShaft && x.orientation === d.orientation)) {
        const [k, from, to] = d.orientation === 'h' ? ['y', 'x', 'xEnd'] : ['x', 'y', 'yEnd'];
        const over = Math.min(w[`${from}1`], d[to]) - Math.max(w[`${from}0`], d[from]);
        assert.ok(Math.abs(w[`${k}0`] - d[k]) > 1 || over < 0.1, `${label}: a wall stands in the way to the stairs`);
      }
    }
  }
  const s = brief.setbacks;
  for (const r of design.rooms) {
    const b = boxOf(r.pts);
    assert.ok(b.x >= -0.01 && b.y >= -0.01 && b.x + b.w <= brief.plotWidth + 0.01 && b.y + b.h <= brief.plotLength + 0.01, `${label}: ${r.name || r.type} leaves the plot`);
    if (['car', 'bike', 'stairs', 'open_terrace'].includes(r.type)) continue;
    assert.ok(b.x - 0.75 >= s.left - 0.01 && b.y - 0.75 >= s.rear - 0.01 && b.x + b.w + 0.75 <= brief.plotWidth - s.right + 0.01 && b.y + b.h + 0.75 <= brief.plotLength - s.front + 0.01, `${label}: ${r.name || r.type} is over the open edge`);
  }
  const count = (test) => design.rooms.filter(test).length;
  if (own0(brief).balcony) {
    for (let f = 1; f < candidate.floors.length; f++) {
      const boxes = design.rooms.filter((r) => !['car', 'bike', 'open_terrace'].includes(r.type) && (r.floor === f || r.type === 'stairs')).map((r) => boxOf(r.pts));
      const decks = design.rooms.filter((r) => r.floor === f && r.type === 'open_terrace').map((r) => boxOf(r.pts));
      const inHouse = boxes.slice(0, design.stairs === 'inside' ? undefined : boxes.length);
      const [from, to] = [Math.min(...inHouse.map((b) => b.x)), Math.max(...inHouse.map((b) => b.x + b.w))];
      const stairs = design.stairs === 'outside' ? design.rooms.filter((r) => r.type === 'stairs').map((r) => boxOf(r.pts)) : [];
      // Any strip without a balcony or the stairs before it is narrower than a wall and a step.
      let at = from;
      for (const b of [...decks, ...stairs].sort((p, q) => p.x - q.x)) {
        assert.ok(b.x - at < 2.6, `${label}: no balcony from ${at} to ${b.x} on floor ${f}`);
        at = Math.max(at, b.x + b.w);
      }
      assert.ok(decks.length && to - at < 2.6, `${label}: the balcony stops at ${at} of ${to}`);
    }
  }
  const own = brief[brief.category];
  const bedrooms = brief.category === 'rental' ? own.floors.flatMap((f) => f.homes).reduce((t, h) => t + h.bhk, 0) : own.bedrooms;
  assert.equal(count((r) => /bedroom/.test(r.type)), bedrooms, label);
  if (brief.category === 'rental') {
    const n = own.floors.flatMap((f) => f.homes).length;
    assert.equal(new Set(design.rooms.map((r) => r.unit).filter(Boolean)).size, n, label);
    assert.equal(count((r) => r.type === 'kitchen'), n, label);
  }
  for (const fp of candidate.floors) {
    for (const d of [fp.connectivity.mainEntrance, fp.connectivity.upperStairDoor].filter(Boolean)) {
      const into = [d.roomA, d.roomB].map((id) => fp.rooms.find((p) => p.id === id)?.type);
      assert.ok(into.some((t) => ['living', 'passage', 'dining', 'drawing', 'open_terrace'].includes(t)), `${label}: the way in leads to ${into}`);
    }
  }
}

test('plans for many plots, facings and houses are sound', () => {
  const facings = ['north', 'east', 'south', 'west'];
  const list = [
    ['rental', 30, 40, 'G', { floors: [homes(2)] }], ['duplex', 30, 50, 'G+1', family({ bedrooms: 4, attached: 'all', balcony: true })], ['duplex', 40, 60, 'G+1', family({ bedrooms: 5, study: true, guest: true, balcony: true }), { car: true, bike: true }],
    ['duplex', 60, 90, 'G+1', family({ bedrooms: 3, drawing: true, store: true, utility: true }), { car: true, garden: true }],
    ['duplex', 30, 50, 'G+1', family({ bedrooms: 3, balcony: true, pooja: true }), { car: true }], ['duplex', 40, 50, 'G+1', family({ bedrooms: 4, study: true }), { car: true }], ['duplex', 25, 50, 'G+1', family({ bedrooms: 2 })],
    ['rental', 30, 50, 'G+2', { floors: [{ homes: [{ use: 'owner', bhk: 2 }] }, homes(2), homes(1, 1)], balcony: true }], ['rental', 40, 60, 'G+1', { floors: [homes(1, 1), homes(2)], laundry: true, balcony: true }, { bike: true }], ['rental', 50, 80, 'G+1', { floors: [homes(1, 1, 1, 1), homes(1, 1, 1)] }, { car: true }],
  ];
  list.forEach(([category, w, l, floors, own, more], i) => {
    for (const facing of [facings[i % 4], facings[(i + 1) % 4]]) {
      const label = `${category} ${w}×${l} ${floors} ${facing}`;
      const plan = planHouse(ask(category, w, l, floors, own, { ...more, facing }));
      assert.ok(plan.ok, `${label}: ${[...plan.errors.map((e) => e.message), ...plan.reasons].join(' ')}`);
      assert.ok(plan.options.length <= 3);
      for (const o of plan.options) checkOption(o, plan.brief, label);
    }
  });
});

test('the pooja keeps away from bathrooms, and the drawing board says so when it does not', () => {
  for (const facing of FACINGS) {
    for (const [W, L] of [[30, 50], [30, 60], [40, 60]]) {
      const plan = planHouse(ask('duplex', W, L, 'G+1', family({ bedrooms: 3, pooja: true, balcony: true }), { facing, car: true }));
      assert.ok(plan.ok, `${W} × ${L} ${facing}`);
      for (const o of plan.options) {
        checkOption(o, plan.brief, `${W} × ${L} ${facing}`);
        assert.deepEqual(o.candidate.floors.flatMap(poojaByBath), [], `${W} × ${L} ${facing}`);
      }
    }
  }
  const drawn = (bathX) => buildCustomPlan(design([
    room('h', 'living', 0, 3, 20, 27, 14), room('p', 'pooja', 0, 3, 14, 8, 5.625), room('k', 'kitchen', 0, 11.375, 8, 10, 11.625), room('b', 'common_bath', 0, bathX, 14, 8, 5.625),
  ]), { facing: 'north', plotWidth: 33, plotLength: 42, floors: 'G', unit: 'ft', bhk: 2 }).problems.filter((p) => p.id.startsWith('pooja'));
  assert.deepEqual(drawn(21.75), []);
  const beside = buildCustomPlan(design([room('h', 'living', 0, 3, 20, 27, 14), room('p', 'pooja', 0, 3, 14, 8, 5.625), room('b', 'common_bath', 0, 11.375, 14, 8, 5.625)]), { facing: 'north', plotWidth: 33, plotLength: 42, floors: 'G', unit: 'ft', bhk: 2 }).problems;
  assert.match(beside.find((p) => p.id.startsWith('poojawall')).text, /shares a wall with/);
  const facingIt = buildCustomPlan(design([room('h', 'living', 0, 3, 14, 27, 8), room('p', 'pooja', 0, 12, 8, 8, 5.625), room('b', 'common_bath', 0, 12, 22.375, 8, 5.625)]), { facing: 'north', plotWidth: 33, plotLength: 42, floors: 'G', unit: 'ft', bhk: 2 }).problems;
  assert.match(facingIt.find((p) => p.id.startsWith('poojafront')).text, /in front of the door/);
});

test('asked room sizes are kept as the least size', () => {
  const plan = planHouse(ask('duplex', 40, 60, 'G+1', family(), { sizes: { master: { w: 12, h: 14 }, kitchen: { w: 8, h: 11 } } }));
  assert.ok(plan.ok, plan.reasons.join());
  for (const o of plan.options) {
    for (const [type, short, long] of [['master_bedroom', 12, 14], ['kitchen', 8, 11]]) {
      const [a, b] = o.design.rooms.filter((r) => r.type === type).map((r) => boxOf(r.pts)).flatMap((x) => [x.w, x.h]).sort((x, y) => x - y);
      assert.ok(a >= short - 0.01 && b >= long - 0.01, `${type} is ${a} × ${b}`);
    }
  }
});

test('an impossible house is refused with a reason, and the changes offered do work', () => {
  const tiny = planHouse(ask('duplex', 15, 20, 'G+1', family({ bedrooms: 6, attached: 'all' })));
  assert.equal(tiny.ok, false);
  assert.equal(tiny.options.length, 0);
  assert.match(tiny.reasons.join(' '), /need about \d+ sq ft/);
  const tight = planHouse(ask('duplex', 30, 40, 'G+1', family({ bedrooms: 4, pooja: true, balcony: true }), { car: true }));
  if (!tight.ok) {
    assert.ok(tight.suggestions.length > 0);
    for (const s of tight.suggestions) assert.ok(planHouse(s.brief).ok, s.text);
  }
});

test('a saved plan keeps its homes and its answers, and answers that do not read are left out', async () => {
  const { cleanPlan, safeNext } = await import('../src/server/platform/validate.js');
  const made = planHouse(ask('rental', 40, 60, 'G+1', { floors: [homes(2), homes(1, 1)] }));
  const [o] = made.options;
  const sent = JSON.parse(JSON.stringify({ input: o.input, result: { feasible: true, candidates: [o.candidate] } }));
  const { plan } = cleanPlan(sent);
  assert.deepEqual(plan.input.design, sent.input.design, 'nothing of the design is lost');
  assert.deepEqual(JSON.parse(JSON.stringify(plan.input.brief)), JSON.parse(JSON.stringify(made.brief)));
  assert.deepEqual(faultsAgain(plan.input), []);
  const junk = cleanPlan({ ...sent, input: { ...sent.input, brief: { category: 'rental', evil: 'x'.repeat(999) } } });
  assert.equal(junk.plan.input.brief, undefined);
  assert.equal(safeNext('/plan-house'), '/plan-house');
});
const faultsAgain = (input) => buildCustomPlan(input.design, input).problems.filter((p) => p.kind !== 'vastu').map((p) => p.text);

test('no suggestion is offered twice, and the car is blamed only when leaving it out helps', () => {
  const r = planHouse(ask('rental', 30, 50, 'G+2', { floors: [{ homes: [{ use: 'owner', bhk: 2 }] }, homes(2), homes(1, 1)] }, { car: true }));
  if (r.ok) return;
  assert.equal(new Set(r.suggestions.map((s) => JSON.stringify(s.brief))).size, r.suggestions.length);
  assert.equal(r.reasons.some((t) => /^The car/.test(t)), r.suggestions.some((s) => !s.brief.car));
});

test('individual houses are the plans of the design studio, unchanged', async () => {
  const { generateFloorPlans } = await import('../src/engine/floorPlanEngine.js');
  const { cleanPlan } = await import('../src/server/platform/validate.js');
  const plain = (v) => JSON.parse(JSON.stringify(v));
  for (const [w, l, floors, bhk, facing, parking] of [[30, 50, 'G+1', 3, 'east', 'single_car'], [30, 60, 'G', 2, 'north', 'bike']]) {
    const made = planHouse(ask('individual', w, l, floors, { bhk, parking, pooja: true, drawing: false }, { facing }));
    const studio = generateFloorPlans({ unit: 'ft', plotWidth: w, plotLength: l, facing, buildingType: 'individual', floors, bhk, parking, hasPooja: true, hasDrawing: false });
    assert.ok(made.ok);
    assert.deepEqual(plain(made.options.map((o) => o.candidate.floors)), plain(studio.candidates.map((c) => c.floors)));
    for (const o of made.options) assert.ok(o.facts.builtUp > 0 && o.facts.cost > 0 && o.facts.hallArea > 0 && o.facts.bedroomArea > 0);
    assert.equal(cleanPlan(plain({ input: made.options[0].input, result: made.result })).summary.bhk, bhk);
  }
});

test('an individual house keeps to the choices and plots of the studio', () => {
  const wrong = (w, l, floors, bhk) => cleanBrief(ask('individual', w, l, floors, { bhk })).errors.map((e) => e.field);
  assert.deepEqual(wrong(20, 30, 'G', 2), ['plotWidth', 'plotLength']);
  assert.deepEqual(wrong(30, 50, 'G', 5), ['bhk']);
  assert.deepEqual(wrong(30, 50, 'G+2', 9), []);
  const no = planHouse(ask('individual', 30, 40, 'G', { bhk: 3, parking: 'single_car', drawing: true }));
  assert.equal(no.ok, false);
  assert.ok(no.reasons.length > 0);
  for (const s of no.suggestions) assert.ok(planHouse(s.brief).ok, s.text);
});
