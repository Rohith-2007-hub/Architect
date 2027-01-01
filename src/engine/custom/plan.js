/**
 * Turns the rooms a customer placed by hand into the same kind of plan the generator makes:
 * walls, doors, windows, furniture, stairs and parking. It always returns a plan that can be
 * drawn and saved; `problems` lists what the customer may want to look at.
 */

import { arrangeHall, clearDrawing } from '../hallArranger.js';
import { populateFloorFurniture } from '../furnitureManager.js';
import { buildPlotGeometry } from '../plotGeometry.js';
import { buildExternalStaircase } from '../staircaseManager.js';
import { populateFloorVentilation } from '../ventilationManager.js';
import { findProblems } from './checks.js';
import { freeStretch, placeDoors } from './doors.js';
import { FloorGrid } from './floorGrid.js';
import { toView, toWorld, VIEW_SIDES } from './frame.js';
import { FLOOR_KEYS, FLOOR_NAMES, ROOM_KINDS, isBath, isBedroom, isHouse } from './roomKinds.js';
import { boxOf, outlineRects, overlapArea, r3 } from './shapes.js';
import { buildDrawnStair, shaftWalls, stairShaft } from './stairs.js';
import { drawWalls, THICK, THIN, wallRect } from './walls.js';

const WIDEST_GAP = 8 + 2 * THIN; // an opening between two rooms up to this wide belongs to the house
const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east' };
const sizeOf = (rects) => rects.reduce((s, r) => s + r.w * r.h, 0);

export function roomNames(rooms) {
  // A name from the customer's drawing stays as it is.
  const names = new Map(rooms.filter((r) => r.name).map((r) => [r.id, r.name]));
  const count = {};
  const total = {};
  const key = (r) => (isBedroom(r.type) ? 'bed' : r.type);
  const sorted = rooms.filter((r) => !r.name).sort((a, b) => a.floor - b.floor || (b.type === 'master_bedroom') - (a.type === 'master_bedroom'));
  for (const r of sorted) total[key(r)] = (total[key(r)] || 0) + 1;
  for (const r of sorted) {
    const n = count[key(r)] = (count[key(r)] || 0) + 1;
    const plain = ROOM_KINDS[r.type]?.name || 'Room';
    names.set(r.id, r.type === 'master_bedroom' && n === 1 ? plain : total[key(r)] > 1 ? `${r.type === 'master_bedroom' ? 'Bedroom' : plain} ${n}` : plain);
  }
  return names;
}

/** Cells between two different rooms that stand no more than a passage apart. */
function gapsBetween(g, owner, stop) {
  const m = g.none();
  const scan = (n, len, at, line) => {
    for (let a = 0; a < n; a++) {
      let last = -1;
      for (let b = 0; b < len; b++) {
        const k = at(a, b);
        if (stop[k]) last = -1;
        else if (owner[k]) {
          if (last >= 0 && b - last > 1 && owner[at(a, last)] !== owner[k] && line[b] - line[last + 1] <= WIDEST_GAP) {
            for (let c = last + 1; c < b; c++) m[at(a, c)] = 1;
          }
          last = b;
        }
      }
    }
  };
  scan(g.ny, g.nx, (j, i) => j * g.nx + i, g.xs);
  scan(g.nx, g.ny, (i, j) => j * g.nx + i, g.ys);
  return m;
}

/** Give every spot of one floor to a room, to the space between rooms, or to an open terrace. */
function shareFloor(floorIndex, rooms, below, stairRect, parked, exact) {
  const fixed = [stairRect, ...parked].filter(Boolean);
  const every = [...rooms.flatMap((r) => r.rects), ...fixed];
  if (!every.length && !below) return { g: null, parts: [], house: null, decks: null };
  const g = new FloorGrid([...every, ...(below || [])], [0, THIN, THICK, THICK + THIN, 2 * THICK]);
  const taken = g.area(fixed);
  const nearFixed = g.grow(taken, THICK);
  const owner = new Int16Array(taken.length);
  const halo = g.none();
  const house = rooms.filter((r) => r.type !== 'open_terrace').sort((a, b) => sizeOf(a.rects) - sizeOf(b.rects));
  const shapes = [];
  const own = (room, clear) => {
    const id = shapes.length + 1;
    const want = g.area(room.rects);
    const mine = g.where((k) => want[k] && !nearFixed[k] && !clear[k] && !owner[k]);
    for (let k = 0; k < mine.length; k++) if (mine[k]) owner[k] = id;
    shapes.push({ room, mask: mine });
    return mine;
  };
  for (const room of house) {
    const edge = g.grow(own(room, halo), THIN);
    for (let k = 0; k < edge.length; k++) if (edge[k]) halo[k] = 1;
  }

  // Empty places between rooms become plain floor of the house.
  const hasDecks = floorIndex > 0 || exact; // a drawing can show a sit-out on the ground
  const balcony = g.area(hasDecks ? rooms.filter((r) => r.type === 'open_terrace').flatMap((r) => r.rects) : []);
  const nearBalcony = g.grow(balcony, THICK);
  const between = gapsBetween(g, owner, g.where((k) => taken[k] || balcony[k]));
  const closed = g.where((k) => owner[k] || between[k]);
  const outside = g.outside(closed);
  const spare = g.where((k) => !owner[k] && !halo[k] && !nearFixed[k] && !nearBalcony[k] && (between[k] || !outside[k]));
  // Left-over floor belongs to the home around it; between two homes it is shared.
  const homes = new Set(house.map((r) => r.unit || 0));
  const unit = homes.size === 1 ? [...homes][0] : 0;
  let n = 0;
  for (const piece of g.pieces(spare)) {
    const rects = g.rects(piece).filter((r) => Math.min(r.w, r.h) > 2 * THICK - 2 * THIN + 0.02);
    if (!rects.length) continue;
    n += 1;
    const id = shapes.length + 1;
    const mask = g.area(rects);
    for (let k = 0; k < mask.length; k++) if (mask[k]) owner[k] = id;
    shapes.push({ room: { id: `space${n}`, type: 'passage', name: '', isSpace: true, unit }, mask });
  }
  const houseMask = g.where((k) => owner[k] > 0);
  const houseEdge = g.grow(houseMask, THICK);

  // Balconies, and the roof of the floor below wherever this floor steps back.
  const decks = g.none();
  if (hasDecks) {
    const nearHouse = g.where((k) => houseEdge[k] || houseMask[k]);
    for (const room of rooms.filter((r) => r.type === 'open_terrace')) {
      const mask = own(room, nearHouse);
      // A small gap to the wall of the house belongs to the balcony.
      const slot = slotBetween(g, mask, nearHouse);
      for (let k = 0; k < mask.length; k++) if (slot[k] && !nearHouse[k] && !owner[k] && !nearFixed[k]) mask[k] = 1, owner[k] = shapes.length;
      for (let k = 0; k < mask.length; k++) if (mask[k]) decks[k] = 1;
    }
    const roof = below?.length ? g.close(g.area(below), THICK) : g.none();
    const open = g.where((k) => roof[k] && !nearHouse[k] && !nearFixed[k] && !decks[k]);
    let t = 0;
    for (const piece of g.pieces(open)) {
      const rects = g.rects(piece).filter((r) => Math.min(r.w, r.h) >= 0.5);
      if (sizeOf(rects) < 3) continue;
      t += 1;
      const mask = g.area(rects);
      for (let k = 0; k < mask.length; k++) if (mask[k]) decks[k] = 1, owner[k] = shapes.length + 1;
      shapes.push({ room: { id: `terrace${t}`, type: 'open_terrace', name: 'Open Terrace', isSpace: true }, mask });
    }
  }

  const parts = [];
  for (const { room, mask } of shapes) {
    const rects = g.rects(mask).filter((r) => Math.min(r.w, r.h) >= 0.3);
    const id = `f${floorIndex}_${room.id}`;
    rects.forEach((r, i) => parts.push({
      id: i ? `${id}_wing_${i}` : id, room: room.id, name: room.name, type: room.type, floor: floorIndex, ...r, areaSqFt: r3(r.w * r.h),
      isBedroom: isBedroom(room.type) && i === 0, isExtension: i > 0, ...(rects.length > 1 ? { mergeGroup: `${id}_group` } : {}),
      ...(room.unit ? { unit: room.unit } : {}), ...(room.isSpace ? { isSpace: true } : {}), ...(room.type === 'kitchen' ? { walled: true } : {}), furniture: [],
    }));
  }
  return { g, parts, house: houseMask, decks };
}

/** What is solid on this floor: the walls, and the posts that fill the corners between them. */
/** Cells in a slot no wider than a wall that has `a` on one side and `b` straight across from it. */
function slotBetween(g, a, b) {
  const meets = (k, step, mask) => {
    const line = Math.abs(step) === 1 ? g.xs : g.ys;
    const at = (n) => (Math.abs(step) === 1 ? n % g.nx : Math.floor(n / g.nx));
    for (let n = k + step; n >= 0 && n < mask.length && (Math.abs(step) !== 1 || Math.floor(n / g.nx) === Math.floor(k / g.nx)); n += step) {
      if (mask[n]) return true;
      if (Math.min(Math.abs(line[at(n) + 1] - line[at(k)]), Math.abs(line[at(k) + 1] - line[at(n)])) > THICK) return false;
    }
    return false;
  };
  return g.where((k) => !a[k] && !b[k] && [1, -1, g.nx, -g.nx].some((step) => meets(k, step, a) && meets(k, -step, b)));
}

function shellOf({ g, house, decks }, walls, parts) {
  if (!g) return { walls: [], posts: [], inner: [], guards: [], guardPosts: [], seams: [] };
  const open = walls.internalWalls.filter((w) => w.open).map(wallRect);
  const flowing = g.area([...parts.filter((p) => ['living', 'dining', 'passage', 'family_lounge'].includes(p.type)), ...open]);
  const around = g.grow(house, THICK);
  const solid = g.where((k) => around[k] && !house[k] && !decks[k]);
  const drawn = g.area([...walls.externalWalls.filter((w) => parts.find((p) => p.id === w.roomId).type !== 'open_terrace'), ...walls.internalWalls].map(wallRect));
  const left = g.where((k) => solid[k] && !drawn[k]);
  const seams = [...open];
  const posts = [];
  const inner = [];
  const free = (k) => !solid[k] && !house[k];
  const atAir = g.where((k) => solid[k] && [k - 1, k + 1, k - g.nx, k + g.nx].some(free));
  for (const piece of g.pieces(left)) {
    for (const r of g.rects(piece)) {
      const sides = [[r.x - 0.05, r.y + r.h / 2], [r.x + r.w + 0.05, r.y + r.h / 2], [r.x + r.w / 2, r.y - 0.05], [r.x + r.w / 2, r.y + r.h + 0.05]];
      const cell = (x, y) => g.cy.findIndex((_, j) => y > g.ys[j] && y < g.ys[j + 1]) * g.nx + g.cx.findIndex((_, i) => x > g.xs[i] && x < g.xs[i + 1]);
      if (Math.max(r.w, r.h) < THIN + 0.03 && sides.every(([x, y]) => flowing[cell(x, y)])) seams.push(r);
      else {
        const m = g.area([r]);
        (m.some((on, k) => on && atAir[k]) ? posts : inner).push(r);
      }
    }
  }
  const seamMask = g.area(seams);
  const guardWalls = walls.externalWalls.filter((w) => parts.find((p) => p.id === w.roomId).type === 'open_terrace').map(wallRect);
  const guardDrawn = g.area(guardWalls);
  const nearDecks = g.grow(decks, THICK);
  const guardPosts = g.rects(g.where((k) => nearDecks[k] && !decks[k] && !house[k] && !solid[k] && !guardDrawn[k])).filter((r) => Math.max(r.w, r.h) <= THICK + 0.02);
  const porch = parts.filter((p) => !p.floor && p.type === 'open_terrace');
  if (porch.length) posts.push(...guardPosts.splice(0)); // a sit-out on the ground stands under a roof, which its corner posts carry
  return {
    walls: g.rects(g.where((k) => solid[k] && !seamMask[k])), posts, inner, guards: guardWalls, guardPosts, seams,
    ...(porch.length ? { porch: g.rects(g.where((k) => nearDecks[k])) } : {}),
  };
}

function buildStair(room, frame, floors, houseRects) {
  const r = toWorld(boxOf(room.pts), frame);
  const flat = r.w >= r.h;
  const reach = (side) => {
    const near = { north: { x: r.x, y: r.y + r.h, w: r.w, h: 1.2 }, south: { x: r.x, y: r.y - 1.2, w: r.w, h: 1.2 }, west: { x: r.x + r.w, y: r.y, w: 1.2, h: r.h }, east: { x: r.x - 1.2, y: r.y, w: 1.2, h: r.h } }[side];
    return houseRects.reduce((s, h) => s + overlapArea(near, h), 0);
  };
  const sides = flat ? ['north', 'south'] : ['west', 'east'];
  const front = sides.includes(frame.facing) ? frame.facing : sides[0];
  const other = OPPOSITE[front];
  const attachSide = reach(other) > reach(front) + 0.01 ? other : front;
  const outerRect = { north: { x: 0, y: r.y + r.h, w: 0, h: 0 }, south: { x: 0, y: r.y, w: 0, h: 0 }, west: { x: r.x + r.w, y: 0, w: 0, h: 0 }, east: { x: r.x, y: 0, w: 0, h: 0 } }[attachSide];
  const { plotW, plotH } = frame;
  const stair = buildExternalStaircase({ outerRect: { ...outerRect, x: outerRect.x || r.x - 1, y: outerRect.y || r.y - 1 }, plotW, plotH, facing: frame.facing, sides: {} },
    attachSide, flat ? r.x : r.y, flat ? r.w : r.h, flat ? r.h : r.w, attachSide === OPPOSITE[frame.facing] ? 'rear' : 'front', floors);
  return { ...stair, isHandPlaced: true, isAtHouse: reach(attachSide) > 1 };
}

function buildParking(car, bike, frame, door) {
  const main = car || bike;
  const { plotWidth: W, plotLength: L } = frame;
  const gate = (x, w) => toWorld({ x: r3(Math.max(0.3, Math.min(W - w - 0.3, x))), y: r3(L - 0.5), w, h: 0.5 }, frame);
  const parking = { type: car && bike ? 'car_bike' : car ? 'single_car' : 'single_bike', label: car ? 'Car Parking' : 'Bike Parking', vehicles: [], pedestrianPath: null, gateRect: null, pedGateRect: null };
  const doorView = door ? toView({ x: door.x, y: door.y, w: door.xEnd - door.x, h: door.yEnd - door.y }, frame) : null;
  const walk = doorView && VIEW_SIDES[frame.facing].bottom === door.side ? { x: r3(doorView.x + doorView.w / 2 - 1.75), y: r3(doorView.y + doorView.h), w: 3.5 } : { x: r3(W / 2 - 1.75), y: L, w: 3.5 };
  let bay = null;
  if (main) {
    bay = boxOf(main.pts);
    parking.bayUv = { u: bay.x, v: r3(L - bay.y - bay.h), du: bay.w, dv: bay.h };
    parking.bayRect = toWorld(bay, frame);
    const put = (kind, room, long, wide) => {
      const b = boxOf(room.pts);
      const up = b.h >= b.w;
      const [w, h] = up ? [Math.min(wide, b.w - 0.4), Math.min(long, b.h - 0.4)] : [Math.min(long, b.w - 0.4), Math.min(wide, b.h - 0.4)];
      parking.vehicles.push({ kind, ...toWorld({ x: b.x + (b.w - w) / 2, y: b.y + (b.h - h) / 2, w, h }, frame) });
    };
    if (car) put('car', car, 13.5, 5.8);
    if (bike) put('bike', bike, 6, 2.5);
    const wide = car ? Math.min(10, Math.max(8, bay.h >= bay.w ? bay.w : 9)) : 4;
    parking.gateRect = gate(bay.x + (bay.w - wide) / 2, wide);
  }
  const apart = !bay || walk.x + walk.w < bay.x - 0.6 || walk.x > bay.x + bay.w + 0.6;
  if (apart) {
    parking.pedGateRect = gate(walk.x, walk.w);
    const path = { ...walk, h: r3(L - walk.y) };
    if (path.h > 1.5) parking.pedestrianPath = toWorld(path, frame);
  }
  return main ? parking : { ...parking, label: 'Gate', bayRect: null, bayUv: null };
}

/** Everything about the plan that follows from the design. Quick enough to run after each change. */
export function buildCustomPlan(design, input, { furnish = true } = {}) {
  const exact = design.exact === true; // from a drawing: nothing is moved, added or left out
  const { plotWidth, plotLength, facing, floors: floorKey } = input;
  const turned = facing === 'east' || facing === 'west';
  const frame = { plotWidth, plotLength, facing, plotW: turned ? plotLength : plotWidth, plotH: turned ? plotWidth : plotLength };
  const floorCount = FLOOR_KEYS.indexOf(floorKey) + 1 || 1;
  const placed = design.rooms.filter((r) => r.floor < floorCount && ROOM_KINDS[r.type]);
  const names = roomNames(placed);
  const rooms = placed.filter((r) => isHouse(r.type)).map((r) => ({ ...r, name: names.get(r.id), rects: outlineRects(r.pts).map((q) => toWorld(q, frame)) }));
  const find = (type) => placed.find((r) => r.type === type);
  const [stairRoom, car, bike] = ['stairs', 'car', 'bike'].map(find);
  const onFloor = (test) => rooms.filter((r) => test(r.floor)).flatMap((r) => r.rects.map((q) => ({ ...q, type: r.type })));
  let stairRect = stairRoom ? toWorld(boxOf(stairRoom.pts), frame) : null;
  const isShaft = exact || Boolean(design.stairs);
  if (isShaft && stairRect) stairRect = stairShaft(stairRect, onFloor(() => true));
  const parked = [car, bike].filter(Boolean).map((r) => toWorld(boxOf(r.pts), frame));

  const shares = [];
  for (let i = 0; i < floorCount; i++) {
    const below = i ? shares[i - 1].parts.filter((p) => p.type !== 'open_terrace' || i === 1) : null;
    shares.push(shareFloor(i, rooms.filter((r) => r.floor === i), below, stairRect, i ? [] : parked, exact));
  }
  const all = shares.flatMap((s) => s.parts);
  const houseParts = all.filter((p) => p.type !== 'open_terrace');
  const box = all.length ? boxOf(all.flatMap((p) => [[p.x, p.y], [p.x + p.w, p.y + p.h]])) : toWorld({ x: plotWidth / 2 - 2, y: plotLength / 2 - 2, w: 4, h: 4 }, frame);
  const seen = toView(box, frame);
  const side = facing === 'south' || facing === 'west';
  const [left, right] = [seen.x - THICK, plotWidth - seen.x - seen.w - THICK];
  const geom = buildPlotGeometry(input, { front: plotLength - seen.y - seen.h - THICK, rear: seen.y - THICK, sideU0: side ? left : right, sideU1: side ? right : left });
  geom.isEmpty = !all.length;
  geom.footprint = shares[0].g ? shares[0].g.rects(shares[0].g.grow(shares[0].house, THICK)) : [];
  if (all.length) geom.outerAreaSqFt = r3(sizeOf(geom.footprint));

  const stair = !stairRoom ? null : isShaft ? { ...buildDrawnStair(stairRect, floorCount, onFloor((f) => !f), onFloor((f) => f > 0), design.stairs), isHandPlaced: true, isAtHouse: true } : buildStair(stairRoom, frame, floorCount, (floorCount > 1 ? shares.slice(1).flatMap((s) => s.parts) : houseParts));
  if (shares[0].g && (stair?.isInside || shares[0].parts.some((p) => p.type === 'open_terrace'))) {
    // The floor goes on under stairs inside the house and under a sit-out.
    const { g, house, decks } = shares[0];
    const shaft = g.area(stair?.isInside ? [stairRect] : []);
    geom.footprint = g.rects(g.grow(g.where((k) => house[k] || decks[k] || shaft[k]), THICK));
  }
  const moved = (floor) => (key) => {
    const m = design.openings?.[`${floor}:${key}`];
    const room = m && Number.isFinite(m.fx) && design.rooms.find((r) => r.id === m.room);
    if (!room) return null;
    const b = boxOf(room.pts);
    return toWorld({ x: b.x + m.fx * b.w, y: b.y + m.fy * b.h, w: 0, h: 0 }, frame);
  };
  const hidden = (floor) => (key) => Boolean(key && design.openings?.[`${floor}:${key}`]?.off);

  const problems = [];
  const floors = shares.map((share, i) => {
    const { parts } = share;
    const mine = Object.entries(design.openings || {}).filter(([k]) => k.startsWith(`${i}:`)).map(([k, o]) => ({ ...o, key: k.slice(2) }));
    const walls = drawWalls(parts, exact ? new Set(mine.filter((o) => o.own || o.wall).map((o) => o.key)) : null);
    const shell = shellOf(share, walls, parts);
    const shaft = parts.length ? shaftWalls(stair, parts) : [];
    shaft.forEach((w, n) => { w.id = `ext_shaft_${n + 1}`; });
    const fp = { floorIndex: i, floorName: FLOOR_NAMES[i], rooms: parts, shell, connectivity: { ...walls, externalWalls: [...walls.externalWalls, ...shaft], doors: [], graph: null, mainEntrance: null, upperStairDoor: null, upperHouseEntryDoor: null, rearDoor: null }, windows: [], validation: { ok: true } };
    if (!parts.length) return fp;
    shell.walls.push(...shaft.map(wallRect));
    const own = mine.filter((o) => o.own && !o.off && o.key.includes('|')).map((o) => o.key);
    const free = mine.filter((o) => o.key.startsWith('door:') && !o.off).map((o) => ({ ...o, at: moved(i)(o.key) })).filter((o) => o.at);
    const chosen = (key) => mine.find((o) => o.key === key && o.own) || null;
    const { doors, unreached, lost, ...ways } = placeDoors({
      parts, walls, floorIndex: i, facing, stair: i || stair?.isInside ? stair : null, moved: moved(i), hidden: hidden(i), own, free, chosen, exact,
      blocked: i ? [] : [...parts, ...parked, ...(stair ? [stair.rect] : [])],
    });
    Object.assign(fp.connectivity, ways, { doors });
    fp.unreached = unreached;
    // No windows are added towards stairs inside the house.
    const besideStair = (w) => {
      const [b, c] = [wallRect(w), stair.innerRect];
      return overlapArea(b, { x: c.x - THICK - 0.1, y: c.y - THICK - 0.1, w: c.w + 2 * THICK + 0.2, h: c.h + 2 * THICK + 0.2 }) > b.w * b.h * 0.5;
    };
    fp.windows = populateFloorVentilation(stair?.isInside ? { ...fp, connectivity: { ...fp.connectivity, externalWalls: walls.externalWalls.filter((w) => !besideStair(w)) } } : fp, geom, stair);
    placeWindows(fp, design.openings || {}, i);
    fp.lost = [...lost.map((key) => ({ key, rooms: key.startsWith('door:') ? [design.openings[`${i}:${key}`].room] : key.split('|') })), ...placeOwnWindows(fp, design.openings || {}, moved(i), i, stair)];
    if (furnish) {
      populateFloorFurniture(fp);
      try {
        arrangeHall(fp);
        clearDrawing(fp);
      } catch {
        // An odd shape can be too much for the hall arranger; the plain placement stays.
      }
    }
    return fp;
  });

  const candidate = {
    strategyId: 'HAND_DRAWN', strategyLabel: 'Designed by hand', optionTag: 'My design', isHandDrawn: true, plotGeom: geom,
    externalStair: stair, rearCornerBath: null, parking: buildParking(car, bike, frame, floors[0].connectivity.mainEntrance),
    input: { ...input }, scores: { overall: 100 }, floors, deviations: [],
  };
  if (exact) candidate.isDrawn = true;
  if (stair) stair.roofGateRect = roofGate(stair, floors[floorCount - 1]);
  problems.push(...findProblems({ design, placed, names, candidate, frame }));
  return { candidate, problems, canBuild: !problems.some((p) => p.stops3d) };
}

/** Where the last flight steps out onto the roof. */
function roofGate(stair, top) {
  const e = stair.stairInfo.upperLandingEdge;
  const flat = e.orientation === 'h';
  const near = flat ? { x: e.start, y: e.wallPos - 1.2, w: e.end - e.start, h: 2.4 } : { x: e.wallPos - 1.2, y: e.start, w: 2.4, h: e.end - e.start };
  if (!top.rooms.some((r) => r.type !== 'open_terrace' && overlapArea(near, r) > 0.5)) return null;
  return flat ? { x: e.start, y: r3(e.wallPos - 0.4), w: r3(e.end - e.start), h: 0.8 } : { x: r3(e.wallPos - 0.4), y: e.start, w: 0.8, h: r3(e.end - e.start) };
}

/** Name each window so that it can be moved, and put the moved ones where they were left. */
function placeWindows(fp, openings, floor) {
  if (openings[`${floor}:auto`]?.off) fp.windows = []; // only the windows of the customer's own drawing
  const count = {};
  const walls = new Map([...fp.connectivity.externalWalls, ...fp.connectivity.internalWalls].map((w) => [w.id, w]));
  fp.windows = fp.windows.filter((win) => {
    const room = fp.rooms.find((r) => r.id === win.roomId);
    const n = count[`${room.room}:${win.side}`] = (count[`${room.room}:${win.side}`] || 0) + 1;
    win.key = `win:${room.room}:${win.side}:${n}`;
    const m = openings[`${floor}:${win.key}`];
    if (m?.off) return false;
    const w = walls.get(win.wallId);
    if (!m || !Number.isFinite(m.t) || !w) return true;
    const [k0, k1, w0, w1] = win.orientation === 'h' ? ['x', 'xEnd', w.x0, w.x1] : ['y', 'yEnd', w.y0, w.y1];
    const from = r3(Math.max(w0 + 0.3, Math.min(w1 - 0.3 - win.width, w0 + m.t * (w1 - w0) - win.width / 2)));
    const hits = fp.connectivity.doors.some((d) => d.wallId === w.id && Math.min(d[k1], from + win.width) - Math.max(d[k0], from) > -0.2);
    if (!hits) [win[k0], win[k1]] = [from, r3(from + win.width)];
    return true;
  });
}

/** Windows at places the customer chose. Returns those that found no outer wall. */
function placeOwnWindows(fp, openings, moved, floor, stair) {
  const lost = [];
  const { externalWalls, doors } = fp.connectivity;
  for (const [full, o] of Object.entries(openings)) {
    if (!full.startsWith(`${floor}:new:`)) continue;
    const key = full.slice(2);
    const at = moved(key);
    const parts = fp.rooms.filter((r) => r.room === o.room && r.type !== 'open_terrace');
    let best = null;
    for (const w of at ? externalWalls.filter((q) => parts.some((p) => p.id === q.roomId)) : []) {
      const flat = w.orientation === 'h';
      const [w0, w1, across] = flat ? [w.x0, w.x1, Math.abs(at.y - w.y0)] : [w.y0, w.y1, Math.abs(at.x - w.x0)];
      const [k0, k1] = flat ? ['x', 'xEnd'] : ['y', 'yEnd'];
      const mid = flat ? at.x : at.y;
      // What is left of the wall beside its doors, the stairs and other windows of the customer.
      const edge = stair?.sharedEdge;
      const taken = [
        ...doors.filter((d) => d.wallId === w.id).map((d) => [d[k0] - 0.35, d[k1] + 0.35]),
        ...fp.windows.filter((q) => q.isOwn && q.wallId === w.id).map((q) => [q[k0] - 0.3, q[k1] + 0.3]),
        ...(edge && edge.side === w.side && Math.abs((flat ? w.y0 : w.x0) - edge.wallPos) < 1.1 ? [[edge.start - 0.1, edge.end + 0.1]] : []),
      ];
      const spot = freeStretch(w0 + 0.3, w1 - 0.3, taken, mid, o.w, 1.2);
      if (spot && across + spot.off < 5 && (!best || across + spot.off < best.off)) best = { ...spot, off: across + spot.off, w, flat, k0, k1 };
    }
    if (!best) {
      lost.push({ key, rooms: [o.room] });
      continue;
    }
    const { w, flat, start, width, k0, k1 } = best;
    const outer = w.side === 'north' ? w.y0 - THICK : w.side === 'west' ? w.x0 - THICK : flat ? w.y0 : w.x0;
    const room = parts.find((p) => p.id === w.roomId);
    const win = {
      id: `own_${key.slice(4)}`, key, isOwn: true, wallId: w.id, roomId: w.roomId, kind: isBath(room.type) || room.type === 'utility' ? 'ventilator' : 'window',
      side: w.side, orientation: w.orientation, width,
      ...(flat ? { x: start, xEnd: r3(start + width), y: r3(outer), yEnd: r3(outer + THICK) } : { x: r3(outer), xEnd: r3(outer + THICK), y: start, yEnd: r3(start + width) }),
    };
    fp.windows = fp.windows.filter((q) => q.isOwn || q.wallId !== w.id || Math.min(q[k1], win[k1]) - Math.max(q[k0], win[k0]) < -0.3);
    fp.windows.push(win);
  }
  return lost;
}

/** The middle of the longest free stretch of a room's outer walls, or for a door of all its walls. */
export function windowSpot(fp, roomId, { isDoor = false } = {}) {
  const parts = fp.rooms.filter((r) => r.room === roomId && r.type !== 'open_terrace');
  const mine = (id) => parts.some((p) => p.id === id);
  const { externalWalls, internalWalls } = fp.connectivity;
  const inner = isDoor ? internalWalls.filter((q) => !q.open && mine(q.roomA) !== mine(q.roomB)) : [];
  // A door to another room is more useful than one to the outside.
  const outer = externalWalls.filter((q) => mine(q.roomId) && (!isDoor || !fp.floorIndex || q.terraceRoomId));
  return longest(fp, inner, 2.4) || longest(fp, outer, isDoor ? 2.4 : 1.5);
}

function longest(fp, walls, least) {
  let best = null;
  for (const w of walls) {
    const flat = w.orientation === 'h';
    const [w0, w1, k0, k1] = flat ? [w.x0, w.x1, 'x', 'xEnd'] : [w.y0, w.y1, 'y', 'yEnd'];
    const taken = [...fp.connectivity.doors, ...fp.windows].filter((d) => d.wallId === w.id).map((d) => [d[k0] - 0.35, d[k1] + 0.35]).sort((a, b) => a[0] - b[0]);
    let from = w0 + 0.3;
    for (const [a, b] of [...taken, [w1 - 0.3, Infinity]]) {
      if (a - from >= least && (!best || a - from > best.length)) best = { length: r3(a - from), x: flat ? (from + a) / 2 : w.x0, y: flat ? w.y0 : (from + a) / 2 };
      from = Math.max(from, b);
    }
  }
  return best;
}
