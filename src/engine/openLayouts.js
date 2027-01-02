/**
 * Other places for the pooja and the dining on the ground floor, so that the seating gets the long
 * wall beside the bedrooms and baths:
 *   - a pooja no wider than it needs to be
 *   - the pooja moved along its outer wall until it stands beside the dining
 *   - the dining moved up beside the pooja
 *   - a dead passage between the baths and the hall opened up, once every bath belongs to a bedroom
 * These only propose rooms; the strategy runs each proposal through every rule before using it.
 */

import { WALL_CONFIG } from './config/widthProfiles.js';
import { roundFt } from './config/units.js';
import { sharedEdge } from './attachedBaths.js';

const T = WALL_CONFIG.internal;
const POOJA_MOST = 5;
/** The hall piece that was a utility. */
export const UTILITY_FLOOR = 'f0_living_wing_u1';
const near = (a, b) => Math.abs(a - b) < 0.04;
const isHall = (r) => r.type === 'living';
const sized = (r, x, y, w, h) => ({ ...r, x: roundFt(x, 3), y: roundFt(y, 3), w: roundFt(w, 3), h: roundFt(h, 3), areaSqFt: roundFt(w * h, 2) });
const hallPiece = (living, id, ...rect) => sized({ ...living, id, isExtension: true, mergeGroup: 'living', furniture: [] }, ...rect);
const mainHall = (rooms) => rooms.find((r) => isHall(r) && !r.isExtension);
const merged = (rooms) => rooms.map((r) => (isHall(r) ? { ...r, mergeGroup: 'living' } : { ...r }));

/** A pooja of at most 5 ft a side, kept in its outer corner; the hall gets the rest. */
export function slimPooja(rooms) {
  const pooja = rooms.find((r) => r.type === 'pooja');
  const living = mainHall(rooms);
  if (!pooja || !living || Math.max(pooja.w, pooja.h) <= POOJA_MOST + 0.02) return rooms;
  const others = rooms.filter((r) => r !== pooja);
  let small = pooja;
  let out = merged(others);
  for (const [p, s, q, t] of [['x', 'w', 'y', 'h'], ['y', 'h', 'x', 'w']]) {
    const spare = small[s] - POOJA_MOST;
    if (spare <= 0.02) continue;
    // Give up the inner end: the side where the hall already is.
    const beside = (r, first) => near(first ? r[p] + r[s] + T : r[p] - T, first ? small[p] : small[p] + small[s])
      && Math.min(r[q] + r[t], small[q] + small[t]) - Math.max(r[q], small[q]) > 1;
    const first = [true, false].find((f) => out.some((r) => isHall(r) && beside(r, f)) && !out.some((r) => !isHall(r) && beside(r, f)));
    if (first === undefined) continue;
    const next = { ...small, [s]: POOJA_MOST, [p]: first ? small[p] + spare : small[p] };
    const wing = out.find((r) => isHall(r) && beside(r, first) && near(r[q], small[q]) && near(r[t], small[t]));
    if (wing) {
      out = out.map((r) => (r === wing ? { ...r, [s]: roundFt(r[s] + spare, 3), [p]: roundFt(first ? r[p] : r[p] - spare, 3) } : r));
    } else if (out.some((r) => isHall(r) && beside(r, first) && r[q] < small[q] + 0.04 && r[q] + r[t] > small[q] + small[t] - 0.04
      && [small[q] - r[q], r[q] + r[t] - small[q] - small[t]].every((d) => d < 0.04 || d - T >= 1.5))) {
      // The hall beside it reaches past the pooja: only its part next to the pooja grows.
      const hall = out.find((r) => isHall(r) && beside(r, first) && r[q] < small[q] + 0.04 && r[q] + r[t] > small[q] + small[t] - 0.04);
      const part = (id, from, len, grown) => {
        const n = { ...hall, id, [q]: from, [t]: len, [s]: hall[s] + (grown ? spare : 0), [p]: grown && !first ? hall[p] - spare : hall[p] };
        return id === hall.id ? sized(n, n.x, n.y, n.w, n.h) : hallPiece(living, id, n.x, n.y, n.w, n.h);
      };
      const [before, after] = [small[q] - hall[q], hall[q] + hall[t] - small[q] - small[t]];
      const pieces = [part('f0_living_wing_p3', small[q], small[t], true)];
      if (before > 0.04) pieces.push(part('f0_living_wing_p4', hall[q], before - T));
      if (after > 0.04) pieces.push(part('f0_living_wing_p5', small[q] + small[t] + T, after - T));
      // The largest piece keeps the name of the hall it came from.
      pieces.sort((a, b) => b.w * b.h - a.w * a.h);
      pieces[0] = { ...pieces[0], id: hall.id, isExtension: hall.isExtension };
      out = [...out.filter((r) => r !== hall), ...pieces];
    } else if (spare - T >= 1.5) {
      const strip = { x: small.x, y: small.y, w: small.w, h: small.h, [s]: spare - T, [p]: first ? small[p] : small[p] + POOJA_MOST + T };
      out.push(hallPiece(living, `f0_living_wing_p${p === 'x' ? 1 : 2}`, strip.x, strip.y, strip.w, strip.h));
    } else continue;
    small = next;
  }
  return small === pooja ? rooms : withMainHall([...out, sized(small, small.x, small.y, small.w, small.h)]);
}

/** The main hall is the piece that can seat people: when a wing is much larger, the two swap roles. */
function withMainHall(rooms) {
  const main = mainHall(rooms);
  const largest = rooms.filter(isHall).sort((a, b) => b.w * b.h - a.w * a.h)[0];
  if (Math.min(main.w, main.h) >= 6 || largest === main) return rooms;
  const as = (r, role) => ({ ...role, x: r.x, y: r.y, w: r.w, h: r.h, areaSqFt: r.areaSqFt });
  return rooms.map((r) => (r === main ? as(r, largest) : r === largest ? as(r, main) : r));
}

/** A passage that serves no bath any more becomes part of the hall, which then reaches the bath walls. */
export function openPassages(rooms) {
  const living = mainHall(rooms);
  if (!living || rooms.some((r) => r.type === 'common_bath')) return null;
  const freed = rooms.filter((r) => r.type === 'passage' && rooms.some((h) => isHall(h) && sharedEdge(h, r) >= 3));
  if (!freed.length) return null;
  return merged(rooms).map((r, i) => {
    const k = freed.indexOf(rooms[i]);
    return k < 0 ? r : hallPiece(living, `f0_living_wing_h${k + 1}`, r.x, r.y, r.w, r.h);
  });
}

/** Mirror the pooja and the hall around it, so that the pooja ends up beside the dining. */
export function poojaByDining(rooms) {
  const pooja = rooms.find((r) => r.type === 'pooja');
  const dining = rooms.find((r) => r.type === 'dining' && !r.isExtension);
  const halls = rooms.filter(isHall);
  if (!pooja || !dining || halls.length > 6 || sharedEdge(pooja, dining) > 2) return [];
  const out = [];
  for (let mask = 1; mask < 1 << halls.length; mask++) {
    const group = [pooja, ...halls.filter((_, i) => mask & (1 << i))];
    const x = Math.min(...group.map((r) => r.x));
    const y = Math.min(...group.map((r) => r.y));
    const w = Math.max(...group.map((r) => r.x + r.w)) - x;
    const h = Math.max(...group.map((r) => r.y + r.h)) - y;
    // Only a group that fills a whole rectangle, walls included, can be turned round in place.
    if (Math.abs(group.reduce((a, r) => a + (r.w + T) * (r.h + T), 0) - (w + T) * (h + T)) > 0.5) continue;
    for (const alongX of [false, true]) {
      const turn = (r) => sized(r, alongX ? 2 * x + w - r.x - r.w : r.x, alongX ? r.y : 2 * y + h - r.y - r.h, r.w, r.h);
      if (sharedEdge(turn(pooja), dining) < 2.5) continue;
      out.push(merged(rooms).map((r, i) => (group.includes(rooms[i]) ? turn(r) : r)));
    }
  }
  return out;
}

/** True when the dining stands next to the pooja. */
export function diningByPooja(rooms) {
  const pooja = rooms.find((r) => r.type === 'pooja');
  return Boolean(pooja) && rooms.some((r) => r.type === 'dining' && sharedEdge(r, pooja) > 2);
}

/** Where no dining stands in between, the kitchen opens straight to the hall. */
export function withOpenKitchen(rooms) {
  const dinings = rooms.filter((r) => r.type === 'dining');
  return rooms.map((r) => (r.type === 'kitchen' && !dinings.some((d) => sharedEdge(d, r) >= 2.5) && rooms.some((h) => isHall(h) && sharedEdge(h, r) >= 3)
    ? { ...r, openToHall: true } : r));
}

/**
 * The same plan with the utility opened up into the hall, so that the sofa can stand further from the TV,
 * and a dining a foot shorter where the hall beside it gains from that. The washing machine moves to a bath.
 */
export function withoutUtility(rooms) {
  const living = mainHall(rooms);
  const utility = rooms.find((r) => r.type === 'utility' && rooms.some((h) => isHall(h) && sharedEdge(h, r) >= 3));
  if (!living || !utility) return [];
  const open = joined(merged(rooms).map((r, i) => (rooms[i] === utility ? hallPiece(living, UTILITY_FLOOR, r.x, r.y, r.w, r.h) : r)));
  const shorter = shorterDining(open);
  return shorter ? [shorter, open] : [open];
}

/** Hall pieces that stand edge to edge over their whole length become one, so that a sofa can stand anywhere in it. */
function joined(rooms) {
  for (const [p, s, q, t] of [['x', 'w', 'y', 'h'], ['y', 'h', 'x', 'w']]) {
    for (const a of rooms.filter((r) => isHall(r) && r.isExtension)) {
      const b = rooms.find((r) => r !== a && isHall(r) && r.isExtension && near(r[q], a[q]) && near(r[t], a[t]) && near(a[p] + a[s] + T, r[p]));
      if (!b) continue;
      const one = { ...a, id: [a.id, b.id].includes(UTILITY_FLOOR) ? UTILITY_FLOOR : a.id, [s]: b[p] + b[s] - a[p] };
      return joined(rooms.filter((r) => r !== b).map((r) => (r === a ? sized(one, one.x, one.y, one.w, one.h) : r)));
    }
  }
  return rooms;
}

/** Take a foot off the dining on the side of the opened utility; hall pieces beside the dining move with it. */
export function shorterDining(plan, by = 1) {
  const rooms = joined(plan);
  const freed = rooms.find((r) => r.id === UTILITY_FLOOR);
  const dining = rooms.find((r) => r.type === 'dining' && !r.isExtension);
  if (!freed || !dining) return null;
  for (const [p, s, q, t] of [['x', 'w', 'y', 'h'], ['y', 'h', 'x', 'w']]) {
    for (const after of [true, false]) {
      const beside = rooms.filter((r) => r !== freed && near(after ? freed[p] + freed[s] + T : r[p] + r[s] + T, after ? r[p] : freed[p])
        && Math.min(r[q] + r[t], freed[q] + freed[t]) - Math.max(r[q], freed[q]) > 0.05);
      if (!beside.includes(dining) || dining[s] - by < 7 - 0.02) continue;
      // Together they must be exactly as long as the freed floor, and nothing but dining and open hall.
      if (!near(Math.min(...beside.map((r) => r[q])), freed[q]) || !near(Math.max(...beside.map((r) => r[q] + r[t])), freed[q] + freed[t])) continue;
      if (beside.some((r) => r !== dining && !(isHall(r) && r.isExtension && r[s] - by >= 1.5))) continue;
      return rooms.map((r) => {
        if (r !== freed && !beside.includes(r)) return r;
        const n = { ...r, [s]: r[s] + (r === freed ? by : -by), [p]: r[p] + (r === freed ? (after ? 0 : -by) : (after ? by : 0)) };
        return sized(n, n.x, n.y, n.w, n.h);
      });
    }
  }
  return null;
}

/** A corner kitchen narrower than this is hard to work in; the way from the front door keeps the rest. */
const KITCHEN_WIDTH = 7.25;
const WAY_IN = 4.75;

/**
 * On a south plot the front door stands beside the corner kitchen. Where that kitchen is narrow, its wall
 * and the front door move towards the bedroom, and the hall gives up the width.
 */
export function widerFrontKitchen(rooms) {
  const living = mainHall(rooms);
  const kitchen = rooms.find((r) => r.type === 'kitchen');
  if (!living || !kitchen || kitchen.w >= KITCHEN_WIDTH - 0.4) return null;
  const end = kitchen.y + kitchen.h;
  const hall = rooms.find((r) => isHall(r) && near(r.x + r.w + T, kitchen.x) && near(r.y + r.h, end) && r.y < kitchen.y + 0.04);
  const by = hall ? Math.min(KITCHEN_WIDTH - kitchen.w, hall.w - WAY_IN) : 0;
  if (by < 0.4) return null;
  const above = kitchen.y - T - hall.y;
  if (above > 0.04 && above < 1.5) return null;
  const way = [hall.x, kitchen.y, hall.w - by, kitchen.h];
  const out = merged(rooms.filter((r) => r !== kitchen && r !== hall));
  out.push(sized(kitchen, kitchen.x - by, kitchen.y, kitchen.w + by, kitchen.h));
  if (above <= 0.04) out.push({ ...sized(hall, ...way), mergeGroup: 'living', entryAtStart: true });
  else {
    out.push({ ...sized(hall, hall.x, hall.y, hall.w, above), mergeGroup: 'living' });
    out.push({ ...hallPiece(living, 'f0_living_wing_e1', ...way), entryAtStart: true });
  }
  return withMainHall(out);
}
