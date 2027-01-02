/**
 * Homes without a corridor: the bedrooms and the kitchen stand in the corners, and the hall with the dining
 * lies between them, so that every room opens from the hall. `u` runs across the home, `v` from front to back.
 */

import { r3 } from '../custom/shapes.js';
import { THICK, THIN } from '../custom/walls.js';
import { STAIR, clamp, depths, endOf, finish, isBed, measure, orders, permutations, put, solve } from './arrange.js';
import { SIZES } from './rooms.js';

const MOST_HALVES = 24; // the evenest ways to share the rooms between two sides
const NARROW = 27; // only homes up to this wide need the hall to reach across, and the most tries
const DOOR = 3; // a bathroom door with its frame
const NICHE = 5; // the pooja in a corner of the hall
/** Where the hall reaches across to the other side: along the front wall, or between two rooms. */
const ARM = { front: { min: 5, good: 7.5, max: 11, cells: [], isArm: true }, between: { min: 3.4, good: 3.6, max: 4.5, cells: [], isArm: true } };
/** The rows of a column without an arm of the hall, and with one before each of them. */
const withArms = (rows) => [rows, ...rows.map((_, i) => [...rows.slice(0, i), i ? ARM.between : ARM.front, ...rows.slice(i)])];
/** With the last room behind the arm at least as deep as what stands behind the hall, so that the arm meets the hall. */
function reaching(rows, tail) {
  const last = rows.at(-1);
  const need = tail.reduce((s, r) => s + r.min + THIN, -THIN);
  return rows.at(-2)?.isArm && tail.length && last.min < need && last.max >= need ? [...rows.slice(0, -1), { ...last, min: need, good: Math.max(last.good, need) }] : rows;
}
/** That arm as a part of the hall, for a column `left` wide that starts at `v0`. */
function armOf(solved, left, v0) {
  const at = solved.find((s) => s.row.isArm);
  return at ? { u: 0, v: r3(v0 + at.v), w: r3(left + THIN), h: at.d } : null;
}

/** The rooms around the hall. A common bathroom may share a row with the own bathroom of a bedroom. */
function groupsAround(rooms, { isShared, hasNiche, isDiningOut, isBathByKitchen }) {
  const by = (type) => rooms.filter((r) => r.type === type);
  const commons = by('common_bath');
  const groups = [];
  const cook = [...(isDiningOut ? by('dining') : []), ...by('kitchen'), ...by('utility')];
  // The own bathroom of the first bedroom between that bedroom and the kitchen.
  const moved = isBathByKitchen ? rooms.find((r) => r.bathFor) : null;
  if (cook.length) groups.push({ kind: 'cook', rows: cook.map((r) => (moved && r.type === 'kitchen' ? [r, moved] : [r])) });
  for (const bed of rooms.filter(isBed)) {
    const bath = rooms.find((r) => r !== moved && r.bathFor === bed.key);
    const partner = bath && isShared ? commons.shift() : null;
    groups.push({ kind: 'bed', bed, bath, rows: [[bed], ...(bath ? [partner ? [bath, partner] : [bath]] : [])] });
  }
  for (const r of [...commons, ...(hasNiche ? [] : by('pooja')), ...by('study'), ...by('drawing'), ...by('store')]) groups.push({ kind: 'room', rows: [[r]] });
  return groups;
}

/** Whether the pooja stands across the hall from a common bathroom, with no wall left for a door beside it. */
function facesBath(cells) {
  const [p] = cells.find((c) => c.room.type === 'pooja').rects;
  return cells.some(({ room, rects: [b] }) => room.type === 'common_bath' && Math.min(b.v + b.h, p.v + p.h) - Math.max(b.v, p.v) > b.h - DOOR);
}

/** The ways to share the groups between two columns whose rooms are about equally deep, the best ones first. */
function halves(groups, left, right) {
  const need = (g, w) => (measure(g.rows, w) || [{ good: 99 }]).reduce((s, r) => s + r.good, 0);
  const [a, b] = [left, right].map((w) => groups.map((g) => need(g, w)));
  const out = [];
  for (let mask = 1; mask < 2 ** groups.length - 1; mask++) {
    const sides = [[], []];
    let uneven = 0;
    groups.forEach((g, i) => {
      const s = (mask >> i) & 1;
      sides[s].push(g);
      uneven += s ? -b[i] : a[i];
    });
    out.push({ sides, uneven: Math.abs(uneven) });
  }
  return out.sort((x, y) => x.uneven - y.uneven).slice(0, MOST_HALVES).map((x) => x.sides);
}

/** The hall from `u0`, `w` wide and `h` deep, with the pooja in an outer corner and the space beside the stairs. */
function hallParts(hall, { u0, w, h, pooja, niche, filler, arm }) {
  if (arm && arm.v + arm.h > h + 0.01) return null;
  const rects = [];
  const cells = [];
  if (niche) {
    const wide = r3(clamp(w * 0.38, 4, 5.5));
    const rest = r3(w - wide - THIN);
    const long = r3(h - NICHE - THIN);
    if (long < SIZES[hall.type].side || rest < 6) return null;
    const isFront = niche === 'front';
    rects.push({ u: u0, v: isFront ? r3(NICHE + THIN) : 0, w, h: long }, { u: u0, v: isFront ? 0 : long, w: rest, h: r3(NICHE + THIN) });
    cells.push({ room: pooja, rects: [{ u: r3(u0 + rest + THIN), v: isFront ? 0 : r3(long + THIN), w: wide, h: NICHE }] });
  } else rects.push({ u: u0, v: 0, w, h });
  rects.push(...[filler, arm].filter(Boolean));
  return [{ room: hall, rects }, ...cells];
}

/** Columns that all end at the same wall: each is `{ rows, from }`. Null when one of them is too long for the others. */
function together(columns, deep) {
  const first = columns.map(({ rows, from }) => solve(rows, r3(deep - from)));
  if (first.some((s) => !s)) return null;
  const end = Math.min(...first.map((s, i) => endOf(s) + columns[i].from));
  const out = columns.map(({ rows, from }) => solve(rows, r3(end - from)));
  return out.every(Boolean) ? { columns: out, end } : null;
}

/** @yields the same as `arrangements` */
export function* hallBetween(w, deep, rooms, { stairs = false, notch = null } = {}) {
  if (stairs && notch) return;
  const stair = stairs ? { u: 0, v: 0, w: STAIR.deep, h: STAIR.long } : null;
  const corner = stair ? { w: r3(stair.w + THICK), h: r3(stair.h + THICK) } : notch;
  const ahead = corner?.h || 0;
  const hall = rooms.find((r) => r.key === 'hall');
  const pooja = rooms.find((r) => r.type === 'pooja');
  const dining = rooms.find((r) => r.type === 'dining');
  const others = rooms.filter((r) => r !== hall);
  const canShare = others.some((r) => r.bathFor) && others.some((r) => r.type === 'common_bath');
  const hallRow = (wide, niche) => {
    const d = depths(hall, wide);
    return d && { min: Math.max(d.min, 9 + (niche ? NICHE + THIN : 0)), good: Math.max(d.good, d.min + (niche ? NICHE : 0)), max: 99, cells: [] };
  };
  /** The corner beside the stairs or the car, as wide as the first column leaves it. */
  const fillerFor = (left) => (corner && left + THIN - corner.w > 0.5 ? { u: corner.w, v: 0, w: r3(left + THIN - corner.w), h: r3(ahead - THIN) } : null);

  const hasKitchenBath = w <= NARROW && others.some((r) => r.bathFor) && others.some((r) => r.type === 'kitchen');
  for (const [isShared, isBathByKitchen] of [...(canShare ? [[true, false]] : []), [false, false], ...(hasKitchenBath ? [[false, true]] : [])]) {
    for (const niche of pooja ? ['front', 'back', null] : [null]) {
      for (const isDiningOut of dining ? [false, true] : [false]) {
        const groups = groupsAround(others, { isShared, hasNiche: Boolean(niche), isDiningOut, isBathByKitchen });
        const inHall = dining && !isDiningOut ? [[dining]] : [];
        const done = (kind, cells) => (niche && facesBath(cells) ? null : finish(kind, cells, stair));

        // The hall on one side with one room behind it, the other rooms in the corners across from it.
        if (w >= 18.4 && w <= 34) {
          for (const end of [null, ...groups]) {
            const rest = groups.filter((g) => g !== end);
            if (!rest.length) continue;
            for (const k of w > NARROW ? [0.5, 0.44, 0.38] : [0.5, 0.46, 0.42, 0.54, 0.38]) {
              const left = Math.max(r3((w - THIN) * k), corner ? r3(corner.w - THIN) : 0);
              const right = r3(w - THIN - left);
              const top = hallRow(right, niche);
              const behind = top && measure([...inHall, ...(end?.rows || [])], right);
              if (left < 9 || !behind) continue;
              // Shallower rooms behind the hall too, which puts the pooja further back, away from the door of a bathroom.
              const tails = niche === 'back' && end ? [behind, behind.map((d) => ({ ...d, good: d.min, max: d.min }))] : [behind];
              for (const [rows, tail] of orders(rest, w > NARROW ? 5 : 8).flatMap((o) => tails.map((t) => [o, t]))) {
                const plain = measure(rows, left);
                for (const m of !plain ? [] : w > NARROW ? [plain] : withArms(plain).map((x) => reaching(x, tail))) {
                  const reach = m === plain ? 0 : armOf(solve(m, r3(deep - ahead)) || [], left, ahead);
                  if (reach === null) continue;
                  const first = reach ? { ...top, min: Math.max(top.min, r3(reach.v + reach.h)), good: Math.max(top.good, r3(reach.v + reach.h)) } : top;
                  const both = together([{ rows: m, from: ahead }, { rows: [first, ...tail], from: 0 }], deep);
                  if (!both) continue;
                  const [a, b] = both.columns;
                  const middle = hallParts(hall, { u0: r3(left + THIN), w: right, h: b[0].d, pooja, niche, filler: fillerFor(left), arm: armOf(a, left, ahead) });
                  if (!middle) continue;
                  const two = b.length > 1 ? put(b.slice(1), r3(left + THIN), right, 0, 'right', groups).cells : [];
                  const found = done('hall beside the rooms', [...middle, ...two, ...put(a, 0, left, ahead, 'left', groups).cells]);
                  if (found) yield found;
                }
              }
            }
          }
        }

        // The hall in the middle from front to back, rooms in all corners.
        if (w >= 29 && !niche && !isBathByKitchen) {
          const isMany = groups.length > 6; // then fewer orders, or the customer waits for minutes
          for (const wide of [10, 11.5, 13, 15]) {
            const free = r3(w - wide - 2 * THIN);
            const top = hallRow(wide, null);
            const tail = top && measure(inHall, wide);
            if (!tail) continue;
            for (const k of [0.5, 0.45, 0.55]) {
              const left = Math.max(r3(free * k), corner ? r3(corner.w - THIN) : 0);
              const right = r3(free - left);
              if (Math.min(left, right) < 9) continue;
              for (const sides of halves(groups, left, right)) {
                const [ma, mb] = sides.map((list, s) => orders(list, isMany ? 1 : 2).map((rows) => measure(rows, s ? right : left)).filter(Boolean));
                for (const a of ma) {
                  for (const b of mb) {
                    const all = together([{ rows: a, from: ahead }, { rows: [top, ...tail], from: 0 }, { rows: b, from: 0 }], deep);
                    if (!all) continue;
                    const [sa, sm, sb] = all.columns;
                    const found = done('hall in the middle', [
                      ...hallParts(hall, { u0: r3(left + THIN), w: wide, h: sm[0].d, filler: fillerFor(left) }),
                      ...(sm.length > 1 ? put(sm.slice(1), r3(left + THIN), wide, 0, 'left', groups).cells : []),
                      ...put(sa, 0, left, ahead, 'left', groups).cells, ...put(sb, r3(left + wide + 2 * THIN), right, 0, 'right', groups).cells,
                    ]);
                    if (found) yield found;
                  }
                }
              }
            }
          }
        }

        // One or two bedrooms in the back corners, or a bedroom and the kitchen; the small rooms beside the hall.
        const beds = groups.filter((g) => g.kind === 'bed');
        if (!isShared && !isBathByKitchen && w >= 14.5 && w <= 30 && beds.length === (w < 19 ? 1 : 2)) {
          const kitchens = beds.length === 1 && w >= 15.5 ? groups.filter((g) => g.kind === 'cook' && g.rows.length === 1).map((g) => [...beds, { ...g, room: g.rows[0][0] }]) : [];
          for (const pair of beds.length > 1 ? [beds, [...beds].reverse()] : [beds, ...kitchens]) {
            if (pair[1]?.bath) continue; // only the first one stands behind the bathrooms
            const half = pair[1]?.room ? r3(w - THIN - Math.max(SIZES.kitchen.side, w * 0.38)) : pair[1] ? r3((w - THIN) / 2) : w;
            const wides = [half, r3(w - THIN - half)];
            const sizes = pair.map((g, i) => depths(g.bed || g.room, wides[i]));
            if (sizes.some((d) => !d)) continue;
            const [min, good, most] = ['min', 'good', 'max'].map((k) => Math.max(...sizes.map((d) => d[k])));
            const own = pair[0].bath ? [[pair[0].bath]] : [];
            for (const left of [...(pair[1]?.room ? [5.5] : []), 6.25, 7, 8, 9].map((v) => Math.max(v, corner ? r3(corner.w - THIN) : 0))) {
              const right = r3(w - THIN - left);
              const top = right >= 7.5 && hallRow(right, niche);
              const tail = top && measure(inHall, right);
              if (!tail) continue;
              for (const list of permutations(groups.filter((g) => !pair.some((p) => p.rows === g.rows)), 8)) {
                const rows = [...list.flatMap((g) => g.rows), ...own];
                const plain = rows.length && measure(rows, left);
                if (!plain || plain.some((r) => r.cells.some((c) => c.nook))) continue;
                for (const m of withArms(plain)) {
                  const whole = solve([...m, { min, good, max: most, cells: [] }], r3(deep - ahead));
                  if (!whole) continue;
                  const back = r3(ahead + whole.at(-1).v);
                  const b = solve([top, ...tail], r3(back - THIN));
                  const middle = b && hallParts(hall, { u0: r3(left + THIN), w: right, h: b[0].d, pooja, niche, filler: fillerFor(left), arm: armOf(whole, left, ahead) });
                  if (!middle) continue;
                  const found = done('bedrooms in the back corners', [
                    ...middle, ...(b.length > 1 ? put(b.slice(1), r3(left + THIN), right, 0, 'right', groups).cells : []),
                    ...put(whole.slice(0, -1), 0, left, ahead, 'left', groups).cells,
                    ...pair.map((g, i) => ({ room: g.bed || g.room, rects: [{ u: i ? r3(half + THIN) : 0, v: back, w: wides[i], h: whole.at(-1).d }] })),
                  ]);
                  if (found) yield found;
                }
              }
            }
          }
        }
      }
    }
  }
}
