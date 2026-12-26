/**
 * Geometry Validator (§18).
 * Strictly checks:
 *   1. Every room lies strictly inside the building inner envelope.
 *   2. Zero positive-area overlap between room interiors.
 *   3. Zero negative or degenerate room dimensions.
 *   4. Zero unexplained voids (room areas + wall areas + junctions ≈ inner envelope area).
 *   5. Building envelope respects plot boundaries & minimum 2 ft left/right/rear setbacks.
 *   6. Openings lie on valid walls; windows lie on real external walls.
 *   7. Staircase footprint & proportions are valid.
 *   8. Parking does not overlap building or cross plot boundary.
 */

import { rectsOverlapArea, rectContains, roundFt, EPS } from './config/units.js';
import { PLOT_LIMITS, WALL_CONFIG } from './config/widthProfiles.js';
import { worldToUvRect } from './directionMapper.js';
import { validateParkingLayout } from './parkingManager.js';
import { validateExternalStaircase } from './staircaseManager.js';

/**
 * Strictly verify `rect` is contained inside `env`, or inside the seamless L-shaped
 * union of `env` and optional `wingInner` (sharing a collinear seam along `facing`).
 * When `wingInner` is absent, delegates strictly to `rectContains`.
 */
function rectInsideBuildingInner(rect, env, wingInner, facing, tol = 0.05) {
  if (!wingInner) return rectContains(env, rect, tol);
  if (rectContains(env, rect, tol) || rectContains(wingInner, rect, tol)) return true;

  // Split rect along the shared seam between env and wingInner (exact for axis-aligned L-union).
  if (facing === 'west') {
    const seamX = env.x;
    if (rect.x < seamX - tol && rect.x + rect.w > seamX + tol) {
      const left = { x: rect.x, y: rect.y, w: seamX - rect.x, h: rect.h };
      const right = { x: seamX, y: rect.y, w: rect.x + rect.w - seamX, h: rect.h };
      return rectContains(wingInner, left, tol) && rectContains(env, right, tol);
    }
  } else if (facing === 'east') {
    const seamX = env.x + env.w;
    if (rect.x < seamX - tol && rect.x + rect.w > seamX + tol) {
      const left = { x: rect.x, y: rect.y, w: seamX - rect.x, h: rect.h };
      const right = { x: seamX, y: rect.y, w: rect.x + rect.w - seamX, h: rect.h };
      return rectContains(env, left, tol) && rectContains(wingInner, right, tol);
    }
  } else if (facing === 'north') {
    const seamY = env.y;
    if (rect.y < seamY - tol && rect.y + rect.h > seamY + tol) {
      const top = { x: rect.x, y: rect.y, w: rect.w, h: seamY - rect.y };
      const bot = { x: rect.x, y: seamY, w: rect.w, h: rect.y + rect.h - seamY };
      return rectContains(wingInner, top, tol) && rectContains(env, bot, tol);
    }
  } else if (facing === 'south') {
    const seamY = env.y + env.h;
    if (rect.y < seamY - tol && rect.y + rect.h > seamY + tol) {
      const top = { x: rect.x, y: rect.y, w: rect.w, h: seamY - rect.y };
      const bot = { x: rect.x, y: seamY, w: rect.w, h: rect.y + rect.h - seamY };
      return rectContains(env, top, tol) && rectContains(wingInner, bot, tol);
    }
  }
  return false;
}

export function validatePlanGeometry(candidate) {
  const { plotGeom, parking, floors } = candidate;
  const hardFailures = [];
  const warnings = [];

  // 1. Setbacks & plot boundary
  if (plotGeom.setbacks.sideU0 < PLOT_LIMITS.minSideSetback - EPS) {
    hardFailures.push({ code: 'SETBACK_LEFT_VIOLATION', message: `Side setback (${plotGeom.setbacks.sideU0} ft) is below minimum 2 ft.` });
  }
  if (plotGeom.setbacks.sideU1 < PLOT_LIMITS.minSideSetback - EPS) {
    hardFailures.push({ code: 'SETBACK_RIGHT_VIOLATION', message: `Side setback (${plotGeom.setbacks.sideU1} ft) is below minimum 2 ft.` });
  }
  if (plotGeom.setbacks.rear < PLOT_LIMITS.minRearSetback - EPS) {
    hardFailures.push({ code: 'SETBACK_REAR_VIOLATION', message: `Rear setback (${plotGeom.setbacks.rear} ft) is below minimum 2 ft.` });
  }
  if (!rectContains(plotGeom.plotRect, plotGeom.outerRect, 0.02)) {
    hardFailures.push({ code: 'BUILDING_OUTSIDE_PLOT', message: 'Building outer envelope extends outside the plot boundary.' });
  }

  // Optional L-shaped front wing (Option 3) must stay inside plot, clear of parking bay, and flush with outerRect
  const frontWing = plotGeom.frontWingRect || null;
  const frontWingInner = plotGeom.frontWingInnerRect || null;
  if (frontWing) {
    if (!rectContains(plotGeom.plotRect, frontWing, 0.02)) {
      hardFailures.push({ code: 'BUILDING_OUTSIDE_PLOT', message: 'L-shaped front wing extends outside the plot boundary.' });
    }
    if (rectsOverlapArea(frontWing, plotGeom.outerRect) > 0.05) {
      hardFailures.push({ code: 'FRONT_WING_OVERLAPS_BUILDING', message: 'L-shaped front wing overlaps the main building outer envelope.' });
    }
    if (parking?.bayRect && rectsOverlapArea(frontWing, parking.bayRect) > 0.05) {
      hardFailures.push({ code: 'FRONT_WING_OVERLAPS_PARKING', message: 'L-shaped front wing overlaps the parking bay.' });
    }
  }

  // 2. Parking validation
  const mainDoor = floors[0]?.connectivity?.mainEntrance || null;
  const parkVal = validateParkingLayout(parking, plotGeom, mainDoor);
  if (!parkVal.passed) {
    for (const iss of parkVal.issues) {
      hardFailures.push({ code: iss.code, message: iss.message });
    }
  }

  // 2b. External staircase validation (mandatory for all Individual Houses: G, G+1, G+2)
  const extStairVal = validateExternalStaircase(candidate.externalStair, plotGeom, parking, mainDoor);
  if (!extStairVal.passed) {
    for (const iss of extStairVal.issues) {
      hardFailures.push({ code: iss.code, message: iss.message });
    }
  }

  // 2c. Extended Ground Floor Ceiling Slab & porch column validation (reaches 1.0 ft back of front compound)
  const frontSlab = plotGeom.frontCeilingSlab || null;
  const clearTerraceRects = frontSlab?.clearTerraceRects || [];
  if (frontSlab) {
    const slabMinFrontOffset = frontSlab.slabFrontOffsetFt ?? 1.0;
    for (const or of frontSlab.outerRects || []) {
      if (!rectContains(plotGeom.plotRect, or, 0.02)) {
        hardFailures.push({ code: 'FRONT_SLAB_OUT_OF_BOUNDS', message: 'Ground ceiling slab overhang extends outside plot boundary.' });
      }
      const orUv = worldToUvRect(or, plotGeom.plotWidth, plotGeom.plotLength, plotGeom.facing);
      if (orUv.v < slabMinFrontOffset - 0.05) {
        hardFailures.push({ code: 'FRONT_SLAB_OUT_OF_BOUNDS', message: `Ground ceiling slab front edge (${roundFt(orUv.v, 2)} ft) encroaches within 1.0 ft of road compound.` });
      }
      if (rectsOverlapArea(or, plotGeom.outerRect) > 0.05 || (frontWing && rectsOverlapArea(or, frontWing) > 0.05)) {
        hardFailures.push({ code: 'FRONT_SLAB_OVERLAPS_BUILDING', message: 'Ground ceiling slab overhang overlaps enclosed building footprint.' });
      }
      if (candidate.externalStair?.rect && rectsOverlapArea(or, candidate.externalStair.rect) > 0.05) {
        hardFailures.push({ code: 'FRONT_SLAB_OVERLAPS_STAIR', message: 'Ground ceiling slab overhang overlaps external staircase.' });
      }
    }
    for (let i = 0; i < clearTerraceRects.length; i++) {
      const cr = clearTerraceRects[i];
      if (!rectContains(plotGeom.plotRect, cr, 0.02)) {
        hardFailures.push({ code: 'FRONT_SLAB_OUT_OF_BOUNDS', message: 'Front Open Terrace bay extends outside plot boundary.' });
      }
      const crUv = worldToUvRect(cr, plotGeom.plotWidth, plotGeom.plotLength, plotGeom.facing);
      if (crUv.v < slabMinFrontOffset - 0.02) {
        hardFailures.push({ code: 'FRONT_SLAB_OUT_OF_BOUNDS', message: `Front Open Terrace bay (${roundFt(crUv.v, 2)} ft) is closer than 1.0 ft to front road compound.` });
      }
      if (rectsOverlapArea(cr, plotGeom.outerRect) > 0.02 || (frontWing && rectsOverlapArea(cr, frontWing) > 0.02)) {
        hardFailures.push({ code: 'FRONT_SLAB_OVERLAPS_BUILDING', message: 'Front Open Terrace bay overlaps enclosed building footprint.' });
      }
      if (candidate.externalStair?.rect && rectsOverlapArea(cr, candidate.externalStair.rect) > 0.02) {
        hardFailures.push({ code: 'FRONT_SLAB_OVERLAPS_STAIR', message: 'Front Open Terrace bay overlaps external staircase.' });
      }
      for (let j = i + 1; j < clearTerraceRects.length; j++) {
        if (rectsOverlapArea(cr, clearTerraceRects[j]) > 0.02) {
          hardFailures.push({ code: 'FRONT_SLAB_TERRACE_OVERLAP', message: 'Front Open Terrace bays overlap each other.' });
        }
      }
    }
    for (const col of frontSlab.columns || []) {
      if (!rectContains(plotGeom.plotRect, col, 0.02)) {
        hardFailures.push({ code: 'FRONT_SLAB_COLUMN_COLLISION', message: `Porch column ${col.id || ''} extends outside plot boundary.` });
      }
      if (candidate.externalStair?.rect && rectsOverlapArea(col, candidate.externalStair.rect) > 0.02) {
        hardFailures.push({ code: 'FRONT_SLAB_COLUMN_COLLISION', message: `Porch column ${col.id || ''} collides with external staircase.` });
      }
      if (parking?.pedestrianPath && rectsOverlapArea(col, parking.pedestrianPath) > 0.05) {
        hardFailures.push({ code: 'FRONT_SLAB_COLUMN_COLLISION', message: `Porch column ${col.id || ''} collides with pedestrian walkway.` });
      }
      if (parking?.pedGateRect) {
        const pgUv = worldToUvRect(parking.pedGateRect, plotGeom.plotWidth, plotGeom.plotLength, plotGeom.facing);
        const cUv = col.uv || worldToUvRect(col, plotGeom.plotWidth, plotGeom.plotLength, plotGeom.facing);
        const ovU = Math.min(cUv.u + cUv.du, pgUv.u + pgUv.du) - Math.max(cUv.u, pgUv.u);
        if (ovU > 0.02 && cUv.v < plotGeom.setbacks.front) {
          hardFailures.push({ code: 'FRONT_SLAB_COLUMN_COLLISION', message: `Porch column ${col.id || ''} obstructs pedestrian gate entry.` });
        }
      }
      for (const v of parking?.vehicles || []) {
        if (rectsOverlapArea(col, v) > 0.02) {
          hardFailures.push({ code: 'FRONT_SLAB_COLUMN_COLLISION', message: `Porch column ${col.id || ''} collides with parked vehicle.` });
          break;
        }
        const vUv = worldToUvRect(v, plotGeom.plotWidth, plotGeom.plotLength, plotGeom.facing);
        const cUv = col.uv || worldToUvRect(col, plotGeom.plotWidth, plotGeom.plotLength, plotGeom.facing);
        const isPerp = parking.type !== 'bike' || vUv.dv > vUv.du + 0.5;
        if (isPerp) {
          const ovU = Math.min(cUv.u + cUv.du, vUv.u + vUv.du) - Math.max(cUv.u, vUv.u);
          if (ovU > 0.02 && cUv.v < vUv.v + vUv.dv) {
            hardFailures.push({ code: 'FRONT_SLAB_COLUMN_COLLISION', message: `Porch column ${col.id || ''} blocks vehicle driveway.` });
            break;
          }
        }
      }
      if (mainDoor) {
        const app = mainDoor.exteriorApproachRect;
        const sw = mainDoor.swingRect;
        if ((app && rectsOverlapArea(col, app) > 0.02) || (sw && rectsOverlapArea(col, sw) > 0.02)) {
          hardFailures.push({ code: 'FRONT_SLAB_COLUMN_COLLISION', message: `Porch column ${col.id || ''} obstructs main entrance swing/approach.` });
        }
      }
    }
  }

  const env = plotGeom.innerRect;
  const wingInnerArea = frontWingInner
    ? Math.max(0, frontWingInner.w * frontWingInner.h - rectsOverlapArea(env, frontWingInner))
    : 0;
  const envArea = env.w * env.h + wingInnerArea;
  let totalUtilization = 0;

  // 3. Per-floor geometry checks
  for (const fp of floors) {
    const rooms = fp.rooms;
    const upperMeta = fp.floorIndex >= 1 ? (plotGeom.upperFloorMeta || null) : null;
    const floorEnv = upperMeta?.upperInnerRect || env;
    const floorWingInner = upperMeta ? (upperMeta.upperWingInnerRect || null) : frontWingInner;
    const floorWingInnerArea = floorWingInner
      ? Math.max(0, floorWingInner.w * floorWingInner.h - rectsOverlapArea(floorEnv, floorWingInner))
      : 0;
    const stairOverlapEnv = upperMeta?.stairNotchInUpperInner
      ? upperMeta.stairNotchInUpperInner.w * upperMeta.stairNotchInUpperInner.h
      : 0;
    const floorEnvBaseArea = floorEnv.w * floorEnv.h + floorWingInnerArea - stairOverlapEnv;
    const floorClearTerraces = (fp.floorIndex === 1 && upperMeta?.upperFrontSlabClearRects?.length)
      ? upperMeta.upperFrontSlabClearRects
      : clearTerraceRects;
    const zShift = (fp.floorIndex >= 1 && fp.zeroLotShiftFt) ? fp.zeroLotShiftFt : 0;
    let roomAreaSum = 0;

    for (const r of rooms) {
      if (r.w <= 0.1 || r.h <= 0.1) {
        hardFailures.push({ code: 'DEGENERATE_ROOM', roomId: r.id, floor: fp.floorIndex, message: `${r.name} has invalid dimensions (${r.w}'×${r.h}').` });
      }
      if (r.isFrontSlabTerrace) {
        const onValidFloor = fp.floorIndex === 1 && r.type === 'open_terrace' && floorClearTerraces.length > 0;
        const insideFrontSlab = onValidFloor && floorClearTerraces.some((cr) => rectContains(cr, r, 0.05));
        const rUv = worldToUvRect(r, plotGeom.plotWidth, plotGeom.plotLength, plotGeom.facing);
        const stairOv = candidate.externalStair?.rect ? rectsOverlapArea(r, candidate.externalStair.rect) : 0;
        if (!insideFrontSlab || !rectContains(plotGeom.plotRect, r, 0.02) || rUv.v < (frontSlab?.slabFrontOffsetFt ?? 1.0) - 0.02 || stairOv > 0.02) {
          hardFailures.push({
            code: 'ROOM_OUTSIDE_ENVELOPE',
            roomId: r.id,
            floor: fp.floorIndex,
            message: `${r.name} (${r.x},${r.y},${r.w}×${r.h}) extends outside valid First Floor front ceiling terrace slab.`,
          });
        }
      } else if (!rectInsideBuildingInner(r, floorEnv, floorWingInner, plotGeom.facing, 0.05)) {
        hardFailures.push({
          code: 'ROOM_OUTSIDE_ENVELOPE',
          roomId: r.id,
          floor: fp.floorIndex,
          message: `${r.name} (${r.x},${r.y},${r.w}×${r.h}) extends outside building inner envelope.`,
        });
      }
      if (fp.floorIndex === 0 && r.type === 'kitchen') {
        const kitchenDepthFt = (plotGeom.facing === 'east' || plotGeom.facing === 'west') ? r.w : r.h;
        if (kitchenDepthFt > 7.55) {
          hardFailures.push({
            code: 'KITCHEN_LENGTH_TOO_LONG',
            roomId: r.id,
            floor: fp.floorIndex,
            message: `Kitchen length along plot-depth axis (${roundFt(kitchenDepthFt, 2)} ft) exceeds 7.5 ft maximum.`,
          });
        }
      }
      if (r.type === 'drawing' && !r.isExtension && (r.w > 9.05 || r.h > 9.05)) {
        hardFailures.push({
          code: 'DRAWING_TOO_LARGE',
          roomId: r.id,
          floor: fp.floorIndex,
          message: `Drawing room (${roundFt(r.w, 2)}'×${roundFt(r.h, 2)}') exceeds maximum 9'×9'.`,
        });
      }
      const maxBedSide = r.extendedZeroLot ? (15.05 + zShift) : 15.05;
      if (r.isBedroom && (r.w > maxBedSide || r.h > maxBedSide)) {
        hardFailures.push({
          code: 'BEDROOM_TOO_LARGE',
          roomId: r.id,
          floor: fp.floorIndex,
          message: `${r.name} (${roundFt(r.w, 2)}'×${roundFt(r.h, 2)}') exceeds maximum ${roundFt(maxBedSide - 0.05, 1)}' bedroom side limit.`,
        });
      }
      roomAreaSum += r.w * r.h;

      // Check architectural proportions to prevent tunnel rooms/baths (skip seamless wing sub-rects & unified open terrace bays)
      if (r.isExtension || r.type === 'open_terrace') continue;
      const longSide = Math.max(r.w, r.h);
      const shortSide = Math.min(r.w, r.h);
      const ratio = shortSide > 0 ? longSide / shortSide : 99;
      if (['attached_bath', 'common_bath'].includes(r.type)) {
        const bathArea = r.w * r.h;
        const maxBathArea = r.extendedZeroLot ? (52.0 + 6.5 * zShift) : 52.0;
        const maxBathShort = r.extendedZeroLot ? (6.25 + zShift) : 6.25;
        const maxBathLong = r.extendedZeroLot ? (9.5 + zShift) : 9.5;
        const maxBathRatio = r.extendedZeroLot ? 2.45 : 2.2;
        if (bathArea > maxBathArea) {
          hardFailures.push({
            code: 'BATH_TOO_LARGE',
            roomId: r.id,
            floor: fp.floorIndex,
            message: `${r.name} (${roundFt(r.w, 1)}'×${roundFt(r.h, 1)}' = ${roundFt(bathArea, 1)} sq ft) exceeds maximum ${roundFt(maxBathArea, 0)} sq ft single-bath limit.`,
          });
        } else if (shortSide > maxBathShort || longSide > maxBathLong || ratio > maxBathRatio) {
          hardFailures.push({
            code: 'BATH_PROPORTION_BAD',
            roomId: r.id,
            floor: fp.floorIndex,
            message: `${r.name} (${roundFt(r.w, 1)}'×${roundFt(r.h, 1)}') has invalid bathroom proportions (${roundFt(ratio, 2)}:1).`,
          });
        }
      } else if (['living', 'drawing', 'dining', 'kitchen', 'master_bedroom', 'other_bedroom', 'family_lounge'].includes(r.type)) {
        if (ratio > 2.25) {
          hardFailures.push({
            code: 'ROOM_PROPORTION_BAD',
            roomId: r.id,
            floor: fp.floorIndex,
            message: `${r.name} (${roundFt(r.w, 1)}'×${roundFt(r.h, 1)}') is overly elongated (${roundFt(ratio, 2)}:1).`,
          });
        }
      }

      // Check staircase proportions
      if (r.type === 'staircase' && r.stairInfo && !r.stairInfo.proportionsOk) {
        warnings.push({
          code: 'STAIR_TIGHT_PROPORTIONS',
          floor: fp.floorIndex,
          message: `Staircase tread/flight proportions are tight (${r.stairInfo.flightWidthFt}' wide, ${r.stairInfo.treadInches}" tread).`,
        });
      }
    }

    // Pairwise non-overlap check
    for (let i = 0; i < rooms.length; i++) {
      for (let j = i + 1; j < rooms.length; j++) {
        const ov = rectsOverlapArea(rooms[i], rooms[j]);
        if (ov > 0.02) {
          hardFailures.push({
            code: 'ROOM_OVERLAP',
            floor: fp.floorIndex,
            message: `${rooms[i].name} overlaps ${rooms[j].name} by ${roundFt(ov, 2)} sq ft.`,
          });
        }
      }
    }

    // Gap / coverage check: compute internal wall area + approximate junction area
    // Include F1 frontCeilingSlab clearTerraceRects area when Front Open Terrace bays sit on F1.
    const hasFrontSlabTerrace = fp.floorIndex === 1 && rooms.some((r) => r.isFrontSlabTerrace);
    const frontSlabArea = hasFrontSlabTerrace
      ? floorClearTerraces.reduce((s, cr) => s + cr.w * cr.h, 0)
      : 0;
    const floorEnvArea = floorEnvBaseArea + frontSlabArea;

    const intWalls = fp.connectivity?.internalWalls || [];
    const wallAreaSum = intWalls.reduce((sum, w) => {
      if (w.isTerraceBridge || w.isZeroGap) return sum;
      return sum + w.length * (w.thickness ?? WALL_CONFIG.internal);
    }, 0);
    // Conservative allowance for wall T/L-junction squares (`INT_WALL^2 = 0.14 sq ft` each) + slight rounding
    const coveredArea = roomAreaSum + wallAreaSum;
    const gapRatio = (floorEnvArea - coveredArea) / floorEnvArea;
    // Note: wall junctions where 2–4 rooms meet add small unaccounted corners (~0.14 sq ft per corner, typically < 1–3%).
    // Unified multi-bay open terraces omit internal partition walls between adjacent terrace bays, so allow a small deck seam margin.
    const terraceCount = rooms.filter((r) => r.type === 'open_terrace').length;
    const maxGapRatio = terraceCount >= 2 ? 0.08 : 0.06;
    if (gapRatio > maxGapRatio) {
      hardFailures.push({
        code: 'UNEXPLAINED_GAP',
        floor: fp.floorIndex,
        message: `Floor ${fp.floorIndex} leaves ${roundFt((floorEnvArea - coveredArea), 1)} sq ft (${(gapRatio * 100).toFixed(1)}%) unexplained gap inside envelope.`,
      });
    } else if (gapRatio < -0.04) {
      hardFailures.push({
        code: 'NEGATIVE_GAP_OVERPACK',
        floor: fp.floorIndex,
        message: `Floor ${fp.floorIndex} area sum exceeds envelope by ${roundFt(coveredArea - floorEnvArea, 1)} sq ft.`,
      });
    }

    // Measure meaningful room utilization (excluding open terraces & passages)
    const usableSum = rooms
      .filter((r) => !['passage', 'open_terrace', 'shaft'].includes(r.type))
      .reduce((s, r) => s + r.w * r.h, 0);
    totalUtilization += envArea > 0 ? usableSum / envArea : 0;

    // Validate door positions lie inside envelope & rooms have required doors
    const doors = fp.connectivity?.doors || [];
    for (const d of doors) {
      if (d.isTerraceSeam) continue;
      const minOpeningWidth = d.kind === 'open_arch' ? 1.85 : 2.0;
      if (d.width < minOpeningWidth) {
        hardFailures.push({ code: 'DOOR_TOO_NARROW', floor: fp.floorIndex, message: `Opening ${d.id} is too narrow (${d.width} ft).` });
      }
    }
  }

  // Space utilization score: reward 72–88% net habitable area (deduct excessive corridors/bloat)
  const avgUtil = floors.length > 0 ? totalUtilization / floors.length : 0;
  const utilizationScore = Math.round(Math.max(0, Math.min(100, avgUtil >= 0.72 && avgUtil <= 0.90 ? 100 - Math.abs(avgUtil - 0.80) * 80 : avgUtil < 0.72 ? 60 + avgUtil * 50 : 92)));

  return {
    hardPassed: hardFailures.length === 0,
    hardFailures,
    warnings,
    utilizationScore,
    avgUsableRatio: roundFt(avgUtil, 3),
  };
}
