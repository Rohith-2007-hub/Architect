/**
 * Turns what was read from a drawing into a design, the way it is drawn: every room keeps its place,
 * size, shape and name, and only the doors and windows of the drawing are set. Pure functions: no
 * page, no network. Nothing read is dropped quietly: each room, door and window ends in the design
 * or in `doubts`, the list the customer goes through.
 */

import { cleanDesign, cleanName, MOST_ROOMS } from './design.js';
import { toView } from './frame.js';
import { buildCustomPlan, roomNames } from './plan.js';
import { FLOOR_KEYS, ROOM_KINDS, isBedroom, isHouse } from './roomKinds.js';
import { boxOf, cleanOutline, insideOutline, isGoodOutline, outlineArea, overlapArea, r3, rectPoints } from './shapes.js';
import { flows, THICK, THIN, wallRect } from './walls.js';

const MM = 304.8;
const near = (a, b) => Math.abs(a - b) <= 0.1 * Math.max(a, b);
const feet = (v) => {
  const inch = Math.round(v * 12);
  return inch % 12 ? `${Math.floor(inch / 12)}'${inch % 12}"` : `${inch / 12}'`;
};

/** A printed length in feet: 12'6", 12 ft, 3.5 m, 3500. Null when it is not a length. */
export function parseLength(text) {
  const s = String(text ?? '').toLowerCase().replace(/[’′`]/g, "'").replace(/[”″]|''/g, '"').replace(/,(?=\d{3})/g, '').trim();
  let m = /^(\d+(?:\.\d+)?)\s*(mm|cm|m|mtrs?|met(?:er|re)s?)\.?$/.exec(s);
  let v = null;
  if (m) v = Number(m[1]) * ({ mm: 1, cm: 10 }[m[2]] || 1000) / MM;
  else if ((m = /^(\d+(?:\.\d+)?)\s*(?:'|ft\.?|feet|foot)\s*-?\s*(?:(\d+(?:\.\d+)?)\s*(?:"|in\.?|inch(?:es)?)?)?$/.exec(s))) v = Number(m[1]) + Number(m[2] || 0) / 12;
  else if ((m = /^(\d+(?:\.\d+)?)$/.exec(s))) v = Number(m[1]) >= 1000 ? Number(m[1]) / MM : Number(m[1]);
  return v > 0 && v < 1000 ? r3(v) : null;
}

/** "12'0\" x 10'6\"" as two lengths in feet, or null. */
export function parseSize(text) {
  const parts = String(text ?? '').split(/\s*(?:[x×*]|\bby\b)\s*/i).map((p) => p.trim());
  if (parts.length !== 2) return null;
  const unit = /(mm|cm|m|mtrs?|met(?:er|re)s?)\.?$/i.exec(parts[1])?.[0];
  if (unit && /^[\d.]+$/.test(parts[0])) parts[0] += unit;
  const [a, b] = parts.map(parseLength);
  return a && b ? [a, b] : null;
}

/** The part of the plot, in feet, that the marked rectangle stands for. */
export function markedArea({ plotWidth: W, plotLength: L }, marked, gaps) {
  if (marked !== 'house') return { x: 0, y: 0, w: W, h: L };
  return { x: gaps.left, y: gaps.rear, w: W - gaps.left - gaps.right, h: L - gaps.rear - gaps.front };
}

/** From a place on the picture to feet on the plot. `mark` is the rectangle, in the picture's own units. */
export const toPlot = (mark, area) => ([x, y]) => [area.x + ((x - mark.x) / mark.w) * area.w, area.y + ((y - mark.y) / mark.h) * area.h];

/** An outline with only level and upright walls. `bent` tells that a wall was slanted or curved. */
export function squareUp(raw) {
  const pts = raw.filter((p, i) => Math.hypot(p[0] - raw[(i + 1) % raw.length][0], p[1] - raw[(i + 1) % raw.length][1]) > 0.05);
  const b = boxOf(raw);
  const box = rectPoints(b.x, b.y, b.w, b.h);
  if (pts.length < 4) return { pts: box, bent: pts.length === 3 };
  const edges = pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length];
    const [dx, dy] = [Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1])];
    const flat = dx >= dy;
    return { flat, length: Math.hypot(dx, dy), lean: Math.min(dx, dy) / Math.max(dx, dy), at: flat ? (p[1] + q[1]) / 2 : (p[0] + q[0]) / 2 };
  });
  const bent = edges.some((e) => e.length > 1.5 && e.lean > 0.2);
  const start = edges.findIndex((e, i) => e.flat !== edges[(i + edges.length - 1) % edges.length].flat);
  if (start < 0) return { pts: box, bent: true };
  const runs = [];
  for (let i = 0; i < edges.length; i++) {
    const e = edges[(start + i) % edges.length];
    const last = runs.at(-1);
    if (last && last.flat === e.flat) {
      last.at = (last.at * last.length + e.at * e.length) / (last.length + e.length);
      last.length += e.length;
    } else runs.push({ ...e });
  }
  const out = runs.map((r, i) => {
    const prev = runs[(i + runs.length - 1) % runs.length];
    return r.flat ? [prev.at, r.at] : [r.at, prev.at];
  });
  const isClose = runs.length >= 4 && Math.abs(outlineArea(out) - outlineArea(pts)) < outlineArea(pts) * 0.2;
  return { pts: isClose ? out : box, bent };
}

const KINDS = {
  hall: 'living', living: 'living', bedroom: 'other_bedroom', bath: 'common_bath', toilet: 'common_bath', balcony: 'open_terrace', terrace: 'open_terrace', lounge: 'living',
  verandah: 'open_terrace', sitout: 'open_terrace', porch: 'open_terrace',
};
/** What stands in a room the reader had no word for. It keeps its own name; other rooms stay without furniture. */
const LIKE = [
  [/guest|child|kid|parent|bed/i, 'other_bedroom'], [/wash|laundry|work ?area/i, 'utility'], [/foyer|lobby|corridor|hallway/i, 'passage'],
  [/family|lounge|\btv\b|theat|sitting/i, 'living'], [/w\.?c\b|powder|toilet|bath/i, 'common_bath'], [/dining/i, 'dining'], [/kitchen/i, 'kitchen'], [/store/i, 'store'],
];
const LAND = /^(open|garden|setback)$/;
const count = (n, one, many) => (n === 1 ? one : `${n} ${many}`);

/**
 * @param pages [{ floor, rooms, doors, windows, notes, skipped }], all places in feet on the plot, the road at the bottom
 * @param notes what was assumed while the drawing was placed
 * @returns { design, floors, doubts: [{ id, text, rooms, floor }], trace }
 */
export function designFromReading({ pages, plot, notes = [] }) {
  const rooms = [];
  const doubts = [];
  const trace = [];
  const doubt = (floor, text, ids = []) => doubts.push({ id: `read${doubts.length + 1}`, floor, text, rooms: ids });
  for (const text of notes) doubt(0, text);
  const order = [...pages].sort((a, b) => a.floor - b.floor);

  for (const page of order) {
    const { floor } = page;
    const flat = page.rooms.map((room, i) => ({ room, i, type: kindOf(room), ...squareUp(room.pts) }));
    for (const { room, i, type: first, pts: drawn, bent } of flat) {
      const label = cleanName(room.label);
      const word = label || room.type.replace(/_/g, ' ');
      const done = (as) => trace.push({ kind: 'room', floor, i, as });
      const box = boxOf(drawn);
      const near = (test) => flat.some((f) => f.room !== room && test(f.type) && overlapArea(boxOf(f.pts), box, 1.2) > 1.5);
      let type = first;
      if (LAND.test(room.type)) {
        // Open ground stays open; a shaft between rooms has walls all around.
        const shut = [[box.x, box.y - 1.2, box.w, 1.2], [box.x, box.y + box.h, box.w, 1.2], [box.x - 1.2, box.y, 1.2, box.h], [box.x + box.w, box.y, 1.2, box.h]]
          .filter(([x, y, w, h]) => flat.reduce((s, f) => s + (f.room === room ? 0 : overlapArea(boxOf(f.pts), { x, y, w, h })), 0) > w * h * 0.4).length;
        if (shut < 4) {
          done('open');
          continue;
        }
        type = 'room';
      }
      if (room.type === 'bath' && near(isBedroom) && !near((t) => t === 'living' || t === 'passage' || t === 'dining')) type = 'attached_bath';

      const has = rooms.find((r) => r.type === type);
      if (type === 'stairs' && has) {
        if (floor > 0 && overlapArea(boxOf(has.pts), box, 2) > 0) {
          done(has.id); // the same stairs, seen again on the next floor
          continue;
        }
        type = 'room';
      }
      const kind = ROOM_KINDS[type];
      if (kind.outdoor && (has || floor > 0)) {
        doubt(floor, has ? `A second “${word}” was not placed, because a plan holds one.` : `“${word}” was not placed, because it belongs on the ground floor.`);
        done('note');
        continue;
      }
      const pts = inPlot(cleanOutline(printedSize(room, drawn)), kind.outdoor ? 0 : THICK, plot);
      if (!isGoodOutline(pts, 1) || rooms.length >= MOST_ROOMS) {
        doubt(floor, rooms.length >= MOST_ROOMS ? `“${word}” was not placed, because the plan is full.` : `“${word}” is too small to place. Add it by hand if you need it.`);
        done('note');
        continue;
      }
      const id = `r${rooms.length + 1}`;
      rooms.push({ id, type, floor: type === 'stairs' ? 0 : floor, pts, ...(label ? { name: label } : {}) });
      done(id);
      if (type === 'room' && room.type === 'stairs') doubt(floor, 'These second stairs are built as a plain room, because a plan holds one staircase.', [id]);
      if (bent) doubt(floor, `“${word}” has a slanted or curved wall in the drawing. Here its walls are straight.`, [id]);
      if (room.sure === false) doubt(floor, `“${word}” was hard to read. Check its size and name.`, [id]);
    }
  }

  const apart = gapsSeen(rooms);
  const lined = lineUp(rooms);
  for (const page of order) {
    for (const t of trace.filter((q) => q.kind === 'room' && q.floor === page.floor)) {
      const r = lined.find((q) => q.id === t.as);
      const said = r && r.type !== 'stairs' && parseSize(page.rooms[t.i].size);
      if (!said) continue;
      const b = boxOf(r.pts);
      if (!(near(said[0], b.w) && near(said[1], b.h)) && !(near(said[1], b.w) && near(said[0], b.h))) doubt(page.floor, `The drawing gives “${r.name || ROOM_KINDS[r.type].name}” as ${feet(said[0])} × ${feet(said[1])}. Here it came out as ${feet(b.w)} × ${feet(b.h)}.`, [r.id]);
    }
  }
  const design = { v: 1, exact: true, setbacks: { front: 0, rear: 0, left: 0, right: 0 }, rooms: lined, openings: {} };
  design.setbacks = openGround(design, plot);
  const names = roomNames(design.rooms);
  const floors = FLOOR_KEYS[Math.max(0, ...pages.map((p) => p.floor))];
  // Rooms with a wall between them in the drawing keep it, also where halls and passages usually flow together.
  for (const [floor, pair] of apart) design.openings[`${floor}:${pair}`] = { wall: true };

  // Doors and windows stand on walls, so the walls are drawn first.
  const input = { ...plot, floors, unit: 'ft' };
  const { candidate } = buildCustomPlan(design, input, { furnish: false });
  const shaft = candidate.externalStair?.isInside ? toView(candidate.externalStair.innerRect, plot) : null;
  for (const page of order) {
    const { floor } = page;
    const follow = (p) => followRoom(p, rooms.filter((r) => r.floor === floor && isHouse(r.type)), design);
    const walls = wallsOf(candidate.floors[floor], plot).map((q) => ({ ...q, isStair: Boolean(shaft && q.rooms.length === 1 && !q.deck && outsideBy([q.box.x + q.box.w / 2, q.box.y + q.box.h / 2], shaft) < THICK + 0.1) }));
    const key = (name) => `${floor}:${name}`;
    let extra = 0;
    let left = 0;
    const read = page.doors.map((d, i) => {
      const [at, w] = d.at ? [d.at, null] : [[(d.from[0] + d.to[0]) / 2, (d.from[1] + d.to[1]) / 2], Math.hypot(d.from[0] - d.to[0], d.from[1] - d.to[1])];
      const place = follow(at);
      return { i, kind: d.kind, w, place, wall: place && closest(walls, place.point, place.room, d.kind === 'main') };
    });
    // The entrance: the door marked as such, else the outer door closest to the road.
    const outer = read.filter((d) => d.wall?.rooms.length === 1 && !d.wall.isStair && (!d.wall.deck || !floor));
    const main = floor ? null : outer.find((d) => d.kind === 'main') || outer.sort((a, b) => b.place.point[1] - a.place.point[1])[0];
    for (const { i, kind, w, place, wall } of read) {
      const done = (as) => trace.push({ kind: 'door', floor, i, as });
      if (!wall) {
        left += 1;
        done('note');
        continue;
      }
      const isOpen = kind === 'open';
      const spot = placeIn(design, wall.rooms.find((id) => names.has(id)) || place.room, place.point);
      const own = { ...spot, w: r3(Math.max(2, Math.min(isOpen ? 12 : 6, w || 3))), ...(isOpen ? { open: true } : {}) };
      let name = `door:${extra + 1}`;
      if (wall.isStair || (wall.isOpen && isOpen)) {
        done('open'); // the stairs, and rooms without a wall between them, are open anyway
        continue;
      }
      if (main?.i === i) {
        design.openings[key('main')] = spot;
        done(key('main'));
        continue;
      }
      if (wall.rooms.length === 2) {
        const pair = [...wall.rooms].sort().join('|');
        const isTaken = design.openings[key(pair)]?.own;
        if (!isTaken && wall.rooms.every((id) => names.has(id))) {
          design.openings[key(pair)] = { ...own, own: true };
          done(key(pair));
          continue;
        }
      } else if (wall.deck && !design.openings[key(`deck:${wall.deck}`)]) name = `deck:${wall.deck}`;
      else if (floor && !wall.deck) {
        doubt(floor, `A door of ${names.get(wall.rooms[0]) || 'the passage'} leads into the open on this floor, so it was not placed.`, [wall.rooms[0]].filter((r) => names.has(r)));
        done('note');
        continue;
      }
      if (name.startsWith('door:')) extra += 1;
      design.openings[key(name)] = name.startsWith('deck:') ? spot : own;
      done(key(name));
    }
    if (left) doubt(floor, `${count(left, 'One door', 'doors')} in the drawing could not be matched to a wall.`);

    let n = 0;
    left = 0;
    for (const [i, w] of page.windows.entries()) {
      const place = follow([(w.from[0] + w.to[0]) / 2, (w.from[1] + w.to[1]) / 2]);
      const wall = place && closest(walls.filter((q) => q.rooms.length === 1 && !q.isStair && names.has(q.rooms[0])), place.point, place.room);
      if (!wall) {
        left += 1;
        trace.push({ kind: 'window', floor, i, as: 'note' });
        continue;
      }
      const name = key(`new:${++n}`);
      design.openings[name] = { ...placeIn(design, wall.rooms[0], place.point), w: r3(Math.max(1.5, Math.min(12, Math.hypot(w.from[0] - w.to[0], w.from[1] - w.to[1])))) };
      trace.push({ kind: 'window', floor, i, as: name });
    }
    if (n) design.openings[key('auto')] = { off: true };
    else if (page.rooms.length) doubt(floor, 'No windows were found in the drawing, so usual windows were added. Move or remove them as you like.');
    if (left) doubt(floor, `${count(left, 'One window', 'windows')} in the drawing could not be matched to an outer wall.`);
    if (page.skipped) doubt(floor, `${count(page.skipped, 'One thing', 'things')} in the drawing could not be read. Compare your plan with the picture.`);
    for (const note of page.notes.slice(0, 5)) doubt(floor, `Read from the drawing: ${note}`);
  }

  // A house needs a way in, and every room a door; what the drawing did not show is told.
  const clean = cleanDesign(design, plot.plotWidth, plot.plotLength);
  const built = clean && buildCustomPlan(clean, input, { furnish: false }).candidate;
  for (const [floor, fp] of (built?.floors || []).entries()) {
    const said = (d) => d.isOpenSeam || !d.key || design.openings[`${floor}:${d.key}`]?.fx !== undefined;
    const added = fp.connectivity.doors.filter((d) => d.key && d.key !== 'main' && !said(d));
    const ids = [...new Set(added.map((d) => d.key.replace('deck:', '').split('|').find((id) => names.has(id) && !/^(living|passage|dining)$/.test(clean.rooms.find((r) => r.id === id).type))).filter(Boolean))];
    if (ids.length) doubt(floor, `No door could be read for ${ids.map((id) => names.get(id)).join(', ')}, so ${ids.length > 1 ? 'each got one' : 'one was added'}.`, ids.slice(0, 1));
    if (!floor && fp.rooms.length && !design.openings['0:main']) doubt(0, 'No entrance could be read from the drawing, so a main door was added. Drag it to its place.');
  }
  return { design: clean, floors, doubts, trace };
}

function kindOf(room) {
  const type = KINDS[room.type] || room.type;
  if (LAND.test(type)) return type;
  if (Object.hasOwn(ROOM_KINDS, type) && type !== 'room') return type;
  return LIKE.find(([re]) => re.test(room.label))?.[1] || 'room';
}

/** The size written in a plain room is more exact than its lines on the picture. */
function printedSize(room, pts) {
  const said = pts.length === 4 && room.type !== 'stairs' && parseSize(room.size);
  if (!said) return pts;
  const b = boxOf(pts);
  const isClose = ([w, h]) => Math.abs(w / b.w - 1) < 0.12 && Math.abs(h / b.h - 1) < 0.12;
  const size = [said, [said[1], said[0]]].find(isClose);
  return size ? rectPoints(b.x + (b.w - size[0]) / 2, b.y + (b.h - size[1]) / 2, ...size) : pts;
}

/** Keeps a room and its outer wall on the plot. */
const inPlot = (pts, pad, { plotWidth: W, plotLength: L }) => cleanOutline(pts.map(([x, y]) => [r3(Math.max(pad, Math.min(W - pad, x))), r3(Math.max(pad, Math.min(L - pad, y)))]));

/** Halls and passages side by side that the drawing keeps apart, as [floor, `a|b`]. */
function gapsSeen(rooms) {
  const out = [];
  for (const a of rooms) {
    for (const b of rooms) {
      if (a.id >= b.id || a.floor !== b.floor || !flows(a, b)) continue;
      const [p, q] = [boxOf(a.pts), boxOf(b.pts)];
      const gap = Math.max(q.x - p.x - p.w, p.x - q.x - q.w, q.y - p.y - p.h, p.y - q.y - q.h);
      if (gap > 0.22 && gap < 2) out.push([a.floor, `${a.id}|${b.id}`]);
    }
  }
  return out;
}

const SAME_LINE = 0.6; // walls this close to one line are on it; a reading is not more exact
/**
 * Puts walls that nearly line up on one line, and leaves the thickness of a wall between neighbours.
 * No room moves by more than about half a foot.
 */
function lineUp(rooms) {
  const lined = rooms.map((r) => ({ ...r, pts: r.pts.map((p) => [...p]) }));
  for (const axis of [0, 1]) {
    const edges = lined.filter((r) => isHouse(r.type)).flatMap((r) => {
      const c = middleOf(r.pts);
      return r.pts.flatMap((p, i) => {
        const j = (i + 1) % r.pts.length;
        const q = r.pts[j];
        if (Math.abs(p[axis] - q[axis]) > 0.01) return [];
        const [a, b] = [p[1 - axis], q[1 - axis]].sort((m, n) => m - n);
        return b - a < 0.02 ? [] : [{ r, i, j, a, b, at: p[axis], out: outOf(r.pts, axis, p[axis], (a + b) / 2) || Math.sign(p[axis] - c[axis]) || 1 }];
      });
    });
    const lines = [];
    for (const out of [-1, 1]) {
      let line = null;
      for (const e of edges.filter((q) => q.out === out).sort((p, q) => p.at - q.at)) {
        if (!line || e.at - line.at > SAME_LINE || e.at - line.from > 1 || line.edges.some((q) => q.r === e.r)) lines.push(line = { out, at: e.at, from: e.at, long: 0, edges: [] });
        const long = e.b - e.a;
        line.at = (line.at * line.long + e.at * long) / (line.long + long);
        line.long += long;
        line.edges.push(e);
      }
    }
    // Two rooms back to back: exactly one inner wall between them, unless the drawing shows a thicker one.
    const faces = (p, q) => p.edges.some((e) => q.edges.some((f) => e.r.floor === f.r.floor && e.r !== f.r && e.r.type !== 'open_terrace' && f.r.type !== 'open_terrace' && Math.min(e.b, f.b) - Math.max(e.a, f.a) > 0.7));
    for (const p of lines.filter((q) => q.out === 1)) {
      for (const q of lines.filter((o) => o.out === -1)) {
        const gap = q.at - p.at;
        if (gap < -1.2 || gap > THIN + 0.2 || Math.abs(gap - THIN) < 0.001 || !faces(p, q)) continue;
        const total = p.long + q.long;
        const off = THIN - gap;
        p.at -= (off * q.long) / total;
        q.at += (off * p.long) / total;
      }
    }
    for (const line of lines) for (const e of line.edges) for (const k of [e.i, e.j]) e.r.pts[k][axis] = r3(line.at);
  }
  return lined.map((r, i) => {
    const pts = cleanOutline(r.pts);
    return isGoodOutline(pts, 1) ? { ...r, pts } : rooms[i];
  });
}
const middleOf = (pts) => {
  const b = boxOf(pts);
  return [b.x + b.w / 2, b.y + b.h / 2];
};
/** Which side of this edge is outside the room: -1 or 1 along the axis. */
function outOf(pts, axis, at, mid) {
  const inside = (v) => insideOutline(pts, ...(axis ? [mid, v] : [v, mid]));
  const [low, high] = [inside(at - 0.05), inside(at + 0.05)];
  return low === high ? 0 : low ? 1 : -1;
}

/** The ground left open around the ground-floor rooms, wall thickness taken off. */
function openGround(design, { plotWidth: W, plotLength: L }) {
  const pts = design.rooms.filter((r) => r.floor === 0 && isHouse(r.type)).flatMap((r) => r.pts);
  if (!pts.length) return { front: 0, rear: 0, left: 0, right: 0 };
  const b = boxOf(pts);
  const open = (v) => r3(Math.max(0, Math.floor((v - 0.75) * 2 + 0.02) / 2));
  return { front: open(L - b.y - b.h), rear: open(b.y), left: open(b.x), right: open(W - b.x - b.w) };
}

const outsideBy = (p, b) => Math.hypot(Math.max(0, b.x - p[0], p[0] - b.x - b.w), Math.max(0, b.y - p[1], p[1] - b.y - b.h));

/** Rooms shift a little when they are lined up; a door keeps its place in its room. */
function followRoom(p, before, design) {
  const room = [...before].sort((a, b) => outsideBy(p, boxOf(a.pts)) - outsideBy(p, boxOf(b.pts)))[0];
  if (!room || outsideBy(p, boxOf(room.pts)) > 4) return null;
  const a = boxOf(room.pts);
  const b = boxOf(design.rooms.find((r) => r.id === room.id).pts);
  return { room: room.id, point: [b.x + ((p[0] - a.x) / a.w) * b.w, b.y + ((p[1] - a.y) / a.h) * b.h] };
}

function placeIn(design, id, [x, y]) {
  const b = boxOf(design.rooms.find((r) => r.id === id).pts);
  return { room: id, fx: r3((x - b.x) / b.w), fy: r3((y - b.y) / b.h) };
}

function wallsOf(fp, plot) {
  const part = new Map(fp.rooms.map((r) => [r.id, r]));
  const { internalWalls, externalWalls } = fp.connectivity;
  return [
    ...internalWalls.map((w) => ({ w, rooms: [part.get(w.roomA).room, part.get(w.roomB).room], isOpen: Boolean(w.open) })),
    ...externalWalls.filter((w) => part.has(w.roomId) && part.get(w.roomId).type !== 'open_terrace').map((w) => ({ w, rooms: [part.get(w.roomId).room], deck: w.terraceRoomId ? part.get(w.terraceRoomId).room : null })),
  ].filter((q) => q.w.length >= (q.rooms.length === 2 ? 2.35 : 1.8) && q.rooms[0] !== q.rooms[1]).map((q) => ({ ...q, box: toView(wallRect(q.w), plot) }));
}

/** The wall a door or window most likely stands in. */
function closest(walls, p, room, isMain = false) {
  const far = (q) => outsideBy(p, q.box) + (q.rooms.includes(room) ? 0 : 0.5) + (isMain && q.rooms.length === 2 ? 2 : 0);
  const best = walls.map((q) => ({ q, d: far(q) })).sort((a, b) => a.d - b.d)[0];
  return best && best.d <= 3 ? best.q : null;
}
