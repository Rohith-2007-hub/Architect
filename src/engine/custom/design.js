/** The saved form of a hand-drawn house. Used by the page and, to check what is sent, by the server. */

import { ROOM_KINDS } from './roomKinds.js';
import { cleanOutline, isGoodOutline, r3 } from './shapes.js';

export const MOST_ROOMS = 80;
/** Separate homes in one building; `unit` on a room says which one it belongs to. */
export const MOST_HOMES = 12;
const ID = /^[a-z][a-z0-9]{0,11}$/;
const OPENING = /^[012]:(?:main\d?|deck:[a-z0-9]{1,12}|win:[a-z0-9]{1,12}:(?:north|south|east|west):\d{1,2}|(?:new|door):\d{1,3}|auto|[a-z0-9]{1,12}\|[a-z0-9]{1,12})$/;
const isNumber = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

/** A room's own name, without anything that could be read as code. */
export const cleanName = (v) => (typeof v === 'string' ? v.normalize('NFC').replace(/&/g, ' and ').replace(/[^\p{L}\p{M}\p{N} .,/()+#-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 28).trim() : '');

/** A clean copy holding only known fields, or null when it is not a design. Sizes are in feet. */
export function cleanDesign(d, plotWidth, plotLength) {
  if (!d || typeof d !== 'object' || d.v !== 1 || !Array.isArray(d.rooms) || d.rooms.length > MOST_ROOMS) return null;
  const setbacks = {};
  for (const side of ['front', 'rear', 'left', 'right']) {
    if (!isNumber(d.setbacks?.[side], 0, 200)) return null;
    setbacks[side] = r3(d.setbacks[side]);
  }
  if (d.stairs !== undefined && d.stairs !== 'inside' && d.stairs !== 'outside') return null;
  const ids = new Set();
  const rooms = [];
  for (const r of d.rooms) {
    if (!r || typeof r.id !== 'string' || !ID.test(r.id) || ids.has(r.id) || !Object.hasOwn(ROOM_KINDS, r.type) || ![0, 1, 2].includes(r.floor)) return null;
    if (r.unit !== undefined && !(Number.isInteger(r.unit) && r.unit >= 1 && r.unit <= MOST_HOMES)) return null;
    if (!Array.isArray(r.pts) || r.pts.length < 4 || r.pts.length > 40) return null;
    if (!r.pts.every((p) => Array.isArray(p) && p.length === 2 && isNumber(p[0], -60, plotWidth + 60) && isNumber(p[1], -60, plotLength + 60))) return null;
    const pts = cleanOutline(r.pts);
    if (!isGoodOutline(pts)) return null;
    ids.add(r.id);
    const name = cleanName(r.name);
    rooms.push({ id: r.id, type: r.type, floor: r.floor, pts, ...(name ? { name } : {}), ...(r.unit ? { unit: r.unit } : {}) });
  }
  const openings = {};
  const list = Object.entries(d.openings && typeof d.openings === 'object' ? d.openings : {});
  if (list.length > 400) return null;
  for (const [key, o] of list) {
    if (!OPENING.test(key) || !o || typeof o !== 'object') return null;
    const kept = {};
    if (o.off === true) kept.off = true;
    if (isNumber(o.t, -1, 2)) kept.t = r3(o.t);
    if (typeof o.room === 'string' && ids.has(o.room) && isNumber(o.fx, -20, 20) && isNumber(o.fy, -20, 20)) Object.assign(kept, { room: o.room, fx: r3(o.fx), fy: r3(o.fy) });
    // From a drawing: a door between two chosen rooms, an opening without a door, or an own width.
    if (o.own === true && kept.room) kept.own = true;
    if (isNumber(o.w, 1, 12) && kept.room) kept.w = r3(o.w);
    if (o.open === true) kept.open = true;
    if (o.wall === true && key.includes('|')) kept.wall = true; // a wall stands between these two rooms
    // Taken to another wall: which door or window there replaces it.
    if (kept.off && typeof o.moved === 'string' && /^(new|door):\d{1,3}$/.test(o.moved)) kept.moved = o.moved;
    if (/:(?:new|door):/.test(key) && !(kept.room && kept.w)) continue;
    if (Object.keys(kept).length) openings[key] = kept;
  }
  // `exact`: from a customer's drawing, built the way it is drawn.
  return { v: 1, ...(d.exact === true ? { exact: true } : {}), ...(d.stairs ? { stairs: d.stairs } : {}), setbacks, rooms, openings };
}
