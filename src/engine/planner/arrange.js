/**
 * Places the rooms of one home inside a rectangle. Rooms stand in columns beside a passage or beside
 * the hall, so that every room has an outer wall and a way in. Sizes are solved along each column.
 *
 * Inside this file `u` runs across the home and `v` from its front wall to its back.
 */

import { r3 } from '../custom/shapes.js';
import { THICK, THIN } from '../custom/walls.js';
import { SIZES } from './rooms.js';

const PASSAGE = 3.5;
export const STAIR = { long: 10.5, deep: 7 };
const BY_BATH = 45; // what a pooja against the wall of a bathroom costs
/** A passage longer than this is a corridor. It is only built where no other layout fits. */
export const CORRIDOR = 11;
const LOST = 28; // what it costs, a little less than a room against Vastu
const WAY = 2.9; // this much shared wall is enough for a door
const COMMON = new Set(['living', 'lounge', 'dining', 'passage']);
export const isBed = (r) => r.type === 'master_bedroom' || r.type === 'other_bedroom';
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** How deep a room may be when it is `w` wide, or null when that width cannot work. */
export function depths(room, w) {
  const s = SIZES[room.type];
  if (w < s.side - 0.01) return null;
  const min = Math.max(s.side, s.least / w);
  const good = Math.max(min, s.good / w);
  return { min, good, max: Math.max(good, Math.min(s.most / w, w * 1.75)) };
}

/** Rooms of one home that stay together, as rows from front to back. A row is a list of rooms, the outer one first. */
function groupsOf(rooms, isPaired) {
  const by = (type) => rooms.filter((r) => r.type === type);
  const groups = [];
  const [kitchen] = by('kitchen');
  const [dining] = by('dining');
  // The dining beside the kitchen where the column is wide enough, otherwise before it.
  const cook = [...(isPaired && dining && kitchen ? [[kitchen, dining]] : [...(dining ? [[dining]] : []), ...(kitchen ? [[kitchen]] : [])]), ...by('utility').map((r) => [r])];
  if (cook.length) groups.push({ kind: 'cook', rows: cook });
  for (const bed of rooms.filter(isBed)) {
    const bath = rooms.find((r) => r.bathFor === bed.key);
    groups.push({ kind: 'bed', rows: bath ? [[bed], [bath]] : [[bed]], bath, bed });
  }
  for (const r of by('common_bath')) groups.push({ kind: 'bath', rows: [[r]] });
  for (const r of [...by('study'), ...by('drawing')]) groups.push({ kind: 'room', rows: [[r]] });
  // The pooja never goes beside a bathroom; it shares a row with the store or stands alone.
  const [pooja, ...stores] = [...by('pooja'), ...by('store')];
  const small = pooja?.type === 'pooja' ? stores : [pooja, ...stores].filter(Boolean);
  if (pooja?.type === 'pooja') groups.push({ kind: 'pooja', rows: [[pooja]] });
  return { groups, small };
}

/** The rows of a column with their possible depths, for a column `w` wide. Null when a room is too wide for it. */
export function measure(rows, w) {
  const out = [];
  for (const row of rows) {
    if (row.stairs) {
      if (w < STAIR.long) return null;
      out.push({ stairs: true, min: STAIR.deep, good: STAIR.deep, max: STAIR.deep, cells: [] });
      continue;
    }
    const [room, partner] = row;
    const isBath = room.type === 'attached_bath';
    if (!partner && !(isBath && w > 10.4)) {
      const d = depths(room, w);
      if (!d) return null;
      out.push({ ...d, cells: [{ room, from: 0, w }] });
      continue;
    }
    // A bathroom on the outer wall, with a small room or a dressing corner of the bedroom beside it.
    const side = partner ? SIZES[partner.type].side : 3;
    const wide = partner?.type === 'attached_bath' ? r3(w - THIN - 4.7) : partner?.type === 'common_bath' ? r3((w - THIN) / 2) : isBath ? clamp(w * 0.58, 5.5, 7.5) : r3(w * 0.5);
    const rest = r3(w - wide - THIN);
    if (rest < side) {
      if (partner) return null;
      const d = depths(room, w);
      if (!d) return null;
      out.push({ ...d, cells: [{ room, from: 0, w }] });
      continue;
    }
    const a = depths(room, wide);
    const b = partner ? depths(partner, rest) : { min: 0, good: 0, max: 99 };
    if (!a || !b) return null;
    const min = Math.max(a.min, b.min);
    // A bathroom beside the kitchen may be as long as the bedroom it belongs to.
    const max = Math.max(min, Math.min(a.max, partner?.type === 'attached_bath' ? SIZES.attached_bath.most / rest : b.max));
    out.push({ min, good: clamp(a.good, min, max), max, cells: [{ room, from: 0, w: wide }, { room: partner || null, from: r3(wide + THIN), w: rest, nook: !partner }] });
  }
  return out;
}

/** Depth of each row so that the column fits `deep`; rows share what is left over. */
export function solve(rows, deep) {
  const gap = (i) => (i && (rows[i].stairs || rows[i - 1].stairs) ? THICK : THIN);
  const gaps = rows.reduce((s, _, i) => s + (i ? gap(i) : 0), 0);
  const room = deep - gaps;
  const total = (k) => rows.reduce((s, r) => s + r[k], 0);
  const [min, good, max] = [total('min'), total('good'), total('max')];
  if (min > room + 0.005) return null;
  const size = rows.map((r) => (room >= max ? r.max : room >= good
    ? r.good + (r.max - r.good) * ((room - good) / Math.max(0.001, max - good))
    : r.min + (r.good - r.min) * ((room - min) / Math.max(0.001, good - min))));
  let v = 0;
  return rows.map((r, i) => {
    v += i ? gap(i) : 0;
    const at = { row: r, v: r3(v), d: r3(size[i]) };
    v += size[i];
    return at;
  });
}

export const endOf = (solved) => solved.at(-1).v + solved.at(-1).d;
/**
 * Two columns that end at the same wall, so that no empty corner is left behind the shorter one. The
 * longer one gives way as far as its rooms allow. `more` is how much further back the first one starts.
 */
function level([a, rowsA], [b, rowsB], more = 0) {
  const gap = endOf(a) - (endOf(b) - more);
  if (Math.abs(gap) < 0.05) return [a, b];
  const shrink = (rows, solved, by) => {
    for (const k of [1, 0.75, 0.5, 0.25]) {
      const next = solve(rows, endOf(solved) - by * k);
      if (next) return next;
    }
    return solved;
  };
  return gap > 0 ? [shrink(rowsA, a, gap), b] : [a, shrink(rowsB, b, -gap)];
}

/** Turn a solved column into placed rooms. `outer` is the side of its outer wall. */
export function put(solved, u0, w, v0, outer, groups) {
  const cells = [];
  let stair = null;
  const at = (from, wide) => (outer === 'left' ? r3(u0 + from) : r3(u0 + w - from - wide));
  solved.forEach(({ row, v, d }, i) => {
    if (row.stairs) {
      stair = { u: r3(u0), v: r3(v0 + v), w: r3(w), h: d };
      return;
    }
    for (const c of row.cells) {
      const rect = { u: at(c.from, c.w), v: r3(v0 + v), w: r3(c.w), h: d };
      if (!c.nook) {
        cells.push({ room: c.room, rects: [rect] });
        continue;
      }
      // The corner beside the bath belongs to its bedroom: in front of it or behind it.
      const bed = groups.find((g) => g.bath === row.cells[0].room).bed;
      const j = solved.findIndex((s) => s.row.cells?.[0]?.room === bed);
      const grown = j < i ? { ...rect, v: r3(rect.v - THIN), h: r3(rect.h + THIN) } : { ...rect, h: r3(rect.h + THIN) };
      const have = cells.find((q) => q.room === bed);
      if (have) have.rects.push(grown);
      else cells.push({ room: bed, rects: [grown], isWaiting: true });
    }
  });
  // A bedroom that comes after its corner was added twice: bring the two together, the large part first.
  const out = [];
  for (const c of cells) {
    const twin = out.find((q) => q.room === c.room);
    if (twin) twin.rects = [...c.rects, ...twin.rects];
    else out.push(c);
  }
  out.forEach((c) => c.rects.sort((a, b) => b.w * b.h - a.w * a.h));
  return { cells: out, stair, end: r3(v0 + solved.at(-1).v + solved.at(-1).d) };
}

const shared = (a, b) => {
  const [du, dv] = [Math.min(a.u + a.w, b.u + b.w) - Math.max(a.u, b.u), Math.min(a.v + a.h, b.v + b.h) - Math.max(a.v, b.v)];
  return du > -0.8 && du < 0.05 ? dv : dv > -0.8 && dv < 0.05 ? du : 0;
};
function meet(a, b) {
  let most = 0;
  for (const p of a.rects) for (const q of b.rects) most = Math.max(most, shared(p, q));
  return most;
}

/** Every room but an own bath can be entered from the hall, the dining or the passage. */
function isReachable(cells) {
  const common = cells.filter((c) => COMMON.has(c.room.type));
  return cells.every((c) => {
    if (COMMON.has(c.room.type)) return common.length < 2 || common.some((o) => o !== c && meet(o, c) > 1.5);
    if (c.room.bathFor) return cells.some((o) => o.room.key === c.room.bathFor && meet(o, c) >= 2.6);
    if (c.room.type === 'utility') return cells.some((o) => (o.room.type === 'kitchen' || COMMON.has(o.room.type)) && meet(o, c) >= WAY);
    return common.some((o) => meet(o, c) >= WAY);
  });
}

export function permutations(list, most) {
  const out = [];
  const go = (head, rest) => {
    if (out.length >= most) return;
    if (!rest.length) out.push(head);
    rest.forEach((x, i) => go([...head, x], [...rest.slice(0, i), ...rest.slice(i + 1)]));
  };
  go([], list);
  // The far end of the list in front too, so that the few that are tried differ.
  if (list.length > 2) out.push([...list].reverse());
  return out;
}

/** Orders of the groups of one column, with own baths behind or in front of their bedroom. */
export function orders(groups, most = 5) {
  const out = [];
  for (const p of permutations(groups, most)) {
    for (const flip of groups.some((g) => g.bath) ? [0, 1] : [0]) {
      out.push(p.flatMap((g, i) => (g.bath && (flip + i) % 2 ? [...g.rows].reverse() : g.rows)));
    }
  }
  return out;
}

/** Small rooms go beside a bathroom where there is one, otherwise they get a row of their own. */
function shareSmall(groups, small, beside) {
  if (!small.length) return groups;
  const left = [...small];
  const next = groups.map((g) => (beside && g.bath && left.length ? { ...g, rows: [g.rows[0], [g.bath, left.shift()]], bath: g.bath } : g));
  return [...next, ...left.map((r) => ({ kind: 'small', rows: [[r]] }))];
}

const least = (rows, w) => {
  const m = measure(rows, w);
  return m ? m.reduce((s, r) => s + r.min + THICK / 2, 0) : Infinity;
};

/** How far each room is from a good size, and what makes a home pleasant. Lower is better. */
function strain(cells) {
  let bad = 0;
  for (const c of cells) {
    if (c.room.type === 'passage') {
      bad += c.rects[0].h * 0.35 + (Math.max(c.rects[0].w, c.rects[0].h) > CORRIDOR ? LOST : 0);
      continue;
    }
    const s = SIZES[c.room.type];
    const area = c.rects.reduce((t, r) => t + r.w * r.h, 0);
    const { good } = s;
    const weight = isBed(c.room) ? 1.3 : COMMON.has(c.room.type) ? 1.2 : 0.5;
    bad += weight * 16 * (area < good ? ((good - area) / (good - s.least + 1)) ** 2 : Math.max(0, area / s.most - 0.9) * 1.5);
    const [main] = c.rects;
    bad += Math.max(0, Math.max(main.w, main.h) / Math.min(main.w, main.h) - (c.room.type === 'living' ? 1.9 : 1.6)) * (isBed(c.room) ? 14 : 8);
  }
  const find = (type) => cells.find((c) => c.room.type === type);
  const [kitchen, dining, bath, hall] = ['kitchen', 'dining', 'common_bath'].map(find).concat(cells.find((c) => /living|lounge/.test(c.room.type)));
  if (kitchen && dining && meet(kitchen, dining) < WAY) bad += 14;
  if (bath && hall && kitchen && meet(bath, kitchen) > 1) bad += 2;
  const pooja = find('pooja');
  if (pooja && cells.some((c) => /_bath$/.test(c.room.type) && meet(c, pooja) > 0.5)) bad += BY_BATH;
  return bad;
}

/** A strip of the hall between two rooms: open to the hall, but walked through like a passage. */
export const isStrip = (type, r) => (type === 'living' || type === 'lounge') && r.w >= 9 && r.h < 4.9;

/** A finished layout, or null when a room has no way in. */
export function finish(kind, cells, stair) {
  if (!isReachable(cells)) return null;
  const depth = Math.max(...cells.flatMap((c) => c.rects.map((r) => r.v + r.h)), stair ? stair.v + stair.h : 0);
  return { kind, cells, stair, depth: r3(depth), strain: strain(cells) + (cells.some((c) => c.rects.some((r) => isStrip(c.room.type, r))) ? LOST : 0) };
}

/**
 * Every sound way to place `rooms` in a rectangle `w` by `deep`.
 * @yields {{ kind, cells: { room, rects }[], stair, depth, strain }}
 */
export function* arrangements(w, deep, rooms, { stairs = false, notch = null } = {}) {
  yield* layouts(w, deep, rooms, { stairs, notch });
  if (!stairs || notch || w > 32) return;
  // The stairs lengthwise in the front corner, beside the hall: to the rooms they are a corner that is taken.
  const stair = { u: 0, v: 0, w: STAIR.deep, h: STAIR.long };
  for (const a of layouts(w, deep, rooms, { stairs: false, notch: { w: r3(stair.w + THICK), h: r3(stair.h + THICK), isStair: true } })) yield { ...a, stair, kind: `${a.kind}, stairs beside the hall` };
}

function* layouts(w, deep, rooms, { stairs, notch }) {
  const hall = rooms.find((r) => r.key === 'hall');
  const others = rooms.filter((r) => r !== hall);
  const canPair = ['kitchen', 'dining'].every((t) => rooms.some((r) => r.type === t));
  const isLounge = hall.type === 'lounge';
  const passage = { type: 'passage', key: 'passage', name: 'Passage' };
  const stairRow = stairs ? [{ stairs: true }] : [];

  for (const [isPaired, beside] of [[false, true], [false, false], ...(canPair ? [[true, true]] : [])]) {
    const { groups: own, small } = groupsOf(others, isPaired);
    if (!isPaired && beside && !(small.length && own.some((g) => g.bath))) continue;
    const groups = shareSmall(own, small, beside);
    const n = groups.length;
    const rowsOf = (list) => list.flatMap((g) => g.rows);
    // Many rooms can be split over two sides in many ways, so fewer orders of each are enough.
    const tries = n > 6 ? 1 : n > 4 ? 2 : 5;

    // A. The hall across the front, rooms on both sides of a passage behind it. Or the hall on a part of
    //    the front (`isPart`), so that the rooms of the other side start at the front wall as well.
    const hallFrom = notch ? notch.w : 0;
    const hallDepths = (wide) => {
      const range = depths(hall, wide);
      return range ? [...new Set((isLounge ? [7.5, 9, 10.5] : [9, 10, 11.25, 12.5, 14.5, 17]).map((f) => Math.max(f, notch?.h || 0)))]
        .filter((f) => f >= range.min - 0.01 && f <= range.max + 1.5 + (notch ? 3 : 0)) : [];
    };
    const hallWide = r3(w - hallFrom);
    const halls = hallDepths(hallWide);
    for (const sides of w >= 21.5 ? [2] : w >= 12.4 ? [1] : []) {
      const free = r3(w - PASSAGE - THIN * sides);
      const lefts = sides === 1 ? [free] : [...new Set([0.5, 0.46, 0.54, 0.58, 0.42].map((k) => r3(free * k)))].filter((c) => !stairs || c >= STAIR.long);
      if (sides === 2 && n > 4) lefts.splice(3);
      if (sides === 2 && stairs && free - STAIR.long >= 8.5) lefts.push(STAIR.long);
      for (const [left, isPart] of lefts.flatMap((l) => (sides === 2 ? [[l, false], [l, true]] : [[l, false]]))) {
        const right = r3(free - left);
        const wide = isPart ? r3(left + THIN + PASSAGE - hallFrom) : hallWide;
        const fronts = isPart ? hallDepths(wide) : halls;
        const masks = sides === 1 ? [0] : Array.from({ length: 2 ** n }, (_, i) => i);
        for (const mask of masks) {
          const a = groups.filter((_, i) => !(mask & (1 << i)));
          const b = groups.filter((_, i) => mask & (1 << i));
          if (sides === 2 && (!b.length || (!a.length && !stairs))) continue;
          const most = deep - fronts[0] - THIN + 0.8;
          if (!fronts.length || least([...stairRow, ...rowsOf(a)], left) > most || (b.length && least(rowsOf(b), right) > (isPart ? deep + 0.8 : most))) continue;
          const measured = (list, wide, first) => orders(list, tries).map((rows) => measure([...first, ...rows], wide)).filter((m) => m?.length);
          const [ma, mb] = [measured(a, left, stairRow), b.length ? measured(b, right, []) : []];
          for (const front of fronts) {
            const back = r3(front + THIN);
            const room = r3(deep - back);
            const lead = stairs ? THICK - THIN : 0;
            const solved = (list, deepest) => list.map((m) => [solve(m, deepest), m]).filter(([s]) => s);
            const as = solved(ma, room - lead);
            const bs = as.length ? solved(mb, isPart ? deep : room) : [];
            for (const [i, first] of as.entries()) {
              for (const second of sides === 2 ? [...new Set([bs[i % bs.length], bs[(i + 1) % bs.length]])].filter(Boolean) : [null]) {
                const [sa, sb] = second ? level(first, second, isPart ? back + lead : lead) : [first[0], null];
                const one = put(sa, 0, left, back + lead, 'left', groups);
                const two = sb ? put(sb, r3(left + PASSAGE + 2 * THIN), right, isPart ? 0 : back, 'right', groups) : { cells: [], end: 0 };
                const end = Math.max(one.end, two.end);
                const done = finish(isPart ? 'hall at the corner' : sides === 2 ? 'centre passage' : 'side passage', [
                  { room: hall, rects: [{ u: hallFrom, v: 0, w: wide, h: front }] },
                  { room: passage, rects: [{ u: r3(left + THIN), v: back, w: PASSAGE, h: r3(end - back) }] },
                  ...one.cells, ...two.cells,
                ], one.stair);
                if (done) yield done;
              }
            }
          }
        }
      }
    }

    // A2. A narrow home: small rooms beside the passage, and a bedroom across the back at its end.
    if (w >= 11.4 && w < 21.5) {
      const way = w < 13 ? 3.2 : PASSAGE;
      const left = r3(w - way - THIN);
      for (const last of groups.filter((g) => g.kind === 'bed' && g.rows.length < 3)) {
        const back = depths(last.bed, w);
        if (!back || (stairs && left < STAIR.long)) continue;
        const beside2 = [...(last.bath ? [{ kind: 'bath', rows: [last.rows[1]] }] : [])];
        for (const list of permutations(groups.filter((g) => g !== last), 6)) {
          const rows = [...stairRow, ...rowsOf(list), ...rowsOf(beside2)];
          const m = rows.length ? measure(rows, left) : null;
          // No dressing corner here: it would cut the passage off from the bedroom.
          if (!m || m.some((r) => r.cells.some((c) => c.nook))) continue;
          for (const front of halls) {
            const middle = solve([...m, { ...back, cells: [] }], deep - front - THIN - (stairs ? THICK - THIN : 0));
            if (!middle) continue;
            const from = r3(front + THIN);
            const one = put(middle.slice(0, -1), 0, left, r3(from + (stairs ? THICK - THIN : 0)), 'left', groups);
            const bedAt = { u: 0, v: r3(one.end + THIN), w, h: middle.at(-1).d };
            const done = finish('bedroom at the back', [
              { room: hall, rects: [{ u: hallFrom, v: 0, w: hallWide, h: front }] },
              { room: passage, rects: [{ u: r3(left + THIN), v: from, w: way, h: r3(one.end - from) }] },
              ...one.cells, { room: last.bed, rects: [bedAt] },
            ], one.stair);
            if (done) yield done;
          }
        }
      }
    }

    // A3. Two bedrooms side by side at the back, with the bathrooms and a small lobby before them.
    const beds = groups.filter((g) => g.kind === 'bed');
    if (w >= 18.4 && w <= 30 && beds.length === 2) {
      const [p, q] = beds[1].bath && !beds[0].bath ? [beds[1], beds[0]] : beds;
      const common = groups.filter((g) => g.kind === 'bath');
      const rest = groups.filter((g) => !beds.includes(g) && !common.includes(g));
      const baths = [...beds.map((g) => g.bath).filter(Boolean), ...common.map((g) => g.rows[0][0])];
      const isFull = baths.length === 2 && !(q.bath && common.length);
      const half = r3((w - THIN) / 2);
      const [dp, dq] = [depths(p.bed, half), depths(q.bed, r3(w - THIN - half))];
      const hasRows = Boolean(rest.length || stairs);
      if (dp && dq && baths.length && (baths.length === 1 || (isFull && !hasRows)) && !beds.some((g) => g.rows.some((x) => x.length > 1))) {
        const left = r3(w - PASSAGE - THIN);
        for (const d of [4.5, 5.5, 6.5]) {
          const sized = baths.map((b) => ({ b, at: [5, 5.6, 6.2, 7].find((x) => (depths(b, x)?.min ?? 99) <= d + 0.01) }));
          const sum = sized.reduce((t, x) => t + (x.at || 99) + THIN, 0);
          if (r3(w - sum) < 3.3) continue;
          for (const list of hasRows ? permutations(rest, 4) : [[]]) {
            const m = hasRows ? measure([...stairRow, ...rowsOf(list)], left) : [];
            if (!m || m.some((x) => x.cells.some((c) => c.nook))) continue;
            for (const front of halls) {
              const from = r3(front + THIN);
              const lead = stairs ? THICK - THIN : 0;
              const back = { min: Math.max(dp.min, dq.min), good: Math.max(dp.good, dq.good), max: Math.max(dp.max, dq.max), cells: [] };
              const middle = solve([...m, { min: d, good: d, max: d, cells: [] }, back], r3(deep - from - lead));
              if (!middle) continue;
              const top = r3(from + lead);
              const one = m.length ? put(middle.slice(0, -2), 0, left, top, 'left', groups) : { cells: [], stair: null };
              const band = r3(m.length ? top + middle.at(-2).v : from);
              const bedV = r3(band + d + THIN);
              const [a, b] = sized;
              const lobbyU = r3(a.at + THIN);
              const lobbyEnd = b ? r3(w - b.at - THIN) : w;
              const done = finish('two bedrooms at the back', [
                { room: hall, rects: [{ u: hallFrom, v: 0, w: hallWide, h: front }] },
                ...(m.length ? [{ room: passage, rects: [{ u: r3(left + THIN), v: from, w: PASSAGE, h: r3(band - THIN - from) }] }] : []),
                { room: { ...passage, key: 'lobby2' }, rects: [{ u: lobbyU, v: band, w: r3(lobbyEnd - lobbyU), h: d }] },
                { room: a.b, rects: [{ u: 0, v: band, w: a.at, h: d }] },
                ...(b ? [{ room: b.b, rects: [{ u: r3(w - b.at), v: band, w: b.at, h: d }] }] : []),
                ...one.cells,
                { room: p.bed, rects: [{ u: 0, v: bedV, w: half, h: middle.at(-1).d }] },
                { room: q.bed, rects: [{ u: r3(half + THIN), v: bedV, w: r3(w - THIN - half), h: middle.at(-1).d }] },
              ], one.stair);
              if (done) yield done;
            }
          }
        }
      }
    }

    // B. The hall along one side, with the kitchen or a bedroom behind it, and the other rooms beside it.
    if (w >= 18 && w <= 34 && !notch?.isStair) {
      const first = groups.find((g) => g.kind === 'cook') || null;
      for (const end of first ? [first] : [null, ...groups.filter((g) => g.kind === 'bed')]) {
        const rest = groups.filter((g) => g !== end);
        if (!rest.length && !stairs) continue;
        for (const k of [0.5, 0.46, 0.54, 0.42, 0.58]) {
          let left = r3((w - THIN) * k);
          left = Math.max(left, stairs ? STAIR.long : 0, notch ? notch.w - THIN : 0);
          const ahead = notch?.h || 0;
          const right = r3(w - THIN - left);
          if (right < SIZES[hall.type].side || left < 8.5) continue;
          const column = measure([[hall], ...(end ? end.rows : [])], right);
          const hallFull = column && solve(column, deep);
          if (!hallFull || least([...stairRow, ...rowsOf(rest)], left) > deep - ahead + 0.8) continue;
          for (const rows of orders(rest, 12)) {
            const m = measure([...stairRow, ...rows], left);
            const full = m && m.length && solve(m, deep - ahead);
            if (!full) continue;
            const [s, hallColumn] = level([full, m], [hallFull, column], ahead);
            const one = put(s, 0, left, ahead, 'left', groups);
            const two = put(hallColumn, r3(left + THIN), right, 0, 'right', groups);
            const done = finish('side hall', [...two.cells, ...one.cells], one.stair);
            if (done) yield done;
          }
        }
      }
    }
  }
}

/** The smallest floor space these rooms can work with, for messages. */
export function leastArea(rooms) {
  return Math.round(rooms.reduce((s, r) => s + SIZES[r.type].least, 0) * 1.16);
}
