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

function rectsOverlap2D(a, b, tol = 0.02) {
  if (!a || !b) return false;
  return Math.min(a.maxXM, b.maxXM) - Math.max(a.minXM, b.minXM) > tol
    && Math.min(a.maxZM, b.maxZM) - Math.max(a.minZM, b.minZM) > tol;
}

function buildFlightSteps(group, flight, yStart, yEnd, mats, solidToGround = true) {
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
    const rawH = Math.max(0.12, (i + 1) * rise);
    // Ground Flight 1 sits solidly to plinth/earth; Flight 2 & upper tiers use a realistic
    // waist-slab thickness so steps never crush headroom underneath!
    const stepH = solidToGround ? rawH : Math.min(rawH, rise + 0.18);
    const stepBase = stepTop - stepH / 2;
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

  // Build vertical stair tiers: G -> 1 tier, G+1 -> 1 tier (no phantom upper flight!), G+2 -> 2 tiers
  const numTiers = Math.max(1, Number(extStair.tiers) || (extStair.floorCount > 1 ? extStair.floorCount - 1 : 1));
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

  const skipSide = extStair.attachSide === 'north' ? 'south'
    : extStair.attachSide === 'south' ? 'north'
    : extStair.attachSide === 'east' ? 'west'
    : 'east';

  const emitTierParapet = (targetGroup, yParapetBase, floorIdx, entryGapEdge, gateGap) => {
    const pH = 0.95;
    const addParapetSide = (side, isH, fixed, s0, s1) => {
      if (side === skipSide) return;
      let segs = [[s0, s1]];
      if (entryGapEdge && entryGapEdge.side === side) {
        const dStart = entryGapEdge.start - (isH ? extStair.outerBounds.xFt : extStair.outerBounds.zFt);
        const dEnd = entryGapEdge.end - (isH ? extStair.outerBounds.xFt : extStair.outerBounds.zFt);
        const cut0 = s0 + ftToM(dStart);
        const cut1 = s0 + ftToM(dEnd);
        const next = [];
        for (const [sa, sb] of segs) {
          if (cut0 > sa + 0.08) next.push([sa, Math.min(cut0, sb)]);
          if (cut1 < sb - 0.08) next.push([Math.max(cut1, sa), sb]);
        }
        segs = next;
      }
      if (gateGap && gateGap.side === side && gateGap.bounds) {
        const cut0 = isH ? gateGap.bounds.minXM : gateGap.bounds.minZM;
        const cut1 = isH ? gateGap.bounds.maxXM : gateGap.bounds.maxZM;
        const next = [];
        for (const [sa, sb] of segs) {
          if (cut0 > sa + 0.08) next.push([sa, Math.min(cut0, sb)]);
          if (cut1 < sb - 0.08) next.push([Math.max(cut1, sa), sb]);
        }
        segs = next;
      }
      for (const [a, b] of segs) {
        const len = b - a;
        const mid = (a + b) / 2;
        if (isH) {
          addBox(targetGroup, len, pH, t, mid, yParapetBase + pH / 2, fixed, parapetMat, true, true);
          addBox(targetGroup, len + 0.04, 0.05, t + 0.04, mid, yParapetBase + pH + 0.025, fixed, capMat, false, true);
          colliders.push({ minX: a, maxX: b, minZ: fixed - t / 2, maxZ: fixed + t / 2, minY: yParapetBase, maxY: yParapetBase + pH, floorIndex: floorIdx });
        } else {
          addBox(targetGroup, t, pH, len, fixed, yParapetBase + pH / 2, mid, parapetMat, true, true);
          addBox(targetGroup, t + 0.04, 0.05, len + 0.04, fixed, yParapetBase + pH + 0.025, mid, capMat, false, true);
          colliders.push({ minX: fixed - t / 2, maxX: fixed + t / 2, minZ: a, maxZ: b, minY: yParapetBase, maxY: yParapetBase + pH, floorIndex: floorIdx });
        }
      }
    };
    addParapetSide('north', true, ob.minZM + t / 2, ob.minXM, ob.maxXM);
    addParapetSide('south', true, ob.maxZM - t / 2, ob.minXM, ob.maxXM);
    addParapetSide('west', false, ob.minXM + t / 2, ob.minZM, ob.maxZM);
    addParapetSide('east', false, ob.maxXM - t / 2, ob.minZM, ob.maxZM);
  };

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
      walkZones.push(buildFlightSteps(fg, flights[0], y0, yMid, mats, tier === 0));
    }
    for (const lb of landings || []) {
      addBox(fg, lb.wM, 0.2, lb.dM, lb.cxM, yMid - 0.1, lb.czM, concMat, true, true);
      walkZones.push({ minX: lb.minXM, maxX: lb.maxXM, minZ: lb.minZM, maxZ: lb.maxZM, direction: 'flat', yStart: yMid, yEnd: yMid });
    }
    if (flights[1]) {
      walkZones.push(buildFlightSteps(fg, flights[1], yMid, y1, mats, false));
    }

    // Flush NON-OVERLAPPING top arrival landing connecting Flight 2 directly into
    // F1 Front Open Terrace / Ground Roof Terrace (via stairTerraceGate) or F2 upper entrance (via sharedEdge)!
    const f2 = flights[1] || flights[0];
    const bridgeThick = 0.2;
    const ul = extStair.upperLandingBounds || null;
    const gate = tier === 0 ? (extStair.stairTerraceGate || null) : null;
    const ulOverlapsFlights = Boolean(
      ul && flights.some((fl) => fl?.bounds && rectsOverlap2D(ul, fl.bounds, 0.03))
    );

    if (f2) {
      const f2b = f2.bounds;
      const attach = extStair.attachSide;
      const bridgePad = 0.34;
      let arrivalBounds = null;

      if (ul && !ulOverlapsFlights) {
        // Explicit unobstructed flat upper landing slab (`upperLandingBounds`) clear of all stair treads!
        addBox(fg, ul.wM, bridgeThick, ul.dM, ul.cxM, y1 - bridgeThick / 2, ul.czM, concMat, true, true);
        walkZones.push({ minX: ul.minXM, maxX: ul.maxXM, minZ: ul.minZM, maxZ: ul.maxZM, direction: 'flat', yStart: y1, yEnd: y1 });
        arrivalBounds = ul;
      } else {
        // Fallback: scope arrival rim STRICTLY to Flight 2's exit band (NEVER covering Flight 1 or Flight 2 treads!)
        let minX = f2b.minXM;
        let maxX = f2b.maxXM;
        let minZ = f2b.minZM;
        let maxZ = f2b.maxZM;
        if (f2.direction === 'north') {
          minZ = ob.minZM + t * 0.5;
          maxZ = Math.max(minZ + 0.16, f2b.minZM + 0.06);
        } else if (f2.direction === 'south') {
          maxZ = ob.maxZM - t * 0.5;
          minZ = Math.min(maxZ - 0.16, f2b.maxZM - 0.06);
        } else if (f2.direction === 'west') {
          minX = ob.minXM + t * 0.5;
          maxX = Math.max(minX + 0.16, f2b.minXM + 0.06);
        } else {
          maxX = ob.maxXM - t * 0.5;
          minX = Math.min(maxX - 0.16, f2b.maxXM - 0.06);
        }
        const aw = Math.max(0.16, maxX - minX);
        const ad = Math.max(0.16, maxZ - minZ);
        addBox(fg, aw, bridgeThick, ad, (minX + maxX) / 2, y1 - bridgeThick / 2, (minZ + maxZ) / 2, concMat, true, true);
        walkZones.push({ minX, maxX, minZ, maxZ, direction: 'flat', yStart: y1, yEnd: y1 });
        arrivalBounds = { minXM: minX, maxXM: maxX, minZM: minZ, maxZM: maxZ };
      }

      // Threshold bridges:
      //  - On tier 0 with stairTerraceGate: bridge flush across gate onto F1 Front Open Terrace / G portico roof!
      //  - On tier >= 1 (F2) OR G-only (bridge onto main house Roof Terrace across sharedEdge!):
      if (gate?.bounds) {
        const gb = gate.bounds;
        const gIsH = gate.orientation === 'h';
        const gMinX = gIsH ? gb.minXM : gb.minXM - 0.32;
        const gMaxX = gIsH ? gb.maxXM : gb.maxXM + 0.32;
        const gMinZ = gIsH ? gb.minZM - 0.32 : gb.minZM;
        const gMaxZ = gIsH ? gb.maxZM + 0.32 : gb.maxZM;
        addBox(fg, gMaxX - gMinX, bridgeThick, gMaxZ - gMinZ, (gMinX + gMaxX) / 2, y1 - bridgeThick / 2, (gMinZ + gMaxZ) / 2, concMat, true, true);
        walkZones.push({ minX: gMinX, maxX: gMaxX, minZ: gMinZ, maxZ: gMaxZ, direction: 'flat', yStart: y1, yEnd: y1 });
      }
      if (!gate?.bounds || (tier === 0 && extStair.floorCount === 1)) {
        let bMinX = arrivalBounds.minXM;
        let bMaxX = arrivalBounds.maxXM;
        let bMinZ = arrivalBounds.minZM;
        let bMaxZ = arrivalBounds.maxZM;
        if (attach === 'east') {
          bMinX = ob.minXM - bridgePad;
          bMaxX = Math.max(ob.minXM + 0.25, bMinX + 0.65);
        } else if (attach === 'west') {
          bMaxX = ob.maxXM + bridgePad;
          bMinX = Math.min(ob.maxXM - 0.25, bMaxX - 0.65);
        } else if (attach === 'south') {
          bMinZ = ob.minZM - bridgePad;
          bMaxZ = Math.max(ob.minZM + 0.25, bMinZ + 0.65);
        } else {
          bMaxZ = ob.maxZM + bridgePad;
          bMinZ = Math.min(ob.maxZM - 0.25, bMaxZ - 0.65);
        }
        const bw = Math.max(0.35, bMaxX - bMinX);
        const bd = Math.max(0.35, bMaxZ - bMinZ);
        addBox(fg, bw, bridgeThick, bd, (bMinX + bMaxX) / 2, y1 - bridgeThick / 2, (bMinZ + bMaxZ) / 2, concMat, true, true);
        walkZones.push({ minX: bMinX, maxX: bMaxX, minZ: bMinZ, maxZ: bMaxZ, direction: 'flat', yStart: y1, yEnd: y1 });
      }
    }

    // Low enclosure parapet walls on the 3 exposed sides at y0 (skipping Ground Step 1 entry gap & F1 stairTerraceGate)
    const f1Gate = tier === 1 ? (extStair.tierTerraceGates?.[0] || extStair.stairTerraceGate || null) : null;
    emitTierParapet(fg, y0, tier, tier === 0 ? extStair.entryEdge : null, f1Gate);

    // Top-landing safety parapet at yTop (for G, G+1, and G+2 top arrival):
    // leaves attached building side (`skipSide`) & active tier terrace gate cleanly open!
    if (tier === numTiers - 1) {
      const topGate = extStair.tierTerraceGates?.[tier] || (numTiers === 1 ? extStair.stairTerraceGate : null);
      emitTierParapet(fg, y1, tier + 1, null, topGate);
    }

    floorGroups.push(fg);
    root.add(fg);
  }

  // Light pergola/cap beam over top of external stair with proper headroom
  const capY = baseY + totalHeightM + headroomM;
  addBox(root, ob.wM + 0.2, 0.16, ob.dM + 0.2, ob.cxM, capY, ob.czM, mats.get('slab'), true, true);

  return { group: root, floorGroups, walkZones, colliders };
}
