/**
 * WallBuilder — constructs solid 3D walls with TRUE rectangular openings
 * (left pier, right pier, sill below windows, lintel above doors/windows).
 *
 * Also returns solid wall collision AABBs (excluding doorway/arch openings!)
 * so the first-person WalkthroughController collides strictly with real walls.
 */

import * as THREE from '../../vendor/three/three.module.js';

function addBox(group, w, h, d, cx, cy, cz, mat, castShadow = true, receiveShadow = true, userData = {}) {
  if (w <= 0.004 || h <= 0.004 || d <= 0.004) return null;
  const geo = new THREE.BoxGeometry(w, h, d);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(cx, cy, cz);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  Object.assign(mesh.userData, userData);
  group.add(mesh);
  return mesh;
}

/**
 * Build a single normalized wall segment with real cut openings.
 *
 * @param {object} wall Normalized wall from floorPlanDataAdapter
 * @param {number} baseElevM Floor elevation (metres)
 * @param {MaterialManager} mats
 * @param {object} [opts] { roomHighlight?: boolean }
 * @returns {{ group: THREE.Group, colliders: Array<{ minX, maxX, minZ, maxZ, minY, maxY, floorIndex }> }}
 */
export function buildWallSegment(wall, baseElevM, mats, opts = {}) {
  const group = new THREE.Group();
  group.name = `wall_${wall.id}`;
  const colliders = [];

  const b = wall.bounds;
  const isHoriz = wall.orientation === 'h';
  const lengthM = isHoriz ? b.wM : b.dM;
  const thickM = isHoriz ? b.dM : b.wM;
  const wallH = wall.heightM;
  const matKey = wall.isParapet
    ? 'parapet'
    : (wall.kind === 'external' || wall.kind === 'terrace_boundary')
      ? 'wallExterior'
      : 'wallInterior';
  const mat = mats.get(matKey);
  const floorIndex = opts.floorIndex ?? 0;

  const pushBox = (u0, u1, v0, v1, isSolidForWalkthrough = true) => {
    const segLen = u1 - u0;
    const segH = v1 - v0;
    if (segLen <= 0.004 || segH <= 0.004) return;
    const uMid = (u0 + u1) / 2;
    const yMid = baseElevM + (v0 + v1) / 2;

    if (isHoriz) {
      const cx = b.minXM + uMid;
      addBox(group, segLen, segH, thickM, cx, yMid, b.czM, mat, true, true, { wallId: wall.id, kind: wall.kind, isParapet: wall.isParapet });
      if (isSolidForWalkthrough && v0 < 1.8 && v1 > 0.3) {
        colliders.push({
          minX: b.minXM + u0,
          maxX: b.minXM + u1,
          minZ: b.minZM,
          maxZ: b.maxZM,
          minY: baseElevM + v0,
          maxY: baseElevM + v1,
          floorIndex,
        });
      }
    } else {
      const cz = b.minZM + uMid;
      addBox(group, thickM, segH, segLen, b.cxM, yMid, cz, mat, true, true, { wallId: wall.id, kind: wall.kind, isParapet: wall.isParapet });
      if (isSolidForWalkthrough && v0 < 1.8 && v1 > 0.3) {
        colliders.push({
          minX: b.minXM,
          maxX: b.maxXM,
          minZ: b.minZM + u0,
          maxZ: b.minZM + u1,
          minY: baseElevM + v0,
          maxY: baseElevM + v1,
          floorIndex,
        });
      }
    }
  };

  // Sort & clamp openings along this wall segment
  const ops = (wall.openings || [])
    .map((op) => ({
      ...op,
      u0: Math.max(0, Math.min(lengthM, op.localStartM)),
      u1: Math.max(0, Math.min(lengthM, op.localEndM)),
    }))
    .filter((op) => op.u1 - op.u0 > 0.05)
    .sort((a, bOp) => a.u0 - bOp.u0);

  if (ops.length === 0) {
    pushBox(0, lengthM, 0, wallH, true);
  } else {
    let cursor = 0;
    for (const op of ops) {
      if (op.u0 > cursor + 0.005) {
        pushBox(cursor, op.u0, 0, wallH, true);
      }
      // Sill below window / ventilator
      if (op.sillM > 0.01) {
        pushBox(op.u0, op.u1, 0, Math.min(op.sillM, wallH), true);
      }
      // Lintel header above door / arch / window
      const topY = Math.min(wallH, op.sillM + op.heightM);
      if (topY < wallH - 0.01) {
        pushBox(op.u0, op.u1, topY, wallH, false);
      }
      cursor = Math.max(cursor, op.u1);
    }
    if (cursor < lengthM - 0.005) {
      pushBox(cursor, lengthM, 0, wallH, true);
    }
  }

  // Subtle coping cap on top of terrace parapet walls
  if (wall.isParapet) {
    const capH = 0.06;
    const capOver = 0.04;
    if (isHoriz) {
      addBox(group, lengthM + capOver, capH, thickM + capOver, b.cxM, baseElevM + wallH + capH / 2, b.czM, mats.get('compoundCap'), true, true, { isParapetCap: true });
    } else {
      addBox(group, thickM + capOver, capH, lengthM + capOver, b.cxM, baseElevM + wallH + capH / 2, b.czM, mats.get('compoundCap'), true, true, { isParapetCap: true });
    }
  }

  // Store metadata on the wall group so cutaway view can hide/fade specific walls cleanly
  group.userData = {
    wallId: wall.id,
    kind: wall.kind,
    orientation: wall.orientation,
    side: wall.side,
    isParapet: wall.isParapet,
    roomIds: wall.roomIds,
    cxM: b.cxM,
    czM: b.czM,
  };

  return { group, colliders };
}

/**
 * Build corner filler pillars so perpendicular external walls join seamlessly.
 */
export function buildCornerPillars(pillars, baseElevM, heightM, mats, isParapet = false) {
  const group = new THREE.Group();
  group.name = 'corner_pillars';
  const mat = mats.get(isParapet ? 'parapet' : 'wallExterior');
  for (const p of pillars || []) {
    addBox(group, p.wM, heightM, p.dM, p.cxM, baseElevM + heightM / 2, p.czM, mat, true, true);
  }
  return group;
}

/**
 * Build plot perimeter compound walls with front gate openings aligned to parking & pedestrian path.
 */
export function buildCompoundWalls(plot, parking, mats) {
  const group = new THREE.Group();
  group.name = 'compound_walls';
  const colliders = [];

  const pb = plot.bounds;
  const t = plot.compoundWallThicknessM;
  const h = plot.compoundWallHeightM;
  const wallMat = mats.get('compoundWall');
  const capMat = mats.get('compoundCap');

  const gates = [parking?.gateBounds, parking?.pedGateBounds].filter(Boolean);

  const emitEdge = (side, isHoriz, fixedCoord, minU, maxU) => {
    // Collect gate intervals falling on this edge
    const cuts = [];
    for (const g of gates) {
      const gFixed = isHoriz ? g.czM : g.cxM;
      if (Math.abs(gFixed - fixedCoord) > 0.65) continue;
      cuts.push(isHoriz ? [g.minXM, g.maxXM] : [g.minZM, g.maxZM]);
    }
    cuts.sort((a, b) => a[0] - b[0]);
    const segs = [];
    let cur = minU;
    for (const [c0, c1] of cuts) {
      if (c0 > cur + 0.05) segs.push([cur, Math.min(c0, maxU)]);
      cur = Math.max(cur, c1);
    }
    if (cur < maxU - 0.05) segs.push([cur, maxU]);

    for (const [s0, s1] of segs) {
      const len = s1 - s0;
      const mid = (s0 + s1) / 2;
      if (isHoriz) {
        addBox(group, len, h, t, mid, h / 2, fixedCoord, wallMat, true, true);
        addBox(group, len, 0.07, t + 0.05, mid, h + 0.035, fixedCoord, capMat, true, true);
        colliders.push({ minX: s0, maxX: s1, minZ: fixedCoord - t / 2, maxZ: fixedCoord + t / 2, minY: 0, maxY: h, floorIndex: 0 });
      } else {
        addBox(group, t, h, len, fixedCoord, h / 2, mid, wallMat, true, true);
        addBox(group, t + 0.05, 0.07, len, fixedCoord, h + 0.035, mid, capMat, true, true);
        colliders.push({ minX: fixedCoord - t / 2, maxX: fixedCoord + t / 2, minZ: s0, maxZ: s1, minY: 0, maxY: h, floorIndex: 0 });
      }
    }

    // Subtle open steel gate frame pillars + low gate leaf at gate cutouts
    for (const [c0, c1] of cuts) {
      const len = c1 - c0;
      if (len < 0.5) continue;
      const gateMat = mats.get('gateMetal');
      const gateH = Math.min(h * 0.85, 1.35);
      const mid = (c0 + c1) / 2;
      if (isHoriz) {
        addBox(group, 0.14, h + 0.12, t + 0.08, c0, (h + 0.12) / 2, fixedCoord, capMat, true, true);
        addBox(group, 0.14, h + 0.12, t + 0.08, c1, (h + 0.12) / 2, fixedCoord, capMat, true, true);
        addBox(group, len * 0.96, gateH, 0.04, mid, gateH / 2 + 0.05, fixedCoord, gateMat, true, true);
      } else {
        addBox(group, t + 0.08, h + 0.12, 0.14, fixedCoord, (h + 0.12) / 2, c0, capMat, true, true);
        addBox(group, t + 0.08, h + 0.12, 0.14, fixedCoord, (h + 0.12) / 2, c1, capMat, true, true);
        addBox(group, 0.04, gateH, len * 0.96, fixedCoord, gateH / 2 + 0.05, mid, gateMat, true, true);
      }
    }
  };

  emitEdge('north', true, pb.minZM + t / 2, pb.minXM, pb.maxXM);
  emitEdge('south', true, pb.maxZM - t / 2, pb.minXM, pb.maxXM);
  emitEdge('west', false, pb.minXM + t / 2, pb.minZM, pb.maxZM);
  emitEdge('east', false, pb.maxXM - t / 2, pb.minZM, pb.maxZM);

  return { group, colliders };
}
