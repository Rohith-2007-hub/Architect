/**
 * Friendly notes about a hand-drawn plan. They never stop the drawing; a few must be settled before 3D.
 * `calm` notes stay in the list without a pop-up, because they usually settle as more rooms are placed.
 */

import { getVastuZoneForPoint } from '../directionMapper.js';
import { toView } from './frame.js';
import { poojaByBath } from './poojaPlace.js';
import { FLOOR_NAMES, ROOM_KINDS, isBath, isBedroom, isHouse } from './roomKinds.js';
import { boxOf, outlineRects, overlapArea } from './shapes.js';

const ZONE_NAMES = { NE: 'north-east', N: 'north', NW: 'north-west', W: 'west', C: 'centre', E: 'east', SW: 'south-west', S: 'south', SE: 'south-east' };
export const VASTU = {
  kitchen: { bad: ['NE', 'SW', 'N', 'C'], good: 'south-east' },
  pooja: { bad: ['SW', 'S', 'W', 'SE', 'NW'], good: 'north-east' },
  master_bedroom: { bad: ['NE', 'SE', 'C'], good: 'south-west' },
  common_bath: { bad: ['NE', 'C'], good: 'west or north-west' },
  attached_bath: { bad: ['NE', 'C'], good: 'west or north-west' },
  stairs: { bad: ['NE', 'C'], good: 'south or west' },
};
const nice = (ft) => {
  const inch = Math.round(ft * 12);
  return inch % 12 ? `${Math.floor(inch / 12)}'${inch % 12}"` : `${inch / 12}'`;
};

export function findProblems({ design, placed, names, candidate, frame }) {
  const out = [];
  // A plan from the customer's own drawing is built the way it is: only what is missing is told.
  const isDrawn = design.exact === true;
  const TOLD = new Set(['empty', 'floating', 'over', 'plot', 'main', 'reach', 'lost', 'hidden', 'stairs', 'land']);
  const say = (id, rooms, text, more = {}) => (!isDrawn || TOLD.has(id.split(':')[0])) && out.push({ id: `${id}:${rooms.join('+')}`, rooms, text, floor: more.floor ?? placed.find((r) => r.id === rooms[0])?.floor ?? 0, kind: 'plan', stops3d: false, ...more, ...(isDrawn && !['empty', 'floating'].includes(id) ? { stops3d: false } : {}) });
  const { plotWidth: W, plotLength: L } = frame;
  const name = (r) => names.get(r.id);
  const floorCount = candidate.floors.length;
  const shapes = placed.map((r) => ({ r, rects: outlineRects(r.pts), box: boxOf(r.pts) }));
  const setbacks = design.setbacks || { front: 0, rear: 0, left: 0, right: 0 };

  if (!placed.some((r) => isHouse(r.type) && r.floor === 0 && r.type !== 'open_terrace')) {
    say('empty', [], 'Add at least one room to the ground floor.', { stops3d: true, quiet: true });
  }

  // Rooms over each other, and rooms outside the plot.
  for (let i = 0; i < shapes.length; i++) {
    for (let j = i + 1; j < shapes.length; j++) {
      const [a, b] = [shapes[i], shapes[j]];
      const together = a.r.floor === b.r.floor || [a.r, b.r].some((r) => r.type === 'stairs');
      if (!together) continue;
      const area = a.rects.reduce((s, p) => s + b.rects.reduce((t, q) => t + overlapArea(p, q), 0), 0);
      if (area > 0.5) say('over', [a.r.id, b.r.id], `${name(a.r)} and ${name(b.r)} are on top of each other.`, { stops3d: true, floor: Math.max(a.r.floor, b.r.floor) });
    }
  }
  for (const { r, box } of shapes) {
    const pad = isHouse(r.type) && r.type !== 'open_terrace' ? 0.74 : 0;
    if (box.x < pad - 0.02 || box.y < pad - 0.02 || box.x + box.w > W - pad + 0.02 || box.y + box.h > L - pad + 0.02) {
      say('plot', [r.id], `${name(r)} goes outside the plot.`, { stops3d: true });
    } else if (isHouse(r.type) && r.type !== 'open_terrace') {
      const near = [
        ['front', L - box.y - box.h - 0.75], ['rear', box.y - 0.75], ['left', box.x - 0.75], ['right', W - box.x - box.w - 0.75],
      ].filter(([side, gap]) => gap < setbacks[side] - 0.05).map(([side]) => (side === 'rear' ? 'back' : side));
      if (near.length && r.floor === 0) say('setback', [r.id], `${name(r)} crosses the open space you kept at the ${near.join(' and ')}.`);
    }
  }

  // Sizes.
  for (const { r, box, rects } of shapes) {
    const least = ROOM_KINDS[r.type].least;
    const main = rects[0] || box;
    if (Math.min(main.w, main.h) < least - 0.05) say('small', [r.id], `${name(r)} is small. Give it at least ${nice(least)} on its shorter side.`);
  }

  // Doors, light and air.
  candidate.floors.forEach((fp, floor) => {
    const parts = (id) => fp.rooms.filter((p) => p.room === id);
    const mains = fp.rooms.filter((p) => !p.isExtension && !p.isSpace);
    if (floor === 0 && fp.rooms.length && !fp.connectivity.mainEntrance) say('main', [], 'There is no free outer wall for the main door.', { floor, stops3d: true });
    const gone = mains.filter((p) => (fp.unreached || []).includes(p.room) && !(p.type === 'attached_bath' && !p.attachedTo));
    for (const p of gone) say('reach', [p.room], `There is no way into the ${p.name}. Move it next to the hall or a passage.`, { floor, calm: true });
    for (const { key, rooms } of fp.lost || []) {
      const who = rooms.map((id) => names.get(id)).filter(Boolean);
      const text = key.startsWith('new:') ? `A window of ${who[0]} has no free outer wall. Move it or remove it.` : key.startsWith('door:') ? `A door of ${who[0]} has no wall with enough room. Move it or remove it.` : `The door between ${who.join(' and ')} has no wall to stand in.`;
      say(`lost:${floor}:${key}`, rooms.filter((id) => names.has(id)).slice(0, 1), text, { floor, calm: true });
    }
    for (const p of mains) {
      if (p.type === 'attached_bath' && !p.attachedTo) say('bed', [p.room], `${p.name} does not touch a bedroom.`, { floor, calm: true });
      const windows = fp.windows.some((w) => parts(p.room).some((q) => q.id === w.roomId));
      if (windows) continue;
      if (isBath(p.type)) say('air', [p.room], `${p.name} has no outer wall for a window.`, { floor });
      else if (isBedroom(p.type) || p.type === 'kitchen') say('air', [p.room], `${p.name} gets no window. Let one side touch the outside.`, { floor });
    }
    for (const r of placed.filter((q) => q.floor === floor && isHouse(q.type))) {
      if (!parts(r.id).length) say('hidden', [r.id], `${name(r)} is hidden under other rooms.`, { floor, stops3d: true });
    }
    if (floor > 0) {
      if (!fp.rooms.some((p) => !p.isSpace)) say('bare', [], `The ${FLOOR_NAMES[floor].toLowerCase()} has no rooms yet.`, { floor, quiet: true });
      else if (candidate.externalStair && !fp.connectivity.upperStairDoor) say('land', [], `The stairs do not meet a room on the ${FLOOR_NAMES[floor].toLowerCase()}. Put a hall or passage against their long side.`, { floor, calm: true });
      if (!fp.rooms.length) say('floating', [], `The ${FLOOR_NAMES[floor].toLowerCase()} is empty.`, { floor, stops3d: true, quiet: true });
    }
  });

  // Stairs and parking.
  const stair = placed.find((r) => r.type === 'stairs');
  if (floorCount > 1 && !stair) say('stairs', [], 'Add stairs, so that the upper floor can be reached.', { stops3d: true });
  if (stair && candidate.externalStair) {
    const e = candidate.externalStair.stairInfo.entryEdge;
    if (e) {
      const step = e.orientation === 'h'
        ? { x: e.start, y: e.side === 'north' ? e.wallPos - 2.5 : e.wallPos + 0.1, w: e.end - e.start, h: 2.4 }
        : { x: e.side === 'west' ? e.wallPos - 2.5 : e.wallPos + 0.1, y: e.start, w: 2.4, h: e.end - e.start };
      const shut = candidate.floors[0].rooms.some((p) => overlapArea(step, p) > 1);
      const v = toView(step, frame);
      if (shut || v.x < 0 || v.y < 0 || v.x + v.w > W || v.y + v.h > L) say('step', [stair.id], 'Leave about 3 feet free in front of the first step of the stairs.');
    }
  }
  for (const type of ['car', 'bike']) {
    const r = placed.find((q) => q.type === type);
    if (!r) continue;
    const b = boxOf(r.pts);
    if (type === 'car' && (Math.max(b.w, b.h) < 14 || Math.min(b.w, b.h) < 7.5)) say('small', [r.id], 'A car needs about 8 × 15 feet.');
    const way = { x: b.x + b.w * 0.2, y: b.y + b.h, w: b.w * 0.6, h: L - b.y - b.h };
    if (way.h > 0.5 && shapes.some((s) => s.r !== r && s.r.floor === 0 && s.r.type !== 'bike' && s.rects.some((q) => overlapArea(way, q) > 2))) {
      say('drive', [r.id], `The way from the road to the ${type} parking is blocked.`);
    }
  }

  // Vastu, from the middle of each room.
  const box = candidate.plotGeom.innerRect;
  for (const fp of candidate.floors) {
    for (const p of fp.rooms) {
      if (p.isExtension || p.isSpace || !VASTU[p.type]) continue;
      const zone = getVastuZoneForPoint(p.x + p.w / 2, p.y + p.h / 2, box);
      if (VASTU[p.type].bad.includes(zone)) say('vastu', [p.room], `Vastu: ${p.name} is in the ${ZONE_NAMES[zone]}. The ${VASTU[p.type].good} is better.`, { kind: 'vastu', floor: fp.floorIndex });
    }
  }
  for (const fp of candidate.floors) {
    for (const { pooja, bath, how } of poojaByBath(fp)) {
      const text = how === 'front' ? `Vastu: ${pooja.name} is in front of the door of ${bath.name}. Move one of the two.` : `Vastu: ${pooja.name} shares a wall with ${bath.name}. Keep another room between them.`;
      say(how === 'front' ? 'poojafront' : 'poojawall', [pooja.room, bath.room], text, { kind: 'vastu', floor: fp.floorIndex });
    }
  }
  if (stair && candidate.externalStair && !candidate.plotGeom.isEmpty) {
    const r = candidate.externalStair.rect;
    const zone = getVastuZoneForPoint(r.x + r.w / 2, r.y + r.h / 2, candidate.plotGeom.plotRect);
    if (VASTU.stairs.bad.includes(zone)) say('vastu', [stair.id], `Vastu: the stairs are in the ${ZONE_NAMES[zone]}. The ${VASTU.stairs.good} is better.`, { kind: 'vastu' });
  }
  return out;
}
