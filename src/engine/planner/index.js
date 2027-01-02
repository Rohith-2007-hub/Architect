/**
 * "Plan My House": turns the answers of the guided page into checked plans.
 *
 * The layout strategies of the design studio come first, wherever they have the ticked rooms
 * (`strategies.js`). Next to them, and for all other houses, many layouts are worked out from the sizes alone. The most promising are then drawn by the engine of
 * the drawing board, with walls, doors, windows and stairs, and only those without a fault are offered.
 */

import { estimateCost, measurePlan } from '../costEstimator.js';
import { getVastuZoneForPoint } from '../directionMapper.js';
import { VASTU } from '../custom/checks.js';
import { toWorld } from '../custom/frame.js';
import { buildCustomPlan } from '../custom/plan.js';
import { FLOOR_KEYS, FLOOR_NAMES, isBath, isBedroom } from '../custom/roomKinds.js';
import { boxOf, overlapArea, r3, rectPoints, without } from '../custom/shapes.js';
import { THICK, THIN } from '../custom/walls.js';
import { CORRIDOR, STAIR, arrangements, isStrip, leastArea } from './arrange.js';
import { cleanBrief } from './brief.js';
import { hallBetween } from './corners.js';
import { easier, programs } from './program.js';
import { boardType } from './rooms.js';
import { buildable, sites } from './site.js';
import { splits } from './split.js';
import { joinParts, strategyHouses } from './strategies.js';

const KEEP = 3; // layouts kept of those with the same rooms in the same corners
const MOST_KEPT = 400; // layouts kept for one home in one rectangle and one place of the stairs
const MOST_DRAWN = 36; // houses drawn and checked for one request
const MOST_STRATEGIES = 16; // of those, houses that come from the strategies of the studio
const MOST_OVER = 30; // sq ft of an upper floor on columns that nobody minds
const ENOUGH = 8; // sound houses without a Vastu point to choose from
/** What may not be wrong with an offered plan. */
const FAULTS = new Set(['empty', 'over', 'plot', 'setback', 'small', 'main', 'reach', 'hidden', 'air', 'bed', 'land', 'stairs', 'step', 'drive', 'floating', 'lost', 'bare', 'poojafront']);
const ENTRY = new Set(['living', 'lounge', 'dining', 'drawing', 'passage']);
const AGAINST_VASTU = 34; // what a room in a wrong direction costs
const OVERHANG = 0.3; // what each square foot of an upper floor costs that has no room below it
const DOORWAY = 3.9; // wall for the front door of a home
const TERRACE = 0.1; // what each square foot costs that an upper floor leaves open
const MOST_TERRACE = 120; // sq ft left open on an upper floor that nobody minds
const EMPTY = 0.3; // what each square foot of an empty corner inside the outline costs

// --- Layouts of one home ---

/**
 * Where the rooms that Vastu speaks of stand, in thirds of the home. The best few of each are kept, so that
 * a layout that suits one direction of the road is not lost to those that only have better sizes. The front
 * corners that the hall reaches count too: outside stairs stand at one of them and lead into it upstairs.
 */
function cornersOf({ cells, depth }, w) {
  const third = (v, all) => Math.min(2, Math.floor((v / all) * 3));
  const reaches = (from) => cells.some((c) => ENTRY.has(c.room.type) && c.rects.some((r) => r.v < 0.02 && Math.min(r.u + r.w, from + STAIR.deep) - Math.max(r.u, from) >= 3.9));
  const rooms = cells.filter((c) => VASTU[c.room.type]).map((c) => `${c.room.type}${third(c.rects[0].u + c.rects[0].w / 2, w)}${third(c.rects[0].v + c.rects[0].h / 2, depth)}`).sort().join();
  return `${rooms}|${reaches(0)}|${reaches(w - STAIR.deep)}`;
}

/** The best layouts for a rectangle, for each place the stairs can have. */
function layoutsFor({ cache, isOpen }, w, h, rooms, stairs, notch) {
  const key = JSON.stringify([isOpen, w, h, stairs, notch, rooms.map((r) => [r.type, r.key])]);
  if (!cache.has(key)) {
    const byStair = new Map();
    for (const a of [...hallBetween(w, h, rooms, { stairs, notch }), ...arrangements(w, h, rooms, { stairs, notch })]) {
      if (isOpen && a.cells.some((c) => isLong(c.room.type, c.rects[0]))) continue;
      // Less of the plot left unused is better.
      a.strain += Math.max(0, Math.min(h, 46) - a.depth) * 1.2;
      const at = a.stair ? [a.stair.u, a.stair.v, a.stair.w].map((v) => v.toFixed(2)).join() : '';
      if (!byStair.has(at)) byStair.set(at, []);
      byStair.get(at).push(a);
    }
    for (const [k, list] of byStair) {
      const seen = new Map();
      byStair.set(k, list.sort((a, b) => a.strain - b.strain).filter((a) => {
        const corners = cornersOf(a, w);
        seen.set(corners, (seen.get(corners) || 0) + 1);
        return seen.get(corners) <= KEEP;
      }).slice(0, MOST_KEPT));
    }
    cache.set(key, byStair);
  }
  return cache.get(key);
}

const isLong = (type, r) => type === 'passage' && Math.max(r.w, r.h) > CORRIDOR;
const MOST_TRIED = 15000; // ms to look for changes that help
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

/** How far a room stands from its direction: wrong costs most, the best one nothing. */
const BEST = { kitchen: ['SE', 'NW'], pooja: ['NE'], master_bedroom: ['SW'] };
function zoneStrain(type, rect, box) {
  const zone = getVastuZoneForPoint(rect.x + rect.w / 2, rect.y + rect.h / 2, box);
  return VASTU[type].bad.includes(zone) ? AGAINST_VASTU : BEST[type] && !BEST[type].includes(zone) ? 3 : 0;
}
const allRects = (cells) => cells.flatMap((c) => c.rects);
const around = (rects) => boxOf(rects.flatMap((r) => [[r.x, r.y], [r.x + r.w, r.y + r.h]]));

/** Measured like the finished plan is: within the outline of all rooms and balconies, here `outline`. */
function vastuStrain(cells, brief, outline) {
  const box = toWorld(outline, brief);
  return cells.reduce((s, c) => s + (VASTU[c.room.type] ? zoneStrain(c.room.type, toWorld(c.rects[0], brief), box) : 0), 0);
}
const stairsStrain = (stairs, brief) => (stairs ? zoneStrain('stairs', toWorld(stairs, brief), toWorld({ x: 0, y: 0, w: brief.plotWidth, h: brief.plotLength }, brief)) : 0);

/** The five best, one of which follows Vastu where there is such a one. */
function bestFew(list) {
  const sorted = [...list].sort((a, b) => a.strain - b.strain);
  const few = sorted.slice(0, 5);
  const isSound = (c) => c.vastu < AGAINST_VASTU;
  const sound = few.some(isSound) ? null : sorted.find(isSound);
  return sound ? [...few.slice(0, 4), sound] : few;
}

/** Square feet inside the outline of a floor that no room, wall or stair uses. */
function emptyIn({ homes, shared, stair }) {
  const rects = [...homes.flatMap((h) => allRects(h.cells)), ...allRects(shared), ...(stair ? [stair] : [])];
  const box = around(rects);
  // Each room with half of the walls around it.
  return Math.max(0, box.w * box.h - rects.reduce((s, r) => s + (r.w + THIN) * (r.h + THIN), 0));
}

// --- Whole houses ---

/** Square feet of the ground floor that the upper floors leave as an open terrace. */
function unbuilt({ rooms }) {
  const sizes = [];
  for (const r of rooms) {
    if (['car', 'bike', 'stairs', 'open_terrace'].includes(r.type)) continue;
    (sizes[r.floor] ||= []).push(...r.pts);
  }
  const areas = sizes.map((pts) => boxOf(pts)).map((b) => b.w * b.h);
  return Math.max(0, ...areas.slice(1).map((a) => areas[0] - a));
}

/** Square feet of the upper floors that stand on columns over empty ground. */
function overhang(floors) {
  const boxes = floors.map((c) => around([...c.homes.flatMap((h) => allRects(h.cells)), ...allRects(c.shared), ...(c.stair ? [c.stair] : [])]));
  return Math.max(0, ...boxes.slice(1).map((b) => b.w * b.h - overlapArea(b, boxes[0])));
}

/** Outside stairs must lead into the hall or the passage of the floor above, never into a bedroom. */
function landsInHall(cells, site) {
  const stairs = site.yard.find((i) => i.type === 'stairs');
  return !stairs || cells.some((c) => ENTRY.has(c.room.type) && c.rects.some((r) => Math.abs(r.y + r.h - site.y1) < 0.02 && Math.min(r.x + r.w, stairs.x + stairs.w) - Math.max(r.x, stairs.x) >= 3.9));
}

/** Where `cells` have a hall at the front wall that the stairs leave free, wide enough for the door of a home: [[from, to]]. */
function freeFronts(cells, site) {
  const stairs = site.yard.find((i) => i.type === 'stairs');
  const cut = stairs ? [[stairs.x - THICK, stairs.x + stairs.w]] : [];
  return cells.filter((c) => ENTRY.has(c.room.type)).flatMap((c) => c.rects).filter((r) => Math.abs(r.y + r.h - site.y1) < 0.02)
    .flatMap((r) => without(r.x, r.x + r.w, cut)).filter(([a, b]) => b - a >= DOORWAY);
}

/**
 * The open landing from outside stairs to the front doors of two or more homes on an upper floor, no longer
 * than those doors need. Null where a home has no hall to reach.
 */
function landingOf({ homes, shared }, site, brief) {
  const stairs = site.yard.find((i) => i.type === 'stairs');
  const deep = r3(Math.min(4, brief.plotLength - site.y1 - 2 * THICK));
  if (!stairs || deep < 2.99) return null;
  const isLeft = stairs.x + stairs.w / 2 < (site.x0 + site.x1) / 2;
  const edge = isLeft ? stairs.x + stairs.w : stairs.x;
  const lobbies = allRects(shared);
  const meets = (cells) => cells.some((c) => ENTRY.has(c.room.type) && c.rects.some((r) => lobbies.some((l) => Math.min(Math.abs(r.x + r.w - l.x), Math.abs(l.x + l.w - r.x)) < THICK && Math.min(r.y + r.h, l.y + l.h) - Math.max(r.y, l.y) >= DOORWAY)));
  const doors = [...lobbies.map((l) => [[l.x, l.x + l.w]]), ...homes.filter((h) => !meets(h.cells)).map((h) => freeFronts(h.cells, site))];
  const ends = doors.map((list) => Math.min(...list.map(([a, b]) => (isLeft ? a - edge : edge - b)).filter((d) => d > -0.01).map((d) => d + DOORWAY)));
  const long = Math.max(3, ...ends);
  return Number.isFinite(long) ? { x: r3(isLeft ? edge : edge - long), y: r3(site.y1 + THICK), w: r3(long), h: deep } : null;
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
    // The balcony or landing counts as a part of the house for its directions.
    const deck = program.floors.some((f, i) => f.balcony || (i && f.homes.length > 1)) ? [{ x: here.x0, y: here.y1, w: here.w, h: Math.min(4 + THICK, brief.plotLength - here.y1) }] : [];
    for (const mirror of site.notch ? [site.carSide === 'right'] : inside ? [false, true] : [null]) {
      // For each floor: the best placed homes, by where the stairs are.
      const onFloor = (floor, f, deep, below = 0) => {
        const found = new Map();
        for (const cut of splits(here.w, deep, floor.homes.map((h) => leastArea(h.rooms)))) {
          const homes = floor.homes.map((home, i) => {
            const region = cut.regions[i];
            const best = new Map();
            for (const [at, list] of layoutsFor(cache, region.w, region.h, home.rooms, inside, here.notch)) {
              const placed = list.flatMap((layout) => (mirror === null ? [false, true] : [mirror]).map((m) => {
                const p = place(layout, region, here, m, home.rooms);
                if (!p || (f && (floor.homes.length > 1 ? !cut.shared.length && !freeFronts(p.cells, here).length : !landsInHall(p.cells, here)))) return null;
                const vastu = vastuStrain(p.cells, brief, around([...allRects(p.cells), ...deck, ...(below ? [{ x: here.x0, y: r3(here.y1 - below), w: here.w, h: below }] : []), ...(floor.homes.length > 1 ? [{ x: here.x0, y: r3(here.y1 - deep), w: here.w, h: deep }] : [])]));
                return { ...p, kind: `${layout.kind}${m ? ' ⇄' : ''}`, strain: layout.strain + vastu, vastu };
              })).filter(Boolean);
              if (placed.length) best.set(at, bestFew(placed));
            }
            return best;
          });
          const shared = cut.shared.map((r) => ({ room: { type: 'passage', key: 'lobby', name: 'Lobby' }, rects: [{ x: r3(here.x0 + r.u), y: r3(here.y1 - r.v - r.h), w: r.w, h: r.h }] }));
          for (const at of homes[0].keys()) {
            if (!homes.every((h) => h.has(at))) continue;
            const list = [0, 1, 2, 3, 4].filter((k) => homes.some((h) => h.get(at)[k])).map((k) => {
              const chosen = homes.map((h) => h.get(at)[Math.min(k, h.get(at).length - 1)]);
              return {
                shared, stair: chosen[0].stair, kind: chosen.map((c) => c.kind).join(' + '), strain: chosen.reduce((s, c) => s + c.strain, 0), vastu: chosen.reduce((s, c) => s + c.vastu, 0),
                homes: chosen.map((c, i) => ({ unit: floor.homes[i].unit, cells: c.cells })),
              };
            });
            found.set(at, bestFew([...(found.get(at) || []), ...list]));
          }
        }
        return found;
      };
      const floors = [];
      for (const [f, floor] of program.floors.entries()) {
        const deep = Math.min(here.h, floor.homes.length > 2 ? 110 : 62);
        // Upper floors end where the ground floor ends, so that no floor stands on columns over empty ground.
        const under = f && floors[0].size && [...floors[0].values()].flat().reduce((a, b) => (b.strain < a.strain ? b : a));
        const below = under ? r3(here.y1 - Math.min(...under.homes.flatMap((h) => allRects(h.cells)).map((r) => r.y))) : 0;
        const same = f && below < deep ? onFloor(floor, f, below, below) : null;
        const found = same?.size ? same : onFloor(floor, f, deep, below);
        // A shorter floor with a terrace behind it, where the full one goes against Vastu.
        for (const part of f ? [0.75, 0.65] : []) {
          if ([...found.values()].flat().some((c) => c.vastu < AGAINST_VASTU)) break;
          for (const [at, list] of onFloor(floor, f, r3((same ? below : deep) * part), below)) found.set(at, bestFew([...(found.get(at) || []), ...list]));
        }
        floors.push(found);
      }
      for (const at of floors[0].keys()) {
        if (!floors.every((f) => f.has(at))) continue;
        // The best of each floor together, then one floor at a time changed for its next best.
        const picks = [floors.map(() => 0)];
        floors.forEach((f, i) => f.get(at).slice(1).forEach((_, k) => picks.push(floors.map((_, j) => (j === i ? k + 1 : 0)))));
        for (const p of picks) {
          const chosen = floors.map((f, i) => f.get(at)[p[i]]);
          const cells = chosen.flatMap((c) => c.homes.flatMap((h) => h.cells));
          if (!cache.isOpen && !cells.some((c) => isLong(c.room.type, c.rects[0]))) continue; // drawn before
          const used = around(allRects(cells));
          const over = overhang(chosen);
          const sizes = chosen.map((c) => around(c.homes.flatMap((h) => allRects(h.cells)))).map((b) => b.w * b.h);
          const open = Math.max(0, ...sizes.slice(1).map((a) => sizes[0] - a));
          out.push({
            site: here, floors: chosen, program, over,
            strain: over * OVERHANG + open * TERRACE + chosen.reduce((s, c) => s + c.strain - c.vastu + emptyIn(c) * EMPTY, 0) / chosen.length + vastuStrain(cells, brief, around([...allRects(cells), ...deck])) + stairsStrain(chosen[0].stair || here.yard.find((i) => i.type === 'stairs'), brief) + (site.use === 'car in front' ? 3 : 0) + Math.max(0, used.w / 40 - 1) * 6,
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
  const from = r3(site.y1 + THICK);
  const deep = r3(Math.min(4, brief.plotLength - from - THICK));
  const { x0, x1 } = site; // its railing stands in line with the side walls
  if (deep < 2.99) return null;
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
        const pts = joinParts(c.rects);
        if (!pts) return null;
        give(type, f, pts, { ...(c.room.type === 'passage' ? {} : { name: c.room.name }), ...(home.unit ? { unit: home.unit } : {}) });
      }
    }
    if (program.floors[f].balcony) {
      const decks = frontBalcony(site, program.stairs === 'outside' ? stairs : null, brief);
      if (!decks) return null;
      // It belongs to the home on that floor, or to all of them.
      const unit = floor.homes.length === 1 ? floor.homes[0].unit : 0;
      for (const pts of decks) give('open_terrace', f, pts, { name: 'Balcony', ...(unit ? { unit } : {}) });
    }
  }
  for (const [f, floor] of house.floors.entries()) {
    if (!f || floor.homes.length < 2 || program.floors[f].balcony) continue;
    const landing = landingOf(floor, site, brief);
    if (!landing) return null;
    give('open_terrace', f, rectOutline(landing), { name: 'Landing' });
  }
  if (program.stairs) {
    if (!stairs) return null;
    give('stairs', 0, rectOutline(stairs));
  }
  for (const i of site.yard) if (i.type !== 'stairs') give(i.type, 0, rectOutline(i));
  return { v: 1, ...(program.stairs ? { stairs: program.stairs } : {}), setbacks: { ...brief.setbacks }, rooms, openings: {} };
}

/** Looks for a place of the pooja's door that no bathroom door faces. Null, and nothing changed, when there is none. */
function turnPooja(design, plan, draft) {
  const pooja = design.rooms.find((r) => r.type === 'pooja');
  const door = pooja && plan.candidate.floors[pooja.floor].connectivity.doors.find((d) => d.key?.split('|').includes(pooja.id));
  if (!door) return null;
  const key = `${pooja.floor}:${door.key}`;
  for (const [fx, fy] of [[0, 0.3], [1, 0.3], [0, 0.7], [1, 0.7], [0.3, 1], [0.7, 1]]) {
    design.openings[key] = { room: pooja.id, fx, fy, own: true, w: 2.5 };
    const next = draft();
    const isMoved = next.plan.candidate.floors[pooja.floor].connectivity.doors.some((d) => d.key === door.key);
    if (next.plan.canBuild && !next.wrong.length && isMoved) return next;
  }
  delete design.openings[key];
  return null;
}

/** The door between the kitchen and the room before it is wide. */
function widenKitchens(design, candidate) {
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
      design.openings[`${fp.floorIndex}:${d.key}`] = { room: kitchen.id, fx: r3((view.x - box.x) / box.w), fy: r3((view.y - box.y) / box.h), own: true, w: 3 };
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
  const sound = [];
  const faults = new Map();
  let clean = 0; // without a Vastu point
  /** Draws a house with the engine of the drawing board and keeps it when nothing is wrong with it. */
  const check = (house, design) => {
    const input = engineInput(brief, house.program);
    const draft = () => {
      const plan = buildCustomPlan(design, input, { furnish: false });
      return { plan, wrong: [...faultsOf(plan.problems), ...poorEntries(plan.candidate), ...hiddenBaths(plan.candidate)] };
    };
    let { plan, wrong } = draft();
    if (plan.canBuild && wrong.length && wrong.every((p) => p.id.startsWith('poojafront'))) ({ plan, wrong } = turnPooja(design, plan, draft) || { plan, wrong });
    if (!plan.canBuild || wrong.length) {
      for (const p of wrong) faults.set(p.id.split(':')[0], (faults.get(p.id.split(':')[0]) || 0) + 1);
      return;
    }
    widenKitchens(design, plan.candidate);
    const vastu = plan.problems.filter((p) => p.kind === 'vastu');
    const isCorridor = hasCorridor(plan.candidate);
    const hasStrip = !house.strategy && house.floors.some((f) => f.homes.some((h) => h.cells.some((c) => c.rects.some((q) => isStrip(c.room.type, q)))));
    if (!vastu.length && !isCorridor && !hasStrip && !(house.over > MOST_OVER)) clean += 1;
    const isSideDoor = sideDoor(plan.candidate, input);
    sound.push({ house, design, input, plan, vastu, isCorridor, isStrip: hasStrip, isFull: unbuilt(design) <= MOST_TERRACE, isSideDoor: isSideDoor > 0, strain: house.strain - airiness(plan.candidate) * 6 + isSideDoor });
  };
  const studio = strategyHouses(brief, programs(brief)).slice(0, MOST_STRATEGIES);
  for (const house of studio) {
    if (clean >= enough) break;
    check(house, house.design);
  }
  if (enough === 1 && sound.length) return { sound, faults, tried: studio.length };
  clean = 0;

  // First only homes without a corridor; with one only where that gives no house that follows Vastu.
  let tried = studio.length;
  for (const isOpen of [true, false]) {
    tried += draw(isOpen);
    if (sound.some((s) => !s.isCorridor && !s.vastu.length) || (enough === 1 && sound.length)) break;
  }
  return { sound, faults, tried };

  function draw(isOpen) {
    const list = programs(brief).flatMap((program, n) => sites(brief, { stairsOutside: program.stairs === 'outside' })
      .flatMap((site) => houses(program, site, brief, { cache, isOpen })).map((h) => ({ ...h, strain: h.strain + n * 2 }))).sort((a, b) => a.strain - b.strain);

    // Not all from the same family: each look gives its best ones first.
    const seen = new Map();
    for (const h of list) {
      const k = seen.get(h.look) || 0;
      seen.set(h.look, k + 1);
      h.turn = h.strain + k * 7;
    }
    list.sort((a, b) => a.turn - b.turn);

    let drawn = 0;
    for (const house of list) {
      if (drawn >= mostDrawn || clean >= enough) break;
      const design = toDesign(house, brief);
      if (!design) {
        faults.set('balcony', (faults.get('balcony') || 0) + 1);
        continue;
      }
      drawn += 1;
      check(house, design);
    }
    return list.length;
  }
}

/** Doors from outside that open into a bedroom, a bathroom or the like. */
function poorEntries(candidate) {
  return candidate.floors.flatMap((fp) => fp.connectivity.doors.filter((d) => d === fp.connectivity.mainEntrance || d.isHomeEntrance || d === fp.connectivity.upperStairDoor)
    .filter((d) => {
      const into = [d.roomA, d.roomB].map((id) => fp.rooms.find((p) => p.id === id)).filter((p) => p && p.type !== 'open_terrace');
      return into.length && !into.some((p) => ENTRY.has(p.type));
    }).map(() => ({ id: 'entry' })));
}

/** Common bathrooms that can be reached through a bedroom only. */
function hiddenBaths(candidate) {
  return candidate.floors.flatMap((fp) => fp.rooms.filter((r) => r.type === 'common_bath' && !r.isExtension).filter((bath) => {
    const from = fp.connectivity.doors.filter((d) => [d.roomA, d.roomB].includes(bath.id)).map((d) => fp.rooms.find((r) => r.id === (d.roomA === bath.id ? d.roomB : d.roomA)));
    return from.length && from.every((r) => r && isBedroom(r.type));
  })).map(() => ({ id: 'bathway' }));
}

/** A long passage inside a home. The lobby that several homes share is none. */
const hasCorridor = (candidate) => candidate.floors.some((fp) => fp.rooms.some((r) => r.name !== 'Lobby' && isLong(r.type, r)));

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
  const cost = estimateCost(measurePlan(candidate));
  const homes = s.house.program.floors.flatMap((f, floor) => f.homes.map((h) => ({
    name: h.name, floor, unit: h.unit,
    area: Math.round(named((r) => r.floor === floor && (r.unit || 0) === h.unit && !['stairs', 'car', 'bike', 'open_terrace'].includes(r.type)).reduce((t, r) => t + size(r), 0)),
  })));
  return {
    cost: cost.total, builtUp: cost.builtUpSqFt, openGround: Math.round(brief.plotWidth * brief.plotLength - (candidate.plotGeom.outerAreaSqFt || 0)),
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

/**
 * Only plans with the fewest Vastu points are shown: none at all wherever that is possible. Plans with
 * a corridor are shown only when there are no others, and then next to plans without one that have a point more. The plans of the studio's strategies go first, unless
 * their main door is in a narrow side gap.
 */
function pickDifferent(sound, most) {
  const fewest = Math.min(...sound.map((s) => s.vastu.length));
  const best = sound.filter((s) => s.vastu.length === fewest);
  const grounded = best.filter((s) => !s.isCorridor && !s.isStrip && !(s.house.over > MOST_OVER));
  const wide = grounded.length ? grounded : best.filter((s) => !s.isCorridor && !s.isStrip);
  const open = wide.length ? wide : best.filter((s) => !s.isCorridor);
  const inOrder = (a, b) => b.isFull - a.isFull || a.isSideDoor - b.isSideDoor || Boolean(b.house.strategy) - Boolean(a.house.strategy) || a.strain - b.strain;
  // Only a corridor makes the house follow Vastu fully: one such plan, then those without a corridor and one more point.
  const instead = open.length ? [] : sound.filter((s) => !s.isCorridor && s.vastu.length === fewest + 1).sort(inOrder);
  const list = open.length ? open.sort(inOrder) : instead.length ? [best.sort(inOrder)[0], ...instead] : best.sort(inOrder);
  const out = list.slice(0, 1);
  const looks = [(s) => s.house.look.replaceAll(' ⇄', ''), (s) => s.house.look, (s) => JSON.stringify(s.design.rooms.map((r) => [r.type, r.pts.map((p) => p.map((v) => Math.round(v / 1.5)))]))];
  for (const look of looks) {
    for (const s of list) if (out.length < most && !out.includes(s) && !out.some((o) => look(o) === look(s))) out.push(s);
  }
  return out;
}

const WHY = {
  air: 'some bedrooms, bathrooms or the kitchen would have no outer wall for a window',
  reach: 'some rooms could not be entered from the hall or a passage',
  entry: 'the way in would lead through a bedroom',
  bathway: 'the common bathroom could be reached through a bedroom only',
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
  const list = programs(brief).map((p) => p.floors.map((f) => f.homes.reduce((s, h) => s + leastArea(h.rooms), 0) + (p.stairs === 'inside' ? 90 : 0)));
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
  const end = Date.now() + MOST_TRIED;
  for (const e of easier(brief)) {
    if (out.length >= most || Date.now() > end) break;
    const same = JSON.stringify(e.brief);
    if (!out.some((o) => JSON.stringify(o.brief) === same) && works(e.brief)) out.push(e);
  }
  if (out.length) return out;
  const texts = [];
  let now = brief;
  for (let i = 0; i < 12 && Date.now() < end; i++) {
    const [next] = easier(now);
    if (!next) break;
    now = next.brief;
    texts.push(next.text);
    if (i && works(now)) return [{ text: texts.join(', and: '), brief: now }];
  }
  return out;
}

/** What the plan cannot show but the architect should know. */
export function notesFor(brief) {
  const tight = ['left', 'right', 'rear'].filter((k) => brief.setbacks[k] < 2).map((k) => (k === 'rear' ? 'back' : k));
  return tight.length ? [`There is less than 2 ft open at the ${tight.join(' and ')}. Ask whether windows are allowed on that side.`] : [];
}

/** @returns {{ ok, brief, errors, options, reasons, suggestions, notes }} */
export function planHouse(raw, { most = 3 } = {}) {
  const { brief, errors } = cleanBrief(raw);
  const empty = { ok: false, brief, errors, options: [], reasons: [], suggestions: [], notes: [] };
  if (errors.length) return empty;
  const found = solve(brief);
  if (!found.sound.length) {
    const suggestions = suggest(brief);
    return { ...empty, reasons: reasonsFor(brief, found, suggestions), suggestions };
  }
  const options = pickDifferent(found.sound, most).map((s) => {
    const plan = buildCustomPlan(s.design, s.input);
    Object.assign(plan.candidate, { strategyLabel: 'Plan My House', optionTag: 'Plan' });
    const full = { ...s, plan };
    return { design: s.design, input: { ...s.input, design: s.design, brief }, candidate: plan.candidate, strategy: s.house.strategy || null, problems: plan.problems, facts: factsOf(full, brief) };
  });
  praise(options);
  return { ...empty, ok: true, options, notes: notesFor(brief) };
}

export { FLOOR_KEYS };
