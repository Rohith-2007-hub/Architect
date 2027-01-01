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
import { without } from '../engine/custom/shapes.js';
import { houseShell, SHELL_FT } from '../engine/houseShell.js';

export const FT_TO_M = 0.3048;

export const ARCH_CONSTANTS_FT = Object.freeze({
  // Rooms are 10 ft from floor to ceiling in 3D. The plan keeps its own storey height, so no
  // staircase, wall or room size on it changes.
  floorToFloor: STAIR_CONFIG.floorToFloorHeight + 0.5, // 10.5 ft
  slabThickness: 0.5,                            // 6 in
  clearWallHeight: STAIR_CONFIG.floorToFloorHeight, // 10.0 ft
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

function wallRectsTouchFt(a, b, tol = 0.08) {
  const gapX = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w), 0);
  const gapY = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h), 0);
  const ovX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const ovY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return (gapX <= tol && ovY > 0.05) || (gapY <= tol && ovX > 0.05);
}

/**
 * Filter corner filler pillars (extT × extT) so:
 *   - Pillars NEVER intrude into any room interior (e.g. L-wing concave junctions).
 *   - Corners touching at least one full-height external/terrace_boundary wall get full height (`isParapet: false`).
 *   - Corners touching ONLY terrace parapets get parapet height (`isParapet: true`) — zero 10 ft posts sticking above F1 Open Terrace!
 */
function buildCornerPillarsFt(envRect, wingRect, extT, fpRooms, wallsFt) {
  const rects = [envRect];
  if (wingRect) rects.push(wingRect);
  const rawCorners = [];
  const seen = new Set();

  const addCorner = (x, y) => {
    const k = `${round(x, 2)}_${round(y, 2)}`;
    if (seen.has(k)) return;
    seen.add(k);
    rawCorners.push({ x: round(x, 3), y: round(y, 3), w: extT, h: extT });
  };

  for (const r of rects) {
    addCorner(r.x - extT, r.y - extT);
    addCorner(r.x + r.w, r.y - extT);
    addCorner(r.x - extT, r.y + r.h);
    addCorner(r.x + r.w, r.y + r.h);
  }

  const overlapsAnyRoom = (c) => (fpRooms || []).some((r) => {
    const ox = Math.min(c.x + c.w, r.x + r.w) - Math.max(c.x, r.x);
    const oy = Math.min(c.y + c.h, r.y + r.h) - Math.max(c.y, r.y);
    return ox > 0.03 && oy > 0.03;
  });

  const corners = [];
  const openTerraceRooms = (fpRooms || []).filter((r) => r.type === 'open_terrace');
  const insideMergedTerraceDeck = (c) => {
    const cx = c.x + c.w / 2;
    const cy = c.y + c.h / 2;
    // Check if the corner pillar sits strictly between open_terrace bays (i.e. >= 2 opposite sides face open_terrace)
    const probes = [
      [cx - c.w * 0.9, cy],
      [cx + c.w * 0.9, cy],
      [cx, cy - c.h * 0.9],
      [cx, cy + c.h * 0.9],
    ];
    const hit = probes.map(([px, py]) =>
      openTerraceRooms.some((r) => px >= r.x - 0.12 && px <= r.x + r.w + 0.12 && py >= r.y - 0.12 && py <= r.y + r.h + 0.12)
    );
    if ((hit[0] && hit[1]) || (hit[2] && hit[3])) return true;
    // Also suppress if this corner touches two open_terrace walls that BOTH face outward into another open_terrace bay,
    // or sits at an L-junction where >= 2 flanking parapet wall segments were NOT emitted as exterior perimeter!
    const touchingWalls = (wallsFt || []).filter((wf) =>
      (wf.kind === 'external' || wf.kind === 'terrace_boundary') && wallRectsTouchFt(c, wf.rectFt, 0.08)
    );
    const touchingParapets = touchingWalls.filter((wf) => wf.isParapet);
    if (touchingParapets.length === 0) return true;
    const diagHit = [
      [cx - 0.9, cy - 0.9], [cx + 0.9, cy - 0.9],
      [cx - 0.9, cy + 0.9], [cx + 0.9, cy + 0.9],
    ].filter(([px, py]) =>
      openTerraceRooms.some((r) => px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h)
    ).length;
    return diagHit >= 2 && touchingParapets.every((wf) => !wf.isFrontSlabParapet) && touchingParapets.length < 2;
  };
  for (const c of rawCorners) {
    if (overlapsAnyRoom(c)) continue;
    let touchesFull = false;
    let touchesParapet = false;
    for (const wf of wallsFt || []) {
      if (wf.kind !== 'external' && wf.kind !== 'terrace_boundary') continue;
      if (!wallRectsTouchFt(c, wf.rectFt, 0.08)) continue;
      if (wf.isParapet) touchesParapet = true;
      else touchesFull = true;
    }
    if (!touchesFull && !touchesParapet) continue;
    if (!touchesFull && insideMergedTerraceDeck(c)) continue;
    corners.push({ ...c, isParapet: !touchesFull });
  }
  return corners;
}

/**
 * Return logical room key so seamlessly merged wings (`mergeGroup`) group into one
 * human-facing room ("Living Hall", "Family Lounge", "Open Terrace", etc.).
 */
function logicalKeyForRoom(r, floorRooms = []) {
  if (r.type === 'open_terrace') {
    return r.mergeGroup || (r.name === 'Entry Balcony' ? 'entry_balcony' : r.name === 'Balcony' ? 'balcony' : 'open_terrace');
  }
  if (r.isExtension && r.mergeGroup) {
    // Some layouts tag only the wing (e.g. a 3' dining strip): fold it into its parent room.
    const parent = floorRooms.find((o) => o.id === r.id.replace(/_wing_\d+$/, '') && !o.mergeGroup);
    if (parent) return parent.id;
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
  const isStairGate = Boolean(op.isTerraceGate || op.isStairAccess);
  const isWindow = op.kind === 'window' || op.kind === 'ventilator';
  const isVent = op.kind === 'ventilator';
  const isArch = op.kind === 'open_arch';
  const isMain = op.kind === 'main_door' || op.isMainEntrance;

  let sillFt = 0;
  let heightFt = ARCH_CONSTANTS_FT.doorHeight;
  if (isStairGate && roomType === 'open_terrace') {
    // Open threshold gap through 3.25 ft terrace parapet (never a 7.5 ft floating arch/door!)
    heightFt = ARCH_CONSTANTS_FT.parapetHeight;
  } else if (isMain) {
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
    ...(op.isPorchGap ? { hasSteps: true } : {}),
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
 * Build 0.5 ft perimeter parapet walls for the front terrace of an upper floor,
 * strictly along exposed exterior boundaries (never on house wall, terrace bridge, or stair threshold!).
 */
function buildFrontSlabParapetWalls(floorPlan, geom, extStair, originX, originZ, parapetHeightFt, shell = null) {
  const slab = geom?.frontCeilingSlab;
  const upperMeta = geom?.upperFloorMeta || null;
  const slabRects = (upperMeta?.upperFrontSlabOuterRects?.length)
    ? upperMeta.upperFrontSlabOuterRects
    : (slab?.outerRects || []);
  if (floorPlan.floorIndex < 1 || !slabRects.length) return [];
  // The side passage carries on from the front terrace, so only its road edge gets a railing.
  const passage = shell?.passage || null;
  const edgeRects = [...slabRects, ...(passage?.slabs || [])];
  const frontRooms = floorPlan.rooms.filter((r) => r.isFrontSlabTerrace);
  if (frontRooms.length === 0) return [];

  const pT = WALL_CONFIG.parapet || 0.5;
  const houseRects = [
    upperMeta?.upperOuterRect || geom.outerRect,
    upperMeta ? upperMeta.upperWingOuterRect : geom.frontWingRect,
    ...(shell?.stairWalls?.[floorPlan.floorIndex] || []).map((w) => w.rect),
  ].filter(Boolean);
  const stairRect = extStair?.rect || null;
  const gateDoor = floorPlan.connectivity?.upperStairDoor?.isTerraceGate
    ? floorPlan.connectivity.upperStairDoor
    : null;

  const subtractSpan = (lo, hi, cov) => {
    const clean = cov
      .map(([a, b]) => [Math.max(lo, a), Math.min(hi, b)])
      .filter(([a, b]) => b - a > 0.04)
      .sort((a, b) => a[0] - b[0]);
    const res = [];
    let cur = lo;
    for (const [a, b] of clean) {
      if (a > cur + 0.04) res.push([cur, a]);
      cur = Math.max(cur, b);
    }
    if (hi > cur + 0.04) res.push([cur, hi]);
    return res.filter(([a, b]) => b - a >= 0.25);
  };

  const ownerForRect = (sr) => {
    let bestId = frontRooms[0].id;
    let bestArea = -1;
    for (const fr of frontRooms) {
      const ox = Math.max(0, Math.min(sr.x + sr.w, fr.x + fr.w) - Math.max(sr.x, fr.x));
      const oy = Math.max(0, Math.min(sr.y + sr.h, fr.y + fr.h) - Math.max(sr.y, fr.y));
      if (ox * oy > bestArea) {
        bestArea = ox * oy;
        bestId = fr.id;
      }
    }
    return bestId;
  };

  const covForEdge = (sr, side, edgePos) => {
    const cov = [];
    const check = (list, tol) => {
      for (const o of list) {
        if (!o || o === sr) continue;
        if (side === 'north' && Math.abs((o.y + o.h) - edgePos) <= tol) cov.push([o.x, o.x + o.w]);
        else if (side === 'south' && Math.abs(o.y - edgePos) <= tol) cov.push([o.x, o.x + o.w]);
        else if (side === 'west' && Math.abs((o.x + o.w) - edgePos) <= tol) cov.push([o.y, o.y + o.h]);
        else if (side === 'east' && Math.abs(o.x - edgePos) <= tol) cov.push([o.y, o.y + o.h]);
      }
    };
    check(edgeRects, 0.08);
    check(houseRects, 0.14);
    for (const { rect: w } of passage?.walls || []) {
      // A solid wall stands along this edge, on the slab itself.
      const isFlat = side === 'north' || side === 'south';
      const at = isFlat ? [w.y, w.y + w.h] : [w.x, w.x + w.w];
      if (edgePos >= at[0] - 0.02 && edgePos <= at[1] + 0.02) cov.push(isFlat ? [w.x, w.x + w.w] : [w.y, w.y + w.h]);
    }
    // Beside the stair only the gate stays open; the rest needs a guard wall.
    if (stairRect && !gateDoor) check([stairRect], 0.14);
    if (gateDoor) {
      const gIsH = gateDoor.orientation === 'h';
      if (gIsH && side === 'north' && (Math.abs(gateDoor.yEnd - edgePos) <= 0.25 || Math.abs(gateDoor.y - edgePos) <= 0.25)) {
        cov.push([gateDoor.x - 0.1, gateDoor.xEnd + 0.1]);
      } else if (gIsH && side === 'south' && (Math.abs(gateDoor.y - edgePos) <= 0.25 || Math.abs(gateDoor.yEnd - edgePos) <= 0.25)) {
        cov.push([gateDoor.x - 0.1, gateDoor.xEnd + 0.1]);
      } else if (!gIsH && side === 'west' && (Math.abs(gateDoor.xEnd - edgePos) <= 0.25 || Math.abs(gateDoor.x - edgePos) <= 0.25)) {
        cov.push([gateDoor.y - 0.1, gateDoor.yEnd + 0.1]);
      } else if (!gIsH && side === 'east' && (Math.abs(gateDoor.x - edgePos) <= 0.25 || Math.abs(gateDoor.xEnd - edgePos) <= 0.25)) {
        cov.push([gateDoor.y - 0.1, gateDoor.yEnd + 0.1]);
      }
    }
    return cov;
  };

  // Merge collinear touching parapet segments on the same side/line and drop orphan sub-0.75 ft stubs
  const mergeCollinearSegs = (list) => {
    const out = [];
    const byLine = new Map();
    for (const seg of list) {
      const isH = seg.orientation === 'h';
      const lineKey = `${seg.side}|${seg.orientation}|${round(isH ? seg.rect.y : seg.rect.x, 2)}`;
      if (!byLine.has(lineKey)) byLine.set(lineKey, []);
      byLine.get(lineKey).push(seg);
    }
    for (const grp of byLine.values()) {
      const isH = grp[0].orientation === 'h';
      grp.sort((a, b) => (isH ? a.rect.x - b.rect.x : a.rect.y - b.rect.y));
      const cur = [grp[0]];
      for (let i = 1; i < grp.length; i++) {
        const prev = cur[cur.length - 1];
        const next = grp[i];
        const pEnd = isH ? prev.rect.x + prev.rect.w : prev.rect.y + prev.rect.h;
        const nStart = isH ? next.rect.x : next.rect.y;
        const nEnd = isH ? next.rect.x + next.rect.w : next.rect.y + next.rect.h;
        if (nStart <= pEnd + 0.06) {
          if (isH) prev.rect.w = round(Math.max(pEnd, nEnd) - prev.rect.x, 3);
          else prev.rect.h = round(Math.max(pEnd, nEnd) - prev.rect.y, 3);
        } else {
          cur.push(next);
        }
      }
      for (const s of cur) {
        const longSpan = Math.max(s.rect.w, s.rect.h);
        if (longSpan >= 0.75) out.push(s);
      }
    }
    return out;
  };

  const horizRects = [];
  const rawSegments = [];
  for (const sr of edgeRects) {
    const ownerId = ownerForRect(sr);
    for (const [side, edgePos, rY] of [
      ['north', sr.y, sr.y],
      ['south', sr.y + sr.h, sr.y + sr.h - pT],
    ]) {
      const spans = subtractSpan(sr.x, sr.x + sr.w, covForEdge(sr, side, edgePos));
      for (const [a, b] of spans) {
        const rect = { x: round(a, 3), y: round(rY, 3), w: round(b - a, 3), h: pT };
        horizRects.push(rect);
        rawSegments.push({ orientation: 'h', side, ownerId, rect });
      }
    }
  }

  for (const sr of edgeRects) {
    const ownerId = ownerForRect(sr);
    for (const [side, edgePos, rX] of [
      ['west', sr.x, sr.x],
      ['east', sr.x + sr.w, sr.x + sr.w - pT],
    ]) {
      const cov = covForEdge(sr, side, edgePos);
      // Trim vertical ends where a horizontal parapet already fills the corner
      for (const hr of horizRects) {
        const xOv = Math.min(rX + pT, hr.x + hr.w) - Math.max(rX, hr.x);
        if (xOv > 0.05) cov.push([hr.y, hr.y + hr.h]);
      }
      const spans = subtractSpan(sr.y, sr.y + sr.h, cov);
      for (const [a, b] of spans) {
        const rect = { x: round(rX, 3), y: round(a, 3), w: pT, h: round(b - a, 3) };
        rawSegments.push({ orientation: 'v', side, ownerId, rect });
      }
    }
  }

  const mergedSegments = mergeCollinearSegs(rawSegments);
  return mergedSegments.map((seg, idx) => ({
    id: `parapet_front_${idx + 1}`,
    kind: 'external',
    isParapet: true,
    isFrontSlabParapet: true,
    orientation: seg.orientation,
    side: seg.side,
    roomA: seg.ownerId,
    roomB: null,
    roomIds: [seg.ownerId],
    thicknessFt: pT,
    heightFt: parapetHeightFt,
    heightM: round(ftToM(parapetHeightFt), 4),
    bounds: rectFtTo3D(seg.rect, originX, originZ),
    openings: [],
    isHiddenSeam: false,
  }));
}

/** Terrace railings that now face the open passage go away: the passage has its own wall further out. */
function openTowardsPassage(walls, passage, originX, originZ) {
  const reach = 0.5;
  return walls.flatMap((w) => {
    if (!w.isParapet || w.isFrontSlabParapet || !w.side) return [w];
    const b = { x: w.bounds.xFt, y: w.bounds.zFt, w: w.bounds.wFt, h: w.bounds.dFt };
    const isFlat = w.side === 'north' || w.side === 'south';
    const beyond = isFlat
      ? { ...b, y: w.side === 'north' ? b.y - reach : b.y + b.h, h: reach }
      : { ...b, x: w.side === 'west' ? b.x - reach : b.x + b.w, w: reach };
    const cuts = passage.slabs
      .filter((q) => Math.min(q.x + q.w, beyond.x + beyond.w) - Math.max(q.x, beyond.x) > 0.05 && Math.min(q.y + q.h, beyond.y + beyond.h) - Math.max(q.y, beyond.y) > 0.05)
      .map((q) => (isFlat ? [q.x - 0.8, q.x + q.w + 0.8] : [q.y - 0.8, q.y + q.h + 0.8]));
    if (!cuts.length) return [w];
    const [from, to] = isFlat ? [b.x, b.x + b.w] : [b.y, b.y + b.h];
    return without(from, to, cuts, 0.3).map(([p, q], i) => ({
      ...w,
      id: i ? `${w.id}_${i + 1}` : w.id,
      openings: [],
      bounds: rectFtTo3D(isFlat ? { ...b, x: p, w: q - p } : { ...b, y: p, h: q - p }, originX, originZ),
    }));
  });
}

/**
 * Extract normalized walls and openings for a single floor.
 */
function extractNormalizedWalls(floorPlan, roomsById, originX, originZ, clearHeightFt, parapetHeightFt, geom = null, extStair = null, shell = null) {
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
  const openTerraceRects = (floorPlan.rooms || [])
    .filter((r) => r.type === 'open_terrace')
    .map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h }));
  const isInteriorTerraceStub = (rectFt, side) => {
    // Check if an open_terrace sits immediately beyond the outward face OR flanks across >=2 sides of a stub!
    const pad = 0.85;
    const hitCount = openTerraceRects.filter((tr) => {
      const ox = Math.min(rectFt.x + rectFt.w + pad, tr.x + tr.w) - Math.max(rectFt.x - pad, tr.x);
      const oy = Math.min(rectFt.y + rectFt.h + pad, tr.y + tr.h) - Math.max(rectFt.y - pad, tr.y);
      return ox > 0.1 && oy > 0.1;
    }).length;
    // Only short stubs can be interior leftovers. A longer parapet guards a real edge and must stay.
    if (Math.max(rectFt.w, rectFt.h) > 1.25) return false;
    if (hitCount >= 3) return true;
    if (hitCount >= 2) {
      const cx = rectFt.x + rectFt.w / 2;
      const cy = rectFt.y + rectFt.h / 2;
      // Check outward face probe OR whether this stub bridges directly into Front Open Terrace / adjacent deck
      const outwardProbe = side === 'north'
        ? { x: rectFt.x, y: rectFt.y - 0.8, w: rectFt.w, h: 0.7 }
        : side === 'south'
          ? { x: rectFt.x, y: rectFt.y + rectFt.h + 0.1, w: rectFt.w, h: 0.7 }
          : side === 'west'
            ? { x: rectFt.x - 0.8, y: rectFt.y, w: 0.7, h: rectFt.h }
            : { x: rectFt.x + rectFt.w + 0.1, y: rectFt.y, w: 0.7, h: rectFt.h };
      const hitsOutward = openTerraceRects.some((tr) =>
        Math.min(outwardProbe.x + outwardProbe.w, tr.x + tr.w) - Math.max(outwardProbe.x, tr.x) > 0.05 &&
        Math.min(outwardProbe.y + outwardProbe.h, tr.y + tr.h) - Math.max(outwardProbe.y, tr.y) > 0.05
      );
      if (hitsOutward) return true;
      // Also catch diagonal L-junctions where open_terrace occupies >= 2 of 4 surrounding quadrants
      const diagHit = [
        [cx - 0.8, cy - 0.8], [cx + 0.8, cy - 0.8],
        [cx - 0.8, cy + 0.8], [cx + 0.8, cy + 0.8],
      ].filter(([px, py]) =>
        openTerraceRects.some((tr) => px >= tr.x && px <= tr.x + tr.w && py >= tr.y && py <= tr.y + tr.h)
      ).length;
      return diagHit >= 3;
    }
    return false;
  };

  for (const w of conn.externalWalls || []) {
    const rm = roomsById.get(w.roomId);
    const isParapet = rm?.type === 'open_terrace';
    const wallRectFt = wallSegmentToRectFt(w);
    const heightFt = isParapet ? parapetHeightFt : clearHeightFt;
    const matched = matchingOpeningsForWall(w);
    let normOps = matched
      .filter((op) => !(isParapet && (op.kind === 'window' || op.kind === 'ventilator')))
      .map((op) => normalizeOpening(op, rm?.type || 'living', wallRectFt, w.orientation, originX, originZ))
      .map((op) => (isParapet && (op.isStairAccess || op.kind === 'open_arch'))
        ? { ...op, heightFt: parapetHeightFt, heightM: round(ftToM(parapetHeightFt), 4) }
        : op);

    // Skip short parapet wall stubs surrounded inside contiguous Open Terrace bays (e.g. L-junctions into Front Open Terrace)
    if (isParapet && !floorPlan.shell && normOps.length === 0 && isInteriorTerraceStub(wallRectFt, w.side)) {
      continue;
    }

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
      roomB: w.terraceRoomId || null,
      roomIds: [w.roomId, w.terraceRoomId].filter(Boolean),
      thicknessFt: w.thickness || ARCH_CONSTANTS_FT.extWallThickness,
      heightFt,
      heightM: round(ftToM(heightFt), 4),
      bounds: rectFtTo3D(wallRectFt, originX, originZ),
      openings: normOps,
      isHiddenSeam: false,
    });
  }

  // 1b. Exposed exterior parapet walls around the front terrace slab
  if (geom) {
    walls.push(...buildFrontSlabParapetWalls(floorPlan, geom, extStair, originX, originZ, parapetHeightFt, shell));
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
    const openSeam = isOpenPlanSeam(a?.type, b?.type);
    if (sameMerge || bothTerrace || (openSeam && !w.keep)) continue;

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

  // A plan drawn by hand already says exactly what fills the joints between its walls.
  if (floorPlan.shell) {
    floorPlan.shell.inner.forEach((r, i) => {
      const near = (floorPlan.rooms || []).filter((o) => o.x < r.x + r.w + 0.5 && o.x + o.w > r.x - 0.5 && o.y < r.y + r.h + 0.5 && o.y + o.h > r.y - 0.5);
      walls.push({
        id: `int_joint_${i + 1}`, kind: 'internal', isParapet: false, orientation: r.w >= r.h ? 'h' : 'v', side: null, sideA: null, sideB: null,
        roomA: near[0]?.id || null, roomB: near[1]?.id || null, roomIds: near.map((o) => o.id), thicknessFt: Math.min(r.w, r.h),
        heightFt: clearHeightFt, heightM: round(ftToM(clearHeightFt), 4), bounds: rectFtTo3D(r, originX, originZ), openings: [], isHiddenSeam: false,
      });
    });
    return walls;
  }

  // 3. Seal collinear 4.5" (0.375 ft) junction slots along external & terrace_boundary walls
  //    where internal partitions / merged wings meet the outer building wall!
  const sealCollinearGaps = (groupWalls, kindLabel) => {
    const fillers = [];
    for (let i = 0; i < groupWalls.length; i++) {
      for (let j = i + 1; j < groupWalls.length; j++) {
        const a = groupWalls[i];
        const b = groupWalls[j];
        if (a.orientation !== b.orientation) continue;
        if (kindLabel === 'external' && a.side !== b.side) continue;
        const isH = a.orientation === 'h';
        const aPos = isH ? a.bounds.zFt : a.bounds.xFt;
        const bPos = isH ? b.bounds.zFt : b.bounds.xFt;
        const aThick = isH ? a.bounds.dFt : a.bounds.wFt;
        const bThick = isH ? b.bounds.dFt : b.bounds.wFt;
        if (Math.abs(aPos - bPos) > 0.08 || Math.abs(aThick - bThick) > 0.08) continue;

        const a0 = isH ? a.bounds.xFt : a.bounds.zFt;
        const a1 = a0 + (isH ? a.bounds.wFt : a.bounds.dFt);
        const b0 = isH ? b.bounds.xFt : b.bounds.zFt;
        const b1 = b0 + (isH ? b.bounds.wFt : b.bounds.dFt);
        const gapStart = Math.min(a1, b1);
        const gapEnd = Math.max(a0, b0);
        const gap = round(gapEnd - gapStart, 3);
        if (gap <= 0.03 || gap > 0.55) continue;

        const gapRectFt = isH
          ? { x: round(gapStart, 3), y: round(aPos, 3), w: gap, h: aThick }
          : { x: round(aPos, 3), y: round(gapStart, 3), w: aThick, h: gap };
        // Skip if already covered by an existing wall in `walls` or `fillers`
        const alreadyCovered = [...walls, ...fillers].some((ew) => {
          const eb = ew.bounds;
          const ox = Math.min(gapRectFt.x + gapRectFt.w, eb.xFt + eb.wFt) - Math.max(gapRectFt.x, eb.xFt);
          const oy = Math.min(gapRectFt.y + gapRectFt.h, eb.zFt + eb.dFt) - Math.max(gapRectFt.y, eb.zFt);
          return ox > gap * 0.6 && oy > aThick * 0.6;
        });
        if (alreadyCovered) continue;

        const useParapet = Boolean(a.isParapet && b.isParapet);
        const touchTB = (a.isParapet !== b.isParapet) && walls.some((tw) => {
          if (tw.kind !== 'terrace_boundary') return false;
          return wallRectsTouchFt(gapRectFt, { x: tw.bounds.xFt, y: tw.bounds.zFt, w: tw.bounds.wFt, h: tw.bounds.dFt }, 0.08);
        });
        const finalParapet = (a.isParapet !== b.isParapet) ? !touchTB : useParapet;
        const finalHFt = finalParapet ? parapetHeightFt : clearHeightFt;

        fillers.push({
          id: `${kindLabel}_seal_${fillers.length + 1}`,
          kind: kindLabel,
          isParapet: finalParapet,
          orientation: a.orientation,
          side: a.side || null,
          roomA: a.roomA,
          roomB: b.roomA,
          roomIds: Array.from(new Set([...(a.roomIds || []), ...(b.roomIds || [])])),
          thicknessFt: aThick,
          heightFt: finalHFt,
          heightM: round(ftToM(finalHFt), 4),
          bounds: rectFtTo3D(gapRectFt, originX, originZ),
          openings: [],
          isHiddenSeam: false,
        });
      }
    }
    return fillers;
  };

  const extToSeal = walls.filter((w) => w.kind === 'external' && !w.isFrontSlabParapet);
  walls.push(...sealCollinearGaps(extToSeal, 'external'));
  const tbToSeal = walls.filter((w) => w.kind === 'terrace_boundary');
  walls.push(...sealCollinearGaps(tbToSeal, 'terrace_boundary'));

  // 4. Seal perpendicular L-corners on terrace_boundary walls and end-caps where terrace_boundary meets full external walls
  const roomRectsFt = (floorPlan.rooms || []).map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h }));
  const boxClearAndFree = (box) => {
    if (box.w <= 0.03 || box.h <= 0.03) return false;
    const hitsRoom = roomRectsFt.some((r) => {
      const ox = Math.min(box.x + box.w, r.x + r.w) - Math.max(box.x, r.x);
      const oy = Math.min(box.y + box.h, r.y + r.h) - Math.max(box.y, r.y);
      return ox > 0.03 && oy > 0.03;
    });
    if (hitsRoom) return false;
    return !walls.some((ew) => {
      const eb = ew.bounds;
      const ox = Math.min(box.x + box.w, eb.xFt + eb.wFt) - Math.max(box.x, eb.xFt);
      const oy = Math.min(box.y + box.h, eb.zFt + eb.dFt) - Math.max(box.y, eb.zFt);
      return ox > box.w * 0.6 && oy > box.h * 0.6;
    });
  };
  const pushJunctionSeal = (box, kind, side, roomIds) => {
    walls.push({
      id: `${kind}_jct_${walls.length + 1}`,
      kind,
      isParapet: false,
      orientation: box.w >= box.h ? 'h' : 'v',
      side: side || null,
      roomA: roomIds[0] || null,
      roomB: roomIds[1] || null,
      roomIds,
      thicknessFt: Math.min(box.w, box.h),
      heightFt: clearHeightFt,
      heightM: round(ftToM(clearHeightFt), 4),
      bounds: rectFtTo3D(box, originX, originZ),
      openings: [],
      isHiddenSeam: false,
    });
  };

  const fullIntWalls = walls.filter((w) => (w.kind === 'terrace_boundary' || w.kind === 'internal') && !w.isParapet);
  for (let i = 0; i < fullIntWalls.length; i++) {
    for (let j = i + 1; j < fullIntWalls.length; j++) {
      const a = fullIntWalls[i];
      const b = fullIntWalls[j];
      if (a.orientation === b.orientation) continue;
      if (a.kind !== 'terrace_boundary' && b.kind !== 'terrace_boundary') continue;
      const hW = a.orientation === 'h' ? a : b;
      const vW = a.orientation === 'v' ? a : b;
      const hR = { x: hW.bounds.xFt, y: hW.bounds.zFt, w: hW.bounds.wFt, h: hW.bounds.dFt };
      const vR = { x: vW.bounds.xFt, y: vW.bounds.zFt, w: vW.bounds.wFt, h: vW.bounds.dFt };
      const box = { x: vR.x, y: hR.y, w: vR.w, h: hR.h };
      if (wallRectsTouchFt(box, hR, 0.08) && wallRectsTouchFt(box, vR, 0.08) && boxClearAndFree(box)) {
        pushJunctionSeal(box, 'terrace_boundary', null, Array.from(new Set([...(hW.roomIds || []), ...(vW.roomIds || [])])));
      }
    }
  }

  const fullExtWalls = walls.filter((w) => w.kind === 'external' && !w.isParapet);
  const fullTbs = walls.filter((w) => w.kind === 'terrace_boundary' && !w.isParapet);
  for (const ew of fullExtWalls) {
    for (const tb of fullTbs) {
      if (ew.orientation === tb.orientation) continue;
      const eR = { x: ew.bounds.xFt, y: ew.bounds.zFt, w: ew.bounds.wFt, h: ew.bounds.dFt };
      const tR = { x: tb.bounds.xFt, y: tb.bounds.zFt, w: tb.bounds.wFt, h: tb.bounds.dFt };
      const box = ew.orientation === 'h'
        ? { x: tR.x, y: eR.y, w: tR.w, h: eR.h }
        : { x: eR.x, y: tR.y, w: eR.w, h: tR.h };
      if (wallRectsTouchFt(box, eR, 0.08) && wallRectsTouchFt(box, tR, 0.08) && boxClearAndFree(box)) {
        pushJunctionSeal(box, 'external', ew.side, Array.from(new Set([...(ew.roomIds || []), ...(tb.roomIds || [])])));
      }
    }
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

  const findSolidRuns = (wall, roomBox, minLen = 0.7) => {
    const isH = wall.orientation === 'h';
    const w0 = isH ? Math.max(wall.bounds.minXM, roomBox.minXM + 0.05) : Math.max(wall.bounds.minZM, roomBox.minZM + 0.05);
    const w1 = isH ? Math.min(wall.bounds.maxXM, roomBox.maxXM - 0.05) : Math.min(wall.bounds.maxZM, roomBox.maxZM - 0.05);
    if (w1 - w0 < minLen) return [];

    // Subtract openings (doors, arches, full windows) to obtain truly solid wall spans
    const blocked = (wall.openings || []).map((op) => {
      const half = op.widthM / 2 + 0.12;
      const c = isH ? op.cxM : op.czM;
      return [c - half, c + half];
    }).sort((a, b) => a[0] - b[0]);

    const runs = [];
    let cur = w0;
    for (const [b0, b1] of blocked) {
      if (b0 > cur + Math.min(0.35, minLen)) runs.push([cur, Math.min(b0, w1)]);
      cur = Math.max(cur, b1);
    }
    if (w1 > cur + Math.min(0.35, minLen)) runs.push([cur, w1]);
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
    const found = {}; // one straight wall can be built from several pieces: add them up per side
    for (const w of walls) {
      if (w.isParapet || w.orientation !== (isH ? 'h' : 'v')) continue;
      const dist = isH
        ? Math.min(Math.abs(b.minZM - w.bounds.maxZM), Math.abs(b.maxZM - w.bounds.minZM), Math.abs(b.czM - w.bounds.czM))
        : Math.min(Math.abs(b.minXM - w.bounds.maxXM), Math.abs(b.maxXM - w.bounds.minXM), Math.abs(b.cxM - w.bounds.cxM));
      if (dist > 0.36) continue;
      // Judged from the TV itself: the middle of an L-shaped hall can lie on the wall's other side.
      const side = getWallSideForRoom(w, b);
      if (item.side && side !== item.side) continue;
      const runs = findSolidRuns(w, roomBox, 0.1);
      const i0 = isH ? b.minXM : b.minZM;
      const i1 = isH ? b.maxXM : b.maxZM;
      for (const [r0, r1] of runs) {
        const len = Math.min(i1, r1) - Math.max(i0, r0);
        if (len <= 0) continue;
        found[side] = (found[side] || 0) + len;
        if (found[side] >= (i1 - i0) * 0.72) return { wall: w, side };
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
        // Secondary pass across shorter solid piers (>= 0.68 m) or slightly adjusted sofa-adjacent solid wall
        const minLen = 0.68;
        const shortCands = [];
        for (const w of room.walls) {
          if (w.isParapet) continue;
          const part = room.parts.find((p) => w.roomIds.includes(p.id));
          if (!part) continue;
          const pb = part.bounds;
          const isH = w.orientation === 'h';
          const side = getWallSideForRoom(w, pb);
          for (const [r0, r1] of findSolidRuns(w, pb)) {
            if (r1 - r0 < minLen) continue;
            const useLen = Math.min(consoleLen, r1 - r0 - 0.08);
            const mid = (r0 + r1) / 2;
            const wM = isH ? useLen : consoleDepth;
            const dM = isH ? consoleDepth : useLen;
            const cxM = isH ? mid : (side === 'west' ? w.bounds.maxXM + wM / 2 + 0.03 : w.bounds.minXM - wM / 2 - 0.03);
            const czM = isH ? (side === 'north' ? w.bounds.maxZM + dM / 2 + 0.03 : w.bounds.minZM - dM / 2 - 0.03) : mid;
            const minXM = cxM - wM / 2;
            const maxXM = cxM + wM / 2;
            const minZM = czM - dM / 2;
            const maxZM = czM + dM / 2;
            if (minXM < pb.minXM + 0.01 || maxXM > pb.maxXM - 0.01 || minZM < pb.minZM + 0.01 || maxZM > pb.maxZM - 0.01) continue;
            const clashes = others.some((o) =>
              rangesOverlap(minXM, maxXM, o.bounds.minXM, o.bounds.maxXM, 0.04)
              && rangesOverlap(minZM, maxZM, o.bounds.minZM, o.bounds.maxZM, 0.04)
            );
            if (!clashes) shortCands.push({ score: (r1 - r0) * 10, side, wM, dM, cxM, czM, minXM, maxXM, minZM, maxZM });
          }
        }
        if (shortCands.length > 0) {
          shortCands.sort((a, b) => b.score - a.score);
          const best = shortCands[0];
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
}

/**
 * Normalize furniture items belonging to a room part.
 */
// The 2D plan's `facing` on these is the way the *person* faces (cooking or praying towards
// the east); 3D needs the way the front of the unit faces, which is back at the person.
const PERSON_FACING_KINDS = new Set(['stove', 'altar', 'pooja_altar']);
const OPPOSITE_SIDE = { north: 'south', south: 'north', east: 'west', west: 'east' };

function extractRoomFurniture(room, originX, originZ) {
  const items = [];
  for (const f of room.furniture || []) {
    if (f.kind === 'tv_partition') continue; // in plans saved before wooden partitions were dropped
    const bounds = rectFtTo3D(f, originX, originZ);
    items.push({
      id: `${room.id}_${f.id || items.length + 1}`,
      rawId: f.id || null,
      roomId: room.id,
      kind: f.kind,
      label: f.label || f.kind,
      side: f.side || null,
      facing: (PERSON_FACING_KINDS.has(f.kind) ? OPPOSITE_SIDE[f.facing] : f.facing) || null,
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
    tiers: Number(extStair.tiers || si.tiers) || Math.max(1, floorCount),
    principalAscentDir: si.principalAscentDir || 'south',
    flights: (si.flights || []).map(mapFlight),
    landings: (si.landings || []).map((l) => rectFtTo3D(l, originX, originZ)),
    upperFlights: (si.upperFlights || si.flights || []).map(mapFlight),
    upperLandings: (si.upperLandings || si.landings || []).map((l) => rectFtTo3D(l, originX, originZ)),
    upperLandingBounds: si.upperLandingRect ? rectFtTo3D(si.upperLandingRect, originX, originZ) : null,
    upperTerraceEdge: si.upperTerraceEdge ? {
      ...si.upperTerraceEdge,
      wallPosM: round(ftToM(si.upperTerraceEdge.wallPos - (si.upperTerraceEdge.orientation === 'v' ? originX : originZ)), 4),
      startM: round(ftToM(si.upperTerraceEdge.start - (si.upperTerraceEdge.orientation === 'v' ? originZ : originX)), 4),
      endM: round(ftToM(si.upperTerraceEdge.end - (si.upperTerraceEdge.orientation === 'v' ? originZ : originX)), 4),
    } : null,
    stairTerraceGate: null,
    tierTerraceGates: [],
  };
}

/** One storey of a closed side of the stair tower: a wall with a tall pane of glass, and at the bottom the way in. */
function towerWall(w, floorIndex, floorCount, { baseM, storeyM, slabM, to3D }) {
  const isTop = floorIndex === floorCount - 1;
  const bounds = to3D(w.rect);
  const from = w.orientation === 'h' ? w.rect.x : w.rect.y;
  const along = ([a, b]) => ({ localStartM: round(ftToM(a - from), 4), localEndM: round(ftToM(b - from), 4) });
  const y0 = floorIndex ? baseM + floorIndex * storeyM : 0;
  const y1 = baseM + (floorIndex + 1) * storeyM - (isTop ? slabM : 0);
  return {
    id: `tower_f${floorIndex}_${w.side}_${round(from, 1)}`, floorIndex, side: w.side, orientation: w.orientation, bounds,
    y0M: round(y0, 4), y1M: round(y1, 4),
    door: w.door ? { ...along(w.door), y0M: 0, y1M: round(baseM + ftToM(SHELL_FT.entryHead), 4) } : null,
    glass: w.glass ? { ...along(w.glass), y0M: round(floorIndex ? y0 : baseM + 0.85, 4), y1M: round(isTop ? y1 - 0.34 : y1, 4) } : null,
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

  const shell = houseShell(candidate);
  const to3D = (r) => rectFtTo3D(r, originX, originZ);
  const floors = [];
  const allLogicalRooms = [];
  const roomsById = new Map();

  for (let i = 0; i < candidate.floors.length; i++) {
    const fp = candidate.floors[i];
    const baseElevFt = plinthFt + i * floorToFloorFt;
    const baseElevM = round(ftToM(baseElevFt), 4);
    const floorRoomsById = new Map(fp.rooms.map((r) => [r.id, r]));

    // Extract walls & openings
    const passage = i >= 1 ? shell.passage : null;
    let walls = extractNormalizedWalls(fp, floorRoomsById, originX, originZ, clearWallFt, parapetFt, geom, candidate.externalStair, shell);
    if (passage) walls = openTowardsPassage(walls, passage, originX, originZ);

    // Build corner pillars covering floor innerRect (upperInnerRect on F1+ extended to 0 ft zeroLotSide!)
    const upperMeta = i >= 1 ? (geom.upperFloorMeta || null) : null;
    const innerForFloor = upperMeta?.upperInnerRect || geom.innerRect;
    const rawWingForFloor = upperMeta ? upperMeta.upperWingInnerRect : geom.frontWingInnerRect;
    const wingInnerForFloor = i === 0
      ? (geom.frontWingInnerRect || null)
      : (rawWingForFloor && fp.rooms.some((r) => !r.isFrontSlabTerrace && (
          r.x < innerForFloor.x - 0.1 || r.x + r.w > innerForFloor.x + innerForFloor.w + 0.1 ||
          r.y < innerForFloor.y - 0.1 || r.y + r.h > innerForFloor.y + innerForFloor.h + 0.1
        )) ? rawWingForFloor : null);
    // Also remove any tiny parapet stub at an interior L-junction surrounded by open_terrace
    const floorTerraces = (fp.rooms || []).filter((r) => r.type === 'open_terrace');
    const isSurroundedParapetStub = (rectFt) => {
      if (Math.max(rectFt.w, rectFt.h) > 1.25) return false;
      const cx = rectFt.x + rectFt.w / 2;
      const cy = rectFt.y + rectFt.h / 2;
      const diagHit = [
        [cx - 0.9, cy - 0.9], [cx + 0.9, cy - 0.9],
        [cx - 0.9, cy + 0.9], [cx + 0.9, cy + 0.9],
      ].filter(([px, py]) =>
        floorTerraces.some((tr) => px >= tr.x && px <= tr.x + tr.w && py >= tr.y && py <= tr.y + tr.h)
      ).length;
      return diagHit >= 3;
    };
    const isInteriorParapetTile = (w) => {
      if (!w.isParapet || w.openings?.length) return false;
      const rFt = { x: w.bounds.xFt, y: w.bounds.zFt, w: w.bounds.wFt, h: w.bounds.dFt };
      return isSurroundedParapetStub(rFt);
    };
    for (let wi = walls.length - 1; wi >= 0 && !fp.shell; wi--) {
      if (isInteriorParapetTile(walls[wi])) walls.splice(wi, 1);
    }
    // Re-filter corner pillars after interior terrace stub removal so no orphan post remains
    const filteredWallsFt = walls.map((w) => ({
      kind: w.kind,
      isParapet: Boolean(w.isParapet),
      rectFt: { x: w.bounds.xFt, y: w.bounds.zFt, w: w.bounds.wFt, h: w.bounds.dFt },
    }));
    // Where an L-shaped plan steps out, a corner pillar can land inside a window: drop those.
    const openingsFt = [...(fp.windows || []), ...(fp.connectivity?.doors || []).filter((d) => !d.isTerraceSeam)];
    const cleanedPillars = fp.shell
      ? [...fp.shell.posts.map((p) => ({ ...p, isParapet: false })), ...fp.shell.guardPosts.map((p) => ({ ...p, isParapet: true }))]
      : buildCornerPillarsFt(innerForFloor, wingInnerForFloor, extT, fp.rooms, filteredWallsFt).filter((p) => !openingsFt.some((o) =>
        Math.min(p.x + p.w, o.xEnd) - Math.max(p.x, o.x) > 0.05
        && Math.min(p.y + p.h, o.yEnd) - Math.max(p.y, o.y) > 0.05));
    const cornerPillars = cleanedPillars
      .filter((p) => !p.isParapet)
      .map((p) => rectFtTo3D(p, originX, originZ));
    const parapetCornerPillars = cleanedPillars
      .filter((p) => p.isParapet && !passage?.slabs.some((q) => Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x) > -0.3 && Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y) > -0.3))
      .map((p) => rectFtTo3D(p, originX, originZ));

    // Normalized raw room parts
    const parts = fp.rooms.map((rm) => ({
      id: rm.id,
      name: rm.name,
      type: rm.type,
      floorIndex: i,
      isBedroom: Boolean(rm.isBedroom),
      isExtension: Boolean(rm.isExtension),
      isFrontSlabTerrace: Boolean(rm.isFrontSlabTerrace),
      mergeGroup: rm.mergeGroup || null,
      logicalKey: logicalKeyForRoom(rm, fp.rooms),
      bounds: rectFtTo3D(rm, originX, originZ),
      areaSqFt: round(rm.w * rm.h, 2),
      zone: getVastuZoneForPoint(rm.x + rm.w / 2, rm.y + rm.h / 2, innerForFloor),
      furniture: extractRoomFurniture(rm, originX, originZ),
    }));

    // Group raw parts into logical rooms (skipping pure narrow passages in "Explore Individual Rooms",
    // while keeping them inside full-house geometry and room lookup!)
    const logicalMap = new Map();
    for (const p of parts) {
      const k = p.logicalKey;
      if (!logicalMap.has(k)) {
        logicalMap.set(k, {
          id: p.isExtension ? `f${i}_${k}` : p.id,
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
    const terraceBridges = (fp.connectivity?.internalWalls || [])
      .filter((w) => w.isTerraceBridge)
      .map((w) => ({
        id: w.id,
        orientation: w.orientation,
        roomA: w.roomA,
        roomB: w.roomB,
        bounds: rectFtTo3D(wallSegmentToRectFt(w), originX, originZ),
      }));
    const ust = fp.connectivity?.upperStairDoor;
    const stairTerraceGate = ust?.isTerraceGate
      ? {
          id: ust.id,
          side: ust.side,
          orientation: ust.orientation,
          roomId: ust.roomA,
          bounds: rectFtTo3D(
            { x: ust.x, y: ust.y, w: Math.max(0.1, ust.xEnd - ust.x), h: Math.max(0.1, ust.yEnd - ust.y) },
            originX,
            originZ
          ),
        }
      : null;

    const upperCompoundWalls = passage ? passage.walls.map((w) => ({
      id: `passage_${w.part}`, side: w.side, orientation: w.orientation, bounds: to3D(w.rect), heightM: round(ftToM(SHELL_FT.passageWall), 4),
    })) : null;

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
      zeroLotSide: i >= 1 ? (fp.zeroLotSide || upperMeta?.zeroLotSide || null) : null,
      // Open way along the wider side and behind the house, out to the plot line.
      passageSlabs: passage ? passage.slabs.map(to3D) : [],
      passageDecks: passage ? passage.decks.map(to3D) : [],
      passageColumns: passage ? passage.columns.map(to3D) : [],
      upperCompoundWalls,
      parts,
      rooms: logicalRooms,
      walls,
      cornerPillars,
      parapetCornerPillars,
      doors,
      windows,
      enclosedSlabs,
      terraceSlabs,
      terraceBridges,
      stairTerraceGate,
    });
  }

  // Normalize parking bay & vehicles
  const parking = candidate.parking
    ? {
        type: candidate.parking.type,
        label: candidate.parking.label,
        bayBounds: candidate.parking.bayRect ? rectFtTo3D(candidate.parking.bayRect, originX, originZ) : null,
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
  const frontCeilingSlab = geom.frontCeilingSlab
    ? {
        slabFrontOffsetFt: geom.frontCeilingSlab.slabFrontOffsetFt ?? 1.0,
        uvSpan: geom.frontCeilingSlab.uvSpan ? { ...geom.frontCeilingSlab.uvSpan } : null,
        outerBoundsList: (geom.frontCeilingSlab.outerRects || []).map((r) => ({
          ...rectFtTo3D(r, originX, originZ),
          uv: r.uv ? { ...r.uv } : null,
        })),
        clearTerraceBoundsList: (geom.frontCeilingSlab.clearTerraceRects || []).map((r) => ({
          ...rectFtTo3D(r, originX, originZ),
          uv: r.uv ? { ...r.uv } : null,
        })),
        upperOuterBoundsList: (geom.upperFloorMeta?.upperFrontSlabOuterRects || geom.frontCeilingSlab.outerRects || []).map((r) => ({
          ...rectFtTo3D(r, originX, originZ),
          uv: r.uv ? { ...r.uv } : null,
        })),
        upperClearTerraceBoundsList: (geom.upperFloorMeta?.upperFrontSlabClearRects || geom.frontCeilingSlab.clearTerraceRects || []).map((r) => ({
          ...rectFtTo3D(r, originX, originZ),
          uv: r.uv ? { ...r.uv } : null,
        })),
        columns: (geom.frontCeilingSlab.columns || []).map((c) => ({
          id: c.id || null,
          bounds: rectFtTo3D(c, originX, originZ),
          uv: c.uv ? { ...c.uv } : null,
        })),
      }
    : null;

  const storeyM = ftToM(floorToFloorFt);
  const externalStair = shell.hasStairs ? extractExternalStair(candidate.externalStair, candidate.floors.length, originX, originZ, plinthFt) : null;
  if (externalStair) {
    externalStair.tierTerraceGates = [floors[1]?.stairTerraceGate || null, floors[2]?.stairTerraceGate || null];
    externalStair.stairTerraceGate = externalStair.tierTerraceGates[0];
    externalStair.flightTiers = shell.flightTiers;
    externalStair.isInside = Boolean(candidate.externalStair.isInside);
    // Stairs that the customer drew for a single floor come out through the roof.
    externalStair.isOpenToSky = candidate.floors.length === 1;
    externalStair.stepsInWell = Boolean(shell.steps?.inShaft);
    externalStair.towerWalls = shell.stairWalls.flatMap((list, i) => list.map((w) => towerWall(w, i, candidate.floors.length, { baseM: ftToM(plinthFt), storeyM, slabM: ftToM(slabFt), to3D })));
  }

  const topFloor = floors[floors.length - 1];
  topFloor.roofPlates = shell.roof.map(to3D);
  topFloor.roofGate = shell.roofGate ? to3D(shell.roofGate) : null;
  const roofTopM = round(ftToM(plinthFt) + floors.length * storeyM, 4);
  const roofSteps = shell.steps ? {
    floorIndex: shell.steps.floorIndex,
    direction: shell.steps.direction,
    treads: shell.steps.treads,
    inShaft: shell.steps.inShaft,
    roofSide: geom.facing, // the roof lies towards the road from the steps
    bounds: to3D(shell.steps.flight),
    platform: shell.steps.platform ? to3D(shell.steps.platform) : null,
    baseM: shell.steps.isFromGround ? 0 : topFloor.baseElevM,
    topM: roofTopM,
  } : null;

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
      upperOuterBounds: geom.upperFloorMeta?.upperOuterRect ? rectFtTo3D(geom.upperFloorMeta.upperOuterRect, originX, originZ) : null,
      upperInnerBounds: geom.upperFloorMeta?.upperInnerRect ? rectFtTo3D(geom.upperFloorMeta.upperInnerRect, originX, originZ) : null,
      frontWingOuterBounds: geom.frontWingRect ? rectFtTo3D(geom.frontWingRect, originX, originZ) : null,
      ...(geom.footprint ? { footprintBounds: geom.footprint.map((r) => rectFtTo3D(r, originX, originZ)) } : {}),
      frontWingInnerBounds: geom.frontWingInnerRect ? rectFtTo3D(geom.frontWingInnerRect, originX, originZ) : null,
      upperWingInnerBounds: geom.upperFloorMeta?.upperWingInnerRect ? rectFtTo3D(geom.upperFloorMeta.upperWingInnerRect, originX, originZ) : null,
      zeroLotSide: geom.upperFloorMeta?.zeroLotSide || null,
      wideSetbackSide: geom.upperFloorMeta?.wideSetbackSide || null,
      frontCeilingSlab,
      plinthHeightFt: plinthFt,
      plinthHeightM: round(ftToM(plinthFt), 4),
      extWallThicknessFt: extT,
      extWallThicknessM: round(ftToM(extT), 4),
      intWallThicknessFt: geom.intWallThickness || ARCH_CONSTANTS_FT.intWallThickness,
      intWallThicknessM: round(ftToM(geom.intWallThickness || ARCH_CONSTANTS_FT.intWallThickness), 4),
      totalHeightFt: round(totalHeightFt, 2),
      totalHeightM: round(ftToM(totalHeightFt), 4),
    },
    externalStair,
    roofSteps,
    parking,
    rearCornerBath,
    floorCount: candidate.floors.length,
    // A customer's drawing may not show its stairs; the house is still built.
    ...(candidate.isDrawn && candidate.floors.length > 1 && !externalStair ? { isWithoutStairs: true } : {}),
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
    f1Entry: (() => {
      const f1e = candidate.floors[1]?.connectivity?.upperHouseEntryDoor;
      if (!f1e) return null;
      return {
        id: f1e.id,
        side: f1e.side || null,
        roomId: f1e.roomA,
        terraceRoomId: f1e.roomB || null,
        cxM: round(ftToM((f1e.x + f1e.xEnd) / 2 - originX), 4),
        czM: round(ftToM((f1e.y + f1e.yEnd) / 2 - originZ), 4),
        widthM: round(ftToM(f1e.width || 3.5), 4),
      };
    })(),
  };
}
