/**
 * "Plan My House": turns the answers of the guided page into checked plans.
 *
 * Many layouts are worked out from the sizes alone. The most promising are then drawn by the engine of
 * the drawing board, with walls, doors, windows and stairs, and only those without a fault are offered.
 */

import { estimateCost, findLocation, measurePlan } from '../costEstimator.js';
import { getVastuZoneForPoint } from '../directionMapper.js';
import { VASTU } from '../custom/checks.js';
import { toWorld } from '../custom/frame.js';
import { buildCustomPlan } from '../custom/plan.js';
import { FLOOR_KEYS, FLOOR_NAMES, isBath, isBedroom } from '../custom/roomKinds.js';
import { boxOf, r3, rectPoints } from '../custom/shapes.js';
import { THICK } from '../custom/walls.js';
import { arrangements, leastArea } from './arrange.js';
import { cleanBrief } from './brief.js';
import { CATEGORIES } from './categories/index.js';
import { SIZED, boardType } from './rooms.js';
import { buildable, sites } from './site.js';
import { planStudioHouse } from './studio.js';
import { splits } from './split.js';

const KEEP = 36; // layouts kept for one home in one rectangle
const MOST_DRAWN = 36; // houses drawn and checked for one request
const ENOUGH = 9; // sound houses to choose from
/** What may not be wrong with an offered plan. */
const FAULTS = new Set(['empty', 'over', 'plot', 'setback', 'small', 'main', 'reach', 'hidden', 'air', 'bed', 'land', 'stairs', 'step', 'drive', 'floating', 'lost', 'bare', 'poojafront']);
const ENTRY = new Set(['living', 'lounge', 'dining', 'drawing', 'passage']);
const VASTU_WEIGHT = { strict: 30, prefer: 9, none: 0 };

// --- Layouts of one home ---

/** The best layouts for a rectangle, a few for each place the stairs can have. */
function layoutsFor(cache, w, h, rooms, stairs, notch) {
  const key = JSON.stringify([w, h, stairs, notch, rooms.map((r) => [r.type, r.key, r.ask, r.want])]);
  if (!cache.has(key)) {
    const byStair = new Map();
    for (const a of arrangements(w, h, rooms, { stairs, notch })) {
      const at = a.stair ? [a.stair.u, a.stair.v, a.stair.w].map((v) => v.toFixed(2)).join() : '';
      if (!byStair.has(at)) byStair.set(at, []);
      byStair.get(at).push(a);
    }
    for (const [k, list] of byStair) byStair.set(k, list.sort((a, b) => a.strain - b.strain).slice(0, stairs ? 14 : KEEP));
    cache.set(key, byStair);
  }
  return cache.get(key);
}

const needsAir = (type) => isBedroom(type) || isBath(type) || type === 'kitchen';

/** One home on the plot: rooms in drawing-board coordinates, or null when a room would have no outer wall. */
function place(layout, region, site, mirror, rooms) {
  const { w, h } = region;
  const put = (r) => {
    const u = mirror ? w - r.u - r.w : r.u;
    const v = region.turned ? h - r.v - r.h : r.v;
    return { x: r3(site.x0 + region.u + u), y: r3(site.y1 - region.v - v - r.h), w: r.w, h: r.h };
  };
  const open = new Set(region.open);
  const near = (a, b) => Math.abs(a - b) < 0.02;
  for (const c of layout.cells) {
    if (!needsAir(c.room.type)) continue;
    const hasAir = c.rects.some((r) => {
      const left = mirror ? near(r.u + r.w, w) : near(r.u, 0);
      const right = mirror ? near(r.u, 0) : near(r.u + r.w, w);
      const front = region.turned ? near(r.v + r.h, layout.depth) : near(r.v, 0) || Boolean(site.notch && near(r.v, site.notch.h) && r.u < site.notch.w - 2);
      const back = region.turned ? near(r.v, 0) : near(r.v + r.h, layout.depth);
      return (left && open.has('left')) || (right && open.has('right')) || (r.w >= 2 && ((front && open.has('front')) || (back && open.has('back'))));
    });
    if (!hasAir) return null;
  }
  // Layouts are kept for every home with the same rooms, so the names come from this home.
  const own = (room) => rooms.find((r) => r.key === room.key) || room;
  return { cells: layout.cells.map((c) => ({ room: own(c.room), rects: c.rects.map(put) })), stair: layout.stair ? put(layout.stair) : null };
}

function vastuStrain(cells, brief, site) {
  const weight = VASTU_WEIGHT[brief.vastu];
  if (!weight) return 0;
  const box = toWorld({ x: site.x0, y: site.y0, w: site.w, h: site.h }, brief);
  return cells.reduce((s, c) => {
    if (!VASTU[c.room.type]) return s;
    const r = toWorld(c.rects[0], brief);
    return s + (VASTU[c.room.type].bad.includes(getVastuZoneForPoint(r.x + r.w / 2, r.y + r.h / 2, box)) ? weight * (isBath(c.room.type) ? 0.6 : 1) : 0);
  }, 0);
}

// --- Whole houses ---

/** Outside stairs must lead into the hall or the passage of the floor above, never into a bedroom. */
function landsInHall(cells, site) {
  const stairs = site.yard.find((i) => i.type === 'stairs');
  return !stairs || cells.some((c) => ENTRY.has(c.room.type) && c.rects.some((r) => Math.abs(r.y + r.h - site.y1) < 0.02 && Math.min(r.x + r.w, stairs.x + stairs.w) - Math.max(r.x, stairs.x) >= 3.9));
}

/** Every floor solved for one use of the plot, as houses with a strain. */
function houses(program, site, brief, cache) {
  const inside = program.stairs === 'inside';
  const width = Math.min(site.w, 36);
  if (site.notch && (width < site.w || program.floors.some((f) => f.homes.length > 1))) return [];
  const widths = program.floors.some((f) => f.homes.length > 1) ? [site.w] : [...new Set([width, ...(width > 31 ? [29] : [])])];
  const out = [];
  for (const w of widths) {
    // A house narrower than its plot stands away from the car, otherwise in the middle.
    const spare = site.w - w;
    const shift = site.carSide === 'left' ? spare : site.carSide === 'right' ? 0 : spare / 2;
    const here = { ...site, x0: r3(site.x0 + shift), x1: r3(site.x0 + shift + w), w: r3(w) };
    for (const mirror of site.notch ? [site.carSide === 'right'] : inside ? [false, true] : [null]) {
      // For each floor: the best placed homes, by where the stairs are.
      const floors = program.floors.map((floor, f) => {
        const found = new Map();
        const deep = Math.min(here.h, floor.homes.length > 2 ? 110 : 62);
        for (const cut of splits(here.w, deep, floor.homes.map((h) => leastArea(h.rooms)), f > 0)) {
          const homes = floor.homes.map((home, i) => {
            const region = cut.regions[i];
            const best = new Map();
            for (const [at, list] of layoutsFor(cache, region.w, region.h, home.rooms, inside, here.notch)) {
              const placed = list.flatMap((layout) => (mirror === null ? [false, true] : [mirror]).map((m) => {
                const p = place(layout, region, here, m, home.rooms);
                return p && (!f || cut.shared.length || landsInHall(p.cells, here)) && { ...p, kind: `${layout.kind}${m ? ' ⇄' : ''}`, strain: layout.strain + vastuStrain(p.cells, brief, here) };
              })).filter(Boolean).sort((a, b) => a.strain - b.strain);
              if (placed.length) best.set(at, placed.slice(0, 4));
            }
            return best;
          });
          const shared = cut.shared.map((r) => ({ room: { type: 'passage', key: 'lobby', name: 'Lobby' }, rects: [{ x: r3(here.x0 + r.u), y: r3(here.y1 - r.v - r.h), w: r.w, h: r.h }] }));
          for (const at of homes[0].keys()) {
            if (!homes.every((h) => h.has(at))) continue;
            const list = [0, 1, 2, 3].filter((k) => homes.some((h) => h.get(at)[k])).map((k) => {
              const chosen = homes.map((h) => h.get(at)[Math.min(k, h.get(at).length - 1)]);
              return {
                shared, stair: chosen[0].stair, kind: chosen.map((c) => c.kind).join(' + '), strain: chosen.reduce((s, c) => s + c.strain, 0),
                homes: chosen.map((c, i) => ({ unit: floor.homes[i].unit, cells: c.cells })),
              };
            });
            found.set(at, [...(found.get(at) || []), ...list].sort((a, b) => a.strain - b.strain).slice(0, 4));
          }
        }
        return found;
      });
      for (const at of floors[0].keys()) {
        if (!floors.every((f) => f.has(at))) continue;
        // The best of each floor together, then one floor at a time changed for its next best.
        const picks = [floors.map(() => 0)];
        floors.forEach((f, i) => f.get(at).slice(1).forEach((_, k) => picks.push(floors.map((_, j) => (j === i ? k + 1 : 0)))));
        for (const p of picks) {
          const chosen = floors.map((f, i) => f.get(at)[p[i]]);
          const used = boxOf(chosen.flatMap((c) => c.homes.flatMap((h) => h.cells.flatMap((x) => x.rects.flatMap((r) => [[r.x, r.y], [r.x + r.w, r.y + r.h]])))));
          out.push({
            site: here, floors: chosen, program,
            strain: chosen.reduce((s, c) => s + c.strain, 0) / chosen.length + (site.use === 'car in front' ? 3 : 0) + Math.max(0, used.w / 40 - 1) * 6,
            look: `${site.use}|${at ? 'i' : 'o'}|${chosen.map((c) => c.kind).join('|')}`,
          });
        }
      }
    }
  }
  return out;
}

const rectOutline = (r) => rectPoints(r.x, r.y, r.w, r.h);

/** The outline around two rectangles that touch, or null when they make no simple corner shape. */
function joined(a, b) {
  const [top, low] = a.y <= b.y ? [a, b] : [b, a];
  const seam = top.y + top.h;
  if (Math.abs(low.y - seam) > 0.01 && !(low.y < seam && low.y + low.h > seam)) return null;
  const at = r3(top.w >= low.w ? seam : low.y);
  const [tl, tr, ll, lr] = [top.x, top.x + top.w, low.x, low.x + low.w];
  if (Math.min(tr, lr) - Math.max(tl, ll) < 2) return null;
  const pts = [[tl, top.y], [tr, top.y]];
  if (Math.abs(tr - lr) > 0.01) pts.push([tr, at], [lr, at]);
  pts.push([lr, low.y + low.h], [ll, low.y + low.h]);
  if (Math.abs(tl - ll) > 0.01) pts.push([ll, at], [tl, at]);
  return pts.map((p) => p.map(r3));
}

/**
 * The balcony of an upper floor: one deck along the whole front of the house, on both sides of outside
 * stairs, and over the car where the house steps back for it. Null when there is no space before the house.
 */
function frontBalcony(site, stairs, brief) {
  const ask = brief.sizes.balcony;
  const from = r3(site.y1 + THICK);
  const deep = r3(Math.min(ask ? Math.min(ask.w, ask.h) : 4, brief.plotLength - from - THICK));
  const { x0, x1 } = site; // its railing stands in line with the side walls
  if (deep < (ask ? Math.min(ask.w, ask.h) : 3) - 0.01) return null;
  const strip = (p, q) => ({ x: r3(p), y: from, w: r3(q - p), h: deep });
  if (site.notch) {
    const isRight = site.carSide === 'right';
    const edge = isRight ? site.x1 - site.notch.w + THICK : site.x0 + site.notch.w - THICK;
    const over = { x: r3(isRight ? edge : x0), y: r3(from - site.notch.h), w: r3(isRight ? x1 - edge : edge - x0), h: site.notch.h };
    return [joined(over, strip(x0, x1))];
  }
  const parts = stairs ? [[x0, stairs.x], [stairs.x + stairs.w, x1]] : [[x0, x1]];
  const decks = parts.filter(([p, q]) => q - p >= 2.5).map(([p, q]) => rectOutline(strip(p, q)));
  return decks.length ? decks : null;
}

/** A house as a design of the drawing board. Null when a balcony that was asked for has no place. */
function toDesign(house, brief) {
  const { site, program } = house;
  const rooms = [];
  const give = (type, floor, pts, more = {}) => rooms.push({ id: `r${rooms.length + 1}`, type, floor, pts, ...more });
  const stairs = program.stairs === 'inside' ? house.floors[0].stair : site.yard.find((i) => i.type === 'stairs') || null;
  for (const [f, floor] of house.floors.entries()) {
    for (const c of floor.shared) give('passage', f, rectOutline(c.rects[0]), { name: c.room.name });
    for (const home of floor.homes) {
      for (const c of home.cells) {
        const type = boardType(c.room.type);
        const pts = c.rects.length > 1 ? joined(c.rects[0], c.rects[1]) : rectOutline(c.rects[0]);
        if (!pts) return null;
        give(type, f, pts, { ...(c.room.type === 'passage' ? {} : { name: c.room.name }), ...(home.unit ? { unit: home.unit } : {}) });
      }
    }
    if (f && program.balcony) {
      const decks = frontBalcony(site, program.stairs === 'outside' ? stairs : null, brief);
      if (!decks) return null;
      // It belongs to the home on that floor, or to all of them.
      const unit = floor.homes.length === 1 ? floor.homes[0].unit : 0;
      for (const pts of decks) give('open_terrace', f, pts, { name: 'Balcony', ...(unit ? { unit } : {}) });
    }
  }
  if (program.stairs) {
    if (!stairs) return null;
    give('stairs', 0, rectOutline(stairs));
  }
  for (const i of site.yard) if (i.type !== 'stairs') give(i.type, 0, rectOutline(i));
  return { v: 1, ...(program.stairs ? { stairs: program.stairs } : {}), setbacks: { ...brief.setbacks }, rooms, openings: {} };
}

/** The opening between the kitchen and the room before it, as wide as the kind of kitchen wants. */
function openKitchens(design, kind, candidate) {
  for (const fp of candidate.floors) {
    for (const d of fp.connectivity.doors) {
      if (!d.key?.includes('|') || d.isOpenSeam) continue;
      const pair = d.key.split('|').map((id) => design.rooms.find((r) => r.id === id));
      const kitchen = pair.find((r) => r?.type === 'kitchen');
      const other = pair.find((r) => r !== kitchen);
      if (!kitchen || !other || !['living', 'dining', 'passage'].includes(other.type)) continue;
      const b = toWorld(boxOf(kitchen.pts), { ...candidate.input });
      const flat = d.orientation === 'h';
      const wall = fp.connectivity.internalWalls.find((w) => w.id === d.wallId);
      if (!wall) continue;
      const mid = flat ? { x: (wall.x0 + wall.x1) / 2, y: wall.y0 } : { x: wall.x0, y: (wall.y0 + wall.y1) / 2 };
      const view = viewPoint(mid, candidate.input);
      const box = boxOf(kitchen.pts);
      if (!b) continue;
      const wide = kind === 'open' ? Math.min(7, wall.length - 1) : 3;
      design.openings[`${fp.floorIndex}:${d.key}`] = { room: kitchen.id, fx: r3((view.x - box.x) / box.w), fy: r3((view.y - box.y) / box.h), own: true, w: r3(wide), ...(kind === 'open' ? { open: true } : {}) };
    }
  }
}
function viewPoint(p, { facing, plotWidth: W, plotLength: L }) {
  if (facing === 'north') return { x: W - p.x, y: L - p.y };
  if (facing === 'east') return { x: W - p.y, y: p.x };
  if (facing === 'west') return { x: p.y, y: L - p.x };
  return p;
}

const engineInput = (brief, program) => ({
  plotWidth: brief.plotWidth, plotLength: brief.plotLength, facing: brief.facing, floors: brief.floors, unit: 'ft', buildingType: 'individual', bhk: program.bedrooms,
});
const faultsOf = (problems) => problems.filter((p) => FAULTS.has(p.id.split(':')[0]));

/** Draws the promising houses until enough are sound. */
function solve(brief, { enough = ENOUGH, mostDrawn = MOST_DRAWN, cache = new Map() } = {}) {
  const list = CATEGORIES[brief.category].programs(brief).flatMap((program, n) => {
    for (const r of program.floors.flatMap((f) => f.homes.flatMap((h) => h.rooms))) {
      const key = Object.keys(SIZED).find((k) => SIZED[k].types.includes(r.type));
      if (key && brief.sizes[key]) r.ask = brief.sizes[key];
      if (brief.focus === 'bedrooms' && isBedroom(r.type)) r.want = 1.2;
      if (brief.focus === 'hall' && (r.type === 'living' || r.type === 'lounge')) r.want = 1.3;
    }
    return sites(brief, { stairsOutside: program.stairs === 'outside' }).flatMap((site) => houses(program, site, brief, cache)).map((h) => ({ ...h, strain: h.strain + n * 2 }));
  }).sort((a, b) => a.strain - b.strain);

  // Not all from the same family: each look gives its best ones first.
  const seen = new Map();
  for (const h of list) {
    const k = seen.get(h.look) || 0;
    seen.set(h.look, k + 1);
    h.turn = h.strain + k * 7;
  }
  list.sort((a, b) => a.turn - b.turn);

  const sound = [];
  const faults = new Map();
  let drawn = 0;
  for (const house of list) {
    if (drawn >= mostDrawn || sound.length >= enough) break;
    const design = toDesign(house, brief);
    if (!design) {
      faults.set('balcony', (faults.get('balcony') || 0) + 1);
      continue;
    }
    drawn += 1;
    const input = engineInput(brief, house.program);
    const plan = buildCustomPlan(design, input, { furnish: false });
    const wrong = [...faultsOf(plan.problems), ...poorEntries(plan.candidate)];
    if (!plan.canBuild || wrong.length) {
      for (const p of wrong) faults.set(p.id.split(':')[0], (faults.get(p.id.split(':')[0]) || 0) + 1);
      continue;
    }
    openKitchens(design, house.program.kitchen, plan.candidate);
    const vastu = plan.problems.filter((p) => p.kind === 'vastu');
    sound.push({ house, design, input, plan, vastu, strain: house.strain + vastu.length * VASTU_WEIGHT[brief.vastu] * 0.5 - (brief.light ? airiness(plan.candidate) * 12 : 0) + sideDoor(plan.candidate, input) });
  }
  return { sound, faults, tried: list.length, drawn };
}

/** Doors from outside that open into a bedroom, a bathroom or the like. */
function poorEntries(candidate) {
  return candidate.floors.flatMap((fp) => fp.connectivity.doors.filter((d) => d === fp.connectivity.mainEntrance || d.isHomeEntrance || d === fp.connectivity.upperStairDoor)
    .filter((d) => {
      const into = [d.roomA, d.roomB].map((id) => fp.rooms.find((p) => p.id === id)).filter((p) => p && p.type !== 'open_terrace');
      return into.length && !into.some((p) => ENTRY.has(p.type));
    }).map(() => ({ id: 'entry' })));
}

/** A main door on a narrow side passage is a poor way in. */
function sideDoor(candidate, input) {
  const door = candidate.floors[0].connectivity.mainEntrance;
  const wall = candidate.floors[0].connectivity.externalWalls.find((w) => w.id === door?.wallId);
  if (!wall) return 0;
  const at = viewPoint({ x: (wall.x0 + wall.x1) / 2, y: (wall.y0 + wall.y1) / 2 }, input);
  const across = viewPoint({ x: wall.x1, y: wall.y1 }, input);
  const back = viewPoint({ x: wall.x0, y: wall.y0 }, input);
  const isSide = Math.abs(across.x - back.x) < Math.abs(across.y - back.y);
  return isSide && Math.min(at.x, input.plotWidth - at.x) < 4 ? 45 : 0;
}

/** The share of halls and bedrooms with windows on two sides. */
function airiness(candidate) {
  const rooms = candidate.floors.flatMap((f) => f.rooms.filter((r) => !r.isExtension && (isBedroom(r.type) || r.type === 'living'))
    .map((r) => new Set(f.windows.filter((w) => f.rooms.find((q) => q.id === w.roomId)?.room === r.room).map((w) => w.side)).size));
  return rooms.length ? rooms.filter((n) => n > 1).length / rooms.length : 0;
}

// --- What the customer gets ---

function factsOf(s, brief) {
  const { candidate, problems } = s.plan;
  const size = (r) => {
    const parts = candidate.floors[r.floor].rooms.filter((p) => p.room === r.id);
    return Math.round(parts.reduce((t, p) => t + p.w * p.h, 0));
  };
  const named = (test) => s.design.rooms.filter(test);
  const cost = estimateCost(measurePlan(candidate), { location: findLocation(`${brief.city} ${brief.state}`) });
  const homes = s.house.program.floors.flatMap((f, floor) => f.homes.map((h) => ({
    name: h.name, floor, unit: h.unit,
    area: Math.round(named((r) => r.floor === floor && (r.unit || 0) === h.unit && !['stairs', 'car', 'bike', 'open_terrace'].includes(r.type)).reduce((t, r) => t + size(r), 0)),
  })));
  return {
    cost: cost.total, builtUp: cost.builtUpSqFt, openGround: Math.round(brief.plotWidth * brief.plotLength - (candidate.plotGeom.outerAreaSqFt || 0)),
    overBudget: brief.budget ? Math.max(0, Math.round(cost.total - brief.budget)) : null,
    vastu: problems.filter((p) => p.kind === 'vastu').map((p) => p.text),
    bedroomArea: Math.round(named((r) => isBedroom(r.type)).reduce((t, r) => t + size(r), 0)),
    hallArea: Math.round(named((r) => r.type === 'living').reduce((t, r) => t + size(r), 0)),
    airy: Math.round(airiness(candidate) * 100),
    hasSideDoor: sideDoor(candidate, s.input) > 0,
    homes, parking: s.house.site.yard.some((i) => i.type === 'car') ? s.house.site.use : null,
  };
}

/** What sets each option apart, only where it is really the best of those shown. */
function praise(options) {
  const marks = [
    ['Fewest Vastu points to change', (f) => -f.vastu.length], ['Lowest cost', (f) => -f.cost], ['Largest hall', (f) => f.hallArea],
    ['Largest bedrooms', (f) => f.bedroomArea], ['Most open ground', (f) => f.openGround], ['Most rooms with windows on two sides', (f) => f.airy],
  ];
  for (const o of options) o.highlights = [];
  if (options.length < 2) return;
  for (const [text, value] of marks) {
    const sorted = [...options].sort((a, b) => value(b.facts) - value(a.facts));
    if (value(sorted[0].facts) > value(sorted[1].facts) * (value(sorted[1].facts) > 0 ? 1.02 : 1) + 0.001) sorted[0].highlights.push(text);
  }
}

function pickDifferent(sound, most) {
  const list = [...sound].sort((a, b) => a.strain - b.strain);
  const out = list.slice(0, 1);
  const looks = [(s) => s.house.look.replaceAll(' ⇄', ''), (s) => s.house.look, (s) => JSON.stringify(s.design.rooms.map((r) => [r.type, r.pts.map((p) => p.map((v) => Math.round(v / 1.5)))]))];
  for (const look of looks) {
    for (const s of list) if (out.length < most && !out.includes(s) && !out.some((o) => look(o) === look(s))) out.push(s);
  }
  return out;
}

/** The brief with one wish made smaller, most painless first. */
function easierBriefs(brief) {
  const out = [];
  for (const key of Object.keys(brief.sizes)) {
    const { [key]: _, ...sizes } = brief.sizes;
    out.push({ text: `Let the planner choose the size of: ${SIZED[key].name.toLowerCase()}`, brief: { ...brief, sizes } });
  }
  if (brief.garden) out.push({ text: 'Keep less ground for the garden', brief: { ...brief, garden: false } });
  if (brief.car && brief.bike) out.push({ text: 'Park bikes outside the plan and keep the car', brief: { ...brief, bike: false } });
  out.push(...CATEGORIES[brief.category].easier(brief));
  if (brief.car) out.push({ text: 'Leave out the car parking', brief: { ...brief, car: false } });
  const next = CATEGORIES[brief.category].floors[CATEGORIES[brief.category].floors.indexOf(brief.floors) + 1];
  if (next && brief.category !== 'rental') out.push({ text: `Build one more floor (${next})`, brief: { ...brief, floors: next, [brief.category]: { ...brief[brief.category], split: null } } });
  return out;
}

const WHY = {
  air: 'some bedrooms, bathrooms or the kitchen would have no outer wall for a window',
  reach: 'some rooms could not be entered from the hall or a passage',
  entry: 'the way in would lead through a bedroom',
  land: 'the stairs would not meet a hall on the upper floor',
  main: 'there would be no free wall for an entrance door',
  step: 'there would be no free space in front of the stairs',
  drive: 'the way to the car would be blocked',
  balcony: 'there would be no space for a balcony before the house',
  poojafront: 'the pooja room would be in front of a bathroom door',
};

function reasonsFor(brief, { faults, tried }, suggestions) {
  const room = buildable(brief);
  const out = [];
  const programs = CATEGORIES[brief.category].programs(brief);
  const list = programs.length ? programs.map((p) => p.floors.map((f) => f.homes.reduce((s, h) => s + leastArea(h.rooms), 0) + (p.stairs === 'inside' ? 90 : 0))) : [];
  const [best] = list.sort((a, b) => Math.max(...a) - Math.max(...b));
  best?.forEach((need, f) => {
    if (need > room * 0.97) out.push(`${FLOOR_NAMES[f]}: these rooms need about ${need} sq ft even at their smallest. Your plot has ${room} sq ft inside its open edges.`);
  });
  if (!out.length && suggestions.some((s) => brief.car && !s.brief.car)) out.push(`The car takes about 9 × 16 feet of the plot, and the rooms do not fit in what is left.`);
  const [worst] = [...faults].sort((a, b) => b[1] - a[1]);
  if (tried && worst && WHY[worst[0]]) out.push(`We tried ${tried.toLocaleString('en-IN')} layouts. In the closest ones ${WHY[worst[0]]}.`);
  else if (!tried && out.length < 1) out.push('The rooms fit by area, but not side by side with an outer wall and a way in for each.');
  return out;
}

/** Changes that were tried and do give a plan. Several together when no single one is enough. */
function suggest(brief, most = 4) {
  const cache = new Map();
  const works = (b) => {
    const { brief: again, errors } = cleanBrief(b);
    return !errors.length && solve(again, { enough: 1, mostDrawn: 12, cache }).sound.length > 0;
  };
  const out = [];
  for (const e of easierBriefs(brief)) {
    if (out.length >= most) break;
    const same = JSON.stringify(e.brief);
    if (!out.some((o) => JSON.stringify(o.brief) === same) && works(e.brief)) out.push(e);
  }
  if (out.length) return out;
  const texts = [];
  let now = brief;
  for (let i = 0; i < 8; i++) {
    const [next] = easierBriefs(now).filter((e) => !/^(Put the stairs|Build one more)/.test(e.text));
    if (!next) break;
    now = next.brief;
    texts.push(next.text);
    if (i && works(now)) return [{ text: texts.join(', and: '), brief: now }];
  }
  return out;
}

/** What the plan cannot show but the architect should know. */
export function notesFor(brief) {
  const notes = [];
  const r = brief.rental;
  if (r?.meters) notes.push('A separate electricity meter for each home.');
  if (r?.water) notes.push('A separate water connection for each home.');
  if (r && r.tenants !== 'any') notes.push(`Planned for ${{ families: 'families', professionals: 'working professionals', students: 'students' }[r.tenants]}.`);
  if ((brief.duplex || r)?.kitchen === 'modular') notes.push('Modular kitchen units.');
  const tight = ['left', 'right', 'rear'].filter((k) => brief.setbacks && brief.setbacks[k] < 2).map((k) => (k === 'rear' ? 'back' : k));
  if (tight.length) notes.push(`There is less than 2 ft open at the ${tight.join(' and ')}. Ask whether windows are allowed on that side.`);
  if (brief.expansion) notes.push('Foundations and columns strong enough for another floor later.');
  if (brief.roadWidth) notes.push(`Road width: ${brief.roadWidth} ft. Your local office may limit the height of the house by it.`);
  return notes;
}

/** @returns {{ ok, brief, errors, options, reasons, suggestions, notes }} */
export function planHouse(raw, { most = 3 } = {}) {
  const { brief, errors } = cleanBrief(raw);
  const empty = { ok: false, brief, errors, options: [], reasons: [], suggestions: [], notes: [] };
  if (errors.length) return empty;
  if (CATEGORIES[brief.category].isStudio) {
    const made = planStudioHouse(brief, most);
    praise(made.options);
    return { ...empty, ...made, notes: made.ok ? notesFor(brief) : [] };
  }
  const found = solve(brief);
  if (!found.sound.length) {
    const suggestions = suggest(brief);
    return { ...empty, reasons: reasonsFor(brief, found, suggestions), suggestions };
  }
  const options = pickDifferent(found.sound, most).map((s) => {
    const plan = buildCustomPlan(s.design, s.input);
    Object.assign(plan.candidate, { strategyLabel: 'Plan My House', optionTag: 'Plan' });
    const full = { ...s, plan };
    return { design: s.design, input: { ...s.input, design: s.design, brief }, candidate: plan.candidate, problems: plan.problems, facts: factsOf(full, brief) };
  });
  praise(options);
  return { ...empty, ok: true, options, notes: notesFor(brief) };
}

export { FLOOR_KEYS };
