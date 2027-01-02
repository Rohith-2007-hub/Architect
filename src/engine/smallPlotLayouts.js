/**
 * Ground floors for short, narrow plots (25 x 40 and 30 x 40 ft with bikes in front).
 *
 * These houses give up the separate dining so that the bedrooms keep a useful size: the family eats in
 * the hall, or at a table of about 5 x 5 ft where one fits. They only propose rooms; the strategy runs
 * every proposal through the same rules as all other layouts.
 */

import { WALL_CONFIG } from './config/widthProfiles.js';
import { roundFt } from './config/units.js';

const T = WALL_CONFIG.internal;
const DINING_SIDE = 5;

const room = (req, x0, y0, x1, y1, extra = {}) => ({
  id: req.id, name: req.name, type: req.type, floor: req.floor,
  x: roundFt(x0, 3), y: roundFt(y0, 3), w: roundFt(x1 - x0, 3), h: roundFt(y1 - y0, 3),
  areaSqFt: roundFt((x1 - x0) * (y1 - y0), 2),
  isBedroom: Boolean(req.isBedroom), bedroomNumber: req.bedroomNumber || null, attachedTo: req.attachedTo || null,
  vastuKey: req.vastuKey || null, mustExternalWall: Boolean(req.mustExternalWall),
  requiresVentilation: Boolean(req.requiresVentilation), widthRange: req.widthRange || null, furniture: [],
  ...extra,
});

/** Collects rooms; every further piece of the hall becomes an open wing of the living hall. */
function sheet(r) {
  const rooms = [];
  let wings = 0;
  return {
    rooms,
    add: (req, ...at) => rooms.push(room(req, ...at)),
    living: (...at) => rooms.push(room(r.living, ...at, { mergeGroup: 'living' })),
    hall: (...at) => rooms.push(room({ ...r.living, id: `${r.living.id}_wing_s${++wings}`, vastuKey: null }, ...at, { isExtension: true, mergeGroup: 'living' })),
    passage: (...at) => rooms.push(room({ id: `f0_passage_${++wings}`, name: 'Passage', type: 'passage', floor: 0 }, ...at)),
    kitchen: (...at) => rooms.push(room(r.kitchen, ...at, { openToHall: true })),
  };
}

/** The main hall, in two pieces where one would be a tunnel. */
function livingPieces(s, x0, y0, x1, y1) {
  const [w, h] = [x1 - x0, y1 - y0];
  if (h > w * 2) {
    const cut = Math.max(y0 + w * 1.5, y0 + h / 2);
    s.living(x0, y0, x1, cut);
    s.hall(x0, cut + T, x1, y1);
  } else if (w > h * 2) {
    const cut = x1 - Math.min(h * 1.5, w - 1.5 - T);
    s.hall(x0, y0, cut - T, y1);
    s.living(cut, y0, x1, y1);
  } else s.living(x0, y0, x1, y1);
}

/** The living hall with a pooja in its North-East corner. */
function livingWithPooja(s, r, x0, y0, x1, y1, { pooja, side = 4 }) {
  if (!pooja) { livingPieces(s, x0, y0, x1, y1); return; }
  const top = y0 + side;
  const cut = x1 - side - T;
  s.add(r.pooja, x1 - side, y0, x1, top);
  // The seating gets the better shaped piece; the rest opens into it.
  if (cut - x0 >= 7.5) {
    livingPieces(s, x0, y0, cut, y1);
    s.hall(x1 - side, top + T, x1, y1);
  } else {
    livingPieces(s, x0, top + T, x1, y1);
    s.hall(x0, y0, cut, top);
  }
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
/** The longest side a bedroom gets here. */
const BED_MOST = 13.5;

/**
 * Three bedrooms on one floor: the master, the third bedroom (or the hall) and the kitchen along the
 * South, the second bedroom in the North-West, an open hall between the two rows, baths on outer walls.
 * With a car in front, the front room on the stair side steps forward beside it (the wing).
 */
function threeBeds(r, b, wing, facing, pooja) {
  return (facing === 'north' || facing === 'south' ? threeBedsNs : threeBedsEw)(r, b, wing, facing, pooja);
}

/** Length of the front row on a south plot: just the kitchen, or enough for a way past it. */
function southRow(rows, most) {
  const want = clamp(rows - 9.75, 7.25, most);
  return want > 7.5 && want < 7.25 + T + 1.5 && rows - 7.5 <= BED_MOST ? 7.5 : want;
}

function threeBedsNs(r, b, wing, facing, pooja) {
  const { x0, y0, x1, y1 } = b;
  const W = x1 - x0;
  const south = facing === 'south';
  const spare = y1 - y0 - 2 * T;
  const step = wing ? wing.h : 0;
  if (W < 24.4 || W > 37 || spare < 21 || (wing && Math.abs(wing.x - x0) > 0.1)) return null;
  const s = sheet(r);
  const more = W - 24.5;
  // The row with the wing may be shorter: its bedroom gets the length of the wing as well.
  const mostN = south ? BED_MOST : Math.min(BED_MOST, 14.5 - step);
  const mostS = south ? Math.min(BED_MOST, 14.5 - step) : BED_MOST;
  const strip = Math.max(4.5, spare - mostN - mostS);
  const rows = spare - strip;
  const rowS = south ? southRow(rows, mostS) : clamp(rows * 0.506, Math.max(step ? 10 : 0, rows - mostN), mostS);
  const rowN = rows - rowS;
  if (rowN < 6.75 || rowS < 7.25 ) return null;
  const north = y0 + rowN;
  const mid = north + T;
  const southY = mid + strip + T;
  // Floor above the kitchen that is too narrow to walk through goes to the rows behind it.
  const over = rowS - 7.25 - T;
  const kitD = over > -T && over < 1.5 ? Math.min(rowS, 7.5) : 7.25;
  if (over < 1.5 && rowS - kitD > 0.01) return null;
  const kitY = y1 - kitD;
  const kW = Math.min(6.1 + more * 0.3, 9.5);
  const kX = x1 - kW;
  const bed2W = wing && !south ? wing.w : Math.min(9.5 + more * 0.45, BED_MOST);
  const mX = x0 + (wing && south ? wing.w : Math.min(9.25 + more * 0.35, BED_MOST));
  const nX = x0 + bed2W + T + 4.25;
  const bathTop = y0 + (rowN < 6.75 + T + 1.5 ? rowN : 6.75);

  // North row: bedroom 2, its bath on the north wall, then the hall (or bedroom 3 on a south plot).
  const bedTop = Math.max(y0 - (south ? 0 : step), north - 14.5);
  if (!south && step && bedTop > y0 - step + 0.01) return null;
  s.add(r.bed2, x0, bedTop, x0 + bed2W, north);
  s.add(r.bathCommon, x0 + bed2W + T, y0, nX, bathTop);
  if (north - bathTop - T >= 1.5) s.hall(x0 + bed2W + T, bathTop + T, nX, north);
  else if (north - bathTop > 0.01) return null;
  if (south) s.add(r.bed3, nX + T, y0, x1, north);
  else livingWithPooja(s, r, nX + T, y0, x1, north, { pooja });

  // The open hall between the rows, with the master bath on the west wall.
  const bathY = strip < 5.5 + T + 1.5 ? mid : mid + strip - 5.5;
  s.add(r.bathMaster, x0, bathY, x0 + 5.75, mid + strip);
  if (bathY - T - mid >= 1.5) s.hall(x0, mid, x0 + 5.75, bathY - T);
  else if (bathY > mid) return null;
  if (south && pooja) {
    const side = strip < 4.5 + T + 1.5 ? strip : 4.5;
    s.hall(x0 + 5.75 + T, mid, x1 - 4 - T, mid + strip);
    s.add(r.pooja, x1 - 4, mid, x1, mid + side);
    if (strip - side - T >= 1.5) s.hall(x1 - 4, mid + side + T, x1, mid + strip);
    else if (strip > side) return null;
  } else s.hall(x0 + 5.75 + T, mid, x1, mid + strip);

  // South row: master, hall (or bedroom 3), and the kitchen in the corner below the dining.
  const masterEnd = y1 + (south ? step : 0);
  if (masterEnd - southY > 14.9) return null;
  s.add(r.master, x0, southY, mX, masterEnd);
  if (south) livingPieces(s, mX + T, southY, kX - T, y1);
  else if (kX - mX - 2 * T > 14.5) return null;
  else s.add(r.bed3, mX + T, southY, kX - T, y1);
  const above = kitY - T - southY;
  if (above >= DINING_SIDE && kW >= DINING_SIDE) s.add(r.dining, kX, southY, x1, kitY - T);
  else if (above >= 1.5) s.hall(kX, southY, x1, kitY - T);
  else if (above + T > 0.01) return null;
  s.kitchen(kX, kitY, x1, y1);
  return s.rooms;
}

function threeBedsEw(r, b, wing, facing, pooja) {
  const { x0, y0, x1, y1 } = b;
  const west = facing === 'west';
  const P = y1 - y0;
  const L = x1 - x0;
  if (P < 24.4 || P > 37 || L < 21 || (wing && Math.abs(wing.y + wing.h - y1) > 0.1)) return null;
  const s = sheet(r);
  const step = wing ? wing.w : 0;
  const rowS = wing ? wing.h : Math.min((west ? 9.6 : 10) + (P - 24.5) * 0.4, BED_MOST);
  const strip = Math.max(west && wing ? 5.5 : 4.25, P - 2 * T - rowS - BED_MOST);
  const rowN = P - 2 * T - rowS - strip;
  if (rowS < 9 || rowN < 8.4) return null;
  const south = y1 - rowS;
  const mid = south - T - strip;

  // South row: master, bedroom 3, a dining where there is room for one, kitchen in the corner.
  const sx0 = x0 - (west ? step : 0);
  const sx1 = x1 + (west ? 0 : step);
  const kX = sx1 - (west ? 7.5 : 7.25);
  const row = kX - T - sx0;
  const reach = Math.min(x1, sx1) - kX - (west ? 4.25 + T : 0) >= 2.8; // the kitchen opens to the hall above it
  let gap = row - 2 * BED_MOST - 2 * T; // floor left over beside the two bedrooms
  if (!reach || gap > 0) gap = Math.max(gap, row - 2 * T - 19 >= DINING_SIDE ? DINING_SIDE : 3);
  else gap = 0;
  const beds = row - T - (gap ? gap + T : 0);
  const masterW = Math.min(beds * (west && wing ? 0.56 : 0.525), BED_MOST);
  const bed3W = beds - masterW;
  if (bed3W < 8.9 || bed3W > 14.5) return null;
  const mX = sx0 + masterW;
  s.add(r.master, sx0, south, mX, y1);
  s.add(r.bed3, mX + T, south, mX + T + bed3W, y1);
  const gX = mX + 2 * T + bed3W;
  if (gap >= DINING_SIDE - 0.01) {
    s.add(r.dining, gX, south, gX + gap, south + Math.min(rowS, gap * 2));
    if (rowS > gap * 2 + T + 1.5) s.hall(gX, south + gap * 2 + T, gX + gap, y1);
  } else if (gap) s.hall(gX, south, gX + gap, y1);
  s.kitchen(kX, south, sx1, y1);

  // The master bath stands on the west wall and leaves the master its door to the hall.
  const bathW = west && wing ? 4.6 : 6;
  if (mX - x0 - bathW - T < 2.9) return null;
  const bathY = strip < 5.5 + T + 1.5 ? mid : mid + strip - 5.5;
  s.add(r.bathMaster, x0, bathY, x0 + bathW, south - T);
  if (bathY - T - mid >= 1.5) s.hall(x0, mid, x0 + bathW, bathY - T);
  else if (bathY > mid) return null;
  const hX = x0 + bathW + T;
  const north = mid - T;

  if (!west) {
    const bedW = clamp(L * 0.37, 9.25, BED_MOST);
    const bX = x0 + bedW + T;
    const bath = y0 + Math.min(6.75, rowN);
    const lX = bX + 4.25 + T;
    if (x1 - lX < 7.5) return null;
    s.add(r.bed2, x0, y0, x0 + bedW, north);
    s.add(r.bathCommon, bX, y0, bX + 4.25, bath);
    if (north - bath - T < 1.5) return null;
    s.hall(bX, bath + T, bX + 4.25, north);
    livingWithPooja(s, r, lX, y0, x1, north, { pooja });
    s.hall(hX, mid, x1, south - T);
    return s.rooms;
  }
  // West: the hall on the road side; the second bath on the East wall leaves the kitchen its opening.
  const bX = x1 - clamp(L * 0.4, 10.75, BED_MOST);
  const bathTop = south - T - 5.5;
  if (bX - T - x0 < 8.5) return null;
  s.add(r.bed2, bX, y0, x1, bathTop - T);
  livingWithPooja(s, r, x0, y0, bX - T, north, { pooja });
  s.hall(hX, mid, bX - T, south - T);
  s.hall(bX, bathTop, x1 - 4.25 - T, south - T);
  s.add(r.bathBed2 || r.bathCommon, x1 - 4.25, bathTop, x1, south - T);
  return s.rooms;
}

/** Two bedrooms on a house only 19.5 to 21.5 ft wide, or with a wider bedroom column on 30 ft. */
function twoBeds(r, b, facing, pooja, dining) {
  const s = sheet(r);
  const { x0, y0, x1, y1 } = b;
  const W = x1 - x0;
  const H = y1 - y0;
  if (facing === 'north' || facing === 'south') {
    if (W < 19.4 || H < 26) return null;
    // West column: bedroom, two baths with a passage beside them, bedroom.
    const col = x0 + (W >= 22.9 ? Math.min(12.5, W - 12) : facing === 'south' ? 10.25 : 10.9);
    const bathH = W < 22.9 ? 4.1 : 4.25;
    const bedH = (H - 2 * bathH - 3 * T) / 2;
    const bathW = Math.min(7.25, col - x0 - T - 3.1);
    const bath1 = y0 + bedH + T;
    const bath2 = bath1 + bathH + T;
    s.add(r.bed2, x0, y0, col, y0 + bedH);
    s.add(r.bathCommon, x0, bath1, x0 + bathW, bath1 + bathH);
    s.add(r.bathMaster, x0, bath2, x0 + bathW, bath2 + bathH);
    s.passage(x0 + bathW + T, bath1, col, bath2 + bathH);
    s.add(r.master, x0, y1 - bedH, col, y1);
    const hX = col + T;
    const kitY = y1 - 7.25;
    if (facing === 'south') {
      // The front door stands between the master bedroom and the corner kitchen.
      const kX = x1 - Math.max(Math.min(6.1, x1 - hX - T - 3.25), Math.min(7.5, x1 - hX - T - 5.5));
      livingWithPooja(s, r, hX, y0, x1, kitY - T, { pooja });
      s.hall(hX, kitY, kX - T, y1);
      s.kitchen(kX, kitY, x1, y1);
      return s.rooms;
    }
    const side = x1 - hX;
    if (dining && side >= DINING_SIDE + T + 4) {
      const dY = kitY - T - DINING_SIDE;
      livingWithPooja(s, r, hX, y0, x1, dY - T, { pooja });
      s.hall(hX, dY, x1 - DINING_SIDE - T, kitY - T);
      s.add(r.dining, x1 - DINING_SIDE, dY, x1, kitY - T);
    } else livingWithPooja(s, r, hX, y0, x1, kitY - T, { pooja, side: side < 9 ? 3.75 : 4 });
    const kX = Math.max(hX, x1 - 9.5);
    if (kX - T - hX >= 1.5) {
      s.hall(hX, kitY, kX - T, y1);
      s.kitchen(kX, kitY, x1, y1);
    } else s.kitchen(hX, kitY, x1, y1);
    return s.rooms;
  }
  if (H < 19.4 || W < 26.5) return null;
  const half = y0 + (H - T) / 2;
  if (facing === 'east') {
    const bath = Math.min(7, half - y0 - 3.25 - T);
    const bed = x0 + 10;
    const bX = bed + T;
    const hX = bX + 4.25 + T;
    s.add(r.bed2, x0, y0, bed, half);
    s.add(r.bathCommon, bX, y0, bX + 4.25, y0 + bath);
    s.passage(bX, y0 + bath + T, bX + 4.25, half);
    s.add(r.master, x0, half + T, bed, y1);
    s.passage(bX, half + T, bX + 4.25, y1 - bath - T);
    s.add(r.bathMaster, bX, y1 - bath, bX + 4.25, y1);
    const kX = x1 - 7.25;
    livingWithPooja(s, r, hX, y0, x1, half, { pooja });
    s.kitchen(kX, half + T, x1, y1);
    s.hall(hX, half + T, kX - T, y1);
    return s.rooms;
  }
  // West: hall and master on the road side, bedroom 2 behind, its bath between it and the kitchen.
  const front = x0 + 11;
  const pX = front + T;
  const bX = pX + 4.25 + T;
  const kX = x1 - 7.25;
  const bedY = y0 + Math.max(8.25, Math.min(10, H - 15));
  const bathY = bedY + T;
  const kitY = bathY + 4.25 + T;
  s.living(x0, y0, front, half);
  s.add(r.master, x0, half + T, front, y1);
  if (pooja) {
    s.add(r.pooja, pX, y0, pX + 4.25, y0 + 4);
    s.hall(pX, y0 + 4 + T, pX + 4.25, bedY);
  } else s.hall(pX, y0, pX + 4.25, bedY);
  s.add(r.bed2, bX, y0, x1, bedY);
  s.hall(pX, bathY, x1 - 6 - T, kitY - T);
  s.add(r.bathBed2 || r.bathCommon, x1 - 6, bathY, x1, kitY - T);
  const bathS = Math.max(kitY, y1 - 7);
  s.add(r.bathMaster, pX, bathS, pX + 4.25, y1);
  if (bathS - T - kitY >= 1.5) s.hall(pX, kitY, pX + 4.25, bathS - T);
  s.hall(pX + 4.25 + T, kitY, kX - T, y1);
  s.kitchen(kX, kitY, x1, y1);
  return s.rooms;
}

/**
 * With a car in front the house is only 22 ft deep, and the front bedroom steps forward beside the car.
 * That bedroom is as wide as its wing; the one behind it takes the floor the dining had.
 */
function twoBedsBesideCar(r, b, wing, facing, pooja) {
  const s = sheet(r);
  const { x0, y0, x1, y1 } = b;
  const W = x1 - x0;
  const H = y1 - y0;
  const south = facing === 'south';
  if ((facing !== 'north' && !south) || W < 22.9 || H < 20.5 || Math.abs(wing.x - x0) > 0.1) return null;
  const top = south ? y0 : y0 - wing.h;
  const bottom = south ? y1 + wing.h : y1;
  const bathH = 4.1;
  const beds = bottom - top - 2 * bathH - 3 * T;
  const front = x0 + wing.w;
  const col = Math.max(front, x0 + Math.min(12.5, W - 11));
  // The narrow front bedroom gets the larger share of the length.
  const frontH = Math.min(beds - 8, (beds * (col - x0)) / (wing.w + col - x0));
  if (beds < 16 || frontH > 14.5) return null;
  const northH = south ? beds - frontH : frontH;
  const bath1 = top + northH + T;
  const bath2 = bath1 + bathH + T;
  const southY = bath2 + bathH + T;
  const bathW = Math.min(7, col - x0 - T - 3.1);
  s.add(r.bed2, x0, top, south ? col : front, bath1 - T);
  s.add(r.bathCommon, x0, bath1, x0 + bathW, bath1 + bathH);
  s.add(r.bathMaster, x0, bath2, x0 + bathW, bath2 + bathH);
  s.passage(x0 + bathW + T, bath1, col, bath2 + bathH);
  s.add(r.master, x0, southY, south ? front : col, bottom);

  const hX = col + T;
  const kitY = y1 - 7.25;
  const kX = x1 - Math.min(7.5, x1 - hX - T - (south ? 4 : 1.5));
  if (kX > x1 - 6) return null;
  const wide = front + T; // where the hall passes the front bedroom
  if (south) {
    livingWithPooja(s, r, hX, y0, x1, kitY - T, { pooja });
    if (southY < kitY) s.hall(hX, kitY, kX - T, y1);
    else {
      if (southY - T - kitY >= 1.5) s.hall(hX, kitY, kX - T, southY - T);
      s.hall(wide, Math.max(kitY, southY), kX - T, y1);
    }
    s.kitchen(kX, kitY, x1, y1);
    return s.rooms;
  }
  const nook = bath1 - T; // south end of the front bedroom
  if (nook - y0 < 3.5) return null;
  if (pooja) {
    s.add(r.pooja, x1 - 4, y0, x1, nook);
    s.hall(wide, y0, x1 - 4 - T, nook);
  } else s.hall(wide, y0, x1, nook);
  s.living(hX, bath1, x1, kitY - T);
  s.hall(hX, kitY, kX - T, y1);
  s.kitchen(kX, kitY, x1, y1);
  return s.rooms;
}

/** Small-plot ground floors for this house outline; an empty list where they do not apply. */
export function smallPlotLayouts(r, geom, { facing, hasPooja, hasDrawing }) {
  if (hasDrawing) return [];
  const { x, y, w, h } = geom.innerRect;
  const box = { x0: x, y0: y, x1: x + w, y1: y + h };
  const wing = geom.frontWingInnerRect;
  const options = r.bed3 ? [threeBeds(r, box, wing, facing, hasPooja)]
    : wing ? [twoBedsBesideCar(r, box, wing, facing, hasPooja)]
      : [true, false].map((d) => twoBeds(r, box, facing, hasPooja, d));
  const living = r.living.id;
  return options.filter(Boolean).map((rooms) => ({
    rooms,
    strategyId: `${facing[0].toUpperCase()}_SMALL_PLOT`,
    strategyLabel: rooms.some((q) => q.type === 'dining') ? 'Small Plot (Compact Dining)' : 'Small Plot (Dining in the Hall)',
    preferredEntryRoomIds: [living, ...rooms.filter((q) => q.isExtension).map((q) => q.id)],
  }));
}

/**
 * The upper floor of a small-plot house repeats the ground floor: bath over bath, bedroom over bedroom,
 * lounge over hall, and an open terrace over the kitchen. The stair lands on the front terrace.
 */
export function smallPlotUpper(floorReq, ground, geom, externalStair) {
  const slabs = geom.frontCeilingSlab?.clearTerraceRects || [];
  if (externalStair.positionLabel !== 'front' || !slabs.length) return null;
  const f = floorReq.floorIndex;
  const find = (test) => floorReq.rooms.find(test);
  const lounge = find((q) => q.type === 'family_lounge');
  const beds = floorReq.rooms.filter((q) => q.isBedroom);
  const common = find((q) => q.type === 'common_bath');
  const bathOf = (bed) => bed && find((q) => q.type === 'attached_bath' && q.attachedTo === bed.id);
  const ownBeds = ground.rooms.filter((q) => q.isBedroom);
  if (!lounge || beds.length < 1 || beds.length > ownBeds.length) return null;

  const as = new Map([
    ['f0_bed_master', beds[0]], ['f0_bath_master', bathOf(beds[0])],
    ['f0_bed_2', beds[1]], ['f0_bed_3', beds[2]],
    ['f0_bath_bed2', bathOf(beds[1]) || common], ['f0_bath_common', common || bathOf(beds[1])],
  ]);
  let n = 0;
  const open = (id, name, q, extra) => room({ id, name, floor: f, type: 'open_terrace' }, q.x, q.y, q.x + q.w, q.y + q.h, { mergeGroup: 'open_terrace', isExtension: false, ...extra });
  const rooms = ground.rooms.map((q) => {
    const at = [q.x, q.y, q.x + q.w, q.y + q.h];
    if (as.get(q.id)) return room(as.get(q.id), ...at);
    if (q.type === 'passage') return room({ id: `f${f}_passage_${++n}`, name: 'Passage', type: 'passage', floor: f }, ...at);
    if (q.type === 'kitchen') return open(`f${f}_terrace_k`, 'Open Terrace', q);
    if (q.id === 'f0_living') return room(lounge, ...at, { mergeGroup: 'lounge' });
    return room({ ...lounge, id: `${lounge.id}_wing_s${++n}`, vastuKey: null }, ...at, { isExtension: true, mergeGroup: 'lounge' });
  });
  slabs.forEach((q, i) => rooms.push(open(`f${f}_terrace_f${i + 1}`, 'Open Terrace', q, { isExtension: true, isFrontSlabTerrace: true })));
  if (floorReq.rooms.some((q) => q.required && !rooms.some((p) => p.id === q.id))) return null;
  return { floorIndex: f, floorName: floorReq.floorName, rooms };
}
