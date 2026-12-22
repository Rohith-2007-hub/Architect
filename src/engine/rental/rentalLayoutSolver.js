/**
 * Modular Multi-Unit Rental Building Floor-Plan Solver.
 *
 * Uses a REAL apartment / multi-unit residential floor-plate architecture:
 *   - Central longitudinal corridor spine (front-to-back) between left/right unit wings
 *     for 2-unit & 4-unit floors so EVERY unit gets front/exterior windows,
 *     realistic room proportions, and ZERO blank corridor facades.
 *   - Compact, realistic room dimensions (Bath 4.5–5.5 × 6.5–8 ft, Kitchen 7–10 ft,
 *     Living 10–14 ft, Bedrooms 10–14 ft) — NEVER stretched bowling-alley bathrooms/kitchens!
 *   - Reuses existing plotGeometry, directionMapper, staircaseManager, parkingManager,
 *     and connectivityEngine helpers.
 */

import { roundFt, clamp, rectsOverlapArea, intervalOverlap } from '../config/units.js';
import { WALL_CONFIG } from '../config/widthProfiles.js';
import { buildPlotGeometry } from '../plotGeometry.js';
import { uvToWorldRect, worldToUvRect } from '../directionMapper.js';
import { buildExternalStaircase } from '../staircaseManager.js';
import { buildParkingLayout } from '../parkingManager.js';
import { extractFloorWalls } from '../connectivityEngine.js';
import {
  RENTAL_PLOT_LIMITS,
  RENTAL_STAIR_CONFIGS,
  UNIT_TYPE_SPECS,
  getUnitPalette,
  getUnitTypeLabel,
} from './rentalConfig.js';

const INT_WALL = WALL_CONFIG.internal; // 0.375 ft (4.5 in)
const EXT_WALL = WALL_CONFIG.external; // 0.75 ft (9 in)

function makeRoomUv(plotGeom, uvRect, meta) {
  const wRect = uvToWorldRect(
    roundFt(uvRect.u, 3),
    roundFt(uvRect.v, 3),
    roundFt(uvRect.du, 3),
    roundFt(uvRect.dv, 3),
    plotGeom.plotWidth,
    plotGeom.plotLength,
    plotGeom.facing
  );
  return {
    id: meta.id,
    name: meta.name,
    type: meta.type,
    isBedroom: Boolean(meta.isBedroom),
    unitId: meta.unitId || null,
    unitIndex: meta.unitIndex ?? null,
    unitLabel: meta.unitLabel || null,
    unitType: meta.unitType || null,
    unitColor: meta.unitColor || null,
    isCommon: Boolean(meta.isCommon),
    x: roundFt(wRect.x, 3),
    y: roundFt(wRect.y, 3),
    w: roundFt(wRect.w, 3),
    h: roundFt(wRect.h, 3),
    stairInfo: meta.stairInfo || null,
  };
}

function buildInternalStairInfo(worldRect, facing) {
  const horiz = worldRect.w >= worldRect.h;
  const landFrac = 0.28;
  if (horiz) {
    const lw = roundFt(worldRect.w * landFrac, 2);
    const flightW = roundFt(worldRect.w - lw, 2);
    const halfH = roundFt((worldRect.h - 0.35) / 2, 2);
    return {
      principalAscentDir: facing === 'north' ? 'south' : facing === 'south' ? 'north' : 'east',
      landings: [
        { x: roundFt(worldRect.x + flightW, 2), y: worldRect.y, w: lw, h: worldRect.h },
      ],
      flights: [
        { id: 'flight_1', rect: { x: worldRect.x, y: worldRect.y, w: flightW, h: halfH }, direction: 'east', treads: 8 },
        { id: 'flight_2', rect: { x: worldRect.x, y: roundFt(worldRect.y + halfH + 0.35, 2), w: flightW, h: roundFt(worldRect.h - halfH - 0.35, 2) }, direction: 'west', treads: 8 },
      ],
    };
  }
  const lh = roundFt(worldRect.h * landFrac, 2);
  const flightH = roundFt(worldRect.h - lh, 2);
  const halfW = roundFt((worldRect.w - 0.35) / 2, 2);
  return {
    principalAscentDir: facing === 'west' ? 'east' : 'south',
    landings: [
      { x: worldRect.x, y: roundFt(worldRect.y + flightH, 2), w: worldRect.w, h: lh },
    ],
    flights: [
      { id: 'flight_1', rect: { x: worldRect.x, y: worldRect.y, w: halfW, h: flightH }, direction: 'south', treads: 8 },
      { id: 'flight_2', rect: { x: roundFt(worldRect.x + halfW + 0.35, 2), y: worldRect.y, w: roundFt(worldRect.w - halfW - 0.35, 2), h: flightH }, direction: 'north', treads: 8 },
    ],
  };
}

function splitU(rect, weights) {
  const n = weights.length;
  const totalW = weights.reduce((a, b) => a + b, 0);
  const netDu = rect.du - (n - 1) * INT_WALL;
  const out = [];
  let cursor = rect.u;
  for (let i = 0; i < n; i++) {
    const du = i === n - 1
      ? roundFt(rect.u + rect.du - cursor, 3)
      : roundFt(netDu * (weights[i] / totalW), 3);
    out.push({ u: roundFt(cursor, 3), v: rect.v, du, dv: rect.dv });
    cursor += du + INT_WALL;
  }
  return out;
}

function splitV(rect, weights) {
  const n = weights.length;
  const totalW = weights.reduce((a, b) => a + b, 0);
  const netDv = rect.dv - (n - 1) * INT_WALL;
  const out = [];
  let cursor = rect.v;
  for (let i = 0; i < n; i++) {
    const dv = i === n - 1
      ? roundFt(rect.v + rect.dv - cursor, 3)
      : roundFt(netDv * (weights[i] / totalW), 3);
    out.push({ u: rect.u, v: roundFt(cursor, 3), du: rect.du, dv });
    cursor += dv + INT_WALL;
  }
  return out;
}

/**
 * Helper to split a UV strip cleanly into 2 parts with exact clamped size on side A.
 */
function splitUClamp(rect, targetDu, minDu, maxDu, putFirst = true) {
  const d = roundFt(clamp(targetDu, minDu, Math.min(maxDu, rect.du - INT_WALL - 3.5)), 3);
  if (putFirst) {
    return [
      { u: rect.u, v: rect.v, du: d, dv: rect.dv },
      { u: roundFt(rect.u + d + INT_WALL, 3), v: rect.v, du: roundFt(rect.du - d - INT_WALL, 3), dv: rect.dv },
    ];
  }
  const rem = roundFt(rect.du - d - INT_WALL, 3);
  return [
    { u: rect.u, v: rect.v, du: rem, dv: rect.dv },
    { u: roundFt(rect.u + rem + INT_WALL, 3), v: rect.v, du: d, dv: rect.dv },
  ];
}

function splitVClamp(rect, targetDv, minDv, maxDv, putFirst = true) {
  const d = roundFt(clamp(targetDv, minDv, Math.min(maxDv, rect.dv - INT_WALL - 3.5)), 3);
  if (putFirst) {
    return [
      { u: rect.u, v: rect.v, du: rect.du, dv: d },
      { u: rect.u, v: roundFt(rect.v + d + INT_WALL, 3), du: rect.du, dv: roundFt(rect.dv - d - INT_WALL, 3) },
    ];
  }
  const rem = roundFt(rect.dv - d - INT_WALL, 3);
  return [
    { u: rect.u, v: rect.v, du: rect.du, dv: rem },
    { u: rect.u, v: roundFt(rect.v + rem + INT_WALL, 3), du: rect.du, dv: d },
  ];
}

/**
 * Subdivide a single rental unit into REALISTIC, well-proportioned rooms.
 * Key rules:
 *   - Living Hall always gets a front/corridor-accessible position with bright exterior window.
 *   - Bathrooms are NEVER stretched > 8 ft (always ~4.5–5.5 ft × 6.0–8.0 ft!).
 *   - Kitchens are compact & practical (~6.5–9.5 ft × 7.0–10.5 ft!).
 *   - Deep 1BHK wings automatically add a proper Dining Area + Utility/Sit-out instead of
 *     stretching a bathroom or kitchen to 22 ft!
 */
function subdivideUnitZone(plotGeom, zoneUv, unitSpec, floorIdx, prefs = {}) {
  const pal = getUnitPalette(unitSpec.unitIndex);
  const baseMeta = {
    unitId: unitSpec.unitId,
    unitIndex: unitSpec.unitIndex,
    unitCode: unitSpec.unitCode || unitSpec.unitLabel.replace(/^Unit\s+/i, ''),
    unitLabel: unitSpec.unitLabel,
    unitType: unitSpec.unitType,
    unitColor: pal.border,
  };
  const prefix = `${unitSpec.unitId}`;
  const rooms = [];
  const uType = unitSpec.unitType;
  const aspect = zoneUv.dv / Math.max(1, zoneUv.du); // > 1 means taller (front-to-back) wing
  const isDeepWing = aspect >= 1.35 && zoneUv.du <= 22.0;
  const bathSideLeft = unitSpec.unitIndex % 2 === 0; // mirror left/right units symmetrically!
  const allowBalcony = prefs.wantBalcony !== false;
  const allowUtility = prefs.wantUtility !== false;
  const putLivingAtRear = Boolean(prefs.putLivingAtRear);

  const pushRoom = (rect, localId, name, type, isBedroom = false) => {
    rooms.push(makeRoomUv(plotGeom, rect, {
      ...baseMeta,
      id: `${prefix}_${localId}`,
      name,
      type,
      isBedroom,
    }));
  };

  if (uType === 'studio') {
    if (isDeepWing) {
      // Deep studio: Living/Bed (front) + Kitchen + Bath side-by-side (rear)
      const [mainBand, wetBand] = splitVClamp(zoneUv, zoneUv.dv * 0.64, 10.0, 22.0, true);
      const [kRect, bRect] = splitUClamp(wetBand, 4.8, 4.0, 5.5, bathSideLeft);
      if (bathSideLeft) {
        pushRoom(mainBand, 'living', 'Living / Bed', 'living');
        pushRoom(kRect, 'bath', 'Bath', 'common_bath');
        pushRoom(bRect, 'kitchen', 'Kitchen', 'kitchen');
      } else {
        pushRoom(mainBand, 'living', 'Living / Bed', 'living');
        pushRoom(kRect, 'kitchen', 'Kitchen', 'kitchen');
        pushRoom(bRect, 'bath', 'Bath', 'common_bath');
      }
    } else {
      const [mainBand, wetBand] = splitU(zoneUv, [0.64, 0.36]);
      const [kRect, bRect] = splitV(wetBand, [0.56, 0.44]);
      pushRoom(mainBand, 'living', 'Living / Bed', 'living');
      pushRoom(kRect, 'kitchen', 'Kitchen', 'kitchen');
      pushRoom(bRect, 'bath', 'Bath', 'common_bath');
    }
  } else if (uType === '1bhk') {
    if (isDeepWing && zoneUv.dv >= 28) {
      // Authentic Indian 1BHK apartment wing:
      // Upper floors get a compact front Balcony / Sit-out outside the Living Hall!
      // Front: (Balcony +) Living Hall | Mid: Dining + Kitchen + Common Bath + Utility / Wash | Rear: Master Bed
      let workUv = zoneUv;
      if (allowBalcony && floorIdx >= 1 && zoneUv.dv >= 34) {
        const [balRect, remUv] = splitVClamp(zoneUv, 4.0, 3.5, 4.5, true);
        pushRoom(balRect, 'balcony', 'Balcony', 'open_terrace');
        workUv = remUv;
      }
      const [livBand, midBand, bedBand] = splitV(workUv, [0.34, 0.32, 0.34]);
      pushRoom(livBand, 'living', 'Living Hall', 'living');

      // Mid: split into Dining+Kitchen & Bath+Utility cleanly
      const [topMid, botMid] = splitV(midBand, [0.52, 0.48]);
      const [dinRect, kitRect] = splitUClamp(topMid, topMid.du * 0.46, 6.2, 8.5, !bathSideLeft);
      if (allowUtility) {
        const [bathRect, washRect] = splitUClamp(botMid, 5.0, 4.2, 5.5, bathSideLeft);
        if (bathSideLeft) {
          pushRoom(dinRect, 'dining', 'Dining Area', 'dining');
          pushRoom(kitRect, 'kitchen', 'Kitchen', 'kitchen');
          pushRoom(bathRect, 'bath', 'Common Bath', 'common_bath');
          pushRoom(washRect, 'utility', 'Utility / Wash', 'utility');
        } else {
          pushRoom(dinRect, 'kitchen', 'Kitchen', 'kitchen');
          pushRoom(kitRect, 'dining', 'Dining Area', 'dining');
          pushRoom(bathRect, 'utility', 'Utility / Wash', 'utility');
          pushRoom(washRect, 'bath', 'Common Bath', 'common_bath');
        }
      } else {
        const [bathRect, washRect] = splitUClamp(botMid, 5.0, 4.2, 5.5, bathSideLeft);
        if (bathSideLeft) {
          pushRoom(dinRect, 'dining', 'Dining Area', 'dining');
          pushRoom(kitRect, 'kitchen', 'Kitchen', 'kitchen');
          pushRoom(bathRect, 'bath', 'Common Bath', 'common_bath');
          pushRoom(washRect, 'store', 'Store / Dressing', 'passage');
        } else {
          pushRoom(dinRect, 'kitchen', 'Kitchen', 'kitchen');
          pushRoom(kitRect, 'dining', 'Dining Area', 'dining');
          pushRoom(bathRect, 'store', 'Store / Dressing', 'passage');
          pushRoom(washRect, 'bath', 'Common Bath', 'common_bath');
        }
      }

      pushRoom(bedBand, 'bed1', 'Master Bed', 'master_bedroom', true);
    } else if (isDeepWing) {
      // Compact deep 1BHK (e.g. 15–18 ft × 20–27 ft):
      // Front: Living Hall | Mid: Kitchen + Bath (compact!) | Rear: Bedroom
      const [livBand, wetBand, bedBand] = splitV(zoneUv, [0.34, 0.28, 0.38]);
      pushRoom(livBand, 'living', 'Living Hall', 'living');
      const [a, b] = splitUClamp(wetBand, 5.0, 4.0, 5.5, bathSideLeft);
      if (bathSideLeft) {
        pushRoom(a, 'bath', 'Common Bath', 'common_bath');
        pushRoom(b, 'kitchen', 'Kitchen', 'kitchen');
      } else {
        pushRoom(a, 'kitchen', 'Kitchen', 'kitchen');
        pushRoom(b, 'bath', 'Common Bath', 'common_bath');
      }
      pushRoom(bedBand, 'bed1', 'Bedroom 1', 'master_bedroom', true);
    } else {
      // Wide/square 1BHK (e.g. 22–36 ft × 15–22 ft)
      const [pubBand, privBand] = splitU(zoneUv, [0.54, 0.46]);
      const [livRect, kRect] = splitV(pubBand, [0.60, 0.40]);
      const [bedRect, bRect] = splitVClamp(privBand, 5.5, 4.2, 6.8, false);
      pushRoom(livRect, 'living', 'Living Hall', 'living');
      pushRoom(kRect, 'kitchen', 'Kitchen', 'kitchen');
      pushRoom(bedRect, 'bed1', 'Bedroom 1', 'master_bedroom', true);
      pushRoom(bRect, 'bath', 'Common Bath', 'common_bath');
    }
  } else if (uType === '2bhk') {
    if (isDeepWing) {
      // Authentic Indian 2BHK apartment wing:
      // Upper floors get a compact front Balcony / Sit-out!
      let workUv = zoneUv;
      if (allowBalcony && floorIdx >= 1 && zoneUv.dv >= 38) {
        const [balRect, remUv] = splitVClamp(zoneUv, 4.0, 3.5, 4.5, true);
        pushRoom(balRect, 'balcony', 'Balcony', 'open_terrace');
        workUv = remUv;
      }
      const [rLiv, rWet, rBed2, rMaster] = splitV(workUv, [0.27, 0.21, 0.25, 0.27]);
      pushRoom(rLiv, 'living', 'Living Hall', 'living');
      const [wA, wB] = splitUClamp(rWet, 5.0, 4.2, 5.5, bathSideLeft);
      if (bathSideLeft) {
        pushRoom(wA, 'bath', 'Common Bath', 'common_bath');
        pushRoom(wB, 'kitchen', 'Kitchen', 'kitchen');
      } else {
        pushRoom(wA, 'kitchen', 'Kitchen', 'kitchen');
        pushRoom(wB, 'bath', 'Common Bath', 'common_bath');
      }
      pushRoom(rBed2, 'bed2', 'Bedroom 2', 'other_bedroom', true);
      const [mA, mB] = splitUClamp(rMaster, 5.0, 4.2, 5.5, bathSideLeft);
      if (bathSideLeft) {
        pushRoom(mA, 'att_bath', 'Att. Bath', 'attached_bath');
        pushRoom(mB, 'bed1', 'Master Bed', 'master_bedroom', true);
      } else {
        pushRoom(mA, 'bed1', 'Master Bed', 'master_bedroom', true);
        pushRoom(mB, 'att_bath', 'Att. Bath', 'attached_bath');
      }
    } else {
      // Wide/square 2BHK (flip pubBand to rear edge touching pathway when putLivingAtRear!)
      const [firstBand, secondBand] = splitV(zoneUv, putLivingAtRear ? [0.54, 0.46] : [0.46, 0.54]);
      const pubBand = putLivingAtRear ? secondBand : firstBand;
      const privBand = putLivingAtRear ? firstBand : secondBand;
      const [livRect, kRect] = splitUClamp(pubBand, pubBand.du * 0.34, 7.0, 10.5, false);
      pushRoom(livRect, 'living', 'Living Hall', 'living');
      pushRoom(kRect, 'kitchen', 'Kitchen', 'kitchen');
      const [mSuite, b2Suite] = splitU(privBand, [0.52, 0.48]);
      if (putLivingAtRear) {
        // Put compact baths at the outer top edge (first 4.5–5.5 ft), spacious bedrooms below!
        const [mBath, mBed] = splitVClamp(mSuite, 5.0, 4.2, 5.8, true);
        const [cBath, b2] = splitVClamp(b2Suite, 5.0, 4.2, 5.8, true);
        pushRoom(mBath, 'att_bath', 'Att. Bath', 'attached_bath');
        pushRoom(mBed, 'bed1', 'Master Bed', 'master_bedroom', true);
        pushRoom(cBath, 'bath', 'Common Bath', 'common_bath');
        pushRoom(b2, 'bed2', 'Bedroom 2', 'other_bedroom', true);
      } else {
        // Put spacious bedrooms first, compact baths (4.2–5.8 ft) at the bottom edge!
        const [mBed, mBath] = splitVClamp(mSuite, 5.0, 4.2, 5.8, false);
        const [b2, cBath] = splitVClamp(b2Suite, 5.0, 4.2, 5.8, false);
        pushRoom(mBed, 'bed1', 'Master Bed', 'master_bedroom', true);
        pushRoom(mBath, 'att_bath', 'Att. Bath', 'attached_bath');
        pushRoom(b2, 'bed2', 'Bedroom 2', 'other_bedroom', true);
        pushRoom(cBath, 'bath', 'Common Bath', 'common_bath');
      }
    }
  } else {
    // 3BHK: Living & Dining + Kitchen | Master Bed + Att. Bath + Bedroom 2 | Bedroom 3 + Common Bath
    const [pubBand, midBand, rearBand] = splitV(zoneUv, [0.34, 0.34, 0.32]);
    const [livRect, kRect] = splitUClamp(pubBand, pubBand.du * 0.34, 7.5, 11.0, false);
    const [mSuite, b2Rect] = splitU(midBand, [0.54, 0.46]);
    const [mBath, mBed] = splitUClamp(mSuite, 5.0, 4.2, 5.5, true);
    const [b3Rect, cBath] = splitUClamp(rearBand, 5.0, 4.2, 5.5, false);
    pushRoom(livRect, 'living', 'Living & Dining', 'living');
    pushRoom(kRect, 'kitchen', 'Kitchen', 'kitchen');
    pushRoom(mBed, 'bed1', 'Master Bed', 'master_bedroom', true);
    pushRoom(mBath, 'att_bath', 'Att. Bath', 'attached_bath');
    pushRoom(b2Rect, 'bed2', 'Bedroom 2', 'other_bedroom', true);
    pushRoom(b3Rect, 'bed3', 'Bedroom 3', 'other_bedroom', true);
    pushRoom(cBath, 'bath', 'Common Bath', 'common_bath');
  }

  const worldBounds = uvToWorldRect(
    zoneUv.u,
    zoneUv.v,
    zoneUv.du,
    zoneUv.dv,
    plotGeom.plotWidth,
    plotGeom.plotLength,
    plotGeom.facing
  );

  return {
    unitId: unitSpec.unitId,
    unitIndex: unitSpec.unitIndex,
    unitCode: unitSpec.unitCode || unitSpec.unitLabel.replace(/^Unit\s+/i, ''),
    unitLabel: unitSpec.unitLabel,
    unitType: unitSpec.unitType,
    typeLabel: getUnitTypeLabel(unitSpec.unitType),
    floorIndex: floorIdx,
    palette: pal,
    uvRect: zoneUv,
    worldBounds,
    carpetAreaSqFt: roundFt(rooms.reduce((s, r) => s + r.w * r.h, 0), 1),
    grossAreaSqFt: roundFt(zoneUv.du * zoneUv.dv, 1),
    rooms,
  };
}

function makeDoorOnWall(id, wall, width, opts = {}) {
  const w = Math.min(roundFt(width, 3), Math.max(2.0, wall.length - 0.35));
  const offset = roundFt((wall.length - w) / 2, 3);
  if (wall.orientation === 'h') {
    const x0 = roundFt(wall.x0 + offset, 3);
    const x1 = roundFt(x0 + w, 3);
    return {
      id, wallId: wall.id, roomA: wall.roomA, roomB: wall.roomB,
      kind: opts.kind || 'door', orientation: 'h',
      x: x0, xEnd: x1, x0, x1, y: wall.y0, yEnd: wall.y1, y0: wall.y0, y1: wall.y1,
      width: w, swingDir: opts.swingDir || 'south', hingeAtStart: true,
      isMainEntrance: Boolean(opts.isMainEntrance), isUnitEntry: Boolean(opts.isUnitEntry),
      unitId: opts.unitId || null, unitEntryLabel: opts.unitEntryLabel || null,
    };
  }
  const y0 = roundFt(wall.y0 + offset, 3);
  const y1 = roundFt(y0 + w, 3);
  return {
    id, wallId: wall.id, roomA: wall.roomA, roomB: wall.roomB,
    kind: opts.kind || 'door', orientation: 'v',
    x: wall.x0, xEnd: wall.x1, x0: wall.x0, x1: wall.x1, y: y0, yEnd: y1, y0, y1,
    width: w, swingDir: opts.swingDir || 'east', hingeAtStart: true,
    isMainEntrance: Boolean(opts.isMainEntrance), isUnitEntry: Boolean(opts.isUnitEntry),
    unitId: opts.unitId || null, unitEntryLabel: opts.unitEntryLabel || null,
  };
}

function makeExtDoorOnWall(id, wall, width, opts = {}) {
  const w = Math.min(roundFt(width, 3), Math.max(2.6, wall.length - 0.5));
  const offset = roundFt((wall.length - w) / 2, 3);
  if (wall.orientation === 'h') {
    const x0 = roundFt(wall.x0 + offset, 3);
    const x1 = roundFt(x0 + w, 3);
    const y0 = wall.side === 'north' ? roundFt(wall.y0 - EXT_WALL, 3) : wall.y0;
    const y1 = roundFt(y0 + EXT_WALL, 3);
    return {
      id, wallId: wall.id, roomA: wall.roomId, roomB: 'outside',
      kind: 'door', side: wall.side, orientation: 'h',
      x: x0, xEnd: x1, x0, x1, y: y0, yEnd: y1, y0, y1,
      width: w, swingDir: wall.side === 'north' ? 'south' : 'north', hingeAtStart: true,
      isMainEntrance: Boolean(opts.isMainEntrance), isUnitEntry: Boolean(opts.isUnitEntry),
      unitId: opts.unitId || null, unitEntryLabel: opts.unitEntryLabel || null,
    };
  }
  const y0 = roundFt(wall.y0 + offset, 3);
  const y1 = roundFt(y0 + w, 3);
  const x0 = wall.side === 'west' ? roundFt(wall.x0 - EXT_WALL, 3) : wall.x0;
  const x1 = roundFt(x0 + EXT_WALL, 3);
  return {
    id, wallId: wall.id, roomA: wall.roomId, roomB: 'outside',
    kind: 'door', side: wall.side, orientation: 'v',
    x: x0, xEnd: x1, x0, x1, y: y0, yEnd: y1, y0, y1,
    width: w, swingDir: wall.side === 'west' ? 'east' : 'west', hingeAtStart: true,
    isMainEntrance: Boolean(opts.isMainEntrance), isUnitEntry: Boolean(opts.isUnitEntry),
    unitId: opts.unitId || null, unitEntryLabel: opts.unitEntryLabel || null,
  };
}

function buildRentalFloorConnectivity(floorPlan, plotGeom, input, externalStair) {
  const { internalWalls, externalWalls } = extractFloorWalls(floorPlan.rooms, plotGeom.innerRect);
  const roomsById = new Map(floorPlan.rooms.map((r) => [r.id, r]));
  const doors = [];
  let doorSeq = 1;
  const connectedPairs = new Set();

  const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const addDoor = (wall, width, opts = {}) => {
    const pk = pairKey(wall.roomA, wall.roomB);
    if (connectedPairs.has(pk)) return false;
    connectedPairs.add(pk);
    doors.push(makeDoorOnWall(`rdoor_${doorSeq++}`, wall, width, opts));
    return true;
  };

  for (const w of internalWalls) {
    const a = roomsById.get(w.roomA);
    const b = roomsById.get(w.roomB);
    if (a?.unitId && b?.unitId && a.unitId !== b.unitId) w.isUnitBoundary = true;
    else if ((a?.unitId && b?.isCommon) || (b?.unitId && a?.isCommon)) w.isUnitBoundary = true;
  }

  // Common stair <-> corridor / lobby
  const stairRoom = floorPlan.rooms.find((r) => r.type === 'staircase');
  if (stairRoom) {
    for (const w of internalWalls) {
      const a = roomsById.get(w.roomA);
      const b = roomsById.get(w.roomB);
      if ((a?.id === stairRoom.id && b?.type === 'passage') || (b?.id === stairRoom.id && a?.type === 'passage')) {
        if (w.length >= 2.6) addDoor(w, Math.min(3.5, w.length - 0.4), { kind: 'open_arch' });
      }
    }
  }

  // Common lift <-> corridor / lobby (when Lift enabled)
  const liftRoom = floorPlan.rooms.find((r) => r.type === 'lift');
  if (liftRoom) {
    for (const w of internalWalls) {
      const a = roomsById.get(w.roomA);
      const b = roomsById.get(w.roomB);
      if ((a?.id === liftRoom.id && b?.type === 'passage') || (b?.id === liftRoom.id && a?.type === 'passage')) {
        if (w.length >= 2.6) addDoor(w, Math.min(3.0, w.length - 0.35), { kind: 'door', unitEntryLabel: 'LIFT' });
      }
    }
  }

  // Connect adjacent common corridor segments seamlessly
  for (const w of internalWalls) {
    const a = roomsById.get(w.roomA);
    const b = roomsById.get(w.roomB);
    if (a?.isCommon && b?.isCommon && a.type === 'passage' && b.type === 'passage' && w.length >= 2.8) {
      addDoor(w, Math.min(3.5, w.length - 0.3), { kind: 'open_arch' });
    }
  }

  // Ground floor main building entrance:
  // Only place a common front door when NOT using (external_common stair + separate unit entrances)
  // — otherwise Unit 1 & Unit 2 each have their own direct road-facing house door with NO pointless middle door!
  let mainEntrance = null;
  const skipCommonMiddleDoor = input.stairConfig === 'external_common' && input.entranceConfig === 'separate';
  if (floorPlan.floorIndex === 0) {
    if (!skipCommonMiddleDoor) {
      const frontWalls = externalWalls.filter((w) => w.side === plotGeom.facing);
      const commonFront = frontWalls.find((w) => {
        const r = roomsById.get(w.roomId);
        return r?.isCommon && (r.type === 'passage' || r.type === 'staircase') && w.length >= 3.0;
      });
      if (commonFront) {
        mainEntrance = makeExtDoorOnWall(`rdoor_${doorSeq++}`, commonFront, Math.min(3.75, commonFront.length - 0.4), {
          isMainEntrance: true,
          unitEntryLabel: input.entranceConfig === 'separate' ? 'STAIR' : 'ENTRY',
        });
        doors.push(mainEntrance);
      }
    }
  } else if (externalStair?.sharedEdge) {
    // Upper floor exterior door MUST sit STRICTLY inside the exact overlap with externalStair.sharedEdge
    // so climbing the staircase ALWAYS leads straight through the door (NEVER a floating door in thin air!).
    const se = externalStair.sharedEdge;
    let bestWall = null;
    let bestOv = null;
    for (const w of externalWalls) {
      if (w.side !== se.side) continue;
      const r = roomsById.get(w.roomId);
      const w0 = w.orientation === 'h' ? w.x0 : w.y0;
      const w1 = w.orientation === 'h' ? w.x1 : w.y1;
      const ov = intervalOverlap(w0, w1, se.start, se.end);
      if (!ov || ov[1] - ov[0] < 2.6) continue;
      // Prefer a common corridor wall when available, otherwise any room (e.g. balcony/living) directly behind the stair landing
      if (r?.isCommon) {
        bestWall = w;
        bestOv = ov;
        break;
      }
      if (!bestWall || (ov[1] - ov[0]) > (bestOv[1] - bestOv[0])) {
        bestWall = w;
        bestOv = ov;
      }
    }
    if (bestWall && bestOv) {
      const ovLen = bestOv[1] - bestOv[0];
      const dWidth = Math.min(3.2, ovLen - 0.4);
      const dStart = roundFt(bestOv[0] + (ovLen - dWidth) / 2, 3);
      const clippedWall = bestWall.orientation === 'h'
        ? { ...bestWall, x0: dStart, x1: roundFt(dStart + dWidth, 3), length: dWidth }
        : { ...bestWall, y0: dStart, y1: roundFt(dStart + dWidth, 3), length: dWidth };
      const d = makeExtDoorOnWall(`rdoor_${doorSeq++}`, clippedWall, dWidth, {
        isMainEntrance: true,
        unitEntryLabel: 'LOBBY',
      });
      doors.push(d);
      mainEntrance = d;
    }
  }

  // Per-unit entrance + internal doors
  for (const unit of floorPlan.units || []) {
    const unitRooms = unit.rooms;
    const unitLiving = unitRooms.find((r) => r.type === 'living') || unitRooms[0];
    let unitHasEntry = false;

    const unitCode = unit.unitCode || `U${unit.unitIndex + 1}`;
    if (floorPlan.floorIndex === 0 && input.entranceConfig === 'separate') {
      const roadWall = externalWalls.find((w) => w.side === plotGeom.facing && w.roomId === unitLiving.id && w.length >= 3.2);
      if (roadWall) {
        const d = makeExtDoorOnWall(`rdoor_${doorSeq++}`, roadWall, Math.min(3.25, roadWall.length - 0.6), {
          isUnitEntry: true,
          isMainEntrance: !mainEntrance,
          unitId: unit.unitId,
          unitEntryLabel: `${unitCode} ENTRY`,
        });
        doors.push(d);
        if (!mainEntrance) mainEntrance = d;
        unitHasEntry = true;
      }
    }

    // Allow non-bathroom preferred entry; only fall back if strictly needed
    if (!unitHasEntry) {
      const rankEntryRoom = (r) => {
        if (!r) return -1;
        if (r.type === 'living') return 5;
        if (r.type === 'dining') return 4;
        if (r.type === 'open_terrace') return 3;
        if (r.isBedroom) return 2;
        if (r.type === 'kitchen' || r.type === 'utility') return 1;
        return 0; // avoid bathroom doors, keep as last-resort only for compact rear_common
      };
      const entryWalls = internalWalls
        .filter((w) => {
          const a = roomsById.get(w.roomA);
          const b = roomsById.get(w.roomB);
          const unitRoom = a?.unitId === unit.unitId ? a : b?.unitId === unit.unitId ? b : null;
          const isPair = ((a?.unitId === unit.unitId && b?.isCommon) || (b?.unitId === unit.unitId && a?.isCommon));
          return isPair && rankEntryRoom(unitRoom) >= 0 && w.length >= 2.4;
        })
        .sort((w1, w2) => {
          const r1 = roomsById.get(w1.roomA)?.unitId === unit.unitId ? roomsById.get(w1.roomA) : roomsById.get(w1.roomB);
          const r2 = roomsById.get(w2.roomA)?.unitId === unit.unitId ? roomsById.get(w2.roomA) : roomsById.get(w2.roomB);
          const diff = rankEntryRoom(r2) - rankEntryRoom(r1);
          if (diff !== 0) return diff;
          return w2.length - w1.length;
        });
      if (entryWalls.length > 0) {
        addDoor(entryWalls[0], Math.min(3.25, entryWalls[0].length - 0.35), {
          isUnitEntry: true,
          unitId: unit.unitId,
          unitEntryLabel: `${unitCode} ENTRY`,
        });
        unitHasEntry = true;
      }
    }

    const intraWalls = internalWalls.filter((w) => {
      const a = roomsById.get(w.roomA);
      const b = roomsById.get(w.roomB);
      return a?.unitId === unit.unitId && b?.unitId === unit.unitId && w.length >= 2.2;
    });

    for (const w of intraWalls) {
      const a = roomsById.get(w.roomA);
      const b = roomsById.get(w.roomB);
      const types = new Set([a.type, b.type]);
      if (types.has('living') && (types.has('dining') || types.has('kitchen'))) {
        addDoor(w, Math.min(3.2, w.length - 0.3), { kind: 'open_arch' });
      } else if (types.has('dining') && types.has('kitchen')) {
        addDoor(w, Math.min(3.0, w.length - 0.3), { kind: 'open_arch' });
      } else if (types.has('master_bedroom') && types.has('attached_bath')) {
        addDoor(w, Math.min(2.5, w.length - 0.3));
      } else if ((types.has('living') || types.has('dining')) && (types.has('master_bedroom') || types.has('other_bedroom'))) {
        addDoor(w, Math.min(2.75, w.length - 0.3));
      }
    }

    // BFS guarantee: every room in this unit is reachable from Living
    const adj = new Map(unitRooms.map((r) => [r.id, new Set()]));
    for (const d of doors) {
      if (adj.has(d.roomA) && adj.has(d.roomB)) {
        adj.get(d.roomA).add(d.roomB);
        adj.get(d.roomB).add(d.roomA);
      }
    }
    const getReachable = () => {
      const seen = new Set([unitLiving.id]);
      const q = [unitLiving.id];
      while (q.length) {
        const cur = q.shift();
        for (const nxt of adj.get(cur) || []) {
          if (!seen.has(nxt)) {
            seen.add(nxt);
            q.push(nxt);
          }
        }
      }
      return seen;
    };
    for (let iter = 0; iter < unitRooms.length + 2; iter++) {
      const reachable = getReachable();
      const missing = unitRooms.filter((r) => !reachable.has(r.id));
      if (missing.length === 0) break;
      let added = false;
      for (const mr of missing) {
        const cand = intraWalls
          .filter((w) => {
            const other = w.roomA === mr.id ? w.roomB : w.roomB === mr.id ? w.roomA : null;
            return other && reachable.has(other);
          })
          .sort((w1, w2) => w2.length - w1.length)[0];
        if (cand) {
          const isBath = mr.type === 'attached_bath' || mr.type === 'common_bath';
          addDoor(cand, Math.min(isBath ? 2.4 : 2.75, cand.length - 0.3));
          adj.get(cand.roomA).add(cand.roomB);
          adj.get(cand.roomB).add(cand.roomA);
          added = true;
          break;
        }
      }
      if (!added) break;
    }

    unit.hasEntrance = unitHasEntry;
  }

  return { internalWalls, externalWalls, doors, mainEntrance };
}

/**
 * Partition a floor using REAL apartment central-spine architecture:
 *   - 2 units (side-by-side wings): [Left Unit] | [Central Corridor] | [Right Unit]
 *     -> BOTH units get bright front road-facing Living Room windows!
 *   - 4 units: 2 front + 2 rear flanking the central corridor!
 *   - 1 unit: full floor zone cleanly beside staircase/lobby.
 */
function buildFloorRoomsAndUnits(plotGeom, floorCfg, innerUv, input, variantSpec, externalStair) {
  const fi = floorCfg.floorIndex;
  const { plotWidth, plotLength, facing, stairConfig } = input;
  const extStairActive = stairConfig === 'external_common';
  const useLift = Boolean(input.hasLift) && input.floorCount > 1;
  const corrW = useLift ? Math.max(variantSpec.corridorWidth ?? RENTAL_PLOT_LIMITS.minCorridorWidth, 4.25) : (variantSpec.corridorWidth ?? RENTAL_PLOT_LIMITS.minCorridorWidth);
  const nUnits = floorCfg.units.length;
  const rooms = [];
  const units = [];
  const prefs = {
    wantBalcony: input.wantBalcony,
    preferAttachedBath: input.preferAttachedBath,
    wantUtility: input.wantUtility,
  };

  const stairW = clamp(innerUv.du * 0.23, RENTAL_PLOT_LIMITS.minInternalStairWidth, 9.0);
  const stairD = clamp(innerUv.dv * 0.26, RENTAL_PLOT_LIMITS.minInternalStairDepth, 12.0);

  // Case A0: Ground-only building with separate unit entrances -> NO wasted dead central corridor!
  // Each unit gets direct road-facing house access + full generous room width!
  if (extStairActive && input.floorCount === 1 && input.entranceConfig === 'separate' && nUnits === 2) {
    const weights = [UNIT_TYPE_SPECS[floorCfg.units[0].unitType].weight, UNIT_TYPE_SPECS[floorCfg.units[1].unitType].weight];
    const [leftZone, rightZone] = splitU(innerUv, weights);
    if (leftZone.du < 9.5 || rightZone.du < 9.5) return null;
    const u0 = subdivideUnitZone(plotGeom, leftZone, floorCfg.units[0], fi, prefs);
    const u1 = subdivideUnitZone(plotGeom, rightZone, floorCfg.units[1], fi, prefs);
    return { rooms: [...u0.rooms, ...u1.rooms], units: [u0, u1] };
  }

  // Case A: Authentic Indian Front-House + Back-House with LEFT-SIDE walkthrough (ZERO middle corridor!)
  //   - Side walkthrough runs along the LEFT edge directly beside the flush external staircase.
  //   - Front House (A1/B1) gets a direct FRONT entrance (facing the road on Ground Floor) or side corner entrance.
  //   - Back House (A2/B2) gets a direct SIDE entrance off the left-side walkthrough.
  //   - Solid demising wall directly separates Front House and Back House (no middle corridor!).
  if (extStairActive && (nUnits === 2 || nUnits === 4) && variantSpec.unitLayout !== 'front_rear') {
    const netDepth = innerUv.dv - INT_WALL;
    const weights = nUnits === 2
      ? [UNIT_TYPE_SPECS[floorCfg.units[0].unitType].weight, UNIT_TYPE_SPECS[floorCfg.units[1].unitType].weight]
      : [
          UNIT_TYPE_SPECS[floorCfg.units[0].unitType].weight + UNIT_TYPE_SPECS[floorCfg.units[1].unitType].weight,
          UNIT_TYPE_SPECS[floorCfg.units[2].unitType].weight + UNIT_TYPE_SPECS[floorCfg.units[3].unitType].weight,
        ];
    const frontDv = roundFt(clamp(netDepth * (weights[0] / (weights[0] + weights[1])), 12.0, netDepth - 12.0), 3);
    const backDv = roundFt(netDepth - frontDv, 3);
    if (frontDv < 11.0 || backDv < 11.0) return null;

    const unitU = roundFt(innerUv.u + corrW + INT_WALL, 3);
    const unitDu = roundFt(innerUv.du - corrW - INT_WALL, 3);
    if (unitDu < 11.0) return null;

    // Left-side walkthrough (with aligned Lift tucked at the rear end when Lift is enabled)
    if (useLift && innerUv.dv >= 18) {
      const liftD = 5.25;
      const walkDv = roundFt(innerUv.dv - liftD - INT_WALL, 3);
      rooms.push(makeRoomUv(plotGeom, { u: innerUv.u, v: innerUv.v, du: corrW, dv: walkDv }, {
        id: `f${fi}_corridor`,
        name: 'Side Walkthrough',
        type: 'passage',
        isCommon: true,
      }));
      rooms.push(makeRoomUv(plotGeom, { u: innerUv.u, v: roundFt(innerUv.v + walkDv + INT_WALL, 3), du: corrW, dv: liftD }, {
        id: `f${fi}_lift`,
        name: 'Lift',
        type: 'lift',
        isCommon: true,
      }));
    } else {
      rooms.push(makeRoomUv(plotGeom, { u: innerUv.u, v: innerUv.v, du: corrW, dv: innerUv.dv }, {
        id: `f${fi}_corridor`,
        name: 'Side Walkthrough',
        type: 'passage',
        isCommon: true,
      }));
    }

    const frontZone = { u: unitU, v: innerUv.v, du: unitDu, dv: frontDv };
    const backZone = { u: unitU, v: roundFt(innerUv.v + frontDv + INT_WALL, 3), du: unitDu, dv: backDv };

    if (nUnits === 2) {
      const u0 = subdivideUnitZone(plotGeom, frontZone, floorCfg.units[0], fi, prefs);
      const u1 = subdivideUnitZone(plotGeom, backZone, floorCfg.units[1], fi, prefs);
      units.push(u0, u1);
      rooms.push(...u0.rooms, ...u1.rooms);
    } else {
      const [f0, f1] = splitU(frontZone, [UNIT_TYPE_SPECS[floorCfg.units[0].unitType].weight, UNIT_TYPE_SPECS[floorCfg.units[1].unitType].weight]);
      const [b0, b1] = splitU(backZone, [UNIT_TYPE_SPECS[floorCfg.units[2].unitType].weight, UNIT_TYPE_SPECS[floorCfg.units[3].unitType].weight]);
      const zones = [f0, f1, b0, b1];
      for (let i = 0; i < 4; i++) {
        const uObj = subdivideUnitZone(plotGeom, zones[i], floorCfg.units[i], fi, prefs);
        units.push(uObj);
        rooms.push(...uObj.rooms);
      }
    }
    return { rooms, units };
  }

  // Case B: Internal / Rear Staircase OR 1 / 3 units — keep front facade bright!
  let unitZoneUv;
  if (extStairActive) {
    // 1 or 3 units with external stair: compact central/side entry lobby + horizontal corridor behind front row or direct
    if (nUnits === 1) {
      const corrRect = { u: innerUv.u, v: innerUv.v, du: Math.min(innerUv.du, 11.0), dv: corrW };
      const remFront = roundFt(innerUv.du - corrRect.du - INT_WALL, 3);
      rooms.push(makeRoomUv(plotGeom, corrRect, {
        id: `f${fi}_corridor`,
        name: 'Entrance Lobby',
        type: 'passage',
        isCommon: true,
      }));
      unitZoneUv = {
        u: innerUv.u,
        v: roundFt(innerUv.v + corrW + INT_WALL, 3),
        du: innerUv.du,
        dv: roundFt(innerUv.dv - corrW - INT_WALL, 3),
      };
      if (remFront > 6) {
        // Don't leave empty dead strip across front — expand lobby nicely!
        rooms[0] = makeRoomUv(plotGeom, { u: innerUv.u, v: innerUv.v, du: innerUv.du, dv: corrW }, {
          id: `f${fi}_corridor`,
          name: 'Entrance Lobby',
          type: 'passage',
          isCommon: true,
        });
      }
    } else {
      const corrRect = { u: innerUv.u, v: innerUv.v, du: innerUv.du, dv: corrW };
      rooms.push(makeRoomUv(plotGeom, corrRect, {
        id: `f${fi}_corridor`,
        name: 'Common Corridor',
        type: 'passage',
        isCommon: true,
      }));
      unitZoneUv = {
        u: innerUv.u,
        v: roundFt(innerUv.v + corrW + INT_WALL, 3),
        du: innerUv.du,
        dv: roundFt(innerUv.dv - corrW - INT_WALL, 3),
      };
    }
  } else if (stairConfig === 'rear_common') {
    const stairUv = {
      u: roundFt(innerUv.u + innerUv.du - stairW, 3),
      v: roundFt(innerUv.v + innerUv.dv - stairD, 3),
      du: stairW,
      dv: stairD,
    };
    const stairWorld = uvToWorldRect(stairUv.u, stairUv.v, stairUv.du, stairUv.dv, plotWidth, plotLength, facing);
    rooms.push(makeRoomUv(plotGeom, stairUv, {
      id: `f${fi}_stair`,
      name: 'Common Staircase',
      type: 'staircase',
      isCommon: true,
      stairInfo: buildInternalStairInfo(stairWorld, facing),
    }));
    const corrV = roundFt(innerUv.v + innerUv.dv - stairD - INT_WALL - corrW, 3);
    const corrUv = { u: innerUv.u, v: corrV, du: innerUv.du, dv: corrW };
    rooms.push(makeRoomUv(plotGeom, corrUv, {
      id: `f${fi}_corridor`,
      name: 'Common Corridor',
      type: 'passage',
      isCommon: true,
    }));
    unitZoneUv = {
      u: innerUv.u,
      v: innerUv.v,
      du: innerUv.du,
      dv: roundFt(corrV - INT_WALL - innerUv.v, 3),
    };
  } else {
    // internal_common: put stair core + central vertical corridor between left/right units
    // so BOTH units sit along the bright front road-facing wall!
    const stairLeft = variantSpec.stairSide !== 'right';
    if (nUnits === 2 && variantSpec.unitLayout !== 'front_rear') {
      const stairUv = {
        u: roundFt(innerUv.u + (innerUv.du - stairW) / 2, 3),
        v: innerUv.v,
        du: stairW,
        dv: stairD,
      };
      const stairWorld = uvToWorldRect(stairUv.u, stairUv.v, stairUv.du, stairUv.dv, plotWidth, plotLength, facing);
      rooms.push(makeRoomUv(plotGeom, stairUv, {
        id: `f${fi}_stair`,
        name: 'Common Staircase',
        type: 'staircase',
        isCommon: true,
        stairInfo: buildInternalStairInfo(stairWorld, facing),
      }));
      const corrUv = {
        u: roundFt(stairUv.u + (stairW - corrW) / 2, 3),
        v: roundFt(innerUv.v + stairD + INT_WALL, 3),
        du: corrW,
        dv: roundFt(innerUv.dv - stairD - INT_WALL, 3),
      };
      rooms.push(makeRoomUv(plotGeom, corrUv, {
        id: `f${fi}_corridor`,
        name: 'Common Corridor',
        type: 'passage',
        isCommon: true,
      }));
      const leftDu = roundFt(stairUv.u - INT_WALL - innerUv.u, 3);
      const rightU = roundFt(stairUv.u + stairW + INT_WALL, 3);
      const rightDu = roundFt(innerUv.u + innerUv.du - rightU, 3);
      if (leftDu >= 10 && rightDu >= 10) {
        const u0 = subdivideUnitZone(plotGeom, { u: innerUv.u, v: innerUv.v, du: leftDu, dv: innerUv.dv }, floorCfg.units[0], fi);
        const u1 = subdivideUnitZone(plotGeom, { u: rightU, v: innerUv.v, du: rightDu, dv: innerUv.dv }, floorCfg.units[1], fi);
        units.push(u0, u1);
        rooms.push(...u0.rooms, ...u1.rooms);
        return { rooms, units };
      }
      // Fallback if frontage too narrow for central stair between 2 units
      rooms.length = 0;
    }

    const stairUv = {
      u: stairLeft ? innerUv.u : roundFt(innerUv.u + innerUv.du - stairW, 3),
      v: innerUv.v,
      du: stairW,
      dv: stairD,
    };
    const stairWorld = uvToWorldRect(stairUv.u, stairUv.v, stairUv.du, stairUv.dv, plotWidth, plotLength, facing);
    rooms.push(makeRoomUv(plotGeom, stairUv, {
      id: `f${fi}_stair`,
      name: 'Common Staircase',
      type: 'staircase',
      isCommon: true,
      stairInfo: buildInternalStairInfo(stairWorld, facing),
    }));
    const lobbyUv = {
      u: stairLeft ? roundFt(innerUv.u + stairW + INT_WALL, 3) : innerUv.u,
      v: innerUv.v,
      du: roundFt(innerUv.du - stairW - INT_WALL, 3),
      dv: stairD,
    };
    const corrV = roundFt(innerUv.v + stairD + INT_WALL, 3);
    const corrUv = { u: innerUv.u, v: corrV, du: innerUv.du, dv: corrW };
    rooms.push(makeRoomUv(plotGeom, lobbyUv, {
      id: `f${fi}_lobby`,
      name: 'Entrance Lobby',
      type: 'passage',
      isCommon: true,
    }));
    rooms.push(makeRoomUv(plotGeom, corrUv, {
      id: `f${fi}_corridor`,
      name: 'Common Corridor',
      type: 'passage',
      isCommon: true,
    }));
    unitZoneUv = {
      u: innerUv.u,
      v: roundFt(corrV + corrW + INT_WALL, 3),
      du: innerUv.du,
      dv: roundFt(innerUv.v + innerUv.dv - (corrV + corrW + INT_WALL), 3),
    };
  }

  if (unitZoneUv.du < 9 || unitZoneUv.dv < 10) return null;

  const weights = floorCfg.units.map((u) => UNIT_TYPE_SPECS[u.unitType].weight);
  let unitRects;
  if (nUnits === 1) {
    unitRects = [unitZoneUv];
  } else if (nUnits === 2) {
    unitRects = variantSpec.unitLayout === 'front_rear'
      ? splitV(unitZoneUv, weights)
      : splitU(unitZoneUv, weights);
  } else if (nUnits === 3) {
    const [row0, row1] = splitV(unitZoneUv, [weights[0] + weights[1], weights[2]]);
    const [u0, u1] = splitU(row0, [weights[0], weights[1]]);
    unitRects = [u0, u1, row1];
  } else {
    const [row0, row1] = splitV(unitZoneUv, [weights[0] + weights[1], weights[2] + weights[3]]);
    const [u0, u1] = splitU(row0, [weights[0], weights[1]]);
    const [u2, u3] = splitU(row1, [weights[2], weights[3]]);
    unitRects = [u0, u1, u2, u3];
  }

  for (let u = 0; u < nUnits; u++) {
    const uZone = unitRects[u];
    if (!uZone || uZone.du < 8 || uZone.dv < 8) return null;
    const unitObj = subdivideUnitZone(plotGeom, uZone, floorCfg.units[u], fi, prefs);
    units.push(unitObj);
    rooms.push(...unitObj.rooms);
  }

  return { rooms, units };
}

function buildRentalCandidate(input, variantSpec) {
  const { plotWidth, plotLength, facing, stairConfig, parking } = input;
  const extStairActive = stairConfig === 'external_common';

  const minSide = variantSpec.sideSetback ?? RENTAL_PLOT_LIMITS.minSideSetback;
  const minRear = variantSpec.rearSetback ?? RENTAL_PLOT_LIMITS.minRearSetback;
  const stairDepthOut = extStairActive ? RENTAL_PLOT_LIMITS.minExternalStairDepth : 0;

  // In Indian apartment construction, the external common staircase sits FLUSH against the building wall
  // with ZERO wasted dead gap outside the staircase footprint!
  const canPlaceLeftSide = extStairActive && (plotWidth - stairDepthOut - minSide - 2 * EXT_WALL) >= 25.5;
  const sideU0 = canPlaceLeftSide ? roundFt(stairDepthOut, 2) : minSide;
  const frontSetback = extStairActive
    ? (canPlaceLeftSide ? (parking === 'bike' ? 4.0 : 5.5) : roundFt(stairDepthOut, 2))
    : variantSpec.frontSetback ?? (parking === 'bike' ? 4.0 : 5.5);

  const plotGeom = buildPlotGeometry(input, {
    front: frontSetback,
    rear: minRear,
    sideU0,
    sideU1: minSide,
  });

  if (!plotGeom.envelopeValid) return null;

  const innerUv = plotGeom.innerUv;

  // External staircase: LEFT SIDE wall, aligned directly with the horizontal pathway between Front & Back houses!
  let externalStair = null;
  if (extStairActive) {
    if (canPlaceLeftSide) {
      const attachSide = plotGeom.sides.sideU0;
      const sw = Math.min(11.0, Math.max(9.0, plotGeom.outerUv.dv - 2.0));
      const midV = roundFt(innerUv.v + innerUv.dv * 0.5, 2);
      const startV = roundFt(clamp(midV - sw / 2, plotGeom.outerUv.v, plotGeom.outerUv.v + plotGeom.outerUv.dv - sw), 2);
      const stairUv = { u: plotGeom.outerUv.u - stairDepthOut, v: startV, du: stairDepthOut, dv: sw };
      const stairWorld = uvToWorldRect(stairUv.u, stairUv.v, stairUv.du, stairUv.dv, plotWidth, plotLength, facing);
      const startAlong = (attachSide === 'north' || attachSide === 'south') ? stairWorld.x : stairWorld.y;
      externalStair = buildExternalStaircase(plotGeom, attachSide, startAlong, sw, stairDepthOut, 'side');
    } else {
      const sw = Math.min(11.0, Math.max(9.0, plotGeom.outerUv.du - 2.0));
      // Place at the left edge (u = outerUv.u), NEVER centered across the front facade!
      const startU = roundFt(plotGeom.outerUv.u, 2);
      const stairUv = { u: startU, v: plotGeom.outerUv.v - stairDepthOut, du: sw, dv: stairDepthOut };
      const stairWorld = uvToWorldRect(stairUv.u, stairUv.v, stairUv.du, stairUv.dv, plotWidth, plotLength, facing);
      const startAlong = (facing === 'north' || facing === 'south') ? stairWorld.x : stairWorld.y;
      externalStair = buildExternalStaircase(plotGeom, facing, startAlong, sw, stairDepthOut, 'front');
    }
  }

  let parkingLayout = null;
  const stairUvFront = externalStair?.positionLabel === 'front'
    ? worldToUvRect(externalStair.rect, plotWidth, plotLength, facing)
    : null;
  const pkRes = buildParkingLayout(plotGeom, parking, 'auto', innerUv.u + innerUv.du / 2, stairUvFront);
  if (pkRes.ok) parkingLayout = pkRes.layout;

  const floors = [];
  for (const floorCfg of input.rentalFloorConfigs) {
    const built = buildFloorRoomsAndUnits(plotGeom, floorCfg, innerUv, input, variantSpec, externalStair);
    if (!built) return null;
    const fp = {
      floorIndex: floorCfg.floorIndex,
      floorName: floorCfg.floorName,
      rooms: built.rooms,
      units: built.units,
      isRentalFloor: true,
    };
    fp.connectivity = buildRentalFloorConnectivity(fp, plotGeom, input, externalStair);
    floors.push(fp);
  }

  return {
    buildingType: 'rental',
    strategyId: variantSpec.id,
    strategyLabel: variantSpec.label,
    optionTag: variantSpec.optionTag,
    plotGeom,
    externalStair,
    parking: parkingLayout,
    floors,
    input,
  };
}

export function validateRentalCandidate(candidate) {
  const failures = [];
  const inner = candidate.plotGeom.innerRect;

  for (const fp of candidate.floors) {
    for (const r of fp.rooms) {
      if (r.x < inner.x - 0.1 || r.y < inner.y - 0.1 || r.x + r.w > inner.x + inner.w + 0.1 || r.y + r.h > inner.y + inner.h + 0.1) {
        failures.push({ code: 'ROOM_OUT_OF_BOUNDS', message: `${fp.floorName}: ${r.name} extends outside building envelope.` });
      }
      if (r.w < 2.8 || r.h < 2.8) {
        failures.push({ code: 'ROOM_TOO_SMALL', message: `${fp.floorName}: ${r.name} is too narrow (${r.w.toFixed(1)}×${r.h.toFixed(1)} ft).` });
      }
    }

    for (let i = 0; i < fp.rooms.length; i++) {
      for (let j = i + 1; j < fp.rooms.length; j++) {
        const area = rectsOverlapArea(fp.rooms[i], fp.rooms[j]);
        if (area > 0.05) {
          failures.push({ code: 'ROOM_OVERLAP', message: `${fp.floorName}: ${fp.rooms[i].name} overlaps ${fp.rooms[j].name} (${area.toFixed(2)} sq ft).` });
        }
      }
    }

    for (const unit of fp.units || []) {
      const spec = UNIT_TYPE_SPECS[unit.unitType];
      const hasKitchen = unit.rooms.some((r) => r.type === 'kitchen');
      const bathCount = unit.rooms.filter((r) => r.type === 'attached_bath' || r.type === 'common_bath').length;
      const bedCount = unit.rooms.filter((r) => r.isBedroom).length;
      if (!hasKitchen) {
        failures.push({ code: 'UNIT_MISSING_KITCHEN', message: `${fp.floorName} ${unit.unitLabel}: missing kitchen.` });
      }
      if (bathCount < spec.bathrooms) {
        failures.push({ code: 'UNIT_MISSING_BATH', message: `${fp.floorName} ${unit.unitLabel}: needs ${spec.bathrooms} bath(s), got ${bathCount}.` });
      }
      if (bedCount < spec.bedrooms) {
        failures.push({ code: 'UNIT_MISSING_BEDROOM', message: `${fp.floorName} ${unit.unitLabel}: needs ${spec.bedrooms} bedroom(s), got ${bedCount}.` });
      }
      if (!unit.hasEntrance) {
        failures.push({ code: 'UNIT_MISSING_ENTRANCE', message: `${fp.floorName} ${unit.unitLabel}: missing dedicated entrance door.` });
      }
    }
  }

  return { hardPassed: failures.length === 0, hardFailures: failures };
}

export function generateRentalCandidates(input) {
  const extraOpen = input.openSpaceMode === 'generous' ? 1.0 : 0;
  const variants = [
    {
      id: 'RENTAL_MAX_UNITS',
      label: `${RENTAL_STAIR_CONFIGS[input.stairConfig].label} · Max Space Efficiency`,
      optionTag: 'Max Units',
      unitLayout: 'side_by_side',
      corridorWidth: 3.5,
      sideSetback: 2.0 + extraOpen,
      rearSetback: 2.0 + extraOpen,
      stairSide: 'left',
    },
    {
      id: 'RENTAL_SPACIOUS',
      label: `${RENTAL_STAIR_CONFIGS[input.stairConfig].label} · Spacious & Open`,
      optionTag: 'Spacious',
      unitLayout: 'side_by_side',
      corridorWidth: 4.25,
      sideSetback: 2.5 + extraOpen,
      rearSetback: 2.5 + extraOpen,
      stairSide: 'right',
    },
    {
      id: 'RENTAL_BALANCED',
      label: `${RENTAL_STAIR_CONFIGS[input.stairConfig].label} · Balanced Layout`,
      optionTag: 'Balanced',
      unitLayout: 'side_by_side',
      corridorWidth: 3.85,
      sideSetback: 2.25 + extraOpen,
      rearSetback: 2.25 + extraOpen,
      stairSide: 'left',
    },
  ];

  const out = [];
  for (const v of variants) {
    const c = buildRentalCandidate(input, v);
    if (c) out.push(c);
  }
  return out;
}
