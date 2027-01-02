/** The lists that go with a drawn plan: its rooms, its doors and windows, and the plot. */

import { getVastuZoneForPoint } from './directionMapper.js';
import { houseShell } from './houseShell.js';
import { formatArea, formatCents, formatDims, formatLength } from './config/units.js';
import { ARCH_CONSTANTS_FT as BUILT } from '../viewer3d/floorPlanDataAdapter.js';

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** One floor's rooms: wings that belong together are one room, and so are the parts of a terrace. */
export function roomSchedule(cand, floor, unit) {
  const totals = new Map();
  const counts = new Map();
  const terraces = new Map();
  for (const r of floor.rooms) {
    if (r.mergeGroup) {
      totals.set(r.mergeGroup, (totals.get(r.mergeGroup) || 0) + r.w * r.h);
      counts.set(r.mergeGroup, (counts.get(r.mergeGroup) || 0) + 1);
    }
    if (r.type !== 'open_terrace') continue;
    const key = r.mergeGroup || (r.name === 'Entry Balcony' ? 'entry_balcony' : r.name === 'Balcony' ? 'balcony' : 'open_terrace');
    if (!terraces.has(key)) terraces.set(key, []);
    terraces.get(key).push(r);
  }
  const row = (key, name, side, size, area) => ({ key, name, side, size, area: formatArea(area, unit) });
  const rows = floor.rooms
    .filter((r) => !r.isExtension && !['passage', 'open_terrace'].includes(r.type))
    .map((r) => {
      const isMerged = r.mergeGroup && counts.get(r.mergeGroup) > 1;
      return row(
        r.mergeGroup || r.id, r.name, getVastuZoneForPoint(r.x + r.w / 2, r.y + r.h / 2, cand.plotGeom.innerRect),
        isMerged ? 'Open shape' : formatDims(r.w, r.h, unit), isMerged ? totals.get(r.mergeGroup) : r.w * r.h
      );
    });
  for (const list of terraces.values()) {
    rows.push(row(
      list[0].mergeGroup || list[0].id, list[0].name || 'Open Terrace', '',
      list.length === 1 ? formatDims(list[0].w, list[0].h, unit) : 'Open', list.reduce((s, r) => s + r.w * r.h, 0)
    ));
  }
  if (floor.floorIndex === 0) {
    const { parking: p, rearCornerBath: b } = cand;
    if (p?.bayUv) rows.push(row(null, p.label, 'Front', formatDims(p.bayUv.du, p.bayUv.dv, unit), p.bayUv.du * p.bayUv.dv));
    if (b) rows.push(row(null, b.name, b.corner, formatDims(b.widthFt, b.depthFt, unit), b.areaSqFt));
  }
  const s = cand.externalStair;
  if (s && houseShell(cand).hasStairs) rows.push(row(null, 'Outside stairs', capital(s.attachSide), formatDims(s.stairWidthFt, s.stairDepthFt, unit), s.areaSqFt));
  return rows;
}

/** How far the outside stairs stand from the compound wall, in feet. */
export function stairGapFt(ext, geom) {
  if (!ext) return null;
  if (Number.isFinite(ext.stairToCompoundGapFt)) return ext.stairToCompoundGapFt;
  const r = ext.rect;
  if (!r || !geom) return null;
  const toSide = { north: r.y, south: geom.plotH - (r.y + r.h), west: r.x, east: geom.plotW - (r.x + r.w) };
  const behind = { north: 'south', south: 'north', west: 'east', east: 'west' };
  return Math.max(0, toSide[ext.positionLabel === 'rear' ? behind[geom.facing] : geom.facing]);
}

/** The house from outside to outside: along the road, and front to back. */
export function houseSize({ plotGeom: geom, floors }) {
  const { outerUv: o, frontWingUv: f } = geom;
  if (o && f) return [Math.max(o.u + o.du, f.u + f.du) - Math.min(o.u, f.u), Math.max(o.v + o.dv, f.v + f.dv) - Math.min(o.v, f.v)];
  if (o) return [o.du, o.dv + (geom.frontWingRect ? geom.frontStepFt || 0 : 0)];
  // Hand-drawn houses have no fixed outline, only rooms.
  const rooms = floors[0].rooms.filter((r) => r.type !== 'open_terrace');
  if (!rooms.length) return null;
  const span = (at, size) => Math.max(...rooms.map((r) => r[at] + r[size])) - Math.min(...rooms.map((r) => r[at])) + 2 * (geom.extWallThickness || BUILT.extWallThickness);
  const [x, y] = [span('x', 'w'), span('y', 'h')];
  return ['east', 'west'].includes(geom.facing) ? [y, x] : [x, y];
}

export function plotFacts(cand, unit) {
  const geom = cand.plotGeom;
  const house = houseSize(cand);
  const plotSqFt = geom.plotWidth * geom.plotLength;
  const gap = geom.setbacks.cardinal;
  const stair = houseShell(cand).hasStairs ? stairGapFt(cand.externalStair, geom) : null;
  return [
    ['Plot', formatDims(geom.plotWidth, geom.plotLength, unit)],
    ['Land', `${formatCents(plotSqFt)}, ${formatArea(plotSqFt, unit)}`],
    ...(house ? [['House', `${formatDims(...house, unit)}${geom.frontWingRect ? ', L shape' : ''}`]] : []),
    ...['north', 'east', 'south', 'west'].map((d) => [`Open space, ${d}${d === geom.facing ? ' (road)' : ''}`, formatLength(gap[d], unit)]),
    ...(Number.isFinite(stair) ? [['Stairs to compound wall', formatLength(stair, unit)]] : []),
  ];
}

const inches = (ft) => Math.round(ft * 12);

/**
 * Every door and window under a mark such as D1 or W2: the same mark means the same size.
 * Heights are the ones the 3D house is built with. Open ways between rooms have no door, so no mark.
 * @returns {{ rows: object[], marks: Map<string, string>[] }} marks: for each floor, opening id to mark
 */
export function openingSchedule(cand) {
  const groups = new Map();
  const add = (letter, what, widthFt, heightFt, sillFt, floor, id) => {
    const key = [letter, inches(widthFt), inches(heightFt), inches(sillFt)].join('/');
    if (!groups.has(key)) groups.set(key, { letter, what, widthFt: inches(widthFt) / 12, heightFt, sillFt, counts: cand.floors.map(() => 0), used: [] });
    const g = groups.get(key);
    g.counts[floor] += 1;
    if (id) g.used.push([floor, id]);
  };
  cand.floors.forEach((f, i) => {
    const typeOf = (id) => f.rooms.find((r) => r.id === id)?.type;
    for (const d of f.connectivity?.doors || []) {
      if (d.kind === 'open_arch') continue;
      const isMain = d.kind === 'main_door' || d.isMainEntrance;
      add(isMain ? 'MD' : 'D', isMain ? 'Main door' : 'Door', d.width, isMain ? BUILT.mainDoorHeight : BUILT.doorHeight, 0, i, d.id);
    }
    for (const w of f.windows || []) {
      if (w.kind === 'ventilator') add('V', 'Ventilator', w.width, BUILT.ventHeight, BUILT.ventSillHeight, i, w.id);
      else if (typeOf(w.roomId) === 'kitchen') add('W', 'Kitchen window', w.width, BUILT.kitchenWindowHeight, BUILT.kitchenWindowSillHeight, i, w.id);
      else add('W', 'Window', w.width, BUILT.windowHeight, BUILT.windowSillHeight, i, w.id);
    }
  });
  const marks = cand.floors.map(() => new Map());
  const next = {};
  const order = ['MD', 'D', 'W', 'V'];
  const rows = [...groups.values()]
    .sort((a, b) => order.indexOf(a.letter) - order.indexOf(b.letter) || b.widthFt - a.widthFt || b.heightFt - a.heightFt)
    .map(({ letter, used, ...g }) => {
      next[letter] = (next[letter] || 0) + 1;
      const mark = letter === 'MD' && next.MD === 1 ? 'MD' : `${letter}${next[letter]}`;
      for (const [floor, id] of used) marks[floor].set(id, mark);
      return { mark, ...g, total: g.counts.reduce((s, n) => s + n, 0) };
    });
  return { rows, marks };
}
