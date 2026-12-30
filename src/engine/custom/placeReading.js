/**
 * Works out from a read drawing which way it is turned, how big it is and which floors it shows, so
 * that the customer need not be asked. Only when the plot size cannot be found is it asked for.
 */

import { FLOOR_KEYS, FLOOR_NAMES, suggestedSetbacks } from './roomKinds.js';
import { parseLength, parseSize } from './fromReading.js';
import { boxOf } from './shapes.js';

const SIDES = ['top', 'right', 'bottom', 'left'];
const FACINGS = ['north', 'east', 'south', 'west'];
const M = 3.28084;
const LAND = /^(open|garden|setback|car|bike)$/;
const middle = (b) => [b.x + b.w / 2, b.y + b.h / 2];
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
const doorAt = (d) => d.at || [(d.from[0] + d.to[0]) / 2, (d.from[1] + d.to[1]) / 2];
const asBox = ([x0, y0, x1, y1]) => ({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
const cornersOf = (b) => [[b.x, b.y], [b.x + b.w, b.y + b.h]];

/** The side of the picture where the road is, and where that is known from. */
function roadSide(pages) {
  const list = pages.map((p) => p.reading);
  const said = list.find((r) => r.road);
  if (said) return [said.road, 'road'];
  const both = list.find((r) => r.north && r.facing);
  if (both) return [SIDES[(SIDES.indexOf(both.north) + FACINGS.indexOf(both.facing)) % 4], 'north'];
  for (const r of list) {
    const main = r.doors.find((d) => d.kind === 'main');
    const house = r.rooms.filter((q) => !LAND.test(q.type)).flatMap((q) => q.pts);
    if (!main || !house.length) continue;
    const b = boxOf(house);
    const [x, y] = doorAt(main);
    const off = { top: y - b.y, bottom: b.y + b.h - y, left: x - b.x, right: b.x + b.w - x };
    return [SIDES.reduce((best, s) => (off[s] < off[best] - 20 ? s : best), 'bottom'), 'door'];
  }
  return ['bottom', ''];
}

/** Quarter turns to the right that bring this side to the bottom. */
const turnsFor = (side) => ({ bottom: 0, right: 1, top: 2, left: 3 })[side];

/** The reading of one page in dots of the picture, turned so that the road is at the bottom. */
function turnPage({ reading, width, height }, turns) {
  const [W, H] = turns % 2 ? [height, width] : [width, height];
  const put = ([x, y]) => {
    let p = [(x / 1000) * width, (y / 1000) * height];
    let [w, h] = [width, height];
    for (let i = 0; i < turns; i++) {
      p = [h - p[1], p[0]];
      [w, h] = [h, w];
    }
    return p;
  };
  const box = (b) => b && boxOf([put([b[0], b[1]]), put([b[2], b[3]])]);
  return {
    W, H,
    rooms: reading.rooms.map((r) => ({ ...r, pts: r.pts.map(put) })),
    doors: reading.doors.map((d) => ({ ...d, ...(d.at ? { at: put(d.at) } : { from: put(d.from), to: put(d.to) }) })),
    windows: reading.windows.map((w) => ({ from: put(w.from), to: put(w.to) })),
    floors: (reading.floors.length ? reading.floors : [{ level: null, box: null, plot: null }]).map((f) => ({ level: f.level, box: box(f.box), plot: box(f.plot) })),
  };
}

/** One entry for every floor drawn, also when a page shows several side by side. */
function sheetsOf(pages, turns) {
  return pages.flatMap((page, n) => {
    const t = turnPage(page, turns);
    const whole = { x: 0, y: 0, w: t.W, h: t.H };
    const far = (p, b) => Math.hypot(Math.max(0, b.x - p[0], p[0] - b.x - b.w), Math.max(0, b.y - p[1], p[1] - b.y - b.h));
    const parts = t.floors.length > 1 && t.floors.every((f) => f.box) ? t.floors : [{ ...t.floors[0], box: null }];
    const at = (p) => parts.reduce((best, f, i) => (f.box && far(p, f.box) < far(p, parts[best].box) ? i : best), 0);
    const sheets = parts.map((f, i) => ({ page: n, level: f.level, plot: f.plot, box: f.box || whole, W: t.W, H: t.H, rooms: [], doors: [], windows: [], notes: i ? [] : page.reading.notes, skipped: i ? 0 : page.reading.skipped }));
    for (const r of t.rooms) sheets[at(middle(boxOf(r.pts)))].rooms.push(r);
    for (const d of t.doors) sheets[at(doorAt(d))].doors.push(d);
    for (const w of t.windows) sheets[at([(w.from[0] + w.to[0]) / 2, (w.from[1] + w.to[1]) / 2])].windows.push(w);
    return sheets.filter((s) => s.rooms.length);
  });
}

/** Gives each sheet its floor: the one written on it, else the next free one. The lowest is the ground floor. */
function giveFloors(sheets, notes) {
  const out = [];
  for (const s of sheets.filter((q) => q.level !== null)) {
    // Many files hold one floor several times, for its furniture or its wiring.
    if (out.some((q) => q.level === s.level)) notes.push(`Your file shows the ${FLOOR_NAMES[s.level].toLowerCase()} more than once. The first drawing is used.`);
    else out.push(s);
  }
  for (const s of sheets.filter((q) => !out.includes(q))) {
    const level = [0, 1, 2, 3].find((n) => !out.some((q) => q.level === n));
    if (s.level !== null) continue;
    if (level < 3) out.push({ ...s, level });
    else notes.push('A house here has up to 3 floors, so one more floor plan in your file was left out.');
  }
  return out.sort((a, b) => a.level - b.level).slice(0, FLOOR_KEYS.length).map((s, floor) => ({ ...s, floor }));
}

/** Feet for one dot of the picture, from the sizes written in the rooms. */
function scaleFromRooms(sheet) {
  const found = [];
  for (const r of sheet.rooms) {
    const said = parseSize(r.size);
    if (!said || r.type === 'stairs') continue;
    const b = boxOf(r.pts);
    const [k] = [[said[0] / b.w, said[1] / b.h], [said[1] / b.w, said[0] / b.h]].sort((p, q) => Math.abs(Math.log(p[0] / p[1])) - Math.abs(Math.log(q[0] / q[1])));
    if (Math.abs(Math.log(k[0] / k[1])) < 0.25) found.push(Math.sqrt(k[0] * k[1]));
  }
  if (!found.length) return null;
  const m = median(found);
  const good = found.filter((k) => Math.abs(k / m - 1) < 0.15);
  return good.length >= found.length / 2 ? good.reduce((s, k) => s + k, 0) / good.length : null;
}

/** The plot size written on the drawing. Plain numbers too small for a plot in feet are metres. */
function printedSize(pages, limits) {
  for (const { reading: { printed } } of pages) {
    let [w, l] = [parseLength(printed.width), parseLength(printed.length)];
    const isBare = [printed.width, printed.length].every((t) => t === null || /^[\d.\s]+$/.test(t));
    if (isBare && Math.min(w || Infinity, l || Infinity) < Math.min(limits.minWidth, limits.minLength)) [w, l] = [w && w * M, l && l * M];
    if (w || l) return [w, l];
  }
  return [null, null];
}

const houseBox = (sheet) => boxOf(sheet.rooms.filter((r) => !LAND.test(r.type)).concat(sheet.rooms.every((r) => LAND.test(r.type)) ? sheet.rooms : []).flatMap((r) => r.pts));
const agree = (a, b, by = 0.12) => Math.abs(Math.log(a / b)) < by;

/**
 * @param pages  [{ reading, width, height }], the size of each picture in dots
 * @param facing what the form says, used only when the drawing does not tell
 * @param limits the smallest and largest plot
 * @param asked  { plotWidth, plotLength } once the customer was asked
 * @returns { ask: { w, l, isTooBig } } or { plot, turns, pages: [{ floor, page, reading, area, crop, picture }], notes }
 */
export function placeReading({ pages, facing, limits, asked = null }) {
  const [side, from] = roadSide(pages);
  const turns = turnsFor(side);
  const notes = [];
  const sheets = giveFloors(sheetsOf(pages, turns), notes);
  if (!sheets.length) return { isEmpty: true };

  // Which way the road looks.
  const north = pages.find((p) => p.reading.north)?.reading.north;
  const written = pages.find((p) => p.reading.facing)?.reading.facing;
  const looks = north ? FACINGS[(SIDES.indexOf(side) - SIDES.indexOf(north) + 4) % 4] : written || facing;
  if (!north && !written) notes.push(`The drawing shows no north, so the road is taken as ${looks[0].toUpperCase()}${looks.slice(1)}. You can change it under “Change plot, road or floors”.`);
  if (from === 'door') notes.push('The drawing does not show the road, so it is taken to be on the side of the main door.');
  if (!from) notes.push('The drawing does not show the road, so it is taken to be at the bottom.');

  // The size: written on the drawing, or measured with the sizes written in the rooms.
  const isAllowed = (w, l) => w >= limits.minWidth - 0.01 && w <= limits.maxWidth + 0.01 && l >= limits.minLength - 0.01 && l <= limits.maxLength + 0.01;
  const ground = sheets[0];
  const edge = (sheets.find((s) => s.plot) || {}).plot || null;
  const perDot = scaleFromRooms(ground);
  const house = houseBox(ground);
  let [w, l] = asked ? [asked.plotWidth, asked.plotLength] : printedSize(pages, limits);
  if (!asked && w && l && !agree(w, l, 0.05)) {
    // Width and depth are easily mixed up: the shape on the picture decides.
    const shape = edge ? edge.w / edge.h : perDot && (house.w * perDot > w * 1.03 || house.h * perDot > l * 1.03) ? l / w : w / l;
    if (Math.abs(Math.log(shape / (w / l))) > Math.abs(Math.log(shape / (l / w)))) [w, l] = [l, w];
  }
  if (edge && (w || l)) {
    w ||= (l * edge.w) / edge.h;
    l ||= (w * edge.h) / edge.w;
  } else if (edge && perDot && !asked) [w, l] = [Math.round(edge.w * perDot), Math.round(edge.h * perDot)];
  if (!(w && l) || !isAllowed(w, l)) {
    const isTooBig = Boolean(w && l);
    const s = suggestedSetbacks(limits.minWidth, limits.minLength);
    const guess = perDot ? [house.w * perDot + s.sideU0 + s.sideU1 + 1.5, house.h * perDot + s.front + s.rear + 1.5].map(Math.ceil) : [30, 50];
    const fit = (v, least, most) => Math.max(least, Math.min(most, v));
    return { ask: { w: fit(isTooBig ? w : guess[0], limits.minWidth, limits.maxWidth), l: fit(isTooBig ? l : guess[1], limits.minLength, limits.maxLength), isTooBig } };
  }

  /** Where the whole picture lies on the plot, in feet. */
  const byEdge = (s, b) => {
    const [kx, ky] = [w / b.w, l / b.h];
    return { x: -b.x * kx, y: -b.y * ky, kx, ky };
  };
  const byHouse = (s) => {
    // Only the house is drawn: its own scale if the rooms give one, else as large as the open space allows.
    const b = houseBox(s);
    const gap = suggestedSetbacks(w, l);
    const room = [w - gap.sideU0 - gap.sideU1 - 1.5, l - gap.front - gap.rear - 1.5];
    const fill = Math.min(room[0] / b.w, room[1] / b.h);
    const most = Math.min((w - 1.5) / b.w, (l - 1.5) / b.h);
    const k = Math.min(perDot || fill, most);
    if (!perDot) notes.push('The drawing gives no room sizes, so the house is drawn to fill the plot. Check one room size.');
    const [freeX, freeY] = [w - b.w * k, l - b.h * k];
    const back = gap.front + gap.rear ? gap.rear / (gap.front + gap.rear) : 0.5;
    return { x: freeX / 2 - b.x * k, y: 0.75 + (freeY - 1.5) * back - b.y * k, kx: k, ky: k };
  };
  // A boundary whose shape does not match the size is not the boundary.
  const isEdge = (b) => b && agree(b.w / b.h, w / l, 0.16) && (!perDot || asked || agree((w / b.w + l / b.h) / 2, perDot, 0.3));
  const places = [];
  for (const s of sheets) {
    if (isEdge(s.plot)) places.push(byEdge(s, s.plot));
    else if (!places.length) places.push(byHouse(s));
    else places.push(above(sheets[0], places[0], s));
  }

  const out = sheets.map((s, i) => {
    const p = places[i];
    const feet = ([x, y]) => [p.x + x * p.kx, p.y + y * p.ky];
    const grown = cornersOf(s.box).map(feet);
    return {
      floor: s.floor, page: s.page, turns,
      crop: { x: s.box.x / s.W, y: s.box.y / s.H, w: s.box.w / s.W, h: s.box.h / s.H },
      picture: { x: grown[0][0], y: grown[0][1], w: grown[1][0] - grown[0][0], h: grown[1][1] - grown[0][1] },
      rooms: s.rooms.map((r) => ({ ...r, pts: r.pts.map(feet) })),
      doors: s.doors.map((d) => ({ kind: d.kind, ...(d.at ? { at: feet(d.at) } : { from: feet(d.from), to: feet(d.to) }) })),
      windows: s.windows.map((q) => ({ from: feet(q.from), to: feet(q.to) })),
      notes: s.notes, skipped: s.skipped,
    };
  });
  return { plot: { plotWidth: Math.round(w * 100) / 100, plotLength: Math.round(l * 100) / 100, facing: looks }, turns, pages: out, notes };
}

/** An upper floor without a boundary stands on the ground floor: over the same stairs, else over its middle and back. */
function above(ground, place, sheet) {
  const [a, b] = [houseBox(ground), houseBox(sheet)];
  const same = sheet.page === ground.page;
  const own = scaleFromRooms(sheet);
  const kx = same ? place.kx : own || (a.w * place.kx) / b.w;
  const ky = same ? place.ky : own || (agree((a.w * place.kx) / b.w, (a.h * place.ky) / b.h, 0.15) ? (a.h * place.ky) / b.h : kx);
  const [s0, s1] = [ground, sheet].map((s) => s.rooms.find((r) => r.type === 'stairs')).map((r) => r && middle(boxOf(r.pts)));
  if (s0 && s1) return { kx, ky, x: place.x + s0[0] * place.kx - s1[0] * kx, y: place.y + s0[1] * place.ky - s1[1] * ky };
  return { kx, ky, x: place.x + (a.x + a.w / 2) * place.kx - (b.x + b.w / 2) * kx, y: place.y + a.y * place.ky - b.y * ky };
}
