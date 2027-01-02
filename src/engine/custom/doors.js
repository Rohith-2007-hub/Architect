/** Doors for a hand-drawn floor: placed by themselves, and kept where the customer moves them. */

import { ENTRANCE_CONFIG as WIDTH } from '../config/vastuConfig.js';
import { buildOpeningOnWall } from '../connectivityEngine.js';
import { isBath, isBedroom } from './roomKinds.js';
import { overlapArea, r3 } from './shapes.js';
import { THICK } from './walls.js';

const WAY_IN = { south: 'north', north: 'south', east: 'west', west: 'east' };
const COMMON = ['passage', 'living', 'family_lounge', 'dining', 'drawing'];
const middle = (w) => (w.orientation === 'h' ? { x: (w.x0 + w.x1) / 2, y: w.y0 } : { x: w.x0, y: (w.y0 + w.y1) / 2 });

/** How good `other` is as the place to enter `room` from. Zero means never. */
function wish(room, other) {
  const o = other.type;
  const common = COMMON.indexOf(o);
  switch (room.type) {
    case 'attached_bath':
    case 'common_bath': return common >= 0 && o !== 'dining' && o !== 'drawing' ? 60 - common : isBedroom(o) ? 30 : common >= 0 ? 20 : 0;
    case 'kitchen': return o === 'dining' ? 90 : common >= 0 ? 70 - common * 4 : 0;
    case 'utility':
    case 'store': return o === 'kitchen' ? 90 : common >= 0 ? 60 - common : o === 'utility' ? 40 : isBedroom(o) ? 10 : 0;
    case 'pooja': return o === 'living' ? 90 : common >= 0 ? 80 - common : 0;
    case 'drawing': return o === 'living' ? 95 : common >= 0 ? 80 - common : 0;
    case 'master_bedroom':
    case 'other_bedroom': return common >= 0 ? 90 - common * 6 : 0;
    default: return common >= 0 ? 80 - common : 0;
  }
}

function opening(room, other) {
  const pair = [room.type, other.type];
  const has = (t) => pair.includes(t);
  const into = isBath(other.type) || (isBedroom(other.type) && !isBath(room.type)) ? other : room;
  if (has('kitchen') && has('dining')) return ['open_arch', 4, null];
  if (has('drawing') && COMMON.includes(room.type) && COMMON.includes(other.type)) return ['open_arch', 4, null];
  if (COMMON.includes(room.type) && COMMON.includes(other.type)) return ['open_arch', 5, null];
  if (pair.some(isBath)) return ['door', WIDTH.bathDoorWidthFt, (isBath(room.type) ? room : other).id];
  if (has('pooja')) return ['door', WIDTH.poojaDoorWidthFt, (room.type === 'pooja' ? room : other).id];
  if (has('utility') || has('store')) return ['door', WIDTH.utilityDoorWidthFt, (/utility|store/.test(room.type) ? room : other).id];
  return ['door', WIDTH.internalDoorWidthFt, into.id];
}

/** A door in an outer wall, `mid` = where along the wall its middle should be. */
export function outerDoor(wall, room, mid, width, extra) {
  const flat = wall.orientation === 'h';
  const [w0, w1] = flat ? [wall.x0, wall.x1] : [wall.y0, wall.y1];
  const wide = r3(Math.min(width, w1 - w0 - 0.3));
  const from = r3(Math.max(w0 + 0.15, Math.min(w1 - 0.15 - wide, mid - wide / 2)));
  const inner = flat ? wall.y0 : wall.x0;
  const low = wall.side === 'north' || wall.side === 'west';
  const outer = r3(low ? inner - THICK : inner);
  const deep = r3(Math.min(wide, (flat ? room.h : room.w) - 0.2));
  const box = (a, t) => (flat ? { x: from, y: r3(a), w: wide, h: t } : { x: r3(a), y: from, w: t, h: wide });
  const step = 2.5;
  return {
    kind: 'door', wallId: wall.id, side: wall.side, orientation: wall.orientation, roomA: room.id, roomB: wall.terraceRoomId || null,
    ...(flat ? { x: from, xEnd: r3(from + wide), y: outer, yEnd: r3(outer + THICK) } : { x: outer, xEnd: r3(outer + THICK), y: from, yEnd: r3(from + wide) }),
    width: wide, swingInto: room.id, swingDir: WAY_IN[wall.side],
    swingRect: box(low ? inner : inner - deep, deep), exteriorApproachRect: box(low ? outer - step : outer + THICK, step), hinge: 'start', ...extra,
  };
}

/** The place nearest to `mid` between w0 and w1 that keeps clear of `taken`. */
export function freeStretch(w0, w1, taken, mid, wide, least) {
  let best = null;
  let from = w0;
  for (const [a, b] of [...taken.sort((p, q) => p[0] - q[0]), [w1, Infinity]]) {
    const to = Math.min(a, w1);
    const width = r3(Math.min(wide, to - from));
    if (to > from && width >= least) {
      const start = r3(Math.max(from, Math.min(to - width, mid - width / 2)));
      const off = Math.abs(start + width / 2 - mid);
      if (!best || off < best.off) best = { off, start, width };
    }
    from = Math.max(from, b);
  }
  return best;
}

/** A sit-out on the ground is left through a gap in its low wall, opposite the house or to the road. */
function porchGap(deck, parts, walls, facing, blocked, id) {
  const list = walls.externalWalls.filter((w) => parts.find((p) => p.id === w.roomId).room === deck.room && w.length >= 3)
    .sort((a, b) => (b.side === facing) - (a.side === facing) || b.length - a.length);
  // Where a car or the stairs do not stand in the way, if there is such a place.
  const spots = list.map((w) => {
    const flat = w.orientation === 'h';
    const [a, b] = flat ? [w.x0, w.x1] : [w.y0, w.y1];
    const front = { north: { y: w.y0 - 3, h: 3 }, south: { y: w.y0, h: 3 }, west: { x: w.x0 - 3, w: 3 }, east: { x: w.x0, w: 3 } }[w.side];
    const taken = blocked.filter((r) => overlapArea(r, { x: w.x0, w: w.length, y: w.y0, h: w.length, ...front }) > 0.1).map((r) => (flat ? [r.x, r.x + r.w] : [r.y, r.y + r.h]));
    return { w, spot: freeStretch(a + 0.4, b - 0.4, taken, (a + b) / 2, Math.min(5, w.length - 1), 2.2) };
  });
  if (!spots.length) return null;
  const { w, spot } = spots.find((s) => s.spot) || spots[0];
  const mid = spot ? spot.start + spot.width / 2 : w.orientation === 'h' ? (w.x0 + w.x1) / 2 : (w.y0 + w.y1) / 2;
  return outerDoor(w, parts.find((p) => p.id === w.roomId), mid, spot?.width || Math.min(5, w.length - 1), { id, kind: 'open_arch', isPorchGap: true });
}

/**
 * `moved(key)` gives the place a customer chose for a door, as a point on the plan, and `chosen(key)`
 * its width and whether it is only an opening. `own` are doors between two rooms, and `free` doors in
 * any wall, that a drawing shows or the customer placed. With `exact` nothing is added to them, except
 * for rooms that could not be entered at all.
 */
export function placeDoors({ parts, walls, floorIndex, facing, stair, blocked, moved, hidden, own = [], free = [], chosen = () => null, exact = false }) {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const mains = [...new Map(parts.map((p) => [p.room, p])).values()];
  const doors = [];
  const OUTSIDE = '';
  const joined = new Map([OUTSIDE, ...mains.map((m) => m.room)].map((id) => [id, id])); // rooms one can walk between
  const root = (r) => { while (joined.get(r) !== r) r = joined.get(r); return r; };
  const join = (a, b) => joined.set(root(a), root(b));
  const between = new Map();
  const homeWalls = new Map(); // walls between two homes, or between a home and the shared lobby
  const homeOf = (r) => r.unit || 0;
  for (const w of walls.internalWalls) {
    const [a, b] = [byId.get(w.roomA), byId.get(w.roomB)];
    const key = [a.room, b.room].sort().join('|');
    const list = homeOf(a) === homeOf(b) ? between : homeWalls;
    if (!list.has(key)) list.set(key, []);
    list.get(key).push(w);
    if (w.open) {
      const [k0, k1] = w.orientation === 'h' ? ['x0', 'x1'] : ['y0', 'y1'];
      if (w[k1] - w[k0] < 1.5) continue;
      const seam = buildOpeningOnWall(`gap_${w.id}`, w, 'open_arch', w.length, null, byId, 'center', 1.2);
      if (seam) doors.push({ ...seam, isOpenSeam: true });
      join(a.room, b.room);
    }
  }
  const near = (key) => (between.get(key) || homeWalls.get(key) || []).filter((w) => !w.open && w.length >= 2.35);

  const add = (key, room, other) => {
    if (doors.some((d) => d.key === key)) return true;
    const list = near(key);
    if (!list.length) return false;
    const want = moved(key);
    const wall = want
      ? [...list].sort((a, b) => distance(a, want) - distance(b, want))[0]
      : [...list].sort((a, b) => b.length - a.length)[0];
    let [kind, width, into] = homeOf(room) === homeOf(other) ? opening(room, other) : ['door', WIDTH.mainDoorWidthFt - 0.25, room.id];
    const said = chosen(key);
    if (said) [kind, width, into] = [said.open ? 'open_arch' : 'door', said.w || (said.open ? width : Math.min(width, 3)), said.open ? null : into || room.id];
    const own = into && (byId.get(wall.roomA).room === byId.get(into).room ? wall.roomA : wall.roomB);
    const flat = wall.orientation === 'h';
    // Beside a corner, so that the longer stretch of wall stays free for furniture.
    const spot = want ? ['aligned', flat ? want.x : want.y] : kind === 'door' && wall.length > 5 ? [startOrEnd(wall, byId, doors), null] : ['center', null];
    const d = buildOpeningOnWall(`door_${doors.length + 1}`, wall, kind, Math.min(width, kind === 'open_arch' ? wall.length - 1 : width), own, byId, spot[0], 2.2, spot[1]);
    if (!d) return false;
    doors.push({ ...d, key });
    if (!hidden(key)) join(room.room, other.room);
    return true;
  };

  /** A door or an opening in whichever wall is nearest to the chosen place. */
  const addFree = ({ key, room, at, w: wide = WIDTH.internalDoorWidthFt, open }) => {
    const list = [
      ...walls.internalWalls.filter((w) => !w.open && w.length >= 2.35),
      ...walls.externalWalls.filter((w) => w.length >= 2.4 && byId.get(w.roomId).type !== 'open_terrace' && (!floorIndex || w.terraceRoomId)),
    ].map((w) => ({ w, off: distance(w, at) - ([w.roomA, w.roomB, w.roomId, w.terraceRoomId].some((id) => id && byId.get(id).room === room) ? 0.3 : 0) }))
      .filter((c) => c.off < 3).sort((a, b) => a.off - b.off);
    for (const { w } of list) {
      const flat = w.orientation === 'h';
      const [w0, w1, k0, k1] = flat ? [w.x0, w.x1, 'x', 'xEnd'] : [w.y0, w.y1, 'y', 'yEnd'];
      const taken = doors.filter((d) => d.wallId === w.id && !d.isOpenSeam && !hidden(d.key)).map((d) => [d[k0] - 0.3, d[k1] + 0.3]);
      const spot = freeStretch(w0 + 0.15, w1 - 0.15, taken, flat ? at.x : at.y, wide, 2);
      if (!spot || spot.off > 4) continue;
      const id = `door_free_${key.slice(5)}`;
      if (w.kind === 'internal') {
        const [a, b] = [byId.get(w.roomA), byId.get(w.roomB)];
        const into = opening(a, b)[2] || (COMMON.includes(a.type) ? b.id : a.id);
        const d = buildOpeningOnWall(id, w, open ? 'open_arch' : 'door', spot.width, open ? null : into, byId, 'aligned', 2, spot.start + spot.width / 2);
        if (!d) continue;
        doors.push({ ...d, key });
        if (!hidden(key)) join(a.room, b.room);
      } else {
        const inner = byId.get(w.roomId);
        doors.push(outerDoor(w, inner, spot.start + spot.width / 2, spot.width, { id, key, ...(open ? { kind: 'open_arch' } : {}), ...(w.terraceRoomId ? { isTerraceDoor: true } : { isRearDoor: true }) }));
        if (!hidden(key)) join(inner.room, w.terraceRoomId ? byId.get(w.terraceRoomId).room : exact ? OUTSIDE : inner.room);
      }
      return true;
    }
    return false;
  };

  const links = (m) => [...between.keys()].filter((k) => k.split('|').includes(m.room))
    .map((k) => ({ key: k, other: mains.find((o) => o.room === k.split('|').find((r) => r !== m.room)) }))
    .filter((l) => near(l.key).length);
  const longest = (key) => Math.max(...near(key).map((w) => w.length));

  // Terraces side by side are one walk.
  const decks = parts.filter((p) => p.type === 'open_terrace');
  for (const a of decks) for (const b of decks) if (a.room < b.room && overlapArea(a, b, THICK - 0.05) > 0.5) join(a.room, b.room);

  // Doors the customer's drawing shows come first; their rooms need no other door.
  const lost = [];
  const withOwn = new Set();
  for (const key of own) {
    const [a, b] = key.split('|').map((id) => mains.find((m) => m.room === id));
    if (a && b && add(key, a, b)) [a, b].forEach((m) => withOwn.add(m.room));
    else lost.push(key);
  }

  // A door taken to another wall must not come back in a third one.
  const touches = (m, p) => outsideOf(p, parts.filter((q) => q.room === m.room)) < THICK + 0.1;
  for (const m of mains) if ([...between.keys()].some((k) => hidden(k) && k.split('|').includes(m.room)) && free.some((f) => touches(m, f.at))) withOwn.add(m.room);

  // A bath belongs to the bedroom it shares the most wall with; the master bedroom comes first.
  const taken = new Set();
  for (const bath of mains.filter((m) => m.type === 'attached_bath')) {
    const beds = links(bath).filter((l) => isBedroom(l.other.type))
      .sort((a, b) => own.includes(b.key) - own.includes(a.key) || taken.has(a.other.room) - taken.has(b.other.room) || longest(b.key) + 3 * (b.other.type === 'master_bedroom') - longest(a.key) - 3 * (a.other.type === 'master_bedroom'));
    if (!beds.length) continue;
    taken.add(beds[0].other.room);
    for (const p of parts) if (p.room === bath.room) p.attachedTo = beds[0].other.id;
    if (!exact && !withOwn.has(bath.room)) add(beds[0].key, bath, beds[0].other);
  }
  const later = (m) => ({ kitchen: 0, utility: 2, store: 2, common_bath: 1, attached_bath: 1 })[m.type] ?? 0;
  for (const m of exact ? [] : [...mains].sort((a, b) => later(a) - later(b))) {
    if (m.type === 'open_terrace' || m.type === 'passage' || m.attachedTo || withOwn.has(m.room)) continue;
    const best = links(m).map((l) => ({ ...l, score: wish(m, l.other) })).filter((l) => l.score > 0)
      .sort((a, b) => b.score + Math.min(8, longest(b.key)) - a.score - Math.min(8, longest(a.key)))[0];
    if (best) add(best.key, m, best.other);
  }

  // The way in.
  const outer = walls.externalWalls.filter((w) => byId.get(w.roomId).type !== 'open_terrace');
  const out = { mainEntrance: null, upperStairDoor: null, upperHouseEntryDoor: null, rearDoor: null };
  const liking = { living: 50, drawing: 48, passage: 34, dining: 20, family_lounge: 40 };

  // Each home gets one door from the shared lobby, if there is one. Upstairs the others get theirs from the open landing.
  const homes = [...new Set(mains.map(homeOf))].filter(Boolean).sort((a, b) => a - b);
  const fromLobby = new Set();
  for (const home of homes) {
    const best = [...homeWalls.keys()].map((key) => {
      const [a, b] = key.split('|').map((id) => mains.find((m) => m.room === id));
      const [room, lobby] = homeOf(a) === home ? [a, b] : [b, a];
      return { key, room, lobby, ok: homeOf(room) === home && !homeOf(lobby) && lobby.type === 'passage' && liking[room.type] && near(key).length };
    }).filter((c) => c.ok).sort((a, b) => liking[b.room.type] + Math.min(6, longest(b.key)) - liking[a.room.type] - Math.min(6, longest(a.key)))[0];
    if (best && add(best.key, best.room, best.lobby)) fromLobby.add(home);
  }

  if (floorIndex === 0) {
    // One way in for the house, or one for each home that has no door from the lobby.
    const groups = homes.length ? [...(mains.some((m) => !homeOf(m) && m.type !== 'open_terrace') ? [0] : []), ...homes.filter((h) => !fromLobby.has(h))] : [null];
    for (const [n, group] of groups.entries()) {
      const key = n ? `main${n + 1}` : 'main';
      const want = moved(key);
      const best = outer.filter((w) => w.length >= 2.9 && (group === null || homeOf(byId.get(w.roomId)) === group)).map((w) => {
        const room = byId.get(w.roomId);
        const mid = want ? (w.orientation === 'h' ? want.x : want.y) : (w.orientation === 'h' ? w.x0 + w.x1 : w.y0 + w.y1) / 2;
        const door = outerDoor(w, room, mid, WIDTH.mainDoorWidthFt, n
          ? { id: `door_${key}`, key, isHomeEntrance: true }
          : { id: 'door_main', key, kind: 'main_door', isMainEntrance: true, isSideEntry: w.side !== facing });
        const shut = blocked.reduce((s, b) => s + overlapArea(door.exteriorApproachRect, b), 0);
        const score = want ? -distance(w, want) * 10 - shut
          : (liking[room.type] ?? -80) + (w.side === facing ? 45 : w.side === WAY_IN[facing] ? -10 : 12) + Math.min(10, w.length) - shut * 12;
        return { door, score };
      }).sort((a, b) => b.score - a.score)[0];
      if (!best) continue;
      if (n) doors.push(best.door);
      else doors.unshift(out.mainEntrance = best.door);
      join(byId.get(best.door.roomA).room, OUTSIDE);
    }
  } else if (stair) {
    const best = (stair.landingEdges || [{ ...stair.stairInfo.upperLandingEdge, side: stair.attachSide }]).flatMap((edge) => walls.externalWalls
      .filter((w) => w.side === edge.side && Math.abs((w.orientation === 'h' ? w.y0 : w.x0) - edge.wallPos) < THICK + 0.1)
      .map((w) => {
        const [w0, w1] = w.orientation === 'h' ? [w.x0, w.x1] : [w.y0, w.y1];
        const [a, b] = [Math.max(w0, edge.start), Math.min(w1, edge.end)];
        const room = byId.get(w.roomId);
        return { w, room, a, b, score: Math.min(b - a, 2.6) * 10 + (COMMON.includes(room.type) ? 9 : room.type === 'open_terrace' ? 6 : isBath(room.type) ? -40 : 0) + (homes.length && !homeOf(room) ? 25 : 0) };
      })).filter((c) => c.b - c.a >= 2.1).sort((a, b) => b.score - a.score)[0];
    if (best) {
      const deck = best.room.type === 'open_terrace';
      const span = { ...best.w, ...(best.w.orientation === 'h' ? { x0: best.a, x1: best.b } : { y0: best.a, y1: best.b }) };
      const door = outerDoor(span, best.room, (best.a + best.b) / 2, 3.25, {
        id: 'door_stair_access', kind: deck || stair.isInside ? 'open_arch' : 'door', isStairAccess: true, isTerraceDoor: deck, isTerraceGate: deck, isMainUpperEntry: !deck,
      });
      doors.unshift(out.upperStairDoor = door);
      if (!deck) out.upperHouseEntryDoor = door;
    }
  }

  // Stairs inside the house are entered through an opening from the hall or a passage.
  if (!floorIndex && stair?.isInside) {
    const best = stair.entryEdges.flatMap((edge) => walls.externalWalls
      .filter((w) => w.side === edge.side && Math.abs((w.orientation === 'h' ? w.y0 : w.x0) - edge.wallPos) < THICK + 0.1)
      .map((w) => {
        const [w0, w1] = w.orientation === 'h' ? [w.x0, w.x1] : [w.y0, w.y1];
        const [a, b] = [Math.max(w0, edge.start), Math.min(w1, edge.end)];
        const room = byId.get(w.roomId);
        return { w, room, a, b, score: Math.min(b - a, 3) * 10 + (COMMON.includes(room.type) ? 40 : isBath(room.type) ? -40 : 0) };
      })).filter((c) => c.b - c.a >= 2).sort((a, b) => b.score - a.score)[0];
    if (best) {
      const span = { ...best.w, ...(best.w.orientation === 'h' ? { x0: best.a, x1: best.b } : { y0: best.a, y1: best.b }) };
      doors.push(outerDoor(span, best.room, (best.a + best.b) / 2, 4, { id: 'door_stair_entry', kind: 'open_arch' }));
    }
  }

  // Every balcony and terrace gets one door.
  for (const deck of mains.filter((m) => m.type === 'open_terrace')) {
    if (!floorIndex) {
      const gap = porchGap(deck, parts, walls, facing, blocked, `door_porch_${doors.length + 1}`);
      if (gap) doors.push(gap);
      if (out.mainEntrance?.roomB && byId.get(out.mainEntrance.roomB).room === deck.room) continue;
    }
    if (free.some((f) => touches(deck, f.at)) && (exact || hidden(`deck:${deck.room}`))) continue;
    const list = outer.filter((w) => w.terraceRoomId && byId.get(w.terraceRoomId).room === deck.room && w.length >= 2.6);
    if (!list.length) continue;
    // A landing that several homes share: one front door for their lobby, and one for each home without a door from it.
    if (floorIndex && homes.length > 1 && !homeOf(deck)) {
      const before = doors.length;
      for (const home of [0, ...homes]) {
        const key = home ? `main${home}` : `deck:${deck.room}`;
        if (fromLobby.has(home) || doors.some((d) => d.key === key)) continue;
        const want = moved(key);
        const score = (w) => (want ? -distance(w, want) : liking[byId.get(w.roomId).type] + Math.min(8, w.length));
        const w = list.filter((x) => homeOf(byId.get(x.roomId)) === home && liking[byId.get(x.roomId).type]).sort((a, b) => score(b) - score(a))[0];
        if (!w) continue;
        const room = byId.get(w.roomId);
        const door = outerDoor(w, room, want ? (w.orientation === 'h' ? want.x : want.y) : w.orientation === 'h' ? (w.x0 + w.x1) / 2 : (w.y0 + w.y1) / 2, WIDTH.mainDoorWidthFt, { id: `door_home${home}_${doors.length + 1}`, key, isHomeEntrance: true, isMainUpperEntry: true });
        doors.push(door);
        if (hidden(key)) continue;
        join(room.room, deck.room);
        out.upperHouseEntryDoor ||= door;
      }
      if (doors.length > before) continue;
    }
    const key = `deck:${deck.room}`;
    const want = moved(key);
    const score = (w) => (want ? -distance(w, want) : ({ family_lounge: 50, living: 48, passage: 46, dining: 30, drawing: 28, master_bedroom: 24, other_bedroom: 20 })[byId.get(w.roomId).type] ?? -50) + (want ? 0 : Math.min(8, w.length));
    const w = [...list].sort((a, b) => score(b) - score(a))[0];
    if (!want && score(w) < 0) continue;
    const room = byId.get(w.roomId);
    const mid = want ? (w.orientation === 'h' ? want.x : want.y) : w.orientation === 'h' ? w.x0 + 2 : w.y0 + 2;
    const door = outerDoor(w, room, mid, 3, { id: `door_deck_${doors.length + 1}`, key, isTerraceDoor: true });
    doors.push(door);
    if (!hidden(key)) join(room.room, deck.room);
    if (out.upperStairDoor?.isTerraceGate && !out.upperHouseEntryDoor && byId.get(out.upperStairDoor.roomA).room === deck.room) {
      door.isMainUpperEntry = true;
      out.upperHouseEntryDoor = door;
    }
  }

  for (const f of free) if (!addFree(f)) lost.push(f.key);

  // Rooms that still cannot be reached get a door from any neighbour that can.
  const entry = out.mainEntrance || out.upperStairDoor;
  const start = entry ? byId.get(entry.roomA).room : mains.find((m) => m.type !== 'open_terrace')?.room;
  for (let again = true; again && start;) {
    again = false;
    for (const m of mains) {
      if (m.type === 'open_terrace' || root(m.room) === root(start)) continue;
      const way = links(m).filter((l) => root(l.other.room) === root(start) && !isBath(l.other.type) && !hidden(l.key) && !doors.some((d) => d.key === l.key))
        .sort((a, b) => wish(m, b.other) - wish(m, a.other) || longest(b.key) - longest(a.key))[0];
      if (way && add(way.key, m, way.other)) again = true;
    }
  }
  const unreached = start ? mains.filter((m) => m.type !== 'open_terrace' && root(m.room) !== root(start)).map((m) => m.room) : [];
  return { doors: doors.filter((d) => !hidden(d.key)), ...out, unreached, lost };
}

const outsideOf = (p, rects) => Math.min(Infinity, ...rects.map((r) => Math.hypot(Math.max(0, r.x - p.x, p.x - r.x - r.w), Math.max(0, r.y - p.y, p.y - r.y - r.h))));

function distance(w, p) {
  const m = middle(w);
  return w.orientation === 'h'
    ? Math.hypot(Math.max(0, w.x0 - p.x, p.x - w.x1), m.y - p.y)
    : Math.hypot(m.x - p.x, Math.max(0, w.y0 - p.y, p.y - w.y1));
}

/** The end of the wall that keeps clear of the doors already placed. */
function startOrEnd(w, byId, doors) {
  const flat = w.orientation === 'h';
  const at = (end) => (flat ? { x: end ? w.x1 - 3.2 : w.x0, y: w.y0 - 2.5, w: 3.2, h: 5.4 } : { x: w.x0 - 2.5, y: end ? w.y1 - 3.2 : w.y0, w: 5.4, h: 3.2 });
  const hits = (end) => doors.reduce((s, d) => s + (d.swingRect && !d.isOpenSeam ? overlapArea(at(end), d.swingRect) : 0), 0);
  return hits(false) <= hits(true) ? 'start' : 'end';
}
