/**
 * FloorPlanDataAdapter — converts a validated 2D floor-plan candidate from
 * src/engine into a strict, unit-normalized 3D scene data contract.
 *
 * Coordinate convention (preserves true cardinal Vastu orientation!):
 *   2D +x (East)  -> 3D +X (East)
 *   2D +y (South) -> 3D +Z (South)   [so 3D -Z is true North!]
 *   Elevation     -> 3D +Y (Up)
 *
 * Unit convention:
 *   Canonical 3D world unit = metres (1 unit = 1 m).
 *   Exact source values in feet are also kept for display & verification.
 */

import { getVastuZoneForPoint } from '../engine/directionMapper.js';
import { STAIR_CONFIG } from '../engine/config/floorBhkConfig.js';
import { WALL_CONFIG } from '../engine/config/widthProfiles.js';

export const FT_TO_M = 0.3048;

export const ARCH_CONSTANTS_FT = Object.freeze({
  floorToFloor: STAIR_CONFIG.floorToFloorHeight, // 10.0 ft
  slabThickness: 0.5,                            // 6 in
  clearWallHeight: STAIR_CONFIG.floorToFloorHeight - 0.5, // 9.5 ft
  parapetHeight: 3.25,                           // terrace / roof parapet
  compoundHeight: 5.0,                           // perimeter compound wall
  plinthHeight: 1.5,                             // ground-level plinth step
  extWallThickness: WALL_CONFIG.external,        // 0.75 ft (9 in)
  intWallThickness: WALL_CONFIG.internal,        // 0.375 ft (4.5 in)
  doorHeight: 7.0,
  mainDoorHeight: 7.5,
  archHeight: 7.5,
  windowSillHeight: 3.0,
  windowHeight: 4.5,
  kitchenWindowSillHeight: 3.5,
  kitchenWindowHeight: 3.5,
  ventSillHeight: 6.5,
  ventHeight: 1.75,
});

export function ftToM(ft) {
  return ft * FT_TO_M;
}

export function mToFt(m) {
  return m / FT_TO_M;
}

function round(v, d = 4) {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

/**
 * Resolve exact world-space horizontal rectangle (minX, minZ, w, d) for a 2D wall segment.
 * External walls sit OUTSIDE the clear interior room boundary; internal walls occupy [x0, x1] / [y0, y1].
 */
function wallSegmentToRectFt(w) {
  const t = Number(w.thickness) || (w.kind === 'external' ? ARCH_CONSTANTS_FT.extWallThickness : ARCH_CONSTANTS_FT.intWallThickness);
  if (w.kind === 'external') {
    if (w.orientation === 'h') {
      const yMin = w.side === 'north' ? w.y0 - t : w.y0;
      return { x: w.x0, y: yMin, w: Math.max(0, w.x1 - w.x0), h: t };
    }
    const xMin = w.side === 'west' ? w.x0 - t : w.x0;
    return { x: xMin, y: w.y0, w: t, h: Math.max(0, w.y1 - w.y0) };
  }
  if (w.orientation === 'h') {
    return { x: w.x0, y: w.y0, w: Math.max(0, w.x1 - w.x0), h: Math.max(t, w.y1 - w.y0) };
  }
  return { x: w.x0, y: w.y0, w: Math.max(t, w.x1 - w.x0), h: Math.max(0, w.y1 - w.y0) };
}

/**
 * Build corner filler pillars (extT × extT) for an envelope rectangle (and optional L-wing)
 * so perpendicular external walls join with zero visible gaps.
 */
function buildCornerPillarsFt(envRect, wingRect, extT) {
  const rects = [envRect];
  if (wingRect) rects.push(wingRect);
  const corners = [];
  const seen = new Set();

  const addCorner = (x, y) => {
    const k = `${round(x, 2)}_${round(y, 2)}`;
    if (seen.has(k)) return;
    seen.add(k);
    corners.push({ x: round(x, 3), y: round(y, 3), w: extT, h: extT });
  };

  for (const r of rects) {
    // 4 outer corners of each inner rectangle's wall ring
    addCorner(r.x - extT, r.y - extT);
    addCorner(r.x + r.w, r.y - extT);
    addCorner(r.x - extT, r.y + r.h);
    addCorner(r.x + r.w, r.y + r.h);
  }
  return corners;
}

/**
 * Return logical room key so seamlessly merged wings (`mergeGroup`) group into one
 * human-facing room ("Living Hall", "Family Lounge", "Open Terrace", etc.).
 */
function logicalKeyForRoom(r) {
  if (r.type === 'open_terrace') {
    return r.mergeGroup || (r.name === 'Entry Balcony' ? 'entry_balcony' : r.name === 'Balcony' ? 'balcony' : 'open_terrace');
  }
  if (r.mergeGroup) return r.mergeGroup;
  return r.id;
}

/**
 * Compute opening interval [start, end] along a wall's long axis (x for 'h', y for 'v').
 */
function openingIntervalOnWall(op, wall) {
  if (wall.orientation === 'h') {
    return [op.x, op.xEnd];
  }
  return [op.y, op.yEnd];
}

function getWallSpan(wall) {
  return wall.orientation === 'h' ? [wall.x0, wall.x1] : [wall.y0, wall.y1];
}

/**
 * Normalize a 2D opening (door / arch / window / ventilator) into 3D opening metadata.
 */
function normalizeOpening(op, roomType, wallRectFt, wallOrient, originX, originZ) {
  const isWindow = op.kind === 'window' || op.kind === 'ventilator';
  const isVent = op.kind === 'ventilator';
  const isArch = op.kind === 'open_arch';
  const isMain = op.kind === 'main_door' || op.isMainEntrance;

  let sillFt = 0;
  let heightFt = ARCH_CONSTANTS_FT.doorHeight;
  if (isMain) {
    heightFt = ARCH_CONSTANTS_FT.mainDoorHeight;
  } else if (isArch) {
    heightFt = ARCH_CONSTANTS_FT.archHeight;
  } else if (isVent) {
    sillFt = ARCH_CONSTANTS_FT.ventSillHeight;
    heightFt = ARCH_CONSTANTS_FT.ventHeight;
  } else if (isWindow) {
    sillFt = roomType === 'kitchen' ? ARCH_CONSTANTS_FT.kitchenWindowSillHeight : ARCH_CONSTANTS_FT.windowSillHeight;
    heightFt = roomType === 'kitchen' ? ARCH_CONSTANTS_FT.kitchenWindowHeight : ARCH_CONSTANTS_FT.windowHeight;
  }

  const startFt = wallOrient === 'h' ? op.x : op.y;
  const endFt = wallOrient === 'h' ? op.xEnd : op.yEnd;
  const widthFt = Math.max(0, endFt - startFt);
  const wStartFt = wallOrient === 'h' ? wallRectFt.x : wallRectFt.y;
  const localStartFt = Math.max(0, startFt - wStartFt);
  const localEndFt = Math.min(wallOrient === 'h' ? wallRectFt.w : wallRectFt.h, endFt - wStartFt);

  return {
    id: op.id,
    wallId: op.wallId,
    kind: op.kind,
    orientation: wallOrient,
    side: op.side || null,
    isMainEntrance: Boolean(op.isMainEntrance),
    isRearDoor: Boolean(op.isRearDoor),
    isStairAccess: Boolean(op.isStairAccess),
    isMainUpperEntry: Boolean(op.isMainUpperEntry),
    isTerraceDoor: Boolean(op.isTerraceDoor),
    roomA: op.roomA || null,
    roomB: op.roomB || null,
    roomId: op.roomId || op.roomA || null,
    swingInto: op.swingInto || null,
    swingDir: op.swingDir || null,
    hinge: op.hinge || 'start',
    // Exact 2D coords (feet)
    xFt: op.x,
    zFt: op.y,
    xEndFt: op.xEnd,
    zEndFt: op.yEnd,
    widthFt: round(widthFt, 3),
    sillFt: round(sillFt, 3),
    heightFt: round(heightFt, 3),
    // Position along its host wall (metres)
    localStartM: round(ftToM(localStartFt), 4),
    localEndM: round(ftToM(localEndFt), 4),
    widthM: round(ftToM(Math.max(0, localEndFt - localStartFt)), 4),
    sillM: round(ftToM(sillFt), 4),
    heightM: round(ftToM(heightFt), 4),
    // Centered world-space X/Z (metres)
    cxM: round(ftToM((op.x + op.xEnd) / 2 - originX), 4),
    czM: round(ftToM((op.y + op.yEnd) / 2 - originZ), 4),
  };
}

/**
 * Convert a 2D rect `{x, y, w, h}` (in feet) to centered 3D world bounds (in metres).
 */
function rectFtTo3D(rect, originX, originZ) {
  return {
    xFt: rect.x,
    zFt: rect.y,
    wFt: rect.w,
    dFt: rect.h,
    cxM: round(ftToM(rect.x + rect.w / 2 - originX), 4),
    czM: round(ftToM(rect.y + rect.h / 2 - originZ), 4),
    minXM: round(ftToM(rect.x - originX), 4),
    maxXM: round(ftToM(rect.x + rect.w - originX), 4),
    minZM: round(ftToM(rect.y - originZ), 4),
    maxZM: round(ftToM(rect.y + rect.h - originZ), 4),
    wM: round(ftToM(rect.w), 4),
    dM: round(ftToM(rect.h), 4),
  };
}

/**
 * Extract normalized walls and openings for a single floor.
 */
function extractNormalizedWalls(floorPlan, roomsById, originX, originZ, clearHeightFt, parapetHeightFt) {
  const conn = floorPlan.connectivity || { externalWalls: [], internalWalls: [], doors: [] };
  const windows = floorPlan.windows || [];
  const allOpeningsRaw = [...(conn.doors || []), ...windows];
  const walls = [];
  const openingsByWallId = new Map();

  const pushOpening = (wallId, normOp) => {
    if (!openingsByWallId.has(wallId)) openingsByWallId.set(wallId, []);
    openingsByWallId.get(wallId).push(normOp);
  };

  // Helper to check if an opening geometrically lies on a wall segment (fallback if wallId was sliced/renamed)
  function matchingOpeningsForWall(wall) {
    const [w0, w1] = getWallSpan(wall);
    const wPos = wall.orientation === 'h' ? wall.y0 : wall.x0;
    const out = [];
    const usedIds = new Set();
    for (const op of allOpeningsRaw) {
      if (op.isTerraceSeam) continue;
      if (op.wallId === wall.id && !usedIds.has(op.id)) {
        out.push(op);
        usedIds.add(op.id);
        continue;
      }
      if (usedIds.has(op.id) || op.orientation !== wall.orientation) continue;
      const [o0, o1] = openingIntervalOnWall(op, wall);
      const overlap = Math.min(w1, o1) - Math.max(w0, o0);
      if (overlap < 0.35) continue;
      if (wall.kind === 'external' && op.side === wall.side && (op.roomId === wall.roomId || op.roomA === wall.roomId)) {
        const oPos = wall.orientation === 'h' ? (op.side === 'north' ? op.yEnd : op.y) : (op.side === 'west' ? op.xEnd : op.x);
        if (Math.abs(oPos - wPos) <= 0.15) {
          out.push(op);
          usedIds.add(op.id);
        }
      }
    }
    return out;
  }

  // 1. External walls
  for (const w of conn.externalWalls || []) {
    const rm = roomsById.get(w.roomId);
    const isParapet = rm?.type === 'open_terrace';
    const wallRectFt = wallSegmentToRectFt(w);
    const heightFt = isParapet ? parapetHeightFt : clearHeightFt;
    const matched = matchingOpeningsForWall(w);
    let normOps = matched
      .filter((op) => !(isParapet && (op.kind === 'window' || op.kind === 'ventilator')))
      .map((op) => normalizeOpening(op, rm?.type || 'living', wallRectFt, w.orientation, originX, originZ));

    // Never allow a window or ventilator to overlap a door (e.g. main_door!) on the same wall
    const doorSpans = normOps
      .filter((op) => op.kind !== 'window' && op.kind !== 'ventilator')
      .map((op) => [op.localStartM - 0.08, op.localEndM + 0.08]);
    normOps = normOps.filter((op) => {
      if (op.kind !== 'window' && op.kind !== 'ventilator') return true;
      return !doorSpans.some(([d0, d1]) => Math.min(op.localEndM, d1) - Math.max(op.localStartM, d0) > 0.05);
    });

    for (const no of normOps) pushOpening(w.id, no);

    walls.push({
      id: w.id,
      kind: 'external',
      isParapet,
      orientation: w.orientation,
      side: w.side,
      roomA: w.roomId,
      roomB: null,
      roomIds: [w.roomId],
      thicknessFt: w.thickness || ARCH_CONSTANTS_FT.extWallThickness,
      heightFt,
      heightM: round(ftToM(heightFt), 4),
      bounds: rectFtTo3D(wallRectFt, originX, originZ),
      openings: normOps,
      isHiddenSeam: false,
    });
  }

  // 2. Internal walls:
  //    - Suppress seam walls between same mergeGroup OR between two open_terrace cells.
  //    - Suppress non-private open-plan walls across ALL 4 facings (dining, kitchen access, passage):
  //      * Dining needs NO enclosing walls toward living, dining, kitchen, passage, or family lounge.
  //      * Kitchen stays easily accessible without blocking walls/doors toward living/dining/passage.
  //      * Passage stays open circulation with zero extra doors/arches toward living/dining/passage.
  //    - Private rooms (bedrooms, baths, pooja, drawing, utility, open_terrace boundaries) ALWAYS keep full walls!
  const OPEN_PLAN_TYPES = new Set(['living', 'dining', 'passage', 'family_lounge']);
  const isOpenPlanSeam = (typeA, typeB) => {
    if (!typeA || !typeB) return false;
    if (typeA === 'dining' && (OPEN_PLAN_TYPES.has(typeB) || typeB === 'kitchen')) return true;
    if (typeB === 'dining' && (OPEN_PLAN_TYPES.has(typeA) || typeA === 'kitchen')) return true;
    if (typeA === 'kitchen' && OPEN_PLAN_TYPES.has(typeB)) return true;
    if (typeB === 'kitchen' && OPEN_PLAN_TYPES.has(typeA)) return true;
    if (typeA === 'passage' && OPEN_PLAN_TYPES.has(typeB)) return true;
    if (typeB === 'passage' && OPEN_PLAN_TYPES.has(typeA)) return true;
    return false;
  };

  for (const w of conn.internalWalls || []) {
    const a = roomsById.get(w.roomA);
    const b = roomsById.get(w.roomB);
    const sameMerge = Boolean(a?.mergeGroup && b?.mergeGroup && a.mergeGroup === b.mergeGroup);
    const bothTerrace = a?.type === 'open_terrace' && b?.type === 'open_terrace';
    // NEVER suppress demising walls separating independent rental units from each other or common corridor!
    const isUnitBoundary = Boolean(
      w.isUnitBoundary ||
      (a?.unitId && b?.unitId && a.unitId !== b.unitId) ||
      (a?.unitId && b?.isCommon) ||
      (b?.unitId && a?.isCommon)
    );
    const openSeam = !isUnitBoundary && isOpenPlanSeam(a?.type, b?.type);
    if (sameMerge || bothTerrace || openSeam) continue;

    const wallRectFt = wallSegmentToRectFt(w);
    const matched = matchingOpeningsForWall(w);
    const normOps = matched.map((op) => normalizeOpening(op, a?.type || 'living', wallRectFt, w.orientation, originX, originZ));

    // If a wall separates an open_terrace from an enclosed room, keep full height (it's the enclosed room's exterior wall!)
    const touchesTerrace = a?.type === 'open_terrace' || b?.type === 'open_terrace';
    for (const no of normOps) pushOpening(w.id, no);

    walls.push({
      id: w.id,
      kind: touchesTerrace ? 'terrace_boundary' : 'internal',
      isParapet: false,
      orientation: w.orientation,
      side: null,
      sideA: w.sideA || null,
      sideB: w.sideB || null,
      roomA: w.roomA,
      roomB: w.roomB,
      roomIds: [w.roomA, w.roomB].filter(Boolean),
      thicknessFt: w.thickness || ARCH_CONSTANTS_FT.intWallThickness,
      heightFt: clearHeightFt,
      heightM: round(ftToM(clearHeightFt), 4),
      bounds: rectFtTo3D(wallRectFt, originX, originZ),
      openings: normOps,
      isHiddenSeam: false,
    });
  }

  return walls;
}

/**
 * Ensure no `tv_unit` floats in front of a suppressed open-plan wall or archway.
 * If its backing wall was removed or overlapped by an opening, automatically relocate
 * the TV unit flush against the best solid wall segment of the same room (never floating!).
 */
function relocateFloatingTvUnits(logicalRooms) {
  const rangesOverlap = (a0, a1, b0, b1, pad = 0.05) =>
    Math.min(a1, b1) - Math.max(a0, b0) > pad;

  const findSolidRuns = (wall, roomBox) => {
    const isH = wall.orientation === 'h';
    const w0 = isH ? Math.max(wall.bounds.minXM, roomBox.minXM + 0.05) : Math.max(wall.bounds.minZM, roomBox.minZM + 0.05);
    const w1 = isH ? Math.min(wall.bounds.maxXM, roomBox.maxXM - 0.05) : Math.min(wall.bounds.maxZM, roomBox.maxZM - 0.05);
    if (w1 - w0 < 0.7) return [];

    // Subtract openings (doors, arches, full windows) to obtain truly solid wall spans
    const blocked = (wall.openings || []).map((op) => {
      const half = op.widthM / 2 + 0.12;
      const c = isH ? op.cxM : op.czM;
      return [c - half, c + half];
    }).sort((a, b) => a[0] - b[0]);

    const runs = [];
    let cur = w0;
    for (const [b0, b1] of blocked) {
      if (b0 > cur + 0.35) runs.push([cur, Math.min(b0, w1)]);
      cur = Math.max(cur, b1);
    }
    if (w1 > cur + 0.35) runs.push([cur, w1]);
    return runs;
  };

  const getWallSideForRoom = (wall, roomBox) => {
    if (wall.orientation === 'h') {
      return wall.bounds.czM < roomBox.czM ? 'north' : 'south';
    }
    return wall.bounds.cxM < roomBox.cxM ? 'west' : 'east';
  };

  const isBackedBySolidWall = (item, walls, roomBox) => {
    const b = item.bounds;
    const isH = b.wM >= b.dM;
    for (const w of walls) {
      if (w.isParapet || w.orientation !== (isH ? 'h' : 'v')) continue;
      const dist = isH
        ? Math.min(Math.abs(b.minZM - w.bounds.maxZM), Math.abs(b.maxZM - w.bounds.minZM), Math.abs(b.czM - w.bounds.czM))
        : Math.min(Math.abs(b.minXM - w.bounds.maxXM), Math.abs(b.maxXM - w.bounds.minXM), Math.abs(b.cxM - w.bounds.cxM));
      if (dist > 0.36) continue;
      const runs = findSolidRuns(w, roomBox);
      const i0 = isH ? b.minXM : b.minZM;
      const i1 = isH ? b.maxXM : b.maxZM;
      for (const [r0, r1] of runs) {
        if (Math.min(i1, r1) - Math.max(i0, r0) >= (i1 - i0) * 0.72) {
          return { wall: w, side: getWallSideForRoom(w, roomBox) };
        }
      }
    }
    return null;
  };

  for (const room of logicalRooms) {
    const sofas = room.furniture.filter((f) => f.kind === 'sofa');
    const mainSofa = sofas[0] || null;
    const others = room.furniture.filter((f) => f.kind !== 'tv_unit');

    for (const item of room.furniture) {
      if (item.kind !== 'tv_unit') continue;
      const backed = isBackedBySolidWall(item, room.walls, room.bbox);
      if (backed) {
        item.side = backed.side;
        item.mountedOnSolidWall = true;
        continue;
      }

      // Search all solid wall spans touching this room (including wing parts!)
      const consoleLen = Math.min(1.55, Math.max(1.05, Math.max(item.bounds.wM, item.bounds.dM)));
      const consoleDepth = 0.38;
      const candidates = [];

      for (const w of room.walls) {
        if (w.isParapet) continue;
        // Pick the room part actually adjacent to this wall
        const part = room.parts.find((p) => w.roomIds.includes(p.id));
        if (!part) continue;
        const pb = part.bounds;
        const isH = w.orientation === 'h';
        const side = getWallSideForRoom(w, pb);
        const runs = findSolidRuns(w, pb);

        for (const [r0, r1] of runs) {
          const runLen = r1 - r0;
          if (runLen < Math.min(consoleLen, 0.95)) continue;
          const useLen = Math.min(consoleLen, runLen - 0.1);
          // Evaluate 3 candidate positions along this run (center, start, end)
          const positions = runLen > useLen + 0.5
            ? [(r0 + r1) / 2, r0 + useLen / 2 + 0.08, r1 - useLen / 2 - 0.08]
            : [(r0 + r1) / 2];

          for (const mid of positions) {
            let cxM;
            let czM;
            let wM;
            let dM;
            if (isH) {
              wM = useLen;
              dM = consoleDepth;
              cxM = mid;
              czM = side === 'north'
                ? w.bounds.maxZM + dM / 2 + 0.03
                : w.bounds.minZM - dM / 2 - 0.03;
              // Ensure it lies strictly inside this room part
              if (czM - dM / 2 < pb.minZM + 0.01 || czM + dM / 2 > pb.maxZM - 0.01) continue;
            } else {
              wM = consoleDepth;
              dM = useLen;
              czM = mid;
              cxM = side === 'west'
                ? w.bounds.maxXM + wM / 2 + 0.03
                : w.bounds.minXM - wM / 2 - 0.03;
              if (cxM - wM / 2 < pb.minXM + 0.01 || cxM + wM / 2 > pb.maxXM - 0.01) continue;
            }

            const minXM = cxM - wM / 2;
            const maxXM = cxM + wM / 2;
            const minZM = czM - dM / 2;
            const maxZM = czM + dM / 2;

            // Avoid colliding with sofa / wardrobe / altar / other furniture
            let clashes = false;
            for (const o of others) {
              if (rangesOverlap(minXM, maxXM, o.bounds.minXM, o.bounds.maxXM, 0.05)
                && rangesOverlap(minZM, maxZM, o.bounds.minZM, o.bounds.maxZM, 0.05)) {
                clashes = true;
                break;
              }
            }
            if (clashes) continue;

            // Score: strongly prefer opposite wall from main sofa, then clean long wall, avoid tiny edges
            let score = runLen * 10;
            if (mainSofa) {
              const oppMap = { north: 'south', south: 'north', east: 'west', west: 'east' };
              if (side === oppMap[mainSofa.side]) score += 45;
              else if (side !== mainSofa.side) score += 20;
              // Closer alignment to sofa centerline
              const dAlign = isH
                ? Math.abs(cxM - mainSofa.bounds.cxM)
                : Math.abs(czM - mainSofa.bounds.czM);
              score -= dAlign * 4;
            }
            if (w.kind === 'internal') score += 8; // interior wall avoids exterior glare
            if (useLen >= 1.25) score += 12;
            candidates.push({ score, side, wM, dM, cxM, czM, minXM, maxXM, minZM, maxZM });
          }
        }
      }

      if (candidates.length > 0) {
        candidates.sort((a, b) => b.score - a.score);
        const best = candidates[0];
        item.side = best.side;
        item.mountedOnSolidWall = true;
        item.needsStandPanel = false;
        item.bounds = {
          ...item.bounds,
          wM: round(best.wM, 4),
          dM: round(best.dM, 4),
          cxM: round(best.cxM, 4),
          czM: round(best.czM, 4),
          minXM: round(best.minXM, 4),
          maxXM: round(best.maxXM, 4),
          minZM: round(best.minZM, 4),
          maxZM: round(best.maxZM, 4),
        };
      } else {
        // Fallback: floor-anchored sleek wooden TV console divider so it never floats!
        item.mountedOnSolidWall = false;
        item.needsStandPanel = true;
      }
    }
  }
}

/**
 * Normalize furniture items belonging to a room part.
 */
function extractRoomFurniture(room, originX, originZ) {
  const items = [];
  for (const f of room.furniture || []) {
    const bounds = rectFtTo3D(f, originX, originZ);
    items.push({
      id: `${room.id}_${f.id || items.length + 1}`,
      rawId: f.id || null,
      roomId: room.id,
      kind: f.kind,
      label: f.label || f.kind,
      side: f.side || null,
      facing: f.facing || null,
      opp: f.opp || null,
      bounds,
    });
  }
  return items;
}

/**
 * Build external staircase normalized 3D geometry.
 */
function extractExternalStair(extStair, floorCount, originX, originZ, baseElevFt) {
  if (!extStair) return null;
  const si = extStair.stairInfo || {};
  const mapFlight = (f) => ({
    id: f.id,
    direction: f.direction,
    treads: f.treads,
    startStep: f.startStep,
    endStep: f.endStep,
    bounds: rectFtTo3D(f.rect, originX, originZ),
  });
  return {
    id: extStair.id || 'ext_stair',
    name: extStair.name || 'External Staircase',
    attachSide: extStair.attachSide,
    positionLabel: extStair.positionLabel || 'front',
    attachedToFrontWing: Boolean(extStair.attachedToFrontWing),
    stairWidthFt: extStair.stairWidthFt,
    stairDepthFt: extStair.stairDepthFt,
    stairToCompoundGapFt: extStair.stairToCompoundGapFt,
    wallThicknessFt: extStair.wallThickness || 0.5,
    wallThicknessM: round(ftToM(extStair.wallThickness || 0.5), 4),
    outerBounds: rectFtTo3D(extStair.rect, originX, originZ),
    innerBounds: rectFtTo3D(extStair.innerRect, originX, originZ),
    sharedEdge: extStair.sharedEdge ? {
      ...extStair.sharedEdge,
      wallPosM: round(ftToM(extStair.sharedEdge.wallPos - (extStair.sharedEdge.orientation === 'v' ? originX : originZ)), 4),
      startM: round(ftToM(extStair.sharedEdge.start - (extStair.sharedEdge.orientation === 'v' ? originZ : originX)), 4),
      endM: round(ftToM(extStair.sharedEdge.end - (extStair.sharedEdge.orientation === 'v' ? originZ : originX)), 4),
    } : null,
    entryEdge: si.entryEdge ? { ...si.entryEdge } : null,
    risers: si.risers || STAIR_CONFIG.preferredRisers,
    riserHeightM: round(ftToM(ARCH_CONSTANTS_FT.floorToFloor / (si.risers || STAIR_CONFIG.preferredRisers)), 4),
    baseElevFt,
    baseElevM: round(ftToM(baseElevFt), 4),
    floorCount,
    principalAscentDir: si.principalAscentDir || 'south',
    flights: (si.flights || []).map(mapFlight),
    landings: (si.landings || []).map((l) => rectFtTo3D(l, originX, originZ)),
    upperFlights: (si.upperFlights || si.flights || []).map(mapFlight),
    upperLandings: (si.upperLandings || si.landings || []).map((l) => rectFtTo3D(l, originX, originZ)),
    upperLandingBounds: si.upperLandingRect ? rectFtTo3D(si.upperLandingRect, originX, originZ) : null,
  };
}

/**
 * Main entry point: convert a validated 2D candidate object into the structured 3D scene data contract.
 *
 * @param {object} candidate Validated candidate from generateFloorPlans().candidates[i]
 * @returns {object} Normalized 3D scene data contract
 */
export function adaptFloorPlanTo3D(candidate) {
  if (!candidate || !candidate.plotGeom || !Array.isArray(candidate.floors) || candidate.floors.length === 0) {
    throw new Error('Cannot adapt invalid or empty floor-plan candidate to 3D.');
  }

  const geom = candidate.plotGeom;
  const originX = geom.plotW / 2;
  const originZ = geom.plotH / 2;
  const extT = geom.extWallThickness || ARCH_CONSTANTS_FT.extWallThickness;
  const plinthFt = ARCH_CONSTANTS_FT.plinthHeight;
  const floorToFloorFt = ARCH_CONSTANTS_FT.floorToFloor;
  const slabFt = ARCH_CONSTANTS_FT.slabThickness;
  const clearWallFt = ARCH_CONSTANTS_FT.clearWallHeight;
  const parapetFt = ARCH_CONSTANTS_FT.parapetHeight;

  const floors = [];
  const allLogicalRooms = [];
  const roomsById = new Map();

  for (let i = 0; i < candidate.floors.length; i++) {
    const fp = candidate.floors[i];
    const baseElevFt = plinthFt + i * floorToFloorFt;
    const baseElevM = round(ftToM(baseElevFt), 4);
    const floorRoomsById = new Map(fp.rooms.map((r) => [r.id, r]));

    // Extract walls & openings
    const walls = extractNormalizedWalls(fp, floorRoomsById, originX, originZ, clearWallFt, parapetFt);

    // Build corner pillars covering innerRect (and frontWingInnerRect on L-shape ground/upper floors)
    const wingInnerForFloor = i === 0 ? (geom.frontWingInnerRect || null) : (geom.frontWingInnerRect && fp.rooms.some((r) => r.x < geom.innerRect.x - 0.1 || r.x + r.w > geom.innerRect.x + geom.innerRect.w + 0.1 || r.y < geom.innerRect.y - 0.1 || r.y + r.h > geom.innerRect.y + geom.innerRect.h + 0.1) ? geom.frontWingInnerRect : null);
    const cornerPillars = buildCornerPillarsFt(geom.innerRect, wingInnerForFloor, extT)
      .map((p) => rectFtTo3D(p, originX, originZ));

    // Normalized raw room parts
    const parts = fp.rooms.map((rm) => ({
      id: rm.id,
      name: rm.name,
      type: rm.type,
      floorIndex: i,
      isBedroom: Boolean(rm.isBedroom),
      isExtension: Boolean(rm.isExtension),
      mergeGroup: rm.mergeGroup || null,
      logicalKey: logicalKeyForRoom(rm),
      bounds: rectFtTo3D(rm, originX, originZ),
      areaSqFt: round(rm.w * rm.h, 2),
      zone: getVastuZoneForPoint(rm.x + rm.w / 2, rm.y + rm.h / 2, geom.innerRect),
      furniture: extractRoomFurniture(rm, originX, originZ),
    }));

    // Group raw parts into logical rooms (skipping pure narrow passages in "Explore Individual Rooms",
    // while keeping them inside full-house geometry and room lookup!)
    const logicalMap = new Map();
    for (const p of parts) {
      const k = p.logicalKey;
      if (!logicalMap.has(k)) {
        logicalMap.set(k, {
          id: p.isExtension ? k : p.id,
          logicalKey: k,
          name: p.name,
          type: p.type,
          floorIndex: i,
          floorName: fp.floorName,
          isBedroom: p.isBedroom,
          zone: p.zone,
          partIds: [],
          parts: [],
          areaSqFt: 0,
          furniture: [],
          walls: [],
          doors: [],
          windows: [],
        });
      }
      const lr = logicalMap.get(k);
      if (!p.isExtension && !lr.name) lr.name = p.name;
      if (!p.isExtension) {
        lr.id = p.id;
        lr.name = p.name;
        lr.zone = p.zone;
        lr.type = p.type;
        lr.isBedroom = p.isBedroom;
      }
      lr.partIds.push(p.id);
      lr.parts.push(p);
      lr.areaSqFt = round(lr.areaSqFt + p.areaSqFt, 2);
      lr.furniture.push(...p.furniture);
    }

    // Attach exact walls, doors, and windows to each logical room (so independent 3D room model matches 100%!)
    const logicalRooms = [];
    for (const lr of logicalMap.values()) {
      const partSet = new Set(lr.partIds);
      const minXM = Math.min(...lr.parts.map((p) => p.bounds.minXM));
      const maxXM = Math.max(...lr.parts.map((p) => p.bounds.maxXM));
      const minZM = Math.min(...lr.parts.map((p) => p.bounds.minZM));
      const maxZM = Math.max(...lr.parts.map((p) => p.bounds.maxZM));
      const minXFt = Math.min(...lr.parts.map((p) => p.bounds.xFt));
      const maxXFt = Math.max(...lr.parts.map((p) => p.bounds.xFt + p.bounds.wFt));
      const minZFt = Math.min(...lr.parts.map((p) => p.bounds.zFt));
      const maxZFt = Math.max(...lr.parts.map((p) => p.bounds.zFt + p.bounds.dFt));

      lr.bbox = {
        xFt: round(minXFt, 3),
        zFt: round(minZFt, 3),
        wFt: round(maxXFt - minXFt, 3),
        dFt: round(maxZFt - minZFt, 3),
        minXM: round(minXM, 4),
        maxXM: round(maxXM, 4),
        minZM: round(minZM, 4),
        maxZM: round(maxZM, 4),
        cxM: round((minXM + maxXM) / 2, 4),
        czM: round((minZM + maxZM) / 2, 4),
        wM: round(maxXM - minXM, 4),
        dM: round(maxZM - minZM, 4),
      };
      lr.isMergedShape = lr.parts.length > 1;
      lr.baseElevFt = baseElevFt;
      lr.baseElevM = baseElevM;
      lr.wallHeightFt = lr.type === 'open_terrace' ? parapetFt : clearWallFt;
      lr.wallHeightM = round(ftToM(lr.wallHeightFt), 4);
      lr.hasCeiling = lr.type !== 'open_terrace';

      // Collect every wall segment touching any part of this logical room
      const roomWalls = [];
      const roomDoors = [];
      const roomWindows = [];
      for (const w of walls) {
        const touches = w.roomIds.some((rid) => partSet.has(rid));
        if (!touches) continue;
        // Skip internal walls between two parts of the same logical room (already suppressed above)
        roomWalls.push(w);
        for (const op of w.openings) {
          if (op.kind === 'window' || op.kind === 'ventilator') roomWindows.push(op);
          else roomDoors.push(op);
        }
      }
      lr.walls = roomWalls;
      lr.doors = roomDoors;
      lr.windows = roomWindows;

      // Include in master map; filter pure passages from Explore Individual Rooms list
      roomsById.set(lr.id, lr);
      if (lr.type !== 'passage') {
        logicalRooms.push(lr);
        allLogicalRooms.push(lr);
      }
    }

    // Relocate any TV unit that would otherwise float across a suppressed open-plan wall/archway!
    relocateFloatingTvUnits(logicalRooms);

    // All doors & windows on this floor
    const doors = [];
    const windows = [];
    for (const w of walls) {
      for (const op of w.openings) {
        if (op.kind === 'window' || op.kind === 'ventilator') windows.push(op);
        else doors.push(op);
      }
    }

    // Compute enclosed vs terrace slab polygons (so roof covers enclosed rooms only, NOT open_terrace!)
    const enclosedSlabs = parts.filter((p) => p.type !== 'open_terrace').map((p) => p.bounds);
    const terraceSlabs = parts.filter((p) => p.type === 'open_terrace').map((p) => p.bounds);

    floors.push({
      floorIndex: i,
      floorName: fp.floorName,
      baseElevFt,
      baseElevM,
      slabThicknessFt: slabFt,
      slabThicknessM: round(ftToM(slabFt), 4),
      clearWallHeightFt: clearWallFt,
      clearWallHeightM: round(ftToM(clearWallFt), 4),
      floorToFloorFt,
      floorToFloorM: round(ftToM(floorToFloorFt), 4),
      parapetHeightFt: parapetFt,
      parapetHeightM: round(ftToM(parapetFt), 4),
      isTopFloor: i === candidate.floors.length - 1,
      hasFrontWing: Boolean(wingInnerForFloor),
      parts,
      rooms: logicalRooms,
      walls,
      cornerPillars,
      doors,
      windows,
      enclosedSlabs,
      terraceSlabs,
    });
  }

  // Normalize parking bay & vehicles
  const parking = candidate.parking
    ? {
        type: candidate.parking.type,
        label: candidate.parking.label,
        bayBounds: rectFtTo3D(candidate.parking.bayRect, originX, originZ),
        pedestrianPath: candidate.parking.pedestrianPath ? rectFtTo3D(candidate.parking.pedestrianPath, originX, originZ) : null,
        gateBounds: candidate.parking.gateRect ? rectFtTo3D(candidate.parking.gateRect, originX, originZ) : null,
        pedGateBounds: candidate.parking.pedGateRect ? rectFtTo3D(candidate.parking.pedGateRect, originX, originZ) : null,
        vehicles: (candidate.parking.vehicles || []).map((v) => ({
          kind: v.kind,
          bounds: rectFtTo3D(v, originX, originZ),
        })),
      }
    : null;

  // Normalize optional rear corner outdoor bathroom (Options 1 & 3)
  const rearCornerBath = candidate.rearCornerBath && candidate.rearCornerBath.rect
    ? {
        id: candidate.rearCornerBath.id || 'ext_rear_bath',
        name: candidate.rearCornerBath.name || 'EXT. BATH',
        corner: candidate.rearCornerBath.corner,
        widthFt: candidate.rearCornerBath.widthFt,
        depthFt: candidate.rearCornerBath.depthFt,
        bounds: rectFtTo3D(candidate.rearCornerBath.rect, originX, originZ),
      }
    : null;

  const totalHeightFt = plinthFt + candidate.floors.length * floorToFloorFt + parapetFt;

  return {
    version: '1.0',
    strategyId: candidate.strategyId,
    strategyLabel: candidate.strategyLabel,
    optionTag: candidate.optionTag || null,
    overallScore: candidate.scores?.overall ?? null,
    facing: geom.facing,
    sides: { ...geom.sides },
    input: { ...candidate.input },
    // Coordinate transform metadata
    originFt: { x: originX, z: originZ },
    units: 'm',
    ftToM: FT_TO_M,
    // Cardinal direction unit vectors in 3D world space
    cardinals: {
      north: { x: 0, z: -1 },
      south: { x: 0, z: 1 },
      east: { x: 1, z: 0 },
      west: { x: -1, z: 0 },
    },
    // Plot & building envelope
    plot: {
      widthFt: geom.plotWidth,
      lengthFt: geom.plotLength,
      worldWFt: geom.plotW,
      worldDFt: geom.plotH,
      bounds: rectFtTo3D(geom.plotRect, originX, originZ),
      roadBounds: rectFtTo3D(geom.roadRect, originX, originZ),
      compoundWallThicknessFt: geom.compoundWallThickness || 0.5,
      compoundWallThicknessM: round(ftToM(geom.compoundWallThickness || 0.5), 4),
      compoundWallHeightM: round(ftToM(ARCH_CONSTANTS_FT.compoundHeight), 4),
      setbacksFt: { ...geom.setbacks },
    },
    envelope: {
      outerBounds: rectFtTo3D(geom.outerRect, originX, originZ),
      innerBounds: rectFtTo3D(geom.innerRect, originX, originZ),
      frontWingOuterBounds: geom.frontWingRect ? rectFtTo3D(geom.frontWingRect, originX, originZ) : null,
      frontWingInnerBounds: geom.frontWingInnerRect ? rectFtTo3D(geom.frontWingInnerRect, originX, originZ) : null,
      plinthHeightFt: plinthFt,
      plinthHeightM: round(ftToM(plinthFt), 4),
      extWallThicknessFt: extT,
      extWallThicknessM: round(ftToM(extT), 4),
      intWallThicknessFt: geom.intWallThickness || ARCH_CONSTANTS_FT.intWallThickness,
      intWallThicknessM: round(ftToM(geom.intWallThickness || ARCH_CONSTANTS_FT.intWallThickness), 4),
      totalHeightFt: round(totalHeightFt, 2),
      totalHeightM: round(ftToM(totalHeightFt), 4),
    },
    externalStair: extractExternalStair(candidate.externalStair, candidate.floors.length, originX, originZ, plinthFt),
    parking,
    rearCornerBath,
    floorCount: candidate.floors.length,
    floors,
    allRooms: allLogicalRooms,
    roomsById,
    mainEntrance: (() => {
      const me = candidate.floors[0]?.connectivity?.mainEntrance;
      if (!me) return null;
      return {
        side: me.side,
        roomId: me.roomA,
        cxM: round(ftToM((me.x + me.xEnd) / 2 - originX), 4),
        czM: round(ftToM((me.y + me.yEnd) / 2 - originZ), 4),
        widthM: round(ftToM(me.width || 3.5), 4),
      };
    })(),
  };
}
