/**
 * StaircaseBuilder — constructs realistic multi-floor external attached
 * concrete dog-leg staircases matching the exact 2D plan geometry:
 *   - Solid stepped treads/risers matching flight_1 / flight_2 directions
 *   - Mid-landing slabs
 *   - Unobstructed upper-floor flat landing slabs (`upperLandingBounds`)
 *   - Parapet/enclosure walls with open threshold at Step 1
 *   - Metal railings along inner stair well & landings
 *   - Walkable ramp metadata for first-person staircase floor-to-floor climbing!
 */

import * as THREE from '../../vendor/three/three.module.js';
import { ftToM } from '../floorPlanDataAdapter.js';

function addBox(group, w, h, d, cx, cy, cz, mat, castShadow = true, receiveShadow = true) {
  if (w <= 0.004 || h <= 0.004 || d <= 0.004) return null;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  mesh.position.set(cx, cy, cz);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  group.add(mesh);
  return mesh;
}

function buildFlightSteps(group, flight, yStart, yEnd, mats) {
  const b = flight.bounds;
  const steps = Math.max(4, Number(flight.treads) || 7);
  const totalRise = yEnd - yStart;
  const rise = totalRise / steps;
  const dir = flight.direction; // 'north'(-z), 'south'(+z), 'east'(+x), 'west'(-x)
  const isVertZ = dir === 'north' || dir === 'south';
  const runLen = isVertZ ? b.dM : b.wM;
  const treadDepth = runLen / steps;
  const concrete = mats.get('stairConcrete');
  const treadMat = mats.get('stairTread');

  for (let i = 0; i < steps; i++) {
    const stepTop = yStart + (i + 1) * rise;
    const stepH = Math.max(0.12, (i + 1) * rise);
    const stepBase = yStart + stepH / 2;
    let cx = b.cxM;
    let cz = b.czM;
    let sw = b.wM;
    let sd = b.dM;
    if (dir === 'south') {
      sd = treadDepth;
      cz = b.minZM + (i + 0.5) * treadDepth;
    } else if (dir === 'north') {
      sd = treadDepth;
      cz = b.maxZM - (i + 0.5) * treadDepth;
    } else if (dir === 'east') {
      sw = treadDepth;
      cx = b.minXM + (i + 0.5) * treadDepth;
    } else {
      sw = treadDepth;
      cx = b.maxXM - (i + 0.5) * treadDepth;
    }
    // Concrete step block (filled underneath for crisp solid silhouette)
    addBox(group, sw, stepH, sd, cx, stepBase, cz, concrete, true, true);
    // Stone nosing tread cap
    addBox(group, sw + (isVertZ ? 0 : 0.02), 0.035, sd + (isVertZ ? 0.02 : 0), cx, stepTop - 0.017, cz, treadMat, false, true);
  }

  // Metal handrail along inner centerline edge of flight
  const railH = 0.9;
  const railMat = mats.get('metalRailing');
  const postGeo = new THREE.CylinderGeometry(0.02, 0.02, railH, 8);
  const startPt = dir === 'south'
    ? new THREE.Vector3(b.cxM, yStart + railH, b.minZM + 0.1)
    : dir === 'north'
      ? new THREE.Vector3(b.cxM, yStart + railH, b.maxZM - 0.1)
      : dir === 'east'
        ? new THREE.Vector3(b.minXM + 0.1, yStart + railH, b.czM)
        : new THREE.Vector3(b.maxXM - 0.1, yStart + railH, b.czM);
  const endPt = dir === 'south'
    ? new THREE.Vector3(b.cxM, yEnd + railH, b.maxZM - 0.1)
    : dir === 'north'
      ? new THREE.Vector3(b.cxM, yEnd + railH, b.minZM + 0.1)
      : dir === 'east'
        ? new THREE.Vector3(b.maxXM - 0.1, yEnd + railH, b.czM)
        : new THREE.Vector3(b.minXM + 0.1, yEnd + railH, b.czM);

  // Place posts offset to one side so we don't block the walking center
  const offX = isVertZ ? (flight.id === 'flight_1' ? b.wM * 0.44 : -b.wM * 0.44) : 0;
  const offZ = isVertZ ? 0 : (flight.id === 'flight_1' ? b.dM * 0.44 : -b.dM * 0.44);
  startPt.x += offX; startPt.z += offZ;
  endPt.x += offX; endPt.z += offZ;

  const p1 = new THREE.Mesh(postGeo, railMat);
  p1.position.set(startPt.x, startPt.y - railH / 2, startPt.z);
  group.add(p1);
  const p2 = new THREE.Mesh(postGeo, railMat);
  p2.position.set(endPt.x, endPt.y - railH / 2, endPt.z);
  group.add(p2);

  const railLen = startPt.distanceTo(endPt);
  const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, railLen, 8), railMat);
  bar.position.copy(startPt).add(endPt).multiplyScalar(0.5);
  bar.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), endPt.clone().sub(startPt).normalize());
  group.add(bar);

  return {
    minX: b.minXM,
    maxX: b.maxXM,
    minZ: b.minZM,
    maxZ: b.maxZM,
    direction: dir,
    yStart,
    yEnd,
  };
}

/**
 * Build the complete multi-floor external attached staircase.
 * Returns `{ group, floorGroups, walkZones, colliders }`.
 */
export function buildExternalStaircase3D(extStair, floorToFloorM, mats) {
  const root = new THREE.Group();
  root.name = 'external_staircase';
  const floorGroups = [];
  const walkZones = [];
  const colliders = [];
  if (!extStair) return { group: root, floorGroups, walkZones, colliders };

  const ob = extStair.outerBounds;
  const t = extStair.wallThicknessM;
  const baseY = extStair.baseElevM;
  const parapetMat = mats.get('parapet');
  const capMat = mats.get('compoundCap');
  const concMat = mats.get('stairConcrete');

  // Solid base plinth beneath stair enclosure
  addBox(root, ob.wM + 0.08, baseY, ob.dM + 0.08, ob.cxM, baseY / 2, ob.czM, mats.get('plinth'), true, true);

  // Build one vertical stair tier per floor (G rises to F1 / Terrace; F1 rises to F2 / Terrace)
  const numTiers = Math.max(1, extStair.floorCount);
  const totalHeightM = numTiers * floorToFloorM;

  // Build open structural corner columns along the stair's outer perimeter with proper headroom above top landing
  const headroomM = 2.15;
  const colPositions = [
    [ob.minXM + t / 2, ob.minZM + t / 2],
    [ob.maxXM - t / 2, ob.minZM + t / 2],
    [ob.minXM + t / 2, ob.maxZM - t / 2],
    [ob.maxXM - t / 2, ob.maxZM - t / 2],
  ];
  for (const [cx, cz] of colPositions) {
    addBox(root, t, totalHeightM + headroomM, t, cx, baseY + (totalHeightM + headroomM) / 2, cz, parapetMat, true, true);
  }

  for (let tier = 0; tier < numTiers; tier++) {
    const fg = new THREE.Group();
    fg.name = `ext_stair_tier_${tier}`;
    const y0 = baseY + tier * floorToFloorM;
    const yMid = y0 + floorToFloorM / 2;
    const y1 = y0 + floorToFloorM;

    const flights = tier === 0 ? extStair.flights : extStair.upperFlights;
    const landings = tier === 0 ? extStair.landings : extStair.upperLandings;

    // Flight 1 (y0 -> yMid), mid-landing (yMid), Flight 2 (yMid -> y1)
    if (flights[0]) {
      walkZones.push(buildFlightSteps(fg, flights[0], y0, yMid, mats));
    }
    for (const lb of landings || []) {
      addBox(fg, lb.wM, 0.2, lb.dM, lb.cxM, yMid - 0.1, lb.czM, concMat, true, true);
      walkZones.push({ minX: lb.minXM, maxX: lb.maxXM, minZ: lb.minZM, maxZ: lb.maxZM, direction: 'flat', yStart: yMid, yEnd: yMid });
    }
    if (flights[1]) {
      walkZones.push(buildFlightSteps(fg, flights[1], yMid, y1, mats));
    }

    // Flush NON-OVERLAPPING top arrival landing connecting Flight 2 directly into
    // the upper-floor balcony/terrace door across the shared wall (zero gap, zero slicing through steps!).
    const f2 = flights[1] || flights[0];
    if (f2) {
      const f2b = f2.bounds;
      const attach = extStair.attachSide; // side of house building where stair is attached ('east' means building is on WEST side of stair!)
      const bridgeThick = 0.2;
      const bridgePad = 0.34; // overlaps cleanly into upper balcony / terrace slab across wall thickness

      // Compute arrival strip right at the exit end of Flight 2 (NOT overlapping the flight steps!)
      let minX = ob.minXM;
      let maxX = ob.maxXM;
      let minZ = ob.minZM;
      let maxZ = ob.maxZM;

      if (f2.direction === 'north') {
        minZ = ob.minZM + t * 0.5;
        maxZ = Math.max(minZ + 0.85, f2b.minZM + 0.08);
      } else if (f2.direction === 'south') {
        maxZ = ob.maxZM - t * 0.5;
        minZ = Math.min(maxZ - 0.85, f2b.maxZM - 0.08);
      } else if (f2.direction === 'west') {
        minX = ob.minXM + t * 0.5;
        maxX = Math.max(minX + 0.85, f2b.minXM + 0.08);
      } else {
        maxX = ob.maxXM - t * 0.5;
        minX = Math.min(maxX - 0.85, f2b.maxXM - 0.08);
      }

      // 1. Arrival platform flush with Flight 2 top step
      const aw = Math.max(0.9, maxX - minX);
      const ad = Math.max(0.9, maxZ - minZ);
      addBox(fg, aw, bridgeThick, ad, (minX + maxX) / 2, y1 - bridgeThick / 2, (minZ + maxZ) / 2, concMat, true, true);
      walkZones.push({ minX, maxX, minZ, maxZ, direction: 'flat', yStart: y1, yEnd: y1 });

      // 2. Seamless connecting side-bridge strip running directly flush into the house wall / Entry Balcony / Terrace!
      let bMinX = minX;
      let bMaxX = maxX;
      let bMinZ = minZ;
      let bMaxZ = maxZ;
      if (attach === 'east') {
        // Building is on the WEST side (ob.minXM)
        bMinX = ob.minXM - bridgePad;
        bMaxX = Math.max(ob.minXM + 0.65, minX + 0.25);
        bMinZ = ob.minZM + t * 0.5;
        bMaxZ = ob.maxZM - t * 0.5;
        // Trim bridge along stair side so it only connects from Flight 2 exit end straight into the balcony wall (doesn't slice Flight 1!)
        if (f2.direction === 'north' || f2.direction === 'south') {
          bMaxX = f2b.minXM + 0.04;
          if (bMaxX - bMinX < 0.45) bMaxX = ob.minXM + 0.45;
        }
      } else if (attach === 'west') {
        // Building is on the EAST side (ob.maxXM)
        bMaxX = ob.maxXM + bridgePad;
        bMinX = Math.min(ob.maxXM - 0.65, maxX - 0.25);
        bMinZ = ob.minZM + t * 0.5;
        bMaxZ = ob.maxZM - t * 0.5;
        if (f2.direction === 'north' || f2.direction === 'south') {
          bMinX = f2b.maxXM - 0.04;
          if (bMaxX - bMinX < 0.45) bMinX = ob.maxXM - 0.45;
        }
      } else if (attach === 'south') {
        // Building is on the NORTH side (ob.minZM)
        bMinZ = ob.minZM - bridgePad;
        bMaxZ = Math.max(ob.minZM + 0.65, minZ + 0.25);
        bMinX = ob.minXM + t * 0.5;
        bMaxX = ob.maxXM - t * 0.5;
        if (f2.direction === 'east' || f2.direction === 'west') {
          bMaxZ = f2b.minZM + 0.04;
          if (bMaxZ - bMinZ < 0.45) bMaxZ = ob.minZM + 0.45;
        }
      } else {
        // attach === 'north': Building is on the SOUTH side (ob.maxZM)
        bMaxZ = ob.maxZM + bridgePad;
        bMinZ = Math.min(ob.maxZM - 0.65, maxZ - 0.25);
        bMinX = ob.minXM + t * 0.5;
        bMaxX = ob.maxXM - t * 0.5;
        if (f2.direction === 'east' || f2.direction === 'west') {
          bMinZ = f2b.maxZM - 0.04;
          if (bMaxZ - bMinZ < 0.45) bMinZ = ob.maxZM - 0.45;
        }
      }

      const bw = Math.max(0.35, bMaxX - bMinX);
      const bd = Math.max(0.35, bMaxZ - bMinZ);
      addBox(fg, bw, bridgeThick, bd, (bMinX + bMaxX) / 2, y1 - bridgeThick / 2, (bMinZ + bMaxZ) / 2, concMat, true, true);
      walkZones.push({ minX: bMinX, maxX: bMaxX, minZ: bMinZ, maxZ: bMaxZ, direction: 'flat', yStart: y1, yEnd: y1 });

      // 3. Extra flush threshold bridge connecting arrival platform across the shared wall directly to balcony/roof edge
      const doorW = Math.min(ob.wM, ob.dM) * 0.72;
      if (attach === 'east') {
        addBox(fg, 0.55, bridgeThick, Math.max(1.2, ad + 0.4), ob.minXM - 0.06, y1 - bridgeThick / 2, (minZ + maxZ) / 2, concMat, true, true);
      } else if (attach === 'west') {
        addBox(fg, 0.55, bridgeThick, Math.max(1.2, ad + 0.4), ob.maxXM + 0.06, y1 - bridgeThick / 2, (minZ + maxZ) / 2, concMat, true, true);
      } else if (attach === 'south') {
        addBox(fg, Math.max(1.2, aw + 0.4), bridgeThick, 0.55, (minX + maxX) / 2, y1 - bridgeThick / 2, ob.minZM - 0.06, concMat, true, true);
      } else {
        addBox(fg, Math.max(1.2, aw + 0.4), bridgeThick, 0.55, (minX + maxX) / 2, y1 - bridgeThick / 2, ob.maxZM + 0.06, concMat, true, true);
      }
      void doorW;
    }

    // Low enclosure parapet walls on the 3 exposed sides (skip attached house edge & Ground Step 1 entry gap!)
    const pH = 0.95;
    const skipSide = extStair.attachSide === 'north' ? 'south'
      : extStair.attachSide === 'south' ? 'north'
      : extStair.attachSide === 'east' ? 'west'
      : 'east';
    const ee = tier === 0 ? extStair.entryEdge : null;

    const addParapetSide = (side, isH, fixed, s0, s1) => {
      if (side === skipSide) return;
      const segs = [[s0, s1]];
      if (ee && ee.side === side) {
        // Leave clear entry gap at Step 1 on ground tier
        const dStart = ee.start - (isH ? extStair.outerBounds.xFt : extStair.outerBounds.zFt);
        const dEnd = ee.end - (isH ? extStair.outerBounds.xFt : extStair.outerBounds.zFt);
        const cut0 = s0 + ftToM(dStart);
        const cut1 = s0 + ftToM(dEnd);
        segs.length = 0;
        if (cut0 > s0 + 0.08) segs.push([s0, cut0]);
        if (cut1 < s1 - 0.08) segs.push([cut1, s1]);
      }
      for (const [a, b] of segs) {
        const len = b - a;
        const mid = (a + b) / 2;
        if (isH) {
          addBox(fg, len, pH, t, mid, y0 + pH / 2, fixed, parapetMat, true, true);
          addBox(fg, len + 0.04, 0.05, t + 0.04, mid, y0 + pH + 0.025, fixed, capMat, false, true);
          colliders.push({ minX: a, maxX: b, minZ: fixed - t / 2, maxZ: fixed + t / 2, minY: y0, maxY: y0 + pH, floorIndex: tier });
        } else {
          addBox(fg, t, pH, len, fixed, y0 + pH / 2, mid, parapetMat, true, true);
          addBox(fg, t + 0.04, 0.05, len + 0.04, fixed, y0 + pH + 0.025, mid, capMat, false, true);
          colliders.push({ minX: fixed - t / 2, maxX: fixed + t / 2, minZ: a, maxZ: b, minY: y0, maxY: y0 + pH, floorIndex: tier });
        }
      }
    };

    addParapetSide('north', true, ob.minZM + t / 2, ob.minXM, ob.maxXM);
    addParapetSide('south', true, ob.maxZM - t / 2, ob.minXM, ob.maxXM);
    addParapetSide('west', false, ob.minXM + t / 2, ob.minZM, ob.maxZM);
    addParapetSide('east', false, ob.maxXM - t / 2, ob.minZM, ob.maxZM);

    floorGroups.push(fg);
    root.add(fg);
  }

  // Light pergola/cap beam over top of external stair with proper headroom
  const capY = baseY + totalHeightM + headroomM;
  addBox(root, ob.wM + 0.2, 0.16, ob.dM + 0.2, ob.cxM, capY, ob.czM, mats.get('slab'), true, true);

  return { group: root, floorGroups, walkZones, colliders };
}
