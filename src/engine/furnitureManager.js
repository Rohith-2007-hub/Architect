/**
 * Furniture Manager (§14).
 * Places scaled furniture inside each room respecting:
 *   - Room boundaries
 *   - Door swings AND outward doorway walk-through zones (never blocks doors!)
 *   - Real solid wall segments (avoiding windows, doors, and open-plan suppressed seams)
 *   - Vastu fixture orientation (kitchen stove East-facing, pooja altar East-facing)
 *   - Required clearances & movement aisles (including 3D dining chair overhang)
 */

import { FURNITURE_SPECS } from './config/furnitureConfig.js';
import { rectsOverlapArea, roundFt, EPS } from './config/units.js';

const OPEN_PLAN_TYPES = new Set(['living', 'dining', 'passage', 'family_lounge']);

function isOpenPlanSeam(typeA, typeB) {
  if (!typeA || !typeB) return false;
  if (typeA === 'dining' && (OPEN_PLAN_TYPES.has(typeB) || typeB === 'kitchen')) return true;
  if (typeB === 'dining' && (OPEN_PLAN_TYPES.has(typeA) || typeA === 'kitchen')) return true;
  if (typeA === 'kitchen' && OPEN_PLAN_TYPES.has(typeB)) return true;
  if (typeB === 'kitchen' && OPEN_PLAN_TYPES.has(typeA)) return true;
  if (typeA === 'passage' && OPEN_PLAN_TYPES.has(typeB)) return true;
  if (typeB === 'passage' && OPEN_PLAN_TYPES.has(typeA)) return true;
  return false;
}

function subtractIntervals(lo, hi, cuts) {
  const clean = cuts
    .map(([a, b]) => [Math.max(lo, a), Math.min(hi, b)])
    .filter(([a, b]) => b - a > 0.02)
    .sort((a, b) => a[0] - b[0]);
  const out = [];
  let cur = lo;
  for (const [a, b] of clean) {
    if (a > cur + 0.04) out.push([roundFt(cur, 3), roundFt(a, 3)]);
    cur = Math.max(cur, b);
  }
  if (hi > cur + 0.04) out.push([roundFt(cur, 3), roundFt(hi, 3)]);
  return out;
}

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
 * Determine which sides of a room have doors, windows, suppressed seams, and real solid wall spans.
 */
export function getRoomWallMeta(room, doors, windows, allRooms = []) {
  const blockedSides = new Set();
  const doorSwings = [];
  const outwardHingedZones = [];
  const nonMergeArchZones = [];
  const openingCuts = { north: [], south: [], east: [], west: [] };
  const roomsById = new Map((allRooms || []).map((r) => [r.id, r]));

  for (const d of doors) {
    if (d.roomA !== room.id && d.roomB !== room.id) continue;
    const otherId = d.roomA === room.id ? d.roomB : d.roomA;
    const otherRoom = otherId ? roomsById.get(otherId) : null;
    const sameMerge = Boolean(room.mergeGroup && otherRoom?.mergeGroup && room.mergeGroup === otherRoom.mergeGroup);

    let dSide = null;
    if (d.orientation === 'v') {
      if (Math.abs(d.x - (room.x + room.w)) <= 0.15 || Math.abs(d.xEnd - (room.x + room.w)) <= 0.15) dSide = 'east';
      else if (Math.abs(d.x - room.x) <= 0.15 || Math.abs(d.xEnd - room.x) <= 0.15) dSide = 'west';
    } else {
      if (Math.abs(d.y - (room.y + room.h)) <= 0.15 || Math.abs(d.yEnd - (room.y + room.h)) <= 0.15) dSide = 'south';
      else if (Math.abs(d.y - room.y) <= 0.15 || Math.abs(d.yEnd - room.y) <= 0.15) dSide = 'north';
    }
    if (dSide) {
      blockedSides.add(dSide);
      const s0 = (d.orientation === 'h' ? d.x : d.y) - 0.42;
      const s1 = (d.orientation === 'h' ? d.xEnd : d.yEnd) + 0.42;
      openingCuts[dSide].push([s0, s1]);
    }

    if (d.swingInto === room.id && d.swingRect) {
      doorSwings.push(d.swingRect);
    } else if (dSide && !sameMerge) {
      const clearDepth = d.kind === 'open_arch'
        ? Math.min(1.6, (dSide === 'north' || dSide === 'south' ? room.h : room.w) - 0.4)
        : Math.min(1.75, (dSide === 'north' || dSide === 'south' ? room.h : room.w) - 0.4);
      if (clearDepth > 0.3) {
        let zRect;
        if (dSide === 'north') zRect = { x: d.x, y: room.y, w: d.xEnd - d.x, h: clearDepth };
        else if (dSide === 'south') zRect = { x: d.x, y: room.y + room.h - clearDepth, w: d.xEnd - d.x, h: clearDepth };
        else if (dSide === 'west') zRect = { x: room.x, y: d.y, w: clearDepth, h: d.yEnd - d.y };
        else zRect = { x: room.x + room.w - clearDepth, y: d.y, w: clearDepth, h: d.yEnd - d.y };

        if (d.kind === 'open_arch') {
          if (room.walled || otherRoom?.walled || !isOpenPlanSeam(room.type, otherRoom?.type)) {
            nonMergeArchZones.push(zRect);
          }
        } else {
          outwardHingedZones.push(zRect);
        }
      }
    }
  }

  const windowSides = new Set();
  const windowSpans = { north: [], south: [], east: [], west: [] };
  for (const w of windows || []) {
    if (w.roomId !== room.id) continue;
    windowSides.add(w.side);
    windowSpans[w.side]?.push(w.orientation === 'h' ? [w.x, w.xEnd] : [w.y, w.yEnd]);
    if (openingCuts[w.side]) {
      const s0 = (w.orientation === 'h' ? w.x : w.y) - 0.42;
      const s1 = (w.orientation === 'h' ? w.xEnd : w.yEnd) + 0.42;
      openingCuts[w.side].push([s0, s1]);
    }
  }

  const mergedSides = getMergedSides(room, allRooms);
  const suppressedCuts = { north: [], south: [], east: [], west: [] };
  const wallTol = 0.6;
  for (const other of allRooms || []) {
    if (other.id === room.id) continue;
    const sameMerge = Boolean(room.mergeGroup && other.mergeGroup && room.mergeGroup === other.mergeGroup);
    if (!sameMerge && (room.walled || other.walled || !isOpenPlanSeam(room.type, other.type))) continue;
    const ovY = [Math.max(room.y, other.y), Math.min(room.y + room.h, other.y + other.h)];
    const ovX = [Math.max(room.x, other.x), Math.min(room.x + room.w, other.x + other.w)];
    if (ovY[1] - ovY[0] > 0.35) {
      if (Math.abs(other.x - (room.x + room.w)) <= wallTol) suppressedCuts.east.push([ovY[0] - 0.15, ovY[1] + 0.15]);
      else if (Math.abs((other.x + other.w) - room.x) <= wallTol) suppressedCuts.west.push([ovY[0] - 0.15, ovY[1] + 0.15]);
    }
    if (ovX[1] - ovX[0] > 0.35) {
      if (Math.abs(other.y - (room.y + room.h)) <= wallTol) suppressedCuts.south.push([ovX[0] - 0.15, ovX[1] + 0.15]);
      else if (Math.abs((other.y + other.h) - room.y) <= wallTol) suppressedCuts.north.push([ovX[0] - 0.15, ovX[1] + 0.15]);
    }
  }

  const solidRuns = {
    north: subtractIntervals(room.x + 0.18, room.x + room.w - 0.18, [...openingCuts.north, ...suppressedCuts.north]),
    south: subtractIntervals(room.x + 0.18, room.x + room.w - 0.18, [...openingCuts.south, ...suppressedCuts.south]),
    west: subtractIntervals(room.y + 0.18, room.y + room.h - 0.18, [...openingCuts.west, ...suppressedCuts.west]),
    east: subtractIntervals(room.y + 0.18, room.y + room.h - 0.18, [...openingCuts.east, ...suppressedCuts.east]),
  };

  // A side is considered fully merged only when suppressed open-plan seams leave no usable solid pier.
  const fullyMergedSides = new Set();
  for (const side of ['north', 'south', 'east', 'west']) {
    if (mergedSides.has(side) && !solidRuns[side].some(([r0, r1]) => r1 - r0 >= 2.2)) {
      fullyMergedSides.add(side);
    }
  }

  return {
    blockedSides,
    windowSides,
    windowSpans,
    doorSwings,
    outwardHingedZones,
    nonMergeArchZones,
    hingedDoorBlockers: [...doorSwings, ...outwardHingedZones],
    strictDoorBlockers: [...doorSwings, ...outwardHingedZones, ...nonMergeArchZones],
    mergedSides,
    fullyMergedSides,
    suppressedCuts,
    openingCuts,
    solidRuns,
  };
}

/** Feet of window hidden by a tall item (wardrobe, fridge) standing against the wall. */
function windowCover(item, room, meta) {
  const gaps = {
    north: item.y - room.y,
    south: room.y + room.h - item.y - item.h,
    west: item.x - room.x,
    east: room.x + room.w - item.x - item.w,
  };
  let worst = 0;
  for (const side of Object.keys(gaps)) {
    if (gaps[side] > 0.9) continue;
    const [a0, a1] = side === 'north' || side === 'south' ? [item.x, item.x + item.w] : [item.y, item.y + item.h];
    for (const [w0, w1] of meta.windowSpans?.[side] || []) {
      worst = Math.max(worst, Math.min(a1, w1) - Math.max(a0, w0));
    }
  }
  return worst > 0.1 ? worst : 0;
}

/** True when most of an item's back rests on a real wall, not on an open-plan side. */
function hasSolidBack(item, room, meta) {
  const gaps = {
    north: item.y - room.y,
    south: room.y + room.h - item.y - item.h,
    west: item.x - room.x,
    east: room.x + room.w - item.x - item.w,
  };
  return Object.keys(gaps).some((side) => {
    if (gaps[side] > 0.9) return false;
    const [a0, a1] = side === 'north' || side === 'south' ? [item.x, item.x + item.w] : [item.y, item.y + item.h];
    const open = meta.suppressedCuts?.[side] || []; // a window still has wall around it
    const solid = subtractIntervals(a0, a1, open).reduce((sum, [r0, r1]) => sum + r1 - r0, 0);
    return solid >= (a1 - a0) * 0.7;
  });
}

function insideRoom(item, room, pad = 0.04) {
  return (
    item.x >= room.x + pad - EPS &&
    item.y >= room.y + pad - EPS &&
    item.x + item.w <= room.x + room.w - pad + EPS &&
    item.y + item.h <= room.y + room.h - pad + EPS
  );
}

function overlapsAny(item, rects, minTol = 0.01) {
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
        if (rectsOverlapArea(item, sw) > 0.05) {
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

  seatLivingWhereTvFits(floorPlan, doors, windows);
  clearFridgeFromWindow(floorPlan, doors, windows);
  if (floorPlan.floorIndex === 0) placeWasherWithoutUtility(floorPlan, doors, windows);

  return {
    hardPassed: hardFailures.length === 0,
    hardFailures,
    furnitureScore: scoredRooms > 0 ? Math.round(totalScore / scoredRooms) : 100,
    roomResults,
  };
}

function tryBedCandidates(room, bedW, bedD, doorBlockers, windowSides, blockedSides = new Set(), mergedSides = new Set(), solidRuns = null) {
  const orientations = [
    { side: 'west',  x: room.x + 0.15, y: room.y + (room.h - bedW) / 2, w: bedD, h: bedW, facing: 'east' },
    { side: 'east',  x: room.x + room.w - bedD - 0.15, y: room.y + (room.h - bedW) / 2, w: bedD, h: bedW, facing: 'west' },
    { side: 'south', x: room.x + (room.w - bedW) / 2, y: room.y + room.h - bedD - 0.15, w: bedW, h: bedD, facing: 'north' },
    { side: 'north', x: room.x + (room.w - bedW) / 2, y: room.y + 0.15, w: bedW, h: bedD, facing: 'south' },
  ];

  // Shift along wall away from door swings/doorways if centered bed touches a blocker
  const candidates = [];
  const offsets = [0, -0.5, 0.5, -1.0, 1.0, -1.5, 1.5, -2.0, 2.0, -2.5, 2.5];
  for (const base of orientations) {
    const isVertWall = base.side === 'west' || base.side === 'east';
    const extraCoords = [];
    for (const blk of doorBlockers) {
      if (isVertWall) {
        extraCoords.push(blk.y - base.h - 0.08, blk.y + blk.h + 0.08);
      } else {
        extraCoords.push(blk.x - base.w - 0.08, blk.x + blk.w + 0.08);
      }
    }
    const tried = new Set();
    const coordList = [
      ...offsets.map((off) => (isVertWall ? base.y + off : base.x + off)),
      ...extraCoords,
    ];
    for (const rawCoord of coordList) {
      const c = { ...base };
      if (isVertWall) {
        c.y = roundFt(Math.max(room.y + 0.18, Math.min(room.y + room.h - base.h - 0.18, rawCoord)), 3);
      } else {
        c.x = roundFt(Math.max(room.x + 0.18, Math.min(room.x + room.w - base.w - 0.18, rawCoord)), 3);
      }
      const key = `${c.side}:${c.x}:${c.y}`;
      if (tried.has(key)) continue;
      tried.add(key);

      if (!insideRoom(c, room, 0.1)) continue;
      if (overlapsAny(c, doorBlockers, 0.01)) continue;
      let score = 0;
      if (base.side === 'south') score += 20; // Vastu head-south bonus
      if (base.side === 'north') score -= 30; // sleeping with the head to the north is avoided
      if (!windowSides.has(base.side)) score += 15; // solid headboard wall
      if (!blockedSides.has(base.facing) && !mergedSides.has(base.facing)) score += 12;
      const oppRuns = solidRuns?.[base.facing] || [];
      const maxOppRun = oppRuns.reduce((mx, [r0, r1]) => Math.max(mx, r1 - r0), 0);
      if (maxOppRun >= 2.6) {
        score += 22; // real solid wall opposite bed for TV mounting!
        const bedMid = isVertWall ? c.y + c.h / 2 : c.x + c.w / 2;
        if (oppRuns.some(([r0, r1]) => r1 - r0 >= 2.25 && bedMid >= r0 + 0.5 && bedMid <= r1 - 0.5)) {
          score += 8;
        }
      }
      if (Math.abs(rawCoord - (isVertWall ? base.y : base.x)) < 0.05) score += 6;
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

function buildTvOnSolidRun(room, tvSide, tvDef, solidRuns, alignCoord, obstacles) {
  const runs = solidRuns?.[tvSide] || [];
  if (runs.length === 0) return null;
  const tvD = tvDef.d;
  const isH = tvSide === 'north' || tvSide === 'south';
  const sortedRuns = runs.slice().sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));

  const cands = [];
  for (const [r0, r1] of sortedRuns) {
    const runLen = r1 - r0;
    if (runLen < 2.2) continue;
    for (const targetW of [tvDef.w, 2.75, 2.25]) {
      const useW = roundFt(Math.min(targetW, runLen - 0.06), 3);
      if (useW < 2.15) continue;
      const lo = r0 + 0.03;
      const hi = r1 - useW - 0.03;
      if (hi < lo - 1e-4) continue;
      const midPref = Math.max(lo, Math.min(hi, alignCoord - useW / 2));
      const positions = [midPref, lo, hi, (lo + hi) / 2];
      for (const p of positions) {
        const coord = roundFt(Math.max(lo, Math.min(hi, p)), 3);
        const tv = isH
          ? {
              side: tvSide,
              x: coord,
              y: roundFt(tvSide === 'north' ? room.y + 0.12 : room.y + room.h - tvD - 0.12, 3),
              w: useW,
              h: tvD,
            }
          : {
              side: tvSide,
              x: roundFt(tvSide === 'west' ? room.x + 0.12 : room.x + room.w - tvD - 0.12, 3),
              y: coord,
              w: tvD,
              h: useW,
            };
        if (!insideRoom(tv, room, 0.06) || overlapsAny(tv, obstacles, 0.01)) continue;
        const dist = Math.abs((coord + useW / 2) - alignCoord);
        cands.push({ ...tv, score: useW * 12 - dist * 2 });
      }
    }
  }
  cands.sort((a, b) => b.score - a.score);
  return cands[0] || null;
}

function placeBedroom(room, spec, meta) {
  const bedDef = spec.items.find((i) => i.id === 'bed');
  const wardDef = spec.items.find((i) => i.id === 'wardrobe');
  const sideDef = spec.items.find((i) => i.id === 'side_l');
  const tvDef = spec.items.find((i) => i.id === 'tv_unit');
  const notes = [];
  const strictBlockers = meta.strictDoorBlockers || meta.doorSwings;

  let bedOpts = tryBedCandidates(room, bedDef.w, bedDef.d, strictBlockers, meta.windowSides, meta.blockedSides, meta.fullyMergedSides || meta.mergedSides, meta.solidRuns);
  if (bedOpts.length === 0) {
    // Try slightly compact queen/double (5.0×6.0 ft) before falling back to hinged-only blockers
    bedOpts = tryBedCandidates(room, Math.min(bedDef.w, 5.0), Math.min(bedDef.d, 6.0), strictBlockers, meta.windowSides, meta.blockedSides, meta.fullyMergedSides || meta.mergedSides, meta.solidRuns);
    if (bedOpts.length > 0) notes.push('Used compact bed footprint.');
  }
  if (bedOpts.length === 0) {
    bedOpts = tryBedCandidates(room, Math.min(bedDef.w, 5.0), Math.min(bedDef.d, 6.0), meta.hingedDoorBlockers || meta.doorSwings, meta.windowSides, meta.blockedSides, meta.fullyMergedSides || meta.mergedSides, meta.solidRuns);
    if (bedOpts.length > 0) notes.push('Used compact bed footprint.');
  }
  if (bedOpts.length === 0) {
    return { items: [], fitOk: false, score: 0, notes: ['Bed cannot fit without colliding with door swing or walls.'] };
  }

  let bed = null;
  let items = [];
  let obstacles = [];

  // Try wardrobe along any wall avoiding bed, doors, and preferring non-window walls
  const buildWardTries = (ww, wd) => {
    const out = [];
    const pad = 0.25;
    const midX = roundFt(room.x + (room.w - ww) / 2, 3);
    const midY = roundFt(room.y + (room.h - ww) / 2, 3);
    for (const x of [room.x + pad, room.x + room.w - ww - pad, midX]) {
      out.push({ side: 'north', x: roundFt(x, 3), y: roundFt(room.y + 0.12, 3), w: ww, h: wd });
      out.push({ side: 'south', x: roundFt(x, 3), y: roundFt(room.y + room.h - wd - 0.12, 3), w: ww, h: wd });
    }
    for (const y of [room.y + pad, room.y + room.h - ww - pad, midY]) {
      out.push({ side: 'west', x: roundFt(room.x + 0.12, 3), y: roundFt(y, 3), w: wd, h: ww });
      out.push({ side: 'east', x: roundFt(room.x + room.w - wd - 0.12, 3), y: roundFt(y, 3), w: wd, h: ww });
    }
    // Solid piers beside windows and doors, so a wardrobe can sit clear of the glass
    for (const side of ['north', 'south', 'west', 'east']) {
      for (const [r0, r1] of meta.solidRuns?.[side] || []) {
        if (r1 - r0 < ww) continue;
        for (const c of [r0, r1 - ww]) {
          out.push(side === 'north' || side === 'south'
            ? { side, x: roundFt(c, 3), y: roundFt(side === 'north' ? room.y + 0.12 : room.y + room.h - wd - 0.12, 3), w: ww, h: wd }
            : { side, x: roundFt(side === 'west' ? room.x + 0.12 : room.x + room.w - wd - 0.12, 3), y: roundFt(c, 3), w: wd, h: ww });
        }
      }
    }
    const aisleTight = (w) => {
      const gx = Math.max(bed.x - w.x - w.w, w.x - bed.x - bed.w);
      const gy = Math.max(bed.y - w.y - w.h, w.y - bed.y - bed.h);
      return Math.max(gx, gy) < 1.75;
    };
    return out
      .filter((w) => insideRoom(w, room, 0.08) && !overlapsAny(w, obstacles, 0.01))
      .map((w) => ({
        ...w,
        score: (!meta.windowSides.has(w.side) ? 20 : 0) + (w.side !== bed.side ? 10 : 0) + (w.side === bed.facing ? -15 : 0)
          + ww * 4 - (windowCover(w, room, meta) > 0 ? 70 : 0) - (aisleTight(w) ? 25 : 0),
      }))
      .sort((a, b) => b.score - a.score);
  };

  const wardW = Math.min(wardDef.w, Math.max(3.5, Math.min(room.w, room.h) - 1.5));
  // Choose bed and wardrobe together: the best bed spot is no use if it forces the
  // wardrobe in front of the window.
  let wardTries = [];
  let bestPair = -Infinity;
  const wardScoreCeiling = 30 + wardW * 4;
  for (const opt of bedOpts.slice(0, 40)) {
    if (opt.score + wardScoreCeiling <= bestPair) break; // sorted: nothing later can win
    bed = { id: 'bed', label: bedDef.label, kind: 'bed', ...opt };
    obstacles = [bed, ...strictBlockers];
    let tries = [];
    for (const w of [wardW, 4.0, 3.5]) {
      if (tries.length && (w >= wardW - 0.1 || tries[0].score >= 30 + w * 4)) continue; // narrower cannot win
      const more = buildWardTries(w, wardDef.d);
      if (more.length && (!tries.length || more[0].score > tries[0].score)) tries = more;
    }
    const total = opt.score + (tries[0]?.score ?? -120);
    if (total > bestPair + 1e-6) {
      bestPair = total;
      wardTries = tries;
      items = [bed];
    }
  }
  bed = items[0];
  obstacles = [bed, ...strictBlockers];
  let score = 100;
  if (wardTries.length > 0) {
    items.push({ id: 'wardrobe', label: wardDef.label, kind: 'wardrobe', ...wardTries[0] });
    obstacles.push(wardTries[0]);
  } else {
    const altTries = buildWardTries(3.0, 1.6);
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

  // Optional side table beside bed headboard (try left side, then right side, strictly clear of doors!)
  if (sideDef) {
    const stCands = (bed.side === 'south' || bed.side === 'north')
      ? [
          { x: bed.x - sideDef.w - 0.15, y: bed.side === 'south' ? bed.y + bed.h - sideDef.d : bed.y, w: sideDef.w, h: sideDef.d },
          { x: bed.x + bed.w + 0.15, y: bed.side === 'south' ? bed.y + bed.h - sideDef.d : bed.y, w: sideDef.w, h: sideDef.d },
        ]
      : [
          { x: bed.side === 'west' ? bed.x : bed.x + bed.w - sideDef.d, y: bed.y - sideDef.w - 0.15, w: sideDef.d, h: sideDef.w },
          { x: bed.side === 'west' ? bed.x : bed.x + bed.w - sideDef.d, y: bed.y + bed.h + 0.15, w: sideDef.d, h: sideDef.w },
        ];
    const stPick = stCands.find((st) => insideRoom(st, room, 0.1) && !overlapsAny(st, obstacles, 0.01));
    if (stPick) {
      items.push({ id: 'side_l', label: sideDef.label, kind: 'side_table', ...stPick });
      obstacles.push(stPick);
    }
  }

  // Optional slim TV Unit mounted strictly along a solid (window-free, door-free) wall segment!
  if (tvDef) {
    const tvD = tvDef.d;
    const footClear =
      bed.side === 'west' ? (room.x + room.w) - (bed.x + bed.w)
      : bed.side === 'east' ? bed.x - room.x
      : bed.side === 'south' ? bed.y - room.y
      : (room.y + room.h) - (bed.y + bed.h);
    const bedCx = bed.x + bed.w / 2;
    const bedCy = bed.y + bed.h / 2;

    let tvPick = null;
    if (footClear - tvD >= 1.65) {
      const align = (bed.facing === 'north' || bed.facing === 'south') ? bedCx : bedCy;
      tvPick = buildTvOnSolidRun(room, bed.facing, tvDef, meta.solidRuns, align, obstacles);
    }
    if (!tvPick) {
      for (const side of ['north', 'south', 'east', 'west']) {
        if (side === bed.side || side === bed.facing) continue;
        const align = (side === 'north' || side === 'south') ? bedCx : bedCy;
        tvPick = buildTvOnSolidRun(room, side, tvDef, meta.solidRuns, align, obstacles);
        if (tvPick) break;
      }
    }
    if (tvPick) {
      const { score: _s, ...tvClean } = tvPick;
      items.push({ id: 'tv_unit', label: tvDef.label, kind: 'tv_unit', ...tvClean });
      obstacles.push(tvClean);
    }
  }

  return { items, fitOk: true, score, notes };
}

function buildSeatingTvCandidates(room, tvDef, solidRuns, obstacles) {
  const tvD = tvDef.d;
  const targetWidths = [...new Set([tvDef.w, 3.5, 3.0, 2.5, 2.25].filter((w) => w <= tvDef.w + 1e-4))];
  const out = [];
  const seen = new Set();

  for (const side of ['north', 'south', 'east', 'west']) {
    const runs = (solidRuns?.[side] || []).slice().sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
    const isH = side === 'north' || side === 'south';
    for (const [r0, r1] of runs) {
      const runLen = r1 - r0;
      if (runLen < 2.2) continue;
      for (const targetW of targetWidths) {
        const useW = roundFt(Math.min(targetW, runLen - 0.06), 3);
        if (useW < 2.15) continue;
        const lo = r0 + 0.03;
        const hi = r1 - useW - 0.03;
        if (hi < lo - 1e-4) continue;
        const span = hi - lo;
        const positions = [lo, (lo + hi) / 2, hi];
        if (span > 2.5) positions.push(lo + span * 0.25, lo + span * 0.75);
        if (span > 6.0) positions.push(lo + span * 0.125, lo + span * 0.375, lo + span * 0.625, lo + span * 0.875);

        for (const p of positions) {
          const coord = roundFt(Math.max(lo, Math.min(hi, p)), 3);
          const tv = isH
            ? {
                side,
                x: coord,
                y: roundFt(side === 'north' ? room.y + 0.12 : room.y + room.h - tvD - 0.12, 3),
                w: useW,
                h: tvD,
                len: useW,
                align: coord + useW / 2,
              }
            : {
                side,
                x: roundFt(side === 'west' ? room.x + 0.12 : room.x + room.w - tvD - 0.12, 3),
                y: coord,
                w: tvD,
                h: useW,
                len: useW,
                align: coord + useW / 2,
              };
          const key = `${side}:${tv.x}:${tv.y}:${tv.w}:${tv.h}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (!insideRoom(tv, room, 0.06) || overlapsAny(tv, obstacles, 0.01)) continue;
          out.push(tv);
        }
        // Only need multiple widths if widest doesn't yield any unobstructed slot or is wide
        if (useW >= Math.min(tvDef.w, 3.5) && out.some((c) => c.side === side && c.len >= useW)) {
          break;
        }
      }
    }
  }
  return out;
}

function intervalOverlapsCuts(lo, hi, cuts, minOv = 0.25) {
  for (const [a, b] of cuts || []) {
    if (Math.min(hi, b) - Math.max(lo, a) > minOv) return true;
  }
  return false;
}

function makeCoffeeTableRect(sofa, coffeeDef) {
  if (!coffeeDef) return null;
  const isH = sofa.side === 'north' || sofa.side === 'south';
  const cW = Math.min(coffeeDef.w, (isH ? sofa.w : sofa.h) - 0.5);
  const cD = coffeeDef.d;
  if (cW < 1.5) return null;
  return sofa.side === 'south'
    ? { x: roundFt(sofa.x + (sofa.w - cW) / 2, 3), y: roundFt(sofa.y - cD - 1.1, 3), w: cW, h: cD }
    : sofa.side === 'north'
      ? { x: roundFt(sofa.x + (sofa.w - cW) / 2, 3), y: roundFt(sofa.y + sofa.h + 1.1, 3), w: cW, h: cD }
      : sofa.side === 'west'
        ? { x: roundFt(sofa.x + sofa.w + 1.1, 3), y: roundFt(sofa.y + (sofa.h - cW) / 2, 3), w: cD, h: cW }
        : { x: roundFt(sofa.x - cD - 1.1, 3), y: roundFt(sofa.y + (sofa.h - cW) / 2, 3), w: cD, h: cW };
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

  const oppMap = { north: 'south', south: 'north', east: 'west', west: 'east' };
  const doorBlockers = meta.hingedDoorBlockers || meta.doorSwings;
  const strictBlockers = meta.strictDoorBlockers || doorBlockers;
  const suppressedCuts = meta.suppressedCuts || { north: [], south: [], east: [], west: [] };
  const openingCuts = meta.openingCuts || { north: [], south: [], east: [], west: [] };
  const fullyMerged = meta.fullyMergedSides || new Set();

  const buildSofaSizeOpts = () => {
    const sizes = [{ wLen: sW, dLen: sD, pad: 0.22, compact: false }];
    const altW = Math.min(sofaDef.w, Math.max(4.5, Math.min(room.w, room.h) - 1.8));
    if (altW < sW - 0.15) sizes.push({ wLen: altW, dLen: sD, pad: 0.22, compact: true });
    const smallW = Math.min(5.0, Math.max(4.0, Math.min(room.w, room.h) - 1.5));
    sizes.push({ wLen: smallW, dLen: Math.min(sD, 2.3), pad: 0.18, compact: true });
    if (smallW > 4.55) sizes.push({ wLen: 4.5, dLen: Math.min(sD, 2.3), pad: 0.18, compact: true });
    return sizes;
  };

  const tvCands = tvDef ? buildSeatingTvCandidates(room, tvDef, meta.solidRuns, strictBlockers) : [];
  const tvCandsRelaxed = (tvDef && tvCands.length === 0)
    ? buildSeatingTvCandidates(room, tvDef, meta.solidRuns, doorBlockers)
    : [];
  const activeTvCands = tvCands.length > 0 ? tvCands : tvCandsRelaxed;
  const sofaSizes = buildSofaSizeOpts();

  const buildSofaRect = (side, alignCoord, depthOffset, wLen, dLen) => {
    const isH = side === 'north' || side === 'south';
    const minAlong = isH ? room.x + 0.18 : room.y + 0.18;
    const maxAlong = isH ? room.x + room.w - wLen - 0.18 : room.y + room.h - wLen - 0.18;
    if (maxAlong < minAlong - 1e-4) return null;
    const along = roundFt(Math.max(minAlong, Math.min(maxAlong, alignCoord - wLen / 2)), 3);
    if (side === 'north') return { side, opp: 'south', x: along, y: roundFt(room.y + depthOffset, 3), w: wLen, h: dLen };
    if (side === 'south') return { side, opp: 'north', x: along, y: roundFt(room.y + room.h - dLen - depthOffset, 3), w: wLen, h: dLen };
    if (side === 'west')  return { side, opp: 'east',  x: roundFt(room.x + depthOffset, 3), y: along, w: dLen, h: wLen };
    return { side, opp: 'west', x: roundFt(room.x + room.w - dLen - depthOffset, 3), y: along, w: dLen, h: wLen };
  };

  const distCenters = (a, b) => Math.hypot((a.x + a.w / 2) - (b.x + b.w / 2), (a.y + a.h / 2) - (b.y + b.h / 2));

  const scoreSofaWallBacking = (sofa, isFloated, backWalkClear) => {
    const isH = sofa.side === 'north' || sofa.side === 'south';
    if (isFloated) {
      return backWalkClear >= 2.5 ? 36 : backWalkClear >= 1.5 ? 24 : 10;
    }
    const a0 = isH ? sofa.x : sofa.y;
    const a1 = isH ? sofa.x + sofa.w : sofa.y + sofa.h;
    if (fullyMerged.has(sofa.side)) return -50;
    if (intervalOverlapsCuts(a0, a1, suppressedCuts[sofa.side], 0.35)) return -28;
    if (intervalOverlapsCuts(a0, a1, openingCuts[sofa.side], 0.35)) return 16;
    return 46;
  };

  let bestPair = null;

  // Phase 1: Joint optimizer placing sofa & grounded solid-wall TV directly FACING each other
  // at comfortable residential viewing distance (~8-13 ft center-to-center, never > 14.2 ft!).
  if (tvDef && activeTvCands.length > 0) {
    const MAX_TARGET_DIST = 13.0;
    for (const sz of sofaSizes) {
      for (const tv of activeTvCands) {
        const sofaSide = oppMap[tv.side];
        const isH = sofaSide === 'north' || sofaSide === 'south';
        const roomSpan = isH ? room.h : room.w;
        const tvCenterPerp = isH ? tv.y + tv.h / 2 : tv.x + tv.w / 2;

        // Depth offset from sofaSide wall (small pad = against wall; larger = floated inward toward TV)
        const wallOffset = sz.pad;
        const maxWallDist = sofaSide === 'north' || sofaSide === 'west'
          ? Math.abs(tvCenterPerp - ((isH ? room.y : room.x) + wallOffset + sz.dLen / 2))
          : Math.abs(tvCenterPerp - ((isH ? room.y + room.h : room.x + room.w) - wallOffset - sz.dLen / 2));

        const depthOffsets = [];
        if (maxWallDist <= MAX_TARGET_DIST + 0.5) {
          depthOffsets.push({ off: wallOffset, floated: false });
          // Also allow pulling sofa slightly off an open seam/door on opposite wall if room permits
          if (roomSpan >= 11.5) depthOffsets.push({ off: Math.min(2.8, Math.max(wallOffset, roomSpan - 8.5 - sz.dLen)), floated: true });
        } else {
          // Generous / open-plan room: float sofa inward to comfortable 9.0-12.5 ft viewing distance!
          for (const targetDist of [11.0, 10.0, 12.0, 9.0, 12.8, 8.2]) {
            const needOffset = roomSpan - 0.12 - tvDef.d / 2 - targetDist - sz.dLen / 2;
            const maxSafeOff = roomSpan - sz.dLen - tvDef.d - 3.0;
            if (needOffset >= wallOffset && needOffset <= maxSafeOff) {
              depthOffsets.push({ off: roundFt(needOffset, 3), floated: needOffset > wallOffset + 0.6 });
            }
          }
          // Fallback: pull as close as possible while leaving at least 0.22 ft behind sofa
          const fallbackOff = Math.max(wallOffset, roomSpan - 0.12 - tvDef.d / 2 - 12.5 - sz.dLen / 2);
          depthOffsets.push({ off: roundFt(fallbackOff, 3), floated: fallbackOff > wallOffset + 0.6 });
        }

        const alongOpts = [tv.align, tv.align - 1.0, tv.align + 1.0, tv.align - 2.0, tv.align + 2.0];
        // Also try sliding clear of door blockers
        for (const blk of strictBlockers) {
          if (isH) {
            alongOpts.push(blk.x - sz.wLen / 2 - 0.1, blk.x + blk.w + sz.wLen / 2 + 0.1);
          } else {
            alongOpts.push(blk.y - sz.wLen / 2 - 0.1, blk.y + blk.h + sz.wLen / 2 + 0.1);
          }
        }
        const uniqueAlong = [...new Set(alongOpts.map((a) => roundFt(a, 2)))];

        for (const { off, floated } of depthOffsets) {
          for (const alignTry of uniqueAlong) {
            const sofa = buildSofaRect(sofaSide, alignTry, off, sz.wLen, sz.dLen);
            if (!sofa || !insideRoom(sofa, room, 0.08)) continue;
            if (overlapsAny(sofa, [tv, ...doorBlockers], 0.01)) continue;

            const cDist = distCenters(sofa, tv);
            const viewDist = isH
              ? Math.abs((sofa.y + sofa.h / 2) - (tv.y + tv.h / 2))
              : Math.abs((sofa.x + sofa.w / 2) - (tv.x + tv.w / 2));
            const faceGap = isH
              ? Math.max(0, Math.max(tv.y - (sofa.y + sofa.h), sofa.y - (tv.y + tv.h)))
              : Math.max(0, Math.max(tv.x - (sofa.x + sofa.w), sofa.x - (tv.x + tv.w)));
            if (faceGap < 2.2) continue;

            const alignDelta = isH
              ? Math.abs((sofa.x + sofa.w / 2) - (tv.x + tv.w / 2))
              : Math.abs((sofa.y + sofa.h / 2) - (tv.y + tv.h / 2));

            let score = 200; // directly facing TV bonus
            if (cDist <= 13.5) score += 110;
            else if (cDist <= 14.3) score += 60;
            else score -= 450 + (cDist - 14.3) * 30;

            if (viewDist >= 8.0 && viewDist <= 12.2) score += 28;
            else if (viewDist >= 6.0 && viewDist <= 13.2) score += 16;
            else if (viewDist < 4.5) score -= 45;
            score -= Math.abs(viewDist - 10.2) * 1.5;

            score += tv.len * 14;
            score += 50 - alignDelta * 16 - (alignDelta > 2.5 ? (alignDelta - 2.5) * 18 : 0);
            score += scoreSofaWallBacking(sofa, floated, off);
            if (!overlapsAny(sofa, strictBlockers, 0.01)) score += 35;
            if (maxWallDist <= 13.5 && !floated) score += 14;
            if (!sz.compact) score += 12;
            const cof = makeCoffeeTableRect(sofa, coffeeDef);
            if (cof && insideRoom(cof, room, 0.2) && !overlapsAny(cof, [sofa, tv, ...doorBlockers], 0.01)) {
              score += 20;
            }
            if (!bestPair || score > bestPair.score) {
              bestPair = { score, sofa, tv, compact: sz.compact };
            }
          }
        }
      }
      if (bestPair && bestPair.score >= 300) break;
    }
  }

  // Phase 2: Fallback if NO opposing solid wall exists — place sofa cleanly with closest solid-wall TV (never > 14 ft!)
  if (!bestPair) {
    const sofaWallScore = (o) =>
      (fullyMerged.has(o.side) ? 100 : 0) +
      ((meta.solidRuns?.[o.side]?.length || 0) === 0 ? 45 : 0) +
      (overlapsAny(o, strictBlockers, 0.01) ? 15 : 0) +
      (meta.blockedSides.has(o.side) ? 10 : 0) +
      (o.off === 0 ? 0 : 3);

    const buildFallbackSofaOpts = (wLen, dLen, pad) => {
      const out = [];
      for (const off of [0, -0.75, 0.75, -1.4, 1.4]) {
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
        .filter((o) => insideRoom(o, room, Math.min(pad, 0.1)) && !overlapsAny(o, doorBlockers, 0.01))
        .sort((a, b) => sofaWallScore(a) - sofaWallScore(b));
    };

    if (tvDef && activeTvCands.length > 0) {
      for (const sz of sofaSizes) {
        for (const tv of activeTvCands) {
          for (const side of ['north', 'south', 'east', 'west']) {
            if (side === tv.side) continue;
            const isH = side === 'north' || side === 'south';
            const align = isH ? tv.x + tv.w / 2 : tv.y + tv.h / 2;
            const baseOpts = [
              sz.pad,
              Math.max(sz.pad, (isH ? room.h : room.w) - sz.dLen - 9.0),
            ];
            for (const offDepth of baseOpts) {
              const sofa = buildSofaRect(side, align, offDepth, sz.wLen, sz.dLen);
              if (!sofa || !insideRoom(sofa, room, 0.08)) continue;
              if (overlapsAny(sofa, [tv, ...doorBlockers], 0.01)) continue;
              const cDist = distCenters(sofa, tv);
              let score = 40 + tv.len * 10 - (cDist > 14.0 ? 250 + (cDist - 14.0) * 30 : Math.abs(cDist - 9.5) * 2);
              score += scoreSofaWallBacking(sofa, offDepth > sz.pad + 0.6, offDepth);
              if (!overlapsAny(sofa, strictBlockers, 0.01)) score += 30;
              if (!bestPair || score > bestPair.score) {
                bestPair = { score, sofa, tv, compact: sz.compact };
              }
            }
          }
        }
        if (bestPair) break;
      }
    }

    if (!bestPair) {
      let opts = buildFallbackSofaOpts(sW, sD, 0.22);
      let compact = false;
      if (opts.length === 0) {
        const smallW = Math.min(5.0, Math.max(4.0, Math.min(room.w, room.h) - 1.5));
        opts = buildFallbackSofaOpts(smallW, 2.3, 0.18);
        compact = true;
      }
      if (opts.length === 0) {
        return { items: [], fitOk: false, score: 20, notes: ['Sofa does not fit cleanly without blocking doors.'] };
      }
      bestPair = { score: 0, sofa: opts[0], tv: null, compact };
    }
  }

  if (bestPair.compact) notes.push('Compact sofa used.');
  const { off: _o, ...sofaClean } = bestPair.sofa;
  const sofa = { id: 'sofa_main', label: sofaDef.label, kind: 'sofa', ...sofaClean };
  items.push(sofa);
  const obs = [sofa, ...doorBlockers];

  let tv = null;
  if (bestPair.tv) {
    const { len: _l, align: _a, ...tvClean } = bestPair.tv;
    tv = { id: 'tv_unit', label: tvDef.label, kind: 'tv_unit', ...tvClean };
    items.push(tv);
    obs.push(tv);
  }

  if (coffeeDef) {
    const cof = makeCoffeeTableRect(sofa, coffeeDef);
    if (cof && insideRoom(cof, room, 0.2) && !overlapsAny(cof, obs, 0.01)) {
      items.push({ id: 'coffee', label: coffeeDef.label, kind: 'coffee_table', ...cof });
      obs.push(cof);
    }
  }

  // Optional 2-seat sofa if room is generous (aligned cleanly near conversation zone, clear of seams & doors!)
  const sideSofa = spec.items.find((i) => i.id === 'sofa_side');
  if (sideSofa && Math.min(room.w, room.h) >= 11.5 && Math.max(room.w, room.h) >= 12.5) {
    const sCx = sofa.x + sofa.w / 2;
    const sCy = sofa.y + sofa.h / 2;
    const perpTries = (sofa.side === 'north' || sofa.side === 'south')
      ? [
          { side: 'west', x: roundFt(room.x + 0.25, 3), y: roundFt(Math.max(room.y + 0.25, Math.min(room.y + room.h - sideSofa.w - 0.25, sCy - sideSofa.w / 2)), 3), w: sideSofa.d, h: sideSofa.w },
          { side: 'east', x: roundFt(room.x + room.w - sideSofa.d - 0.25, 3), y: roundFt(Math.max(room.y + 0.25, Math.min(room.y + room.h - sideSofa.w - 0.25, sCy - sideSofa.w / 2)), 3), w: sideSofa.d, h: sideSofa.w },
        ]
      : [
          { side: 'north', x: roundFt(Math.max(room.x + 0.25, Math.min(room.x + room.w - sideSofa.w - 0.25, sCx - sideSofa.w / 2)), 3), y: roundFt(room.y + 0.25, 3), w: sideSofa.w, h: sideSofa.d },
          { side: 'south', x: roundFt(Math.max(room.x + 0.25, Math.min(room.x + room.w - sideSofa.w - 0.25, sCx - sideSofa.w / 2)), 3), y: roundFt(room.y + room.h - sideSofa.d - 0.25, 3), w: sideSofa.w, h: sideSofa.d },
        ];
    for (const pt of perpTries) {
      const isH = pt.side === 'north' || pt.side === 'south';
      const a0 = isH ? pt.x : pt.y;
      const a1 = isH ? pt.x + pt.w : pt.y + pt.h;
      if (fullyMerged.has(pt.side) || intervalOverlapsCuts(a0, a1, suppressedCuts[pt.side], 0.35)) continue;
      if (insideRoom(pt, room, 0.15) && !overlapsAny(pt, [...obs, ...strictBlockers], 0.01)) {
        items.push({ id: 'sofa_side', label: sideSofa.label, kind: 'sofa', ...pt });
        break;
      }
    }
  }

  return { items, fitOk: true, score: items.length >= 2 ? 96 : 80, notes };
}

function diningChairEnvelope(rect, overhang = 1.15) {
  return rect.w >= rect.h
    ? { x: rect.x, y: rect.y - overhang, w: rect.w, h: rect.h + 2 * overhang }
    : { x: rect.x - overhang, y: rect.y, w: rect.w + 2 * overhang, h: rect.h };
}

function placeDining(room, spec, meta) {
  const t6 = spec.items.find((i) => i.id === 'table_6');
  const t4 = spec.items.find((i) => i.id === 'table_4');
  const horiz = room.w >= room.h;
  const pull = 1.4;
  const doorBlockers = meta.hingedDoorBlockers || meta.doorSwings;
  const archZones = meta.nonMergeArchZones || [];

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
    const valid = [];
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
        const chairBox = diningChairEnvelope(rect, 1.15);
        if (overlapsAny(chairBox, doorBlockers, 0.01)) continue;
        if (overlapsAny(rect, doorBlockers, 0.01)) continue;
        const chairsInside = insideRoom(chairBox, room, 0.02) ? 20 : 0;
        const archClear = !overlapsAny(chairBox, archZones, 0.05) ? 10 : 0;
        const centerBonus = 5 - (Math.abs(x - midX) + Math.abs(y - midY)) * 0.2;
        valid.push({ rect, score: chairsInside + archClear + centerBonus });
      }
    }
    valid.sort((a, b) => b.score - a.score);
    return valid[0]?.rect || null;
  };

  // Try 6-seat first if generous, else 4-seat (checking both orientations & shifted offsets away from door swings & chair overhang)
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

  // Fallback compact 4-seat (with strict chair & door-swing clearance!)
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
  const cD = Math.min(spec.counterDepthFt, 2.0);
  const stoveDef = spec.items.find((i) => i.id === 'stove') || { w: 2.0, d: 1.55 };
  const sinkDef = spec.items.find((i) => i.id === 'sink') || { w: 1.8, d: 1.5 };
  const fridgeDef = spec.items.find((i) => i.id === 'fridge') || { w: 2.1, d: 2.1 };
  const minAisle = spec.minWorkAisleFt || 3.0;
  const items = [];
  const notes = [];
  const swings = meta.hingedDoorBlockers || meta.doorSwings || [];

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

  const southY = roundFt(room.y + room.h - cD, 3);
  const maxSouthX = eastCounter && (eastCounter.y + eastCounter.h > southY + 0.05) ? eastX : room.x + room.w - 0.05;
  let southCounter = null;
  const preferSouthCounter = !meta.blockedSides.has('south') && (maxSouthX - (room.x + 0.05)) >= 2.0;
  if (preferSouthCounter) {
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
    if (insideRoom(cand, room, 0.05) && !overlapsAny(cand, swings, 0.01)) {
      stove = cand;
      break;
    }
  }
  if (!stove && eastCounter) {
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
    if (insideRoom(cand, room, 0.05) && !overlapsAny(cand, swings, 0.01)) {
      stove = cand;
      notes.push('Compact stove footprint used.');
    }
  }
  if (stove) items.push(stove);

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
      const pick = sTries.find((t) => insideRoom(t, room, 0.05) && !overlapsAny(t, [...fixturesOnly, ...swings], 0.01));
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
    const pick = eTries.find((t) => insideRoom(t, room, 0.05) && !overlapsAny(t, [...fixturesOnly, ...swings], 0.01));
    if (pick) sink = { id: 'sink', label: 'Sink', kind: 'sink', ...pick };
  }
  if (!sink) {
    const fTries = [
      { x: roundFt(room.x + 0.2, 3), y: roundFt(room.y + 0.2, 3), w: 1.5, h: 1.6 },
      { x: roundFt(room.x + 0.2, 3), y: roundFt(room.y + room.h - 1.8, 3), w: 1.5, h: 1.6 },
      { x: roundFt(room.x + (room.w - 1.6) / 2, 3), y: roundFt(room.y + 0.2, 3), w: 1.6, h: 1.4 },
    ];
    const pick = fTries.find((t) => insideRoom(t, room, 0.05) && !overlapsAny(t, [...fixturesOnly, ...swings], 0.01));
    if (pick) sink = { id: 'sink', label: 'Sink', kind: 'sink', ...pick };
  }
  if (sink) items.push(sink);

  const fridgeSizes = [fridgeDef.w, 1.95];
  let fridge = null;
  for (const fSize of fridgeSizes) {
    const fTries = [
      { x: room.x + 0.15, y: room.y + room.h - fSize - 0.15, w: fSize, h: fSize },
      { x: room.x + 0.15, y: room.y + 0.15, w: fSize, h: fSize },
      { x: room.x + 0.15, y: room.y + (room.h - fSize) / 2, w: fSize, h: fSize },
      { x: room.x + Math.max(0.15, (room.w - cD - fSize) / 2), y: room.y + 0.15, w: fSize, h: fSize },
      { x: room.x + Math.max(0.15, room.w - cD - fSize - 0.25), y: room.y + 0.15, w: fSize, h: fSize },
      { x: room.x + Math.max(0.15, room.w - cD - fSize - 0.25), y: room.y + room.h - fSize - 0.15, w: fSize, h: fSize },
    ];
    for (let y = room.y + 0.15; y <= room.y + room.h - fSize - 0.15; y += 0.4) {
      fTries.push({ x: room.x + 0.15, y });
    }
    for (let x = room.x + 0.15; x <= room.x + room.w - fSize - 0.15; x += 0.4) {
      fTries.push({ x, y: room.y + 0.15 }, { x, y: room.y + room.h - fSize - 0.15 });
    }
    const fCost = (f, i) => windowCover(f, room, meta) * 25
      + (hasSolidBack(f, room, meta) ? 0 : 30)
      + (overlapsAny(f, meta.nonMergeArchZones || [], 0.01) ? 60 : 0)
      + (stove && overlapsAny({ x: f.x - 0.5, y: f.y - 0.5, w: fSize + 1, h: fSize + 1 }, [stove], 0.01) ? 15 : 0)
      + i * 0.01;
    const pick = fTries
      .map((t) => ({ x: roundFt(t.x, 3), y: roundFt(t.y, 3), w: fSize, h: fSize }))
      .filter((f) => insideRoom(f, room, 0.05) && !overlapsAny(f, [...items, ...swings], 0.01))
      .map((f, i) => ({ f, cost: fCost(f, i) }))
      .sort((a, b) => a.cost - b.cost)[0]?.f;
    if (pick) {
      fridge = { id: 'fridge', label: 'Fridge', kind: 'fridge', ...pick };
      if (fSize < fridgeDef.w) notes.push('Compact fridge footprint used.');
      break;
    }
  }
  if (fridge) items.push(fridge);
  else notes.push('Fridge placement is tight.');

  const aisleX = room.w - cD;
  const aisleY = room.h - cD;
  const fitOk = aisleX >= minAisle && aisleY >= minAisle && Boolean(eastCounter) && Boolean(stove) && Boolean(sink);
  const score = !fitOk ? 40 : (fridge ? 96 : 86);
  return { items, fitOk, score, notes };
}

function buildCornerAndWallPositions(room, w, h, pad = 0.15) {
  const xL = roundFt(room.x + pad, 3);
  const xR = roundFt(room.x + room.w - w - pad, 3);
  const xM = roundFt(room.x + (room.w - w) / 2, 3);
  const yT = roundFt(room.y + pad, 3);
  const yB = roundFt(room.y + room.h - h - pad, 3);
  const yM = roundFt(room.y + (room.h - h) / 2, 3);
  return [
    { x: xR, y: yT, w, h },
    { x: xL, y: yT, w, h },
    { x: xL, y: yB, w, h },
    { x: xR, y: yB, w, h },
    { x: xM, y: yT, w, h },
    { x: xM, y: yB, w, h },
    { x: xL, y: yM, w, h },
    { x: xR, y: yM, w, h },
  ];
}

function placeBathroom(room, spec, meta) {
  const sw = meta.hingedDoorBlockers || meta.doorSwings;

  // Given one shower position (or none), fit the WC and basin around it.
  const furnishAround = (shower) => {
  const placed = shower ? [{ id: 'shower', label: 'Shower', kind: 'shower', ...shower }] : [];
  // 2. WC strictly clear of shower & door swings (both orientations & wall positions)
  const wcDims = room.w >= room.h
    ? [[1.6, 2.0], [2.0, 1.6], [1.5, 1.9], [1.9, 1.5]]
    : [[2.0, 1.6], [1.6, 2.0], [1.9, 1.5], [1.5, 1.9]];
  let wc = null;
  for (const [ww, wh] of wcDims) {
    const tries = buildCornerAndWallPositions(room, ww, wh, 0.15);
    for (const blk of sw) {
      tries.push(
        { x: roundFt(blk.x - ww - 0.05, 3), y: roundFt(room.y + 0.15, 3), w: ww, h: wh },
        { x: roundFt(blk.x + blk.w + 0.05, 3), y: roundFt(room.y + 0.15, 3), w: ww, h: wh },
        { x: roundFt(room.x + 0.15, 3), y: roundFt(blk.y - wh - 0.05, 3), w: ww, h: wh },
        { x: roundFt(room.x + 0.15, 3), y: roundFt(blk.y + blk.h + 0.05, 3), w: ww, h: wh },
      );
    }
    wc = tries.find((t) => insideRoom(t, room, 0.05) && !overlapsAny(t, [...placed, ...sw], 0.01));
    if (wc) break;
  }
  if (wc) {
    placed.push({ id: 'wc', label: 'WC', kind: 'wc', ...wc });
  }

  // 3. Basin strictly clear of shower, WC & door swings
  const basinDims = [[1.5, 1.2], [1.2, 1.5], [1.35, 1.05], [1.05, 1.35]];
  let basin = null;
  for (const [bw, bh] of basinDims) {
    const tries = buildCornerAndWallPositions(room, bw, bh, 0.15);
    for (const blk of sw) {
      tries.push(
        { x: roundFt(blk.x - bw - 0.05, 3), y: roundFt(room.y + room.h - bh - 0.15, 3), w: bw, h: bh },
        { x: roundFt(blk.x + blk.w + 0.05, 3), y: roundFt(room.y + room.h - bh - 0.15, 3), w: bw, h: bh },
        { x: roundFt(room.x + room.w - bw - 0.15, 3), y: roundFt(blk.y + blk.h + 0.05, 3), w: bw, h: bh },
        { x: roundFt(room.x + 0.15, 3), y: roundFt(blk.y + blk.h + 0.05, 3), w: bw, h: bh },
      );
    }
    basin = tries.find((t) => insideRoom(t, room, 0.05) && !overlapsAny(t, [...placed, ...sw], 0.01));
    if (basin) break;
  }
  if (basin) {
    placed.push({ id: 'basin', label: 'Basin', kind: 'basin', ...basin });
  }

  return placed;
  };

  // 1. Shower strictly clear of door swings. A bathroom without a WC is useless, so keep
  //    trying smaller or shifted showers until all three fixtures fit.
  const minSide = Math.min(room.w, room.h);
  let items = [];
  for (const sSize of [roundFt(Math.min(2.6, minSide - 0.35), 2), 2.35, 2.15, 1.95]) {
    if (sSize < 1.8 || items.length === 3) continue;
    for (const c of buildCornerAndWallPositions(room, sSize, sSize, 0.1)) {
      if (!insideRoom(c, room, 0.05) || overlapsAny(c, sw, 0.01)) continue;
      const tryItems = furnishAround(c);
      if (tryItems.length > items.length) items = tryItems;
      if (items.length === 3) break;
    }
  }
  if (items.length === 0) items = furnishAround(null);

  const fitOk = items.length >= 2 && items.some((i) => i.kind === 'wc') && room.w * room.h >= 20;
  return { items, fitOk, score: items.length === 3 ? 95 : 70, notes: [] };
}

function placePooja(room, spec, meta) {
  // Altar along EAST wall so worshipper faces EAST (§6.1), strictly clear of door swings
  const swings = meta?.hingedDoorBlockers || meta?.doorSwings || [];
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
    if (insideRoom(cand, room, 0.05) && !overlapsAny(cand, swings, 0.01)) {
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
      if (insideRoom(cand, room, 0.05) && !overlapsAny(cand, swings, 0.01)) {
        pick = cand;
        break;
      }
    }
  }
  if (!pick) {
    // Small pooja rooms (3.5 ft wide) use a wall-mounted shelf mandir, which clears the door leaf.
    const shelfH = roundFt(Math.min(1.8, h), 3);
    const sx = roundFt(room.x + room.w - 0.95, 3);
    const maxSY = Math.max(minY, room.y + room.h - shelfH - 0.2);
    for (const y of [(minY + maxSY) / 2, minY, maxSY]) {
      const cand = { x: sx, y: roundFt(y, 3), w: 0.85, h: shelfH };
      if (insideRoom(cand, room, 0.05) && !overlapsAny(cand, swings, 0.01)) {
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

/**
 * An open-plan living core can be archways on every side, leaving no wall for a TV. When a
 * wing of the same hall has one, arrange the seating there instead.
 */
function seatLivingWhereTvFits(floorPlan, doors, windows) {
  const rooms = floorPlan.rooms;
  for (const main of rooms.filter((r) => r.type === 'living' && !r.isExtension && r.mergeGroup)) {
    if ((main.furniture || []).some((i) => i.kind === 'tv_unit')) continue;
    const wings = rooms
      .filter((r) => r.isExtension && r.mergeGroup === main.mergeGroup && Math.min(r.w, r.h) >= 8)
      .sort((a, b) => b.w * b.h - a.w * a.h);
    for (const wing of wings) {
      const res = placeSeatingRoom(wing, FURNITURE_SPECS.living, getRoomWallMeta(wing, doors, windows, rooms));
      if (res.fitOk && res.items.some((i) => i.kind === 'tv_unit')) {
        wing.furniture = res.items;
        main.furniture = [];
        break;
      }
    }
  }
}

/** Slide a kitchen window a few inches along its wall when the fridge corner just clips it. */
function clearFridgeFromWindow(floorPlan, doors, windows) {
  for (const room of floorPlan.rooms.filter((r) => r.type === 'kitchen')) {
    const fridge = (room.furniture || []).find((i) => i.kind === 'fridge');
    if (!fridge) continue;
    for (const win of windows.filter((w) => w.roomId === room.id)) {
      const isH = win.orientation === 'h';
      const gap = { north: fridge.y - room.y, south: room.y + room.h - fridge.y - fridge.h, west: fridge.x - room.x, east: room.x + room.w - fridge.x - fridge.w }[win.side];
      if (!(gap <= 0.9) || doors.some((d) => d.wallId === win.wallId)) continue;
      const [k0, k1] = isH ? ['x', 'xEnd'] : ['y', 'yEnd'];
      const f0 = isH ? fridge.x : fridge.y;
      const f1 = f0 + (isH ? fridge.w : fridge.h);
      const lo = (isH ? room.x : room.y) + 0.3;
      const hi = (isH ? room.x + room.w : room.y + room.h) - 0.3;
      if (Math.min(f1, win[k1]) - Math.max(f0, win[k0]) <= 0) continue;
      const shift = (f0 + f1) / 2 < (win[k0] + win[k1]) / 2 ? f1 + 0.1 - win[k0] : f0 - 0.1 - win[k1];
      if (Math.abs(shift) > 1.2 || win[k0] + shift < lo || win[k1] + shift > hi) continue;
      win[k0] = roundFt(win[k0] + shift, 3);
      win[k1] = roundFt(win[k1] + shift, 3);
    }
  }
}

/** Homes without a utility room still need a washing machine: use a ground-floor bathroom. */
function placeWasherWithoutUtility(floorPlan, doors, windows) {
  const rooms = floorPlan.rooms;
  if (rooms.some((r) => (r.furniture || []).some((i) => i.kind === 'washer'))) return;
  for (const type of ['common_bath', 'attached_bath', 'kitchen']) {
    for (const room of rooms.filter((r) => r.type === type && (r.furniture || []).length >= 3)) {
      const meta = getRoomWallMeta(room, doors, windows, rooms);
      const spot = buildCornerAndWallPositions(room, 2.0, 2.0, 0.15).find((c) =>
        insideRoom(c, room, 0.05) && !overlapsAny(c, [...room.furniture, ...meta.strictDoorBlockers], 0.01));
      if (spot) {
        room.furniture.push({ id: 'washer', label: 'Washer', kind: 'washer', ...spot });
        return;
      }
    }
  }
}

function placeUtility(room, spec, meta) {
  const items = [];
  const swings = meta.hingedDoorBlockers || meta.doorSwings || [];
  const washerCands = buildCornerAndWallPositions(room, 2.1, 2.1, 0.2);
  const washer = washerCands.find((c) => insideRoom(c, room, 0.08) && !overlapsAny(c, swings, 0.01));
  if (washer) {
    items.push({ id: 'washer', label: 'Washer', kind: 'washer', ...washer });
  }
  const sinkCands = [
    ...buildCornerAndWallPositions(room, 1.7, 1.4, 0.2),
    ...buildCornerAndWallPositions(room, 1.4, 1.7, 0.2),
  ];
  const sink = sinkCands.find((c) => insideRoom(c, room, 0.08) && !overlapsAny(c, [...items, ...swings], 0.01));
  if (sink) {
    items.push({ id: 'sink', label: 'Sink', kind: 'sink', ...sink });
  }
  return { items, fitOk: true, score: 90, notes: [] };
}
