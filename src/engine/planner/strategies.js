/**
 * Plans from the layout strategies of the design studio (`W_SPINE_VASTU`, `E_3ROW_VASTU` and the others in
 * `spatialLayoutSolver.js`), for the guided page. The strategies choose rooms from a number of bedrooms, so
 * only layouts with exactly the ticked rooms are taken. They become designs of the drawing board, where they
 * are checked like every other plan. The strategies know individual houses with outside stairs only.
 */

import { withBathWishes } from '../attachedBaths.js';
import { getAllowedBhks, getBedroomDistribution } from '../config/floorBhkConfig.js';
import { getVastuZoneForPoint } from '../directionMapper.js';
import { validateAndNormalizeInput } from '../inputValidator.js';
import { createRefinements, planPenalty } from '../planRefiner.js';
import { buildIndividualRoomRequirements } from '../roomRequirements.js';
import { generateRawCandidates } from '../spatialLayoutSolver.js';
import { VASTU } from '../custom/checks.js';
import { toView } from '../custom/frame.js';
import { Cells, boxOf, cleanOutline, isGoodOutline, outlineRects, overlapArea, r3, rectPoints } from '../custom/shapes.js';
import { THICK, THIN } from '../custom/walls.js';
import { bedroomsOf } from './program.js';
import { boardType } from './rooms.js';

const MOST_REFINED = 24; // layouts whose walls are moved to better places
const LEAST_USED = 0.8; // the share of a floor's outline that its rooms have to use
const BALCONY = 4;
const GARDEN = 8;
const BIKE = { w: 6, h: 7 };
const AT_CORNER = 2.5; // how far stairs at a corner of the house may be from its side
const PATH = 3.3; // the way to the door
const LEAST_OPEN = 2; // the strategies may build closer to the edges than the page suggests, but not closer than this
const NEVER = new Set(['guest', 'study', 'store']); // rooms that no strategy has
const typeOf = (r) => (r.type === 'family_lounge' ? 'lounge' : r.type);

/** What the strategies are asked for, or null when they cannot give these rooms. */
function requestFor(brief) {
  if (brief.category !== 'individual') return null;
  const levels = brief.levels.map((l) => l.homes[0].rooms);
  const beds = levels.map(bedroomsOf);
  const bhk = beds.reduce((a, b) => a + b, 0);
  const [ground] = levels;
  if (!['kitchen', 'dining'].every((k) => ground.includes(k)) || levels.flat().some((k) => NEVER.has(k))) return null;
  if (!getAllowedBhks(brief.floors).includes(bhk) || getBedroomDistribution(brief.floors, bhk).join() !== beds.join()) return null;
  const { ok, normalized } = validateAndNormalizeInput({
    unit: 'ft', plotWidth: brief.plotWidth, plotLength: brief.plotLength, facing: brief.facing, buildingType: 'individual', floors: brief.floors, bhk,
    parking: brief.car ? 'single_car' : 'bike', hasPooja: ground.includes('pooja'), hasDrawing: ground.includes('drawing'),
  });
  if (!ok) return null;
  // They add a utility area on their own where there is space.
  return withBathWishes(ground.includes('utility') ? normalized : { ...normalized, aiPreferences: { ...normalized.aiPreferences, disableUtility: true } });
}

// --- Shapes ---

/** The outlines around the marked cells, or null when one of them has a hole. */
function outlines(cells) {
  const next = new Map(); // corner -> the corners that an edge leads to, with the room on the right
  const key = (i, j) => `${i},${j}`;
  const edge = (i0, j0, i1, j1) => next.set(key(i0, j0), [...(next.get(key(i0, j0)) || []), [i1, j1]]);
  const on = (i, j) => cells.at(i, j) > 0;
  for (let j = 0; j < cells.ny; j++) {
    for (let i = 0; i < cells.nx; i++) {
      if (!on(i, j)) continue;
      if (!on(i, j - 1)) edge(i, j, i + 1, j);
      if (!on(i + 1, j)) edge(i + 1, j, i + 1, j + 1);
      if (!on(i, j + 1)) edge(i + 1, j + 1, i, j + 1);
      if (!on(i - 1, j)) edge(i, j + 1, i, j);
    }
  }
  if ([...next.values()].some((list) => list.length > 1)) return null; // two parts that meet at a corner only
  const out = [];
  while (next.size) {
    const [start] = next.keys();
    const pts = [];
    for (let at = start; next.has(at);) {
      const [[i, j]] = next.get(at);
      next.delete(at);
      pts.push([cells.xs[i], cells.ys[j]]);
      at = key(i, j);
    }
    const turn = pts.reduce((s, [x, y], i) => s + x * pts[(i + 1) % pts.length][1] - pts[(i + 1) % pts.length][0] * y, 0);
    if (turn < 0) return null;
    out.push(cleanOutline(pts));
  }
  return out.every((p) => isGoodOutline(p)) ? out : null;
}

const isBeside = (a, b) => {
  const over = (k, n) => Math.min(a[k] + a[n], b[k] + b[n]) - Math.max(a[k], b[k]);
  const [x, y] = [over('x', 'w'), over('y', 'h')];
  return Math.min(x, y) > -THIN - 0.03 && Math.max(x, y) > 0.5;
};

/** A part of the dining that meets the rest at a corner only is open to the hall, so it belongs to the hall. */
function giveLooseParts(rooms) {
  const [hall, dining] = ['living', 'dining'].map((t) => rooms.find((r) => r.type === t));
  if (!hall || !dining) return rooms;
  const isLoose = (p, i) => i > 0 && !dining.rects.some((q) => q !== p && isBeside(p, q));
  hall.rects.push(...dining.rects.filter(isLoose));
  dining.rects = dining.rects.filter((p, i) => !isLoose(p, i));
  return rooms;
}

/** One outline around the parts of a room, which may stand the width of a wall apart. */
export function joinParts(parts) {
  if (parts.length === 1) return rectPoints(parts[0].x, parts[0].y, parts[0].w, parts[0].h);
  const bridges = [];
  for (const a of parts) {
    for (const b of parts) {
      const [x0, x1] = [Math.max(a.x, b.x), Math.min(a.x + a.w, b.x + b.w)];
      const [y0, y1] = [Math.max(a.y, b.y), Math.min(a.y + a.h, b.y + b.h)];
      const isGap = (v) => v < -0.004 && v > -THIN - 0.03;
      if (isGap(x1 - x0) && y1 - y0 > 0.5) bridges.push({ x: x1, y: y0, w: x0 - x1, h: y1 - y0 });
      if (isGap(y1 - y0) && x1 - x0 > 0.5) bridges.push({ x: x0, y: y1, w: x1 - x0, h: y0 - y1 });
    }
  }
  const cells = Cells.around([...parts, ...bridges]);
  for (const r of [...parts, ...bridges]) cells.mark(r, 1);
  // The small square where four parts meet.
  for (let j = 0; j < cells.ny; j++) {
    for (let i = 0; i < cells.nx; i++) if (!cells.at(i, j) && [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([p, q]) => cells.at(i + p, j + q) > 0)) cells.v[j * cells.nx + i] = 1;
  }
  const found = outlines(cells);
  return found?.length === 1 ? found[0] : null;
}

/** The balcony along the front of an upper floor, also where the floor steps back. Null without space for it. */
function balconyOf(rects, stairs, brief) {
  const { x: x0, y: y0, w, h } = boxOf(rects.flatMap((r) => [[r.x, r.y], [r.x + r.w, r.y + r.h]]));
  const end = r3(Math.min(y0 + h + THICK + BALCONY, brief.plotLength - THICK));
  if (end - y0 - h - THICK < 2.99) return null;
  const grown = rects.map((r) => ({ x: r.x - THICK, y: r.y - THICK, w: r.w + 2 * THICK, h: r.h + 2 * THICK }));
  const cells = Cells.around([{ x: x0, y: y0, w, h: end - y0 }, ...grown, ...(stairs ? [stairs] : [])]);
  cells.mark({ x: x0, y: y0, w, h: end - y0 }, 1);
  for (const r of grown) cells.mark(r, 2);
  if (stairs) cells.mark(stairs, 3);
  for (let i = 0; i < cells.nx; i++) {
    let isBefore = false; // from the road inwards: only what no room stands before
    for (let j = cells.ny - 1; j >= 0; j--) {
      const k = j * cells.nx + i;
      if (cells.v[k] > 1) isBefore = true;
      if (isBefore || cells.v[k] !== 1) cells.v[k] = 0;
    }
  }
  const found = outlines(cells);
  const wide = found?.filter((p) => boxOf(p).w >= 2.5);
  return wide?.length ? wide : null;
}

// --- From a strategy's layout to a design ---

/** The parts of each room on a floor, by room. Terraces are left out: the floor gets its balcony later. */
function roomsOn(floor, brief) {
  const out = [];
  for (const r of floor.rooms) {
    const type = typeOf(r);
    if (type === 'open_terrace') continue;
    const same = ['passage', 'attached_bath'].includes(type) || (type === 'other_bedroom' && !r.isExtension) ? null : out.find((o) => (r.mergeGroup || r.isExtension || ['living', 'lounge', 'dining'].includes(type)) && o.type === type);
    const rect = toView(r, brief);
    if (same) same.rects.push(rect);
    else out.push({ id: r.id, type, attachedTo: r.attachedTo, rects: [rect] });
  }
  return giveLooseParts(out);
}

/** Gives every room its ticked name. Null when the rooms are not exactly the ticked ones. */
function named(found, wanted) {
  const left = [...wanted];
  const beds = new Map();
  const out = [];
  for (const r of [...found].sort((a, b) => a.type.endsWith('_bath') - b.type.endsWith('_bath'))) {
    if (r.type === 'passage') {
      out.push({ ...r, name: null });
      continue;
    }
    let i = left.findIndex((w) => w.type === r.type && (!w.bathFor || w.bathFor === beds.get(r.attachedTo)));
    // The second bathroom opens to bedroom 2 or to the hall, as it was ticked. The checks see whether it can.
    if (i < 0 && r.type.endsWith('_bath') && beds.get(r.attachedTo) !== 'bed1') i = left.findIndex((w) => w.type === 'common_bath' || w.bathFor === 'bed2');
    if (i < 0) return null;
    const [room] = left.splice(i, 1);
    if (r.type.endsWith('bedroom')) beds.set(r.id, room.key);
    out.push({ ...r, type: room.type, name: room.name });
  }
  return left.length ? null : out;
}

/** The strategies let upper floors stand out over the open side of the plot. Here they end at the walls below. */
function endAtWallsBelow(floors) {
  const box = boxOf(floors[0].flatMap((r) => r.rects).flatMap((r) => [[r.x, r.y], [r.x + r.w, r.y + r.h]]));
  for (const r of floors.slice(1).flat()) {
    r.rects = r.rects.map((q) => {
      const [x0, x1, y0] = [Math.max(q.x, box.x), Math.min(q.x + q.w, box.x + box.w), Math.max(q.y, box.y)];
      return { x: r3(x0), y: r3(y0), w: r3(x1 - x0), h: r3(q.y + q.h - y0) };
    }).filter((q) => q.w > 0.5 && q.h > 0.5);
  }
  return floors.every((f) => f.every((r) => r.rects.length));
}

const areaOf = (rects) => rects.reduce((s, r) => s + r.w * r.h, 0);
const around = (rects) => boxOf(rects.flatMap((r) => [[r.x, r.y], [r.x + r.w, r.y + r.h]]));

/** A place for bikes beside the car and the stairs that keeps the way to the door free. */
function bikePlace(taken, brief) {
  const { plotWidth: W, plotLength: L } = brief;
  const y = r3(L - BIKE.h - 0.4);
  for (const x of [0.5, r3(W - 0.5 - BIKE.w), ...taken.flatMap((t) => [r3(t.x + t.w + 0.6), r3(t.x - 0.6 - BIKE.w)])]) {
    const b = { x, y, ...BIKE };
    if (x < 0.49 || x + b.w > W - 0.49 || taken.some((t) => overlapArea(t, b, 0.4) > 0)) continue;
    const row = [...taken.filter((t) => t.y + t.h > y), b].sort((p, q) => p.x - q.x);
    let from = 0.5;
    let isOpen = false;
    for (const t of row) {
      isOpen ||= t.x - from >= PATH;
      from = Math.max(from, t.x + t.w);
    }
    if (isOpen || W - 0.5 - from >= PATH) return b;
  }
  return null;
}

/** @returns {{ design, program, site, look, strategy, used }} or null when the layout is not what was asked for */
function toHouse(raw, brief, program) {
  const floors = raw.floors.map((f, i) => named(roomsOn(f, brief), program.floors[i].homes[0].rooms));
  if (floors.some((f) => !f) || !endAtWallsBelow(floors)) return null;
  const all = floors.map((f) => f.flatMap((r) => r.rects));
  if (brief.garden && around(all[0]).y - THICK < GARDEN) return null;

  const box = around(all[0]);
  const open = { front: brief.plotLength - box.y - box.h, rear: box.y, left: box.x, right: brief.plotWidth - box.x - box.w };
  const setbacks = Object.fromEntries(Object.entries(brief.setbacks).map(([side, usual]) => [side, r3(Math.min(usual, Math.max(Math.min(usual, LEAST_OPEN), open[side] - THICK)))]));

  const rooms = [];
  const give = (type, floor, pts, name) => rooms.push({ id: `r${rooms.length + 1}`, type, floor, pts, ...(name ? { name } : {}) });
  const stairs = program.stairs ? toView(raw.externalStair.rect, brief) : null;
  if (stairs && Math.min(Math.abs(stairs.x - box.x), Math.abs(box.x + box.w - stairs.x - stairs.w)) > AT_CORNER) return null;
  for (const [f, list] of floors.entries()) {
    for (const r of list) {
      const pts = joinParts(r.rects);
      if (!pts) return null;
      give(boardType(r.type), f, pts, r.name);
    }
    const decks = program.floors[f].balcony ? balconyOf(all[f], stairs, brief) : [];
    // Where the floor steps back for its balcony, that space is used too.
    const own = around(all[f]);
    const inside = decks?.flatMap(outlineRects).reduce((s, r) => s + overlapArea(r, own), 0);
    if (!decks || areaOf(all[f]) + inside < LEAST_USED * own.w * own.h) return null;
    for (const pts of decks) give('open_terrace', f, pts, 'Balcony');
  }
  const yard = [];
  if (stairs) give('stairs', 0, rectPoints(stairs.x, stairs.y, stairs.w, stairs.h));
  const put = (type, r) => {
    yard.push({ type, ...r });
    give(type, 0, rectPoints(r.x, r.y, r.w, r.h));
  };
  const bay = raw.parking && toView(raw.parking.bayRect, brief);
  if ((brief.car || brief.bike) && !bay) return null;
  if (brief.car) put('car', bay);
  if (brief.bike) {
    const at = brief.car ? bikePlace([bay, ...(stairs ? [stairs] : []), ...all[0]], brief) : bay;
    if (!at) return null;
    put('bike', at);
  }
  return {
    design: { v: 1, ...(stairs ? { stairs: 'outside' } : {}), setbacks, rooms, openings: {} },
    program, strategy: raw.strategyId, look: `strategy ${raw.strategyId.replace(/_ALT$/, '_VASTU')}`, site: { use: 'car in front', yard },
  };
}

/** How many rooms stand in a direction that Vastu advises against, worked out from the layout alone. */
function againstVastu(raw) {
  const rooms = raw.floors.flatMap((f) => f.rooms.filter((r) => typeOf(r) !== 'open_terrace'));
  const box = around(rooms);
  return rooms.filter((r) => !r.isExtension && VASTU[r.type]?.bad.includes(getVastuZoneForPoint(r.x + r.w / 2, r.y + r.h / 2, box))).length;
}

/**
 * The layouts of all strategies that have the ticked rooms, the most promising first and the strategies in turn.
 * @param programs the ways to read the brief, from `programs(brief)`
 */
export function strategyHouses(brief, programs) {
  const program = programs.find((p) => p.stairs !== 'inside');
  const input = program && requestFor(brief);
  if (!input) return [];
  const inTurn = (list) => {
    const seen = new Map();
    for (const h of list.sort((a, b) => a.strain - b.strain)) {
      seen.set(h.raw.strategyId, (seen.get(h.raw.strategyId) || 0) + 1);
      h.turn = h.strain + seen.get(h.raw.strategyId) * 7;
    }
    return list.sort((a, b) => a.turn - b.turn);
  };
  const fitting = generateRawCandidates(input, buildIndividualRoomRequirements(input))
    .filter((raw) => toHouse(raw, brief, program))
    .map((raw) => ({ raw, strain: againstVastu(raw) * 34 + planPenalty(raw, input) / 4 }));
  const cache = new Map();
  const refined = inTurn(fitting).slice(0, MOST_REFINED).flatMap(({ raw }) => {
    const better = createRefinements(raw, input, cache).first();
    return [better, raw].map((r) => ({ raw: r, strain: againstVastu(r) * 34 + planPenalty(r, input) / 4 }));
  });
  return inTurn(refined).map(({ raw, strain }) => {
    const house = toHouse(raw, brief, program);
    return house && { ...house, strain };
  }).filter(Boolean);
}
