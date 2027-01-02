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
const { bedroomsOf, easier, floorCount, programs, usualLevel, withBedrooms } = await import('../src/engine/planner/program.js');
const { boxOf, overlapArea } = await import('../src/engine/custom/shapes.js');
const { strategyHouses } = await import('../src/engine/planner/strategies.js');
const { poojaByBath } = await import('../src/engine/custom/poojaPlace.js');

/** Answers as the page sends them: `beds` are the bedrooms of each floor, or of each home on it. */
const ask = (category, plotWidth, plotLength, floors, beds = null, more = {}) => ({
  category, plotWidth, plotLength, floors, facing: 'east', car: false, ...more,
  levels: Array.from({ length: floorCount({ floors }) }, (_, f) => {
    const usual = usualLevel(category, f);
    return { ...usual, ...(more.balcony && f ? { balcony: true } : {}), homes: beds ? [beds[f]].flat().map((n) => ({ rooms: withBedrooms(usual.homes[0].rooms, n) })) : usual.homes, ...(more.level?.[f] || {}) };
  }),
});
const ticked = (...rooms) => ({ homes: [{ rooms }] });

test('only known answers and known rooms are kept', () => {
  const { brief, errors } = cleanBrief({ ...ask('individual', 30, 50, 'G'), junk: 1, levels: [{ homes: [{ rooms: ['kitchen', 'bed1', 'bath1', 'cinema', 'kitchen', 5] }], evil: 1 }] });
  assert.deepEqual(errors, []);
  assert.equal(brief.junk, undefined);
  assert.deepEqual(brief.levels, [{ homes: [{ rooms: ['hall', 'kitchen', 'bed1', 'bath1'] }] }], 'every home has its hall');
});

test('wrong answers are named with the screen they belong to', () => {
  const first = (raw) => { const [e] = cleanBrief(raw).errors; return `${e.step}: ${e.message}`; };
  assert.match(first({ ...ask('duplex', 30, 50, 'G+1'), plotWidth: 300 }), /^house: Road side must be 15 to 100/);
  assert.match(first(ask('duplex', 30, 50, 'G')), /^floors: A duplex has two floors/);
  assert.match(first(ask('individual', 30, 50, 'G', null, { level: [ticked('bed1', 'common')] })), /^rooms: Tick a kitchen/);
  assert.match(first(ask('individual', 30, 50, 'G', null, { level: [ticked('kitchen', 'bed1')] })), /^rooms: Tick a bathroom/);
  assert.match(first(ask('individual', 30, 50, 'G', null, { level: [ticked('kitchen', 'bed1', 'bath1', 'bath2')] })), /^rooms: Ground floor: tick bedroom 2 too/);
  assert.match(first(ask('rental', 40, 60, 'G', null, { level: [{ homes: [{ rooms: ['kitchen', 'bed1', 'common'] }, { rooms: ['bed1', 'common'] }] }] })), /home 2: a home of its own needs a kitchen/);
  assert.match(first(ask('rental', 40, 60, 'G', null, { level: [{ homes: [] }] })), /^floors: Ground floor: choose 1 to 4 homes/);
  for (const junk of [null, [], 'x', 5, { category: '__proto__' }, { category: 'rental', plotWidth: 'NaN', floors: 'G', levels: 'x' }, { ...ask('rental', 40, 60, 'G'), levels: [{ homes: [null] }] }]) assert.ok(cleanBrief(junk).errors.length > 0);
});

test('a number of bedrooms ticks the bedrooms and their bathrooms, and leaves the other rooms', () => {
  assert.deepEqual(withBedrooms(['hall', 'kitchen', 'bed1', 'common', 'store'], 3), ['hall', 'kitchen', 'bed1', 'bed2', 'bed3', 'bath1', 'common', 'store']);
  for (const n of [0, 1, 2, 3, 4]) assert.equal(bedroomsOf(withBedrooms(['hall', 'kitchen'], n)), n);
});

test('Two homes upstairs have no passage: each has its own front door on an open landing at the stairs', async () => {
  for (const facing of ['north', 'east', 'south', 'west']) {
    for (const beds of [[1, 1], [2, 2]]) {
      const levels = [0, 1].map((f) => ({ homes: beds.map((n) => ({ rooms: withBedrooms(usualLevel('rental', f).homes[0].rooms, n) })) }));
      const plan = planHouse({ category: 'rental', plotWidth: beds[0] > 1 ? 50 : 40, plotLength: 60, facing, floors: 'G+1', car: true, levels });
      assert.ok(plan.options.length, `${facing} ${beds}`);
      for (const o of plan.options) {
        const up = o.candidate.floors[1];
        const label = `${facing} ${beds}`;
        assert.deepEqual(up.rooms.filter((r) => r.type === 'passage').map((r) => r.name), [], label);
        assert.ok(up.connectivity.upperStairDoor.isTerraceGate, `${label}: the stairs do not lead to the landing`);
        const doors = up.connectivity.doors.filter((d) => d.isHomeEntrance);
        assert.deepEqual(doors.map((d) => homeOf(up, d.roomA)).sort(), [...new Set(up.rooms.map((r) => r.unit).filter(Boolean))].sort(), label);
        for (const d of doors) assert.equal(up.rooms.find((r) => r.id === d.roomB).name, 'Landing', label);
        const [ground, top] = [0, 1].map((f) => boxOf(o.design.rooms.filter((r) => r.floor === f && !['car', 'bike', 'stairs', 'open_terrace'].includes(r.type)).flatMap((r) => r.pts)));
        assert.ok(ground.w * ground.h - top.w * top.h < 130, `${label}: the top floor is not built out`);
      }
    }
  }
});

/** What must hold for every plan that is offered. */
function checkOption(o, brief, label) {
  const { candidate, design } = o;
  const faults = o.problems.filter((p) => p.id.split(':')[0] !== 'vastu');
  assert.deepEqual(faults.map((p) => `${p.id} ${p.text}`), [], label);
  const house = design.rooms.filter((r) => !['car', 'bike', 'stairs', 'open_terrace'].includes(r.type));
  // The stairs stand at a corner of the house.
  const stairs = design.rooms.find((r) => r.type === 'stairs');
  if (stairs) {
    const [a, b] = [boxOf(stairs.pts), boxOf([...house.filter((r) => r.floor === 0), ...(design.stairs === 'inside' ? [stairs] : [])].flatMap((r) => r.pts))];
    assert.ok(Math.min(Math.abs(a.x - b.x), Math.abs(b.x + b.w - a.x - a.w)) < 2.6, `${label}: the stairs are not at a corner`);
  }
  // Exactly the rooms that were ticked, on the floor where they were ticked.
  const [program] = programs(brief);
  program.floors.forEach((f, i) => {
    const wanted = f.homes.flatMap((h) => h.rooms.map((r) => r.name)).sort();
    assert.deepEqual(house.filter((r) => r.floor === i && r.type !== 'passage').map((r) => r.name).sort(), wanted, `${label}, floor ${i}`);
    assert.equal(design.rooms.some((r) => r.floor === i && r.type === 'open_terrace' && r.name !== 'Landing'), f.balcony, `${label}: balcony on floor ${i}`);
  });
  for (const type of ['car', 'bike']) assert.equal(design.rooms.some((r) => r.type === type), brief[type], `${label}: ${type}`);

  for (const fp of candidate.floors) {
    for (const bath of fp.rooms.filter((r) => r.type === 'common_bath')) {
      const from = fp.connectivity.doors.filter((d) => [d.roomA, d.roomB].includes(bath.id)).map((d) => fp.rooms.find((r) => r.id === (d.roomA === bath.id ? d.roomB : d.roomA))?.type);
      assert.ok(from.some((t) => !/bedroom$/.test(t)), `${label}: ${bath.name} is entered from ${from}`);
    }
    assert.deepEqual(poojaByBath(fp).map((p) => p.bath.name), [], `${label}: the pooja is at a bathroom`);
    assert.deepEqual(leaks(fp), [], label);
    // The way to inside stairs is not walled up.
    for (const d of fp.connectivity.doors.filter((x) => x.id === 'door_stair_entry' || x.isStairAccess)) {
      for (const w of fp.connectivity.externalWalls.filter((x) => x.isShaft && x.orientation === d.orientation)) {
        const [k, from, to] = d.orientation === 'h' ? ['y', 'x', 'xEnd'] : ['x', 'y', 'yEnd'];
        const over = Math.min(w[`${from}1`], d[to]) - Math.max(w[`${from}0`], d[from]);
        assert.ok(Math.abs(w[`${k}0`] - d[k]) > 1 || over < 0.1, `${label}: a wall stands in the way to the stairs`);
      }
    }
    for (const d of [fp.connectivity.mainEntrance, fp.connectivity.upperStairDoor].filter(Boolean)) {
      const into = [d.roomA, d.roomB].map((id) => fp.rooms.find((p) => p.id === id)?.type);
      assert.ok(into.some((t) => ['living', 'passage', 'dining', 'drawing', 'open_terrace'].includes(t)), `${label}: the way in leads to ${into}`);
    }
  }
  // The strategies of the studio may stand 2 ft from an edge where the page suggests 3.
  const s = design.setbacks;
  for (const [side, usual] of Object.entries(brief.setbacks)) assert.ok(s[side] >= Math.min(usual, o.strategy ? 2 : usual) - 0.01, `${label}: too close at the ${side}`);
  for (const r of design.rooms) {
    const b = boxOf(r.pts);
    assert.ok(b.x >= -0.01 && b.y >= -0.01 && b.x + b.w <= brief.plotWidth + 0.01 && b.y + b.h <= brief.plotLength + 0.01, `${label}: ${r.name || r.type} leaves the plot`);
    if (!house.includes(r)) continue;
    assert.ok(b.x - 0.75 >= s.left - 0.01 && b.y - 0.75 >= s.rear - 0.01 && b.x + b.w + 0.75 <= brief.plotWidth - s.right + 0.01 && b.y + b.h + 0.75 <= brief.plotLength - s.front + 0.01, `${label}: ${r.name || r.type} is over the open edge`);
  }
  for (const [f, { balcony }] of program.floors.entries()) {
    if (!balcony) continue;
    const boxes = design.rooms.filter((r) => house.includes(r) && r.floor === f).map((r) => boxOf(r.pts));
    const over = design.rooms.filter((r) => (r.floor === f && r.type === 'open_terrace') || (design.stairs === 'outside' && r.type === 'stairs')).map((r) => boxOf(r.pts));
    // Any strip without a balcony or the stairs before it is narrower than a wall and a step.
    let at = Math.min(...boxes.map((b) => b.x));
    for (const b of over.sort((p, q) => p.x - q.x)) {
      assert.ok(b.x - at < 2.6, `${label}: no balcony from ${at} to ${b.x} on floor ${f}`);
      at = Math.max(at, b.x + b.w);
    }
    assert.ok(Math.max(...boxes.map((b) => b.x + b.w)) - at < 2.6, `${label}: the balcony stops at ${at}`);
  }
}

/** The share of a floor's outline that its rooms, stairs and balcony use. The rest is walls and empty corners. */
function filled(o, floor) {
  const { rooms } = o.candidate.floors[floor];
  const rects = [...rooms.filter((r) => r.type !== 'open_terrace' && !r.isSpace), ...(o.design.stairs === 'inside' ? [o.candidate.externalStair.innerRect] : [])];
  const b = boxOf(rects.flatMap((r) => [[r.x, r.y], [r.x + r.w, r.y + r.h]]));
  const decks = rooms.filter((r) => r.type === 'open_terrace');
  return (rects.reduce((t, r) => t + r.w * r.h, 0) + decks.reduce((t, r) => t + overlapArea(r, b), 0)) / (b.w * b.h);
}

const HOUSES = [
  ['individual', 30, 40, 'G'], ['individual', 30, 50, 'G+1', null, { car: true }], ['individual', 40, 60, 'G+2', null, { car: true }],
  ['duplex', 30, 50, 'G+1', null, { car: true, balcony: true }], ['duplex', 40, 60, 'G+1', [2, 3], { car: true, bike: true }],
  ['rental', 30, 50, 'G+1', null, { balcony: true }], ['rental', 30, 50, 'G+2', [2, 2, 2], { bike: true }], ['rental', 40, 60, 'G+1', [[1, 1], 2], { car: true }], ['rental', 50, 80, 'G+1', [[1, 1, 1, 1], [1, 1, 1]], { car: true }],
];
for (const facing of FACINGS) {
  test(`houses on a ${facing} road have the ticked rooms, follow Vastu and leave no space empty`, () => {
    let withPoints = 0;
    const shares = [];
    for (const [category, w, l, floors, beds, more] of HOUSES) {
      const label = `${category} ${w}×${l} ${floors} ${facing}`;
      const plan = planHouse(ask(category, w, l, floors, beds, { ...more, facing }));
      assert.ok(plan.ok, `${label}: ${[...plan.errors.map((e) => e.message), ...plan.reasons].join(' ')}`);
      assert.ok(plan.options.length <= 3);
      for (const o of plan.options) {
        checkOption(o, plan.brief, label);
        assert.ok(o.facts.vastu.length <= (category === 'rental' ? 2 : 1), `${label}: ${o.facts.vastu.join(' ')}`);
        o.candidate.floors.forEach((_, f) => {
          const share = filled(o, f);
          assert.ok(share > 0.78, `${label}: only ${Math.round(share * 100)}% of floor ${f} is used`);
          shares.push(share);
        });
      }
      if (plan.options[0].facts.vastu.length) withPoints += 1;
    }
    // On a west road the kitchen belongs at the back and the master bedroom at the front, which tight plots cannot always give.
    assert.ok(withPoints <= ({ west: 3, east: 1 }[facing] || 0), `${withPoints} of ${HOUSES.length} houses have a Vastu point`);
    assert.ok(shares.reduce((a, b) => a + b, 0) / shares.length > 0.9);
  });
}

for (const facing of FACINGS) {
  test(`the layout strategies of the studio give plans on a ${facing} road`, () => {
    for (const [w, l, floors] of [[30, 50, 'G'], [30, 50, 'G+1'], [40, 60, 'G+1']]) {
      const label = `strategies ${w}×${l} ${floors} ${facing}`;
      const plan = planHouse(ask('individual', w, l, floors, null, { car: true, facing }));
      assert.ok(plan.ok, label);
      const own = plan.options.filter((o) => o.strategy);
      // On two floors theirs leave a part of the upper floor open, so fuller plans go before them.
      if (floors === 'G') assert.ok(own.length, `${label}: none of the plans is from a strategy`);
      for (const o of own) {
        assert.match(o.strategy, new RegExp(`^${facing[0].toUpperCase()}_`));
        assert.deepEqual(o.facts.vastu, [], label);
        checkOption(o, plan.brief, label);
      }
    }
  });
}

/** Passages longer than the small ones at the bathrooms. The lobby that several homes share is none. */
const corridors = (o) => o.candidate.floors.flatMap((f) => f.rooms.filter((r) => r.type === 'passage' && r.name !== 'Lobby' && Math.max(r.w, r.h) > 11));
for (const facing of FACINGS) {
  test(`the hall lies between the rooms, without a corridor, on a ${facing} road`, () => {
    for (const [category, w, l, floors] of [['individual', 30, 50, 'G'], ['individual', 30, 50, 'G+1'], ['individual', 40, 60, 'G+1'], ['duplex', 30, 60, 'G+1'], ['duplex', 40, 60, 'G+1'], ['rental', 30, 50, 'G+1'], ['rental', 40, 60, 'G+1']]) {
      const label = `${category} ${w}×${l} ${floors} ${facing}`;
      const plan = planHouse(ask(category, w, l, floors, null, { car: true, facing }));
      assert.ok(plan.ok, label);
      // The first plan is built out on every floor.
      const [ground, ...upper] = plan.options[0].candidate.floors.map((_, f) => boxOf(plan.options[0].design.rooms.filter((r) => r.floor === f && !['car', 'bike', 'stairs'].includes(r.type)).flatMap((r) => r.pts)));
      for (const b of upper) assert.ok(ground.w * ground.h - b.w * b.h < 130, `${label}: the upper floor leaves ${Math.round(ground.w * ground.h - b.w * b.h)} sq ft open`);
      for (const o of plan.options) {
        checkOption(o, plan.brief, label);
        assert.deepEqual(corridors(o), [], `${label}: a corridor`);
        assert.ok(!o.design.rooms.some((r) => r.type === 'open_terrace' && r.name !== 'Landing'), `${label}: a balcony that nobody ticked`);
        // No upper floor stands on columns over empty ground.
        const [below, ...above] = o.candidate.floors.map((_, f) => boxOf(o.design.rooms.filter((r) => !['car', 'bike', 'open_terrace'].includes(r.type) && (r.floor === f || (r.type === 'stairs' && o.design.stairs === 'inside')) && (r.type !== 'stairs' || o.design.stairs === 'inside')).flatMap((r) => r.pts)));
        for (const b of above) assert.ok(b.w * b.h - overlapArea(b, below) < 35, `${label}: ${Math.round(b.w * b.h - overlapArea(b, below))} sq ft stand over empty ground`);
        assert.deepEqual(o.facts.vastu, [], label);
      }
    }
  });
}

test('the strategies are left out where they do not know the house', () => {
  for (const raw of [ask('duplex', 30, 50, 'G+1'), ask('rental', 30, 50, 'G+1'), ask('individual', 40, 60, 'G', null, { level: [ticked('hall', 'kitchen', 'bed1', 'bath1')] })]) {
    const { brief } = cleanBrief(raw);
    assert.deepEqual(strategyHouses(brief, programs(brief)), []);
  }
});

test('every kind of room can be ticked', () => {
  const all = ['hall', 'kitchen', 'dining', 'bed1', 'bed2', 'bed3', 'guest', 'bath1', 'bath2', 'common', 'pooja', 'drawing', 'store', 'utility'];
  const plan = planHouse(ask('individual', 50, 80, 'G+1', null, { car: true, bike: true, garden: true, level: [ticked(...all), { ...ticked('bed1', 'bed2', 'bath1', 'common', 'study'), balcony: true }] }));
  assert.ok(plan.ok, plan.reasons.join(' '));
  for (const o of plan.options) checkOption(o, plan.brief, 'every room');
});

test('the drawing board says when a pooja is at a bathroom', () => {
  const input = { facing: 'north', plotWidth: 33, plotLength: 42, floors: 'G', unit: 'ft', bhk: 2 };
  const notes = (rooms) => buildCustomPlan(design(rooms), input).problems.filter((p) => p.id.startsWith('pooja'));
  const pooja = room('p', 'pooja', 0, 3, 14, 8, 5.625);
  const hall = room('h', 'living', 0, 3, 20, 27, 14);
  assert.deepEqual(notes([hall, pooja, room('k', 'kitchen', 0, 11.375, 8, 10, 11.625), room('b', 'common_bath', 0, 21.75, 14, 8, 5.625)]), []);
  assert.match(notes([hall, pooja, room('b', 'common_bath', 0, 11.375, 14, 8, 5.625)]).find((p) => p.id.startsWith('poojawall')).text, /shares a wall with/);
  assert.match(notes([room('h', 'living', 0, 3, 14, 27, 8), room('p', 'pooja', 0, 12, 8, 8, 5.625), room('b', 'common_bath', 0, 12, 22.375, 8, 5.625)]).find((p) => p.id.startsWith('poojafront')).text, /in front of the door/);
});

test('an impossible house is refused with a reason, and the changes offered do work', () => {
  const tiny = planHouse(ask('duplex', 15, 20, 'G+1', [3, 4]));
  assert.equal(tiny.ok, false);
  assert.equal(tiny.options.length, 0);
  assert.match(tiny.reasons.join(' '), /need about \d+ sq ft/);
  const tight = planHouse(ask('individual', 30, 40, 'G', [3], { car: true }));
  assert.equal(tight.ok, false);
  assert.ok(tight.suggestions.length > 0);
  assert.equal(new Set(tight.suggestions.map((s) => JSON.stringify(s.brief))).size, tight.suggestions.length, 'none is offered twice');
  assert.equal(tight.reasons.some((t) => /^The car/.test(t)), tight.suggestions.some((s) => !s.brief.car));
  for (const s of tight.suggestions) assert.ok(planHouse(s.brief).ok, s.text);
});

test('every smaller wish is still a house that can be asked for', () => {
  for (const raw of [ask('rental', 40, 60, 'G+1', [[2, 1], 3], { car: true, bike: true, garden: true }), ask('individual', 40, 60, 'G+2', null, { car: true })]) {
    const { brief } = cleanBrief(raw);
    const list = easier(brief);
    assert.ok(list.length > 4);
    for (const e of list) assert.deepEqual(cleanBrief(e.brief).errors, [], e.text);
  }
});

test('a saved plan keeps its homes and its answers, and answers that do not read are left out', async () => {
  const { cleanPlan, safeNext } = await import('../src/server/platform/validate.js');
  const made = planHouse(ask('rental', 40, 60, 'G+1', [2, [1, 1]]));
  const [o] = made.options;
  const sent = JSON.parse(JSON.stringify({ input: o.input, result: { feasible: true, candidates: [o.candidate] } }));
  const { plan } = cleanPlan(sent);
  assert.deepEqual(plan.input.design, sent.input.design, 'nothing of the design is lost');
  assert.deepEqual(JSON.parse(JSON.stringify(plan.input.brief)), JSON.parse(JSON.stringify(made.brief)));
  assert.deepEqual(buildCustomPlan(plan.input.design, plan.input).problems.filter((p) => p.kind !== 'vastu').map((p) => p.text), []);
  const junk = cleanPlan({ ...sent, input: { ...sent.input, brief: { category: 'rental', evil: 'x'.repeat(999) } } });
  assert.equal(junk.plan.input.brief, undefined);
  assert.equal(safeNext('/plan-house'), '/plan-house');
});
