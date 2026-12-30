/** "Tidy my plan": lines the rooms up, closes thin gaps and moves rooms off each other. */

import { freePlace, gapBetween, guidesFor, moveSide, shift, sidesOf } from './edit.js';
import { ROOM_KINDS, isHouse } from './roomKinds.js';
import { boxOf, cleanOutline, isGoodOutline, outlineArea, outlineRects, overlapArea } from './shapes.js';

const NEAR = 2.5; // gaps up to this wide are closed
const INTO = 3; // rooms this far inside each other are pulled apart
const LEVEL = 1.25; // walls this close to one line are put on it

const overlap = (a, b) => outlineRects(a).reduce((s, p) => s + outlineRects(b).reduce((t, q) => t + overlapArea(p, q), 0), 0);
const thin = (pts) => Math.min(...outlineRects(pts).slice(0, 1).map((r) => Math.min(r.w, r.h)));

export function tidyDesign(design, plot) {
  const rooms = design.rooms.map((r) => ({ ...r, pts: cleanOutline(r.pts) }));
  const work = { ...design, rooms: [] };
  const weight = (r) => (r.type === 'stairs' ? 1e6 : 0) - r.floor * 1e4 + (isHouse(r.type) ? 0 : -500) + outlineArea(r.pts);
  // Big rooms first; each following room fits itself to those already in place.
  const settled = work.rooms;
  const waiting = [...rooms].sort((a, b) => weight(b) - weight(a));
  while (waiting.length) {
    // Next: the room that touches the ones in place the most, so that errors do not add up.
    let pick = 0;
    if (settled.length) {
      const near = (r) => settled.filter((o) => o.floor === r.floor).reduce((s, o) => s + overlapArea(boxOf(r.pts), boxOf(o.pts), 1.5) ** 0.5, 0);
      const same = waiting.filter((r) => r.floor === waiting[0].floor && isHouse(r.type) === isHouse(waiting[0].type));
      pick = waiting.indexOf(same.sort((a, b) => near(b) - near(a))[0]);
    }
    const [room] = waiting.splice(pick, 1);
    fit(room, work, plot);
    settled.push(room);
  }
  // Once more, now that every neighbour is known.
  for (const room of settled) fit(room, work, plot);
  const order = new Map(design.rooms.map((r, i) => [r.id, i]));
  return { ...design, rooms: settled.sort((a, b) => order.get(a.id) - order.get(b.id)) };
}

function fit(room, work, plot) {
  const kind = ROOM_KINDS[room.type];
  const others = work.rooms.filter((o) => o !== room && (o.floor === room.floor || o.type === 'stairs' || room.type === 'stairs'));
  const hits = (pts) => others.reduce((s, o) => s + overlap(pts, o.pts), 0);
  const least = Math.min(kind.least, thin(room.pts));
  const guides = guidesFor(work, room, plot);
  const ground = outlineArea(room.pts);

  if (kind.fixed || !isHouse(room.type)) {
    if (hits(room.pts) > 0.01 || outside(room, plot)) move(room, work, plot);
    return;
  }
  for (let round = 0; round < 3; round++) {
    let changed = false;
    for (let i = 0; i < room.pts.length; i++) {
      const s = sidesOf(room.pts)[i];
      const before = hits(room.pts);
      const options = guides.filter((g) => g.axis === s.axis && g.out === s.out && Math.abs(g.at - s.at) > 0.004).map((g) => {
        const d = (g.at - s.at) * s.out; // more than 0: the room grows
        const meets = Math.min(g.b, s.b) - Math.max(g.a, s.a) > 1;
        if (g.touch ? !meets || d > NEAR || d < -INTO : Math.abs(d) > LEVEL) return null;
        return { at: g.at, score: Math.abs(d) + (g.touch ? 0 : 2) };
      }).filter(Boolean).sort((a, b) => a.score - b.score);
      if (guides.some((g) => g.touch && g.axis === s.axis && g.out === s.out && Math.abs(g.at - s.at) <= 0.004 && Math.min(g.b, s.b) - Math.max(g.a, s.a) > 1)) continue; // already against a neighbour
      for (const o of options.slice(0, 6)) {
        const next = moveSide(room.pts, i, o.at);
        if (!isGoodOutline(next, 2) || thin(next) < least - 0.05 || outlineArea(next) < ground * 0.6) continue;
        const after = hits(next);
        if (after > before + 0.01 || (before < 0.01 && crowds(next, room, others))) continue;
        room.pts = next;
        changed = true;
        break;
      }
    }
    if (!changed) break;
  }
  room.pts = cleanOutline(room.pts);
  if (hits(room.pts) > 0.05 || outside(room, plot)) move(room, work, plot);
}

const outside = (room, plot) => {
  const b = boxOf(room.pts);
  const pad = isHouse(room.type) && room.type !== 'open_terrace' ? 0.75 : 0;
  return b.x < pad - 0.01 || b.y < pad - 0.01 || b.x + b.w > plot.plotWidth - pad + 0.01 || b.y + b.h > plot.plotLength - pad + 0.01;
};

/** True when a room would stand closer to a neighbour than a wall is thick. */
const crowds = (pts, room, others) => others.some((o) => {
  const gap = gapBetween(room.type, o.type) - 0.01;
  return outlineRects(pts).some((p) => outlineRects(o.pts).some((q) => overlapArea(p, q, gap) > 0.01)) && !outlineRects(room.pts).some((p) => outlineRects(o.pts).some((q) => overlapArea(p, q, gap) > 0.01));
});

/** Take the room to the closest free place, a little smaller if nothing else fits. */
function move(room, work, plot) {
  const from = boxOf(room.pts);
  const cost = (b) => Math.hypot(b.x + b.w / 2 - from.x - from.w / 2, b.y + b.h / 2 - from.y - from.h / 2);
  const design = { ...work, rooms: work.rooms.filter((o) => o !== room) };
  const kind = ROOM_KINDS[room.type];
  for (const scale of kind.fixed ? [1] : [1, 0.9, 0.8, 0.7]) {
    const w = Math.max(Math.min(kind.least, from.w), Math.round(from.w * scale * 2) / 2), h = Math.max(Math.min(kind.least, from.h), Math.round(from.h * scale * 2) / 2);
    const pts = scale === 1 ? room.pts : cleanOutline(room.pts.map(([x, y]) => [from.x + ((x - from.x) * w) / from.w, from.y + ((y - from.y) * h) / from.h]));
    for (const tight of [true, false]) {
      const free = freePlace(design, { ...room, pts }, plot, cost, { tight });
      if (free) { room.pts = shift(free, 0, 0); return; }
    }
  }
}
