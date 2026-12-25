/**
 * Furniture Manager (§14).
 * Places scaled furniture inside each room respecting:
 *   - Room boundaries
 *   - Door swings (never blocks doors!)
 *   - External window walls (wardrobes/headboards prefer solid walls)
 *   - Vastu fixture orientation (kitchen stove East-facing, pooja altar East-facing)
 *   - Required clearances & movement aisles
 */

import { FURNITURE_SPECS } from './config/furnitureConfig.js';
import { rectsOverlapArea, roundFt, EPS } from './config/units.js';

function getMergedSides(room, allRooms) {
  const mergedSides = new Set();
  if (!room.mergeGroup || !Array.isArray(allRooms)) return mergedSides;
  const tol = 0.6; // covers flush (0 ft) and suppressed 4.5" (0.375 ft) seams
  for (const other of allRooms) {
    if (other.id === room.id || other.mergeGroup !== room.mergeGroup) continue;
    const ovY = Math.min(room.y + room.h, other.y + other.h) - Math.max(room.y, other.y);
    const ovX = Math.min(room.x + room.w, other.x + other.w) - Math.max(room.x, other.x);
    if (ovY > 0.5) {
      if (Math.abs(other.x - (room.x + room.w)) <= tol) mergedSides.add('east');
      else if (Math.abs((other.x + other.w) - room.x) <= tol) mergedSides.add('west');
    }
    if (ovX > 0.5) {
      if (Math.abs(other.y - (room.y + room.h)) <= tol) mergedSides.add('south');
      else if (Math.abs((other.y + other.h) - room.y) <= tol) mergedSides.add('north');
    }
  }
  return mergedSides;
}

/**
 * Determine which sides of a room have doors, windows, or open merged seams.
 */
function getRoomWallMeta(room, doors, windows, allRooms = []) {
  const blockedSides = new Set();
  const doorSwings = [];
  for (const d of doors) {
    if (d.roomA === room.id || d.roomB === room.id) {
      if (d.orientation === 'v') {
        if (Math.abs(d.x - (room.x + room.w)) <= 0.15 || Math.abs(d.xEnd - (room.x + room.w)) <= 0.15) blockedSides.add('east');
        else if (Math.abs(d.x - room.x) <= 0.15 || Math.abs(d.xEnd - room.x) <= 0.15) blockedSides.add('west');
      } else {
        if (Math.abs(d.y - (room.y + room.h)) <= 0.15 || Math.abs(d.yEnd - (room.y + room.h)) <= 0.15) blockedSides.add('south');
        else if (Math.abs(d.y - room.y) <= 0.15 || Math.abs(d.yEnd - room.y) <= 0.15) blockedSides.add('north');
      }
      if (d.swingInto === room.id && d.swingRect) {
        doorSwings.push(d.swingRect);
      }
    }
  }
  const windowSides = new Set();
  for (const w of windows || []) {
    if (w.roomId === room.id) windowSides.add(w.side);
  }
  const mergedSides = getMergedSides(room, allRooms);
  return { blockedSides, windowSides, doorSwings, mergedSides };
}

function insideRoom(item, room, pad = 0.04) {
  return (
    item.x >= room.x + pad - EPS &&
    item.y >= room.y + pad - EPS &&
    item.x + item.w <= room.x + room.w - pad + EPS &&
    item.y + item.h <= room.y + room.h - pad + EPS
  );
}

function overlapsAny(item, rects, minTol = 0.08) {
  for (const r of rects) {
    if (rectsOverlapArea(item, r) > minTol) return true;
  }
  return false;
}

/**
 * Place furniture for every room on a floor and return usability metrics.
 */
export function populateFloorFurniture(floorPlan) {
  const doors = floorPlan.connectivity?.doors || [];
  const windows = floorPlan.windows || [];
  const roomResults = [];
  let totalScore = 0;
  let scoredRooms = 0;
  const hardFailures = [];

  for (const room of floorPlan.rooms) {
    if (room.isExtension) {
      room.furniture = [];
      continue;
    }
    const spec = FURNITURE_SPECS[room.type];
    if (!spec || spec.items.length === 0) {
      room.furniture = [];
      continue;
    }

    const meta = getRoomWallMeta(room, doors, windows, floorPlan.rooms);
    let placed = [];
    let fitOk = true;
    let roomScore = 100;
    const notes = [];

    if (room.type === 'master_bedroom' || room.type === 'other_bedroom') {
      const res = placeBedroom(room, spec, meta);
      placed = res.items;
      fitOk = res.fitOk;
      roomScore = res.score;
      notes.push(...res.notes);
    } else if (room.type === 'living' || room.type === 'family_lounge' || room.type === 'drawing') {
      const res = placeSeatingRoom(room, spec, meta);
      placed = res.items;
      fitOk = res.fitOk;
      roomScore = res.score;
      notes.push(...res.notes);
    } else if (room.type === 'dining') {
      const res = placeDining(room, spec, meta);
      placed = res.items;
      fitOk = res.fitOk;
      roomScore = res.score;
      notes.push(...res.notes);
    } else if (room.type === 'kitchen') {
      const res = placeKitchen(room, spec, meta);
      placed = res.items;
      fitOk = res.fitOk;
      roomScore = res.score;
      notes.push(...res.notes);
    } else if (room.type === 'attached_bath' || room.type === 'common_bath') {
      const res = placeBathroom(room, spec, meta);
      placed = res.items;
      fitOk = res.fitOk;
      roomScore = res.score;
      notes.push(...res.notes);
    } else if (room.type === 'pooja') {
      const res = placePooja(room, spec, meta);
      placed = res.items;
      fitOk = res.fitOk;
      roomScore = res.score;
      notes.push(...res.notes);
    } else if (room.type === 'utility') {
      const res = placeUtility(room, spec, meta);
      placed = res.items;
      fitOk = res.fitOk;
      roomScore = res.score;
      notes.push(...res.notes);
    }

    room.furniture = placed;
    room.furnitureFit = { ok: fitOk, score: roomScore, notes };

    // Verify no furniture item hits any door swing inside this room
    for (const item of placed) {
      if (item.allowNearDoor) continue;
      for (const sw of meta.doorSwings) {
        if (rectsOverlapArea(item, sw) > 0.3) {
          hardFailures.push({
            code: 'FURNITURE_BLOCKS_DOOR',
            roomId: room.id,
            floor: floorPlan.floorIndex,
            message: `${item.label} inside ${room.name} obstructs the door swing.`,
          });
        }
      }
    }

    if (!fitOk) {
      hardFailures.push({
        code: 'FURNITURE_DOES_NOT_FIT',
        roomId: room.id,
        floor: floorPlan.floorIndex,
        message: `${room.name} (${roundFt(room.w, 1)}'×${roundFt(room.h, 1)}') cannot accommodate required furniture cleanly.`,
      });
    }

    totalScore += roomScore;
    scoredRooms++;
    roomResults.push({ roomId: room.id, ok: fitOk, score: roomScore, notes });
  }

  return {
    hardPassed: hardFailures.length === 0,
    hardFailures,
    furnitureScore: scoredRooms > 0 ? Math.round(totalScore / scoredRooms) : 100,
    roomResults,
  };
}

function tryBedCandidates(room, bedW, bedD, doorSwings, windowSides, blockedSides = new Set(), mergedSides = new Set()) {
  const orientations = [
    // Headboard against West wall (head facing West, feet East)
    { side: 'west',  x: room.x + 0.15, y: room.y + (room.h - bedW) / 2, w: bedD, h: bedW, facing: 'east' },
    // Headboard against East wall
    { side: 'east',  x: room.x + room.w - bedD - 0.15, y: room.y + (room.h - bedW) / 2, w: bedD, h: bedW, facing: 'west' },
    // Headboard against South wall (classic Vastu sleep head South!)
    { side: 'south', x: room.x + (room.w - bedW) / 2, y: room.y + room.h - bedD - 0.15, w: bedW, h: bedD, facing: 'north' },
    // Headboard against North wall
    { side: 'north', x: room.x + (room.w - bedW) / 2, y: room.y + 0.15, w: bedW, h: bedD, facing: 'south' },
  ];

  // Shift along wall away from door swings if centered bed touches a swing
  const candidates = [];
  for (const base of orientations) {
    const offsets = [0, -0.8, 0.8, -1.5, 1.5, -2.2, 2.2];
    for (const off of offsets) {
      const c = { ...base };
      if (base.side === 'west' || base.side === 'east') {
        c.y = Math.max(room.y + 0.35, Math.min(room.y + room.h - base.h - 0.35, base.y + off));
      } else {
        c.x = Math.max(room.x + 0.35, Math.min(room.x + room.w - base.w - 0.35, base.x + off));
      }
      if (!insideRoom(c, room, 0.1)) continue;
      if (overlapsAny(c, doorSwings, 0.25)) continue;
      let score = 0;
      if (base.side === 'south') score += 20; // Vastu head-south bonus
      if (!windowSides.has(base.side)) score += 15; // solid headboard wall
      if (!blockedSides.has(base.facing) && !mergedSides.has(base.facing)) score += 14; // unobstructed TV wall opposite bed!
      if (off === 0) score += 8;
      // Foot clearance bonus
      const footClear =
        base.side === 'west' ? (room.x + room.w) - (c.x + c.w)
        : base.side === 'east' ? c.x - room.x
        : base.side === 'south' ? c.y - room.y
        : (room.y + room.h) - (c.y + c.h);
      if (footClear < 1.75) continue;
      score += Math.min(footClear, 4) * 5;
      candidates.push({ ...c, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

function placeBedroom(room, spec, meta) {
  const bedDef = spec.items.find((i) => i.id === 'bed');
  const wardDef = spec.items.find((i) => i.id === 'wardrobe');
  const sideDef = spec.items.find((i) => i.id === 'side_l');
  const tvDef = spec.items.find((i) => i.id === 'tv_unit');
  const notes = [];

  const bedOpts = tryBedCandidates(room, bedDef.w, bedDef.d, meta.doorSwings, meta.windowSides, meta.blockedSides, meta.mergedSides);
  if (bedOpts.length === 0) {
    // Try slightly compact queen/double (5.0×6.0 ft) before failing
    const altOpts = tryBedCandidates(room, Math.min(bedDef.w, 5.0), Math.min(bedDef.d, 6.0), meta.doorSwings, meta.windowSides, meta.blockedSides, meta.mergedSides);
    if (altOpts.length === 0) {
      return { items: [], fitOk: false, score: 0, notes: ['Bed cannot fit without colliding with door swing or walls.'] };
    }
    bedOpts.push(...altOpts);
    notes.push('Used compact bed footprint.');
  }

  const bed = { id: 'bed', label: bedDef.label, kind: 'bed', ...bedOpts[0] };
  const items = [bed];
  const obstacles = [bed, ...meta.doorSwings];

  // Try wardrobe along any wall avoiding bed, door swings, and preferring non-window walls
  const wardW = Math.min(wardDef.w, Math.max(3.5, Math.min(room.w, room.h) - 1.5));
  const wardD = wardDef.d;
  const wardTries = [
    { side: 'north', x: room.x + 0.35, y: room.y + 0.12, w: wardW, h: wardD },
    { side: 'north', x: room.x + room.w - wardW - 0.35, y: room.y + 0.12, w: wardW, h: wardD },
    { side: 'south', x: room.x + 0.35, y: room.y + room.h - wardD - 0.12, w: wardW, h: wardD },
    { side: 'south', x: room.x + room.w - wardW - 0.35, y: room.y + room.h - wardD - 0.12, w: wardW, h: wardD },
    { side: 'west',  x: room.x + 0.12, y: room.y + 0.35, w: wardD, h: wardW },
    { side: 'west',  x: room.x + 0.12, y: room.y + room.h - wardW - 0.35, w: wardD, h: wardW },
    { side: 'east',  x: room.x + room.w - wardD - 0.12, y: room.y + 0.35, w: wardD, h: wardW },
    { side: 'east',  x: room.x + room.w - wardD - 0.12, y: room.y + room.h - wardW - 0.35, w: wardD, h: wardW },
  ]
    .filter((w) => insideRoom(w, room, 0.08) && !overlapsAny(w, obstacles, 0.15))
    .map((w) => ({
      ...w,
      score: (!meta.windowSides.has(w.side) ? 20 : 0) + (w.side !== bed.side ? 10 : 0) + (w.side === bed.facing ? -15 : 0),
    }))
    .sort((a, b) => b.score - a.score);

  let score = 100;
  if (wardTries.length > 0) {
    items.push({ id: 'wardrobe', label: wardDef.label, kind: 'wardrobe', ...wardTries[0] });
    obstacles.push(wardTries[0]);
  } else {
    // Allow slightly narrower 3.0×1.6 ft compact wardrobe on narrow 9 ft rooms
    const altW = 3.0;
    const altD = 1.6;
    const altTries = [
      { x: room.x + 0.25, y: room.y + 0.12, w: altW, h: altD },
      { x: room.x + room.w - altW - 0.25, y: room.y + 0.12, w: altW, h: altD },
      { x: room.x + 0.25, y: room.y + room.h - altD - 0.12, w: altW, h: altD },
      { x: room.x + room.w - altW - 0.25, y: room.y + room.h - altD - 0.12, w: altW, h: altD },
      { x: room.x + 0.12, y: room.y + 0.25, w: altD, h: altW },
      { x: room.x + 0.12, y: room.y + room.h - altW - 0.25, w: altD, h: altW },
      { x: room.x + room.w - altD - 0.12, y: room.y + 0.25, w: altD, h: altW },
      { x: room.x + room.w - altD - 0.12, y: room.y + room.h - altW - 0.25, w: altD, h: altW },
    ].filter((w) => insideRoom(w, room, 0.08) && !overlapsAny(w, obstacles, 0.15));
    if (altTries.length > 0) {
      items.push({ id: 'wardrobe', label: 'Wardrobe', kind: 'wardrobe', ...altTries[0] });
      obstacles.push(altTries[0]);
      score -= 12;
      notes.push('Compact wardrobe placement used.');
    } else {
      score -= 30;
      notes.push('Wardrobe clearance tight.');
    }
  }

  // Optional side table beside bed headboard
  if (sideDef) {
    const st = (bed.side === 'south' || bed.side === 'north')
      ? { x: bed.x - sideDef.w - 0.15, y: bed.side === 'south' ? bed.y + bed.h - sideDef.d : bed.y, w: sideDef.w, h: sideDef.d }
      : { x: bed.side === 'west' ? bed.x : bed.x + bed.w - sideDef.d, y: bed.y - sideDef.w - 0.15, w: sideDef.d, h: sideDef.w };
    if (insideRoom(st, room, 0.1) && !overlapsAny(st, obstacles, 0.1)) {
      items.push({ id: 'side_l', label: sideDef.label, kind: 'side_table', ...st });
      obstacles.push(st);
    }
  }

  // Optional slim TV Unit centered along the solid wall facing the foot of the bed
  if (tvDef && !meta.mergedSides?.has(bed.facing)) {
    const tvSide = bed.facing;
    const isH = tvSide === 'north' || tvSide === 'south';
    const wallLen = isH ? room.w : room.h;
    const tvW = Math.min(tvDef.w, wallLen - 2.0);
    const tvD = tvDef.d;
    const footClear =
      bed.side === 'west' ? (room.x + room.w) - (bed.x + bed.w)
      : bed.side === 'east' ? bed.x - room.x
      : bed.side === 'south' ? bed.y - room.y
      : (room.y + room.h) - (bed.y + bed.h);
    if (tvW >= 2.25 && footClear - tvD >= 1.65) {
      const clampNum = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
      const bedCx = bed.x + bed.w / 2;
      const bedCy = bed.y + bed.h / 2;
      const tryCenter = (useW, offset = 0) => {
        if (tvSide === 'north') {
          const x = clampNum(bedCx - useW / 2 + offset, room.x + 0.35, room.x + room.w - useW - 0.35);
          return { side: tvSide, x: roundFt(x, 3), y: roundFt(room.y + 0.12, 3), w: roundFt(useW, 3), h: tvD };
        }
        if (tvSide === 'south') {
          const x = clampNum(bedCx - useW / 2 + offset, room.x + 0.35, room.x + room.w - useW - 0.35);
          return { side: tvSide, x: roundFt(x, 3), y: roundFt(room.y + room.h - tvD - 0.12, 3), w: roundFt(useW, 3), h: tvD };
        }
        if (tvSide === 'west') {
          const y = clampNum(bedCy - useW / 2 + offset, room.y + 0.35, room.y + room.h - useW - 0.35);
          return { side: tvSide, x: roundFt(room.x + 0.12, 3), y: roundFt(y, 3), w: tvD, h: roundFt(useW, 3) };
        }
        const y = clampNum(bedCy - useW / 2 + offset, room.y + 0.35, room.y + room.h - useW - 0.35);
        return { side: tvSide, x: roundFt(room.x + room.w - tvD - 0.12, 3), y: roundFt(y, 3), w: tvD, h: roundFt(useW, 3) };
      };
      let placedTv = false;
      for (const tryW of [tvW, Math.min(tvW, 2.75)]) {
        if (placedTv || tryW < 2.25) break;
        for (const off of [0, -1.2, 1.2, -2.2, 2.2]) {
          const tv = tryCenter(tryW, off);
          if (insideRoom(tv, room, 0.08) && !overlapsAny(tv, obstacles, 0.12)) {
            items.push({ id: 'tv_unit', label: tvDef.label, kind: 'tv_unit', ...tv });
            obstacles.push(tv);
            placedTv = true;
            break;
          }
        }
      }
    }
  }

  return { items, fitOk: true, score, notes };
}

function placeSeatingRoom(room, spec, meta) {
  const sofaDef = spec.items.find((i) => i.id === 'sofa_main');
  const coffeeDef = spec.items.find((i) => i.id === 'coffee');
  const tvDef = spec.items.find((i) => i.id === 'tv_unit');
  const items = [];
  const notes = [];
  const horiz = room.w >= room.h;
  const sW = Math.min(sofaDef.w, (horiz ? room.w : room.h) - 2.0);
  const sD = sofaDef.d;

  const merged = meta.mergedSides || new Set();
  const sofaScore = (o) =>
    (merged.has(o.side) ? 100 : 0) +
    (merged.has(o.opp) ? 20 : 0) +
    (meta.blockedSides.has(o.side) ? 10 : 0) +
    (meta.blockedSides.has(o.opp) ? 4 : 0) +
    (o.off === 0 ? 0 : 3);

  const buildSofaOpts = (wLen, dLen, pad) => {
    const out = [];
    const offsets = [0, -0.75, 0.75, -1.4, 1.4];
    for (const off of offsets) {
      const cx = Math.max(room.x + pad, Math.min(room.x + room.w - wLen - pad, room.x + (room.w - wLen) / 2 + off));
      const cy = Math.max(room.y + pad, Math.min(room.y + room.h - wLen - pad, room.y + (room.h - wLen) / 2 + off));
      out.push(
        { side: 'south', off, x: roundFt(cx, 3), y: roundFt(room.y + room.h - dLen - pad, 3), w: wLen, h: dLen, opp: 'north' },
        { side: 'north', off, x: roundFt(cx, 3), y: roundFt(room.y + pad, 3), w: wLen, h: dLen, opp: 'south' },
        { side: 'west',  off, x: roundFt(room.x + pad, 3), y: roundFt(cy, 3), w: dLen, h: wLen, opp: 'east' },
        { side: 'east',  off, x: roundFt(room.x + room.w - dLen - pad, 3), y: roundFt(cy, 3), w: dLen, h: wLen, opp: 'west' },
      );
    }
    return out
      .filter((o) => insideRoom(o, room, Math.min(pad, 0.1)) && !overlapsAny(o, meta.doorSwings, 0.25))
      .sort((a, b) => sofaScore(a) - sofaScore(b));
  };

  const opts = buildSofaOpts(sW, sD, 0.22);

  if (opts.length === 0) {
    // Fallback slightly smaller sofa, still preferring non-merged solid walls
    const smallW = Math.min(5.0, Math.max(4.0, Math.min(room.w, room.h) - 1.5));
    const smallOpts = buildSofaOpts(smallW, 2.3, 0.18);
    if (smallOpts.length > 0) {
      opts.push(smallOpts[0]);
      notes.push('Compact sofa used.');
    } else {
      return { items: [], fitOk: false, score: 20, notes: ['Sofa does not fit cleanly without blocking doors.'] };
    }
  }

  const sofa = { id: 'sofa_main', label: sofaDef.label, kind: 'sofa', ...opts[0] };
  items.push(sofa);
  const obs = [sofa, ...meta.doorSwings];

  if (coffeeDef) {
    const isH = sofa.side === 'north' || sofa.side === 'south';
    const cW = Math.min(coffeeDef.w, (isH ? sofa.w : sofa.h) - 0.5);
    const cD = coffeeDef.d;
    const cof = sofa.side === 'south'
      ? { x: sofa.x + (sofa.w - cW) / 2, y: sofa.y - cD - 1.1, w: cW, h: cD }
      : sofa.side === 'north'
      ? { x: sofa.x + (sofa.w - cW) / 2, y: sofa.y + sofa.h + 1.1, w: cW, h: cD }
      : sofa.side === 'west'
      ? { x: sofa.x + sofa.w + 1.1, y: sofa.y + (sofa.h - cW) / 2, w: cD, h: cW }
      : { x: sofa.x - cD - 1.1, y: sofa.y + (sofa.h - cW) / 2, w: cD, h: cW };
    if (insideRoom(cof, room, 0.25) && !overlapsAny(cof, obs, 0.15)) {
      items.push({ id: 'coffee', label: coffeeDef.label, kind: 'coffee_table', ...cof });
      obs.push(cof);
    }
  }

  if (tvDef) {
    const tD = tvDef.d;
    const tvSideRect = (side) => {
      const isH = side === 'north' || side === 'south';
      const tW = Math.min(tvDef.w, (isH ? room.w : room.h) - 2.0);
      if (tW < 2.2) return null;
      if (side === 'north') return { side, x: room.x + (room.w - tW) / 2, y: room.y + 0.15, w: tW, h: tD };
      if (side === 'south') return { side, x: room.x + (room.w - tW) / 2, y: room.y + room.h - tD - 0.15, w: tW, h: tD };
      if (side === 'east')  return { side, x: room.x + room.w - tD - 0.15, y: room.y + (room.h - tW) / 2, w: tD, h: tW };
      return { side, x: room.x + 0.15, y: room.y + (room.h - tW) / 2, w: tD, h: tW };
    };
    // Strictly never mount TV unit on an invisible open seam shared with another merged wing!
    const tvSideOrder = [sofa.opp, ...['north', 'south', 'east', 'west'].filter((s) => s !== sofa.opp && s !== sofa.side)]
      .filter((s) => !merged.has(s))
      .sort((a, b) => {
        if (a === sofa.opp && !meta.blockedSides.has(a)) return -1;
        if (b === sofa.opp && !meta.blockedSides.has(b)) return 1;
        return (meta.blockedSides.has(a) ? 1 : 0) - (meta.blockedSides.has(b) ? 1 : 0);
      });
    for (const side of tvSideOrder) {
      const tv = tvSideRect(side);
      if (tv && insideRoom(tv, room, 0.1) && !overlapsAny(tv, obs, 0.15)) {
        items.push({ id: 'tv_unit', label: tvDef.label, kind: 'tv_unit', ...tv });
        obs.push(tv);
        break;
      }
    }
  }

  // Optional 2-seat sofa if room is generous (avoid invisible merged seams!)
  const sideSofa = spec.items.find((i) => i.id === 'sofa_side');
  if (sideSofa && Math.min(room.w, room.h) >= 11.5 && Math.max(room.w, room.h) >= 12.5) {
    const perpTries = (sofa.side === 'north' || sofa.side === 'south')
      ? [
          { side: 'west', x: room.x + 0.25, y: room.y + (room.h - sideSofa.w) / 2, w: sideSofa.d, h: sideSofa.w },
          { side: 'east', x: room.x + room.w - sideSofa.d - 0.25, y: room.y + (room.h - sideSofa.w) / 2, w: sideSofa.d, h: sideSofa.w },
        ]
      : [
          { side: 'north', x: room.x + (room.w - sideSofa.w) / 2, y: room.y + 0.25, w: sideSofa.w, h: sideSofa.d },
          { side: 'south', x: room.x + (room.w - sideSofa.w) / 2, y: room.y + room.h - sideSofa.d - 0.25, w: sideSofa.w, h: sideSofa.d },
        ];
    for (const pt of perpTries) {
      if (!merged.has(pt.side) && insideRoom(pt, room, 0.15) && !overlapsAny(pt, obs, 0.2)) {
        items.push({ id: 'sofa_side', label: sideSofa.label, kind: 'sofa', ...pt });
        break;
      }
    }
  }

  return { items, fitOk: true, score: items.length >= 2 ? 96 : 80, notes };
}

function placeDining(room, spec, meta) {
  const t6 = spec.items.find((i) => i.id === 'table_6');
  const t4 = spec.items.find((i) => i.id === 'table_4');
  const horiz = room.w >= room.h;
  const pull = 1.4;

  const tryFitTable = (id, label, seats, tw, th, margin) => {
    if (room.w < tw + 2 * margin - EPS || room.h < th + 2 * margin - EPS) return null;
    const minX = room.x + margin;
    const maxX = room.x + room.w - tw - margin;
    const minY = room.y + margin;
    const maxY = room.y + room.h - th - margin;
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    const xTries = [midX, minX, maxX, (minX + midX) / 2, (midX + maxX) / 2];
    const yTries = [midY, minY, maxY, (minY + midY) / 2, (midY + maxY) / 2];
    for (const y of yTries) {
      for (const x of xTries) {
        const rect = {
          id,
          label,
          kind: 'dining_table',
          seats,
          x: roundFt(x, 3),
          y: roundFt(y, 3),
          w: tw,
          h: th,
        };
        if (!overlapsAny(rect, meta.doorSwings, 0.25)) return rect;
      }
    }
    return null;
  };

  // Try 6-seat first if generous, else 4-seat (checking both orientations & shifted offsets away from door swings)
  const choices = [t6, t4];
  for (const tbl of choices) {
    const dimsList = [[horiz ? tbl.w : tbl.d, horiz ? tbl.d : tbl.w]];
    if (tbl.w !== tbl.d) dimsList.push([horiz ? tbl.d : tbl.w, horiz ? tbl.w : tbl.d]);
    for (const [tw, th] of dimsList) {
      const rect = tryFitTable(tbl.id, tbl.label, tbl.id === 'table_6' ? 6 : 4, tw, th, pull);
      if (rect) {
        return { items: [rect], fitOk: true, score: tbl.id === 'table_6' ? 100 : 94, notes: [] };
      }
    }
  }

  // Fallback compact 4-seat (with strict door-swing clearance!)
  const cw = horiz ? 3.75 : 2.6;
  const ch = horiz ? 2.6 : 3.75;
  for (const [tw, th] of [[cw, ch], [ch, cw]]) {
    for (const margin of [0.9, 0.7]) {
      const rect = tryFitTable('table_4', '4-Seat Table', 4, tw, th, margin);
      if (rect) {
        return {
          items: [rect],
          fitOk: true,
          score: 82,
          notes: ['Compact dining clearance.'],
        };
      }
    }
  }
  return { items: [], fitOk: false, score: 0, notes: ['Dining table lacks chair clearance.'] };
}

function trimIntervalForSwings(lo, hi, isVertical, fixedMin, fixedMax, doorSwings, pad = 0.15) {
  let segs = [[lo, hi]];
  for (const sw of doorSwings) {
    // Check perpendicular overlap with band [fixedMin, fixedMax]
    const pLo = isVertical ? sw.x : sw.y;
    const pHi = isVertical ? sw.x + sw.w : sw.y + sw.h;
    if (pHi <= fixedMin + 0.05 || pLo >= fixedMax - 0.05) continue;
    const sLo = (isVertical ? sw.y : sw.x) - pad;
    const sHi = (isVertical ? sw.y + sw.h : sw.x + sw.w) + pad;
    const next = [];
    for (const [a, b] of segs) {
      if (sHi <= a || sLo >= b) {
        next.push([a, b]);
      } else {
        if (sLo > a) next.push([a, sLo]);
        if (sHi < b) next.push([sHi, b]);
      }
    }
    segs = next;
  }
  segs = segs.filter(([a, b]) => b - a >= 1.8);
  segs.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
  return segs[0] || null;
}

function placeKitchen(room, spec, meta) {
  const cD = Math.min(spec.counterDepthFt, 2.0); // 2.0 ft standard depth
  const stoveDef = spec.items.find((i) => i.id === 'stove') || { w: 2.0, d: 1.55 };
  const sinkDef = spec.items.find((i) => i.id === 'sink') || { w: 1.8, d: 1.5 };
  const fridgeDef = spec.items.find((i) => i.id === 'fridge') || { w: 2.1, d: 2.1 };
  const minAisle = spec.minWorkAisleFt || 3.0;
  const items = [];
  const notes = [];
  const swings = meta.doorSwings || [];

  // 1. Primary counter along EAST wall so cook faces EAST (§6.2).
  //    Trim around any door swing near the East wall so counters never block doors.
  const eastX = roundFt(room.x + room.w - cD, 3);
  const eastSpan = trimIntervalForSwings(room.y + 0.05, room.y + room.h - 0.05, true, eastX, room.x + room.w, swings, 0.12);
  let eastCounter = null;
  if (eastSpan) {
    eastCounter = {
      id: 'counter_east',
      label: 'East Platform',
      kind: 'counter',
      x: eastX,
      y: roundFt(eastSpan[0], 3),
      w: cD,
      h: roundFt(eastSpan[1] - eastSpan[0], 3),
    };
    items.push(eastCounter);
  }

  // 2. Decide L-shaped South counter (along South wall, stopping clear of eastCounter and door swings).
  const southY = roundFt(room.y + room.h - cD, 3);
  const maxSouthX = eastCounter && (eastCounter.y + eastCounter.h > southY + 0.05) ? eastX : room.x + room.w - 0.05;
  let southCounter = null;
  const preferSouthCounter = !meta.blockedSides.has('south') && (maxSouthX - (room.x + 0.05)) >= 2.0;
  if (preferSouthCounter) {
    // Reserve room for fridge on the far West end on tight widths (6.5–7.5 ft) if needed
    const fullW = maxSouthX - (room.x + 0.05);
    const minFridgeReserve = fullW >= 4.25 ? fridgeDef.w + 0.25 : 0;
    const southStartTry = roundFt(room.x + (minFridgeReserve > 0 ? minFridgeReserve : 0.05), 3);
    const southSpan = trimIntervalForSwings(southStartTry, maxSouthX, false, southY, room.y + room.h, swings, 0.12)
      || trimIntervalForSwings(room.x + 0.05, maxSouthX, false, southY, room.y + room.h, swings, 0.12);
    if (southSpan && southSpan[1] - southSpan[0] >= 2.0) {
      southCounter = {
        id: 'counter_south',
        label: 'Prep Counter',
        kind: 'counter',
        x: roundFt(southSpan[0], 3),
        y: southY,
        w: roundFt(southSpan[1] - southSpan[0], 3),
        h: cD,
      };
      items.push(southCounter);
    }
  }

  // 3. Stove strictly on EAST side facing EAST (Vastu §6.2), clear of southCounter & door swings
  const stoveW = roundFt(Math.min(stoveDef.d, cD - 0.25), 3);
  const stoveH = roundFt(Math.min(stoveDef.w, 2.0), 3);
  const stoveX = roundFt(room.x + room.w - stoveW - 0.2, 3);
  const eMinY = eastCounter ? eastCounter.y + 0.15 : room.y + 0.2;
  const eMaxY = eastCounter
    ? Math.min(
        eastCounter.y + eastCounter.h - stoveH - 0.15,
        southCounter ? southCounter.y - stoveH - 0.15 : eastCounter.y + eastCounter.h - stoveH - 0.15
      )
    : room.y + room.h - stoveH - 0.2;
  const stoveCandidatesY = [];
  if (eMaxY >= eMinY - 0.01) {
    const midY = Math.max(eMinY, Math.min(eMaxY, room.y + (room.h - stoveH) * 0.42));
    stoveCandidatesY.push(midY, eMinY, eMaxY, (eMinY + eMaxY) / 2);
  } else if (eastCounter && eastCounter.y + eastCounter.h - eastCounter.y >= stoveH + 0.1) {
    stoveCandidatesY.push(eastCounter.y + (eastCounter.h - stoveH) / 2);
  } else {
    stoveCandidatesY.push(room.y + Math.max(0.15, (room.h - stoveH) / 2));
  }

  let stove = null;
  for (const cy of stoveCandidatesY) {
    const cand = {
      id: 'stove',
      label: 'Stove',
      kind: 'stove',
      facing: 'east',
      x: stoveX,
      y: roundFt(cy, 3),
      w: stoveW,
      h: stoveH,
    };
    if (insideRoom(cand, room, 0.05) && !overlapsAny(cand, swings, 0.15)) {
      stove = cand;
      break;
    }
  }
  if (!stove && eastCounter) {
    // Allow slightly more compact stove footprint on very tight door-adjacent East wall
    const cand = {
      id: 'stove',
      label: 'Stove',
      kind: 'stove',
      facing: 'east',
      x: stoveX,
      y: roundFt(Math.max(room.y + 0.1, Math.min(room.y + room.h - 1.75, eastCounter.y + 0.15)), 3),
      w: stoveW,
      h: 1.65,
    };
    if (insideRoom(cand, room, 0.05) && !overlapsAny(cand, swings, 0.15)) {
      stove = cand;
      notes.push('Compact stove footprint used.');
    }
  }
  if (stove) items.push(stove);

  // 4. Sink on South counter (preferred, away from stove) or North/South end of East counter
  const fixturesOnly = items.filter((i) => i.kind !== 'counter');
  let sink = null;
  if (southCounter) {
    const sW = roundFt(Math.min(sinkDef.w, southCounter.w - 0.3), 3);
    const sH = roundFt(Math.min(sinkDef.d, southCounter.h - 0.3), 3);
    if (sW >= 1.4 && sH >= 1.2) {
      const sTries = [
        { x: southCounter.x + 0.2, y: southCounter.y + (southCounter.h - sH) / 2, w: sW, h: sH },
        { x: southCounter.x + (southCounter.w - sW) / 2, y: southCounter.y + (southCounter.h - sH) / 2, w: sW, h: sH },
        { x: southCounter.x + southCounter.w - sW - 0.2, y: southCounter.y + (southCounter.h - sH) / 2, w: sW, h: sH },
      ].map((t) => ({ ...t, x: roundFt(t.x, 3), y: roundFt(t.y, 3) }));
      const pick = sTries.find((t) => insideRoom(t, room, 0.05) && !overlapsAny(t, [...fixturesOnly, ...swings], 0.12));
      if (pick) sink = { id: 'sink', label: 'Sink', kind: 'sink', ...pick };
    }
  }
  if (!sink && eastCounter) {
    const sW = roundFt(Math.min(sinkDef.d, cD - 0.3), 3);
    const sH = roundFt(Math.min(sinkDef.w, 1.7), 3);
    const eTries = [
      { x: roundFt(room.x + room.w - sW - 0.2, 3), y: roundFt(eastCounter.y + 0.2, 3), w: sW, h: sH },
      { x: roundFt(room.x + room.w - sW - 0.2, 3), y: roundFt(eastCounter.y + eastCounter.h - sH - 0.2, 3), w: sW, h: sH },
      { x: roundFt(room.x + room.w - sW - 0.2, 3), y: roundFt(eastCounter.y + 0.12, 3), w: sW, h: 1.45 },
      { x: roundFt(room.x + room.w - sW - 0.2, 3), y: roundFt(eastCounter.y + eastCounter.h - 1.57, 3), w: sW, h: 1.45 },
    ];
    const pick = eTries.find((t) => insideRoom(t, room, 0.05) && !overlapsAny(t, [...fixturesOnly, ...swings], 0.08));
    if (pick) sink = { id: 'sink', label: 'Sink', kind: 'sink', ...pick };
  }
  if (!sink) {
    // Fallback: North/West wall sink clear of stove and doors
    const fTries = [
      { x: roundFt(room.x + 0.2, 3), y: roundFt(room.y + 0.2, 3), w: 1.5, h: 1.6 },
      { x: roundFt(room.x + 0.2, 3), y: roundFt(room.y + room.h - 1.8, 3), w: 1.5, h: 1.6 },
      { x: roundFt(room.x + (room.w - 1.6) / 2, 3), y: roundFt(room.y + 0.2, 3), w: 1.6, h: 1.4 },
    ];
    const pick = fTries.find((t) => insideRoom(t, room, 0.05) && !overlapsAny(t, [...fixturesOnly, ...swings], 0.12));
    if (pick) sink = { id: 'sink', label: 'Sink', kind: 'sink', ...pick };
  }
  if (sink) items.push(sink);

  // 5. Refrigerator placed safely away from counters, fixtures, and door swings
  const fridgeSizes = [fridgeDef.w, 1.95];
  let fridge = null;
  for (const fSize of fridgeSizes) {
    const fTries = [
      { x: room.x + 0.15, y: room.y + room.h - fSize - 0.15, w: fSize, h: fSize }, // SW corner
      { x: room.x + 0.15, y: room.y + 0.15, w: fSize, h: fSize }, // NW corner
      { x: room.x + 0.15, y: room.y + (room.h - fSize) / 2, w: fSize, h: fSize }, // West center
      { x: room.x + Math.max(0.15, (room.w - cD - fSize) / 2), y: room.y + 0.15, w: fSize, h: fSize }, // North mid
      { x: room.x + Math.max(0.15, room.w - cD - fSize - 0.25), y: room.y + 0.15, w: fSize, h: fSize }, // North-East clear of counter
      { x: room.x + Math.max(0.15, room.w - cD - fSize - 0.25), y: room.y + room.h - fSize - 0.15, w: fSize, h: fSize }, // South-East clear of counter
    ].map((t) => ({ x: roundFt(t.x, 3), y: roundFt(t.y, 3), w: fSize, h: fSize }));
    const pick = fTries.find((f) => insideRoom(f, room, 0.05) && !overlapsAny(f, [...items, ...swings], 0.1));
    if (pick) {
      fridge = { id: 'fridge', label: 'Fridge', kind: 'fridge', ...pick };
      if (fSize < fridgeDef.w) notes.push('Compact fridge footprint used.');
      break;
    }
  }
  if (fridge) {
    items.push(fridge);
  } else {
    notes.push('Fridge placement is tight.');
  }

  const aisleX = room.w - cD;
  const aisleY = room.h - cD;
  const fitOk = aisleX >= minAisle && aisleY >= minAisle && Boolean(eastCounter) && Boolean(stove) && Boolean(sink);
  const score = !fitOk ? 40 : (fridge ? 96 : 86);
  return { items, fitOk, score, notes };
}

function placeBathroom(room, spec, meta) {
  const items = [];
  const horiz = room.w >= room.h;
  const sw = meta.doorSwings;

  // Stack shower at far end from door, WC middle, basin near door
  const showerSize = roundFt(Math.min(2.6, Math.min(room.w, room.h) - 0.5), 2);
  const candidates = [
    { x: room.x + room.w - showerSize - 0.1, y: room.y + 0.1, w: showerSize, h: showerSize },
    { x: room.x + 0.1, y: room.y + 0.1, w: showerSize, h: showerSize },
    { x: room.x + 0.1, y: room.y + room.h - showerSize - 0.1, w: showerSize, h: showerSize },
    { x: room.x + room.w - showerSize - 0.1, y: room.y + room.h - showerSize - 0.1, w: showerSize, h: showerSize },
  ].filter((c) => insideRoom(c, room, 0.05) && !overlapsAny(c, sw, 0.2));

  const shower = candidates[0] || { x: room.x + 0.1, y: room.y + 0.1, w: Math.min(2.3, room.w - 0.2), h: Math.min(2.3, room.h - 0.2) };
  items.push({ id: 'shower', label: 'Shower', kind: 'shower', allowNearDoor: true, ...shower });

  const wcTry = horiz
    ? [
        { x: room.x + 0.2, y: room.y + 0.2, w: 1.6, h: 2.0 },
        { x: room.x + room.w - 1.8, y: room.y + room.h - 2.2, w: 1.6, h: 2.0 },
        { x: room.x + room.w * 0.5 - 0.8, y: room.y + 0.15, w: 1.6, h: 2.0 },
        { x: room.x + room.w * 0.5 - 0.8, y: room.y + room.h - 2.15, w: 1.6, h: 2.0 },
        { x: room.x + 0.2, y: room.y + room.h - 2.2, w: 1.6, h: 2.0 },
      ]
    : [
        { x: room.x + 0.15, y: room.y + room.h - 1.85, w: 2.0, h: 1.6 },
        { x: room.x + room.w - 2.15, y: room.y + room.h - 1.85, w: 2.0, h: 1.6 },
        { x: room.x + 0.15, y: room.y + room.h * 0.5 - 0.8, w: 2.0, h: 1.6 },
        { x: room.x + room.w - 2.15, y: room.y + room.h * 0.5 - 0.8, w: 2.0, h: 1.6 },
        { x: room.x + room.w - 2.15, y: room.y + 0.15, w: 2.0, h: 1.6 },
      ];

  const wc = wcTry.find((t) => insideRoom(t, room, 0.05) && !overlapsAny(t, [shower, ...sw], 0.08))
    || wcTry.find((t) => insideRoom(t, room, 0.05) && !overlapsAny(t, [shower], 0.15));
  if (wc) {
    items.push({ id: 'wc', label: 'WC', kind: 'wc', allowNearDoor: true, ...wc });
  }

  const basinTry = [
    { x: room.x + room.w - 1.7, y: room.y + room.h - 1.4, w: 1.5, h: 1.2 },
    { x: room.x + 0.2, y: room.y + room.h - 1.4, w: 1.5, h: 1.2 },
    { x: room.x + 0.2, y: room.y + 0.2, w: 1.5, h: 1.2 },
    { x: room.x + room.w - 1.7, y: room.y + 0.2, w: 1.5, h: 1.2 },
    { x: room.x + room.w * 0.5 - 0.75, y: room.y + 0.2, w: 1.5, h: 1.2 },
    { x: room.x + room.w * 0.5 - 0.75, y: room.y + room.h - 1.4, w: 1.5, h: 1.2 },
  ];
  const basin = basinTry.find((t) => insideRoom(t, room, 0.05) && !overlapsAny(t, [...items, ...sw], 0.08))
    || basinTry.find((t) => insideRoom(t, room, 0.05) && !overlapsAny(t, items, 0.1));

  if (basin) {
    items.push({ id: 'basin', label: 'Basin', kind: 'basin', allowNearDoor: true, ...basin });
  }

  const fitOk = items.length >= 2 && room.w * room.h >= 20;
  return { items, fitOk, score: items.length === 3 ? 95 : 70, notes: [] };
}

function placePooja(room, spec, meta) {
  // Altar along EAST wall so worshipper faces EAST (§6.1), shifting away from door swings
  const swings = meta?.doorSwings || [];
  const w = roundFt(Math.min(1.4, room.w * 0.35), 3);
  const h = roundFt(Math.min(2.6, room.h - 0.8), 3);
  const x = roundFt(room.x + room.w - w - 0.15, 3);
  const minY = room.y + 0.25;
  const maxY = Math.max(minY, room.y + room.h - h - 0.25);
  const midY = (minY + maxY) / 2;
  const yTries = [midY, minY, maxY, (minY + midY) / 2, (midY + maxY) / 2];
  let pick = null;
  for (const y of yTries) {
    const cand = { x, y: roundFt(y, 3), w, h };
    if (insideRoom(cand, room, 0.05) && !overlapsAny(cand, swings, 0.15)) {
      pick = cand;
      break;
    }
  }
  if (!pick && room.h >= 3.5) {
    const compactH = roundFt(Math.min(1.8, h), 3);
    const compactW = roundFt(Math.min(1.2, w), 3);
    const cx = roundFt(room.x + room.w - compactW - 0.15, 3);
    const maxCY = Math.max(minY, room.y + room.h - compactH - 0.2);
    for (const y of [minY, maxCY, (minY + maxCY) / 2]) {
      const cand = { x: cx, y: roundFt(y, 3), w: compactW, h: compactH };
      if (insideRoom(cand, room, 0.05) && !overlapsAny(cand, swings, 0.15)) {
        pick = cand;
        break;
      }
    }
  }
  const altar = {
    id: 'altar',
    label: 'Altar',
    kind: 'altar',
    facing: 'east',
    ...(pick || { x, y: roundFt(midY, 3), w, h }),
  };
  return { items: [altar], fitOk: room.w >= 3.5 && room.h >= 3.5, score: 100, notes: [] };
}

function placeUtility(room, spec, meta) {
  const items = [];
  const washer = { x: roundFt(room.x + 0.2, 3), y: roundFt(room.y + 0.2, 3), w: 2.1, h: 2.1 };
  if (insideRoom(washer, room, 0.08) && !overlapsAny(washer, meta.doorSwings, 0.25)) {
    items.push({ id: 'washer', label: 'Washer', kind: 'washer', ...washer });
  }
  const sink = { x: roundFt(room.x + room.w - 1.9, 3), y: roundFt(room.y + 0.2, 3), w: 1.7, h: 1.4 };
  if (insideRoom(sink, room, 0.08) && !overlapsAny(sink, [...items, ...meta.doorSwings], 0.2)) {
    items.push({ id: 'sink', label: 'Sink', kind: 'sink', ...sink });
  }
  return { items, fitOk: true, score: 90, notes: [] };
}
