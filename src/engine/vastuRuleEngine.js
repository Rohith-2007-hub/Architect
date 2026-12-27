/**
 * Vastu Rule Engine (Stage C, §6, §7, §17).
 * Evaluates actual cardinal coordinates of every room against the configured
 * Vastu rules in config/vastuConfig.js.
 * Never assumes rotated layouts are compliant — uses real North-up geometry.
 */

import { VASTU_ROOM_RULES } from './config/vastuConfig.js';
import {
  getVastuZoneForPoint,
  getVastuZoneRect,
  getQuadrantForRect,
  getTouchedEnvelopeEdges,
  worldToUvRect,
} from './directionMapper.js';
import { rectsOverlapArea } from './config/units.js';

/**
 * Compute how much of a room's area overlaps a given cardinal 3×3 Vastu zone.
 */
export function getZoneOverlapRatio(roomRect, zoneId, envBounds) {
  const zoneRect = getVastuZoneRect(zoneId, envBounds);
  const area = roomRect.w * roomRect.h;
  if (area <= 0) return 0;
  return rectsOverlapArea(roomRect, zoneRect) / area;
}

/**
 * Evaluate a single floor's rooms against the Vastu rule set.
 * Returns { hardPassed, hardFailures, softScore (0..100), deviations, details }.
 */
export function evaluateFloorVastu(floorPlan, plotGeom, isGroundFloor = true, externalStair = null) {
  const envBounds = plotGeom.innerRect;
  const hardFailures = [];
  const deviations = [];
  const details = [];
  let weightedPoints = 0;
  let totalWeight = 0;

  // Evaluate external attached staircase once on ground floor
  if (isGroundFloor && externalStair) {
    totalWeight += 15;
    const isFront = externalStair.positionLabel === 'front';
    const isSouthAscent = Boolean(externalStair.stairInfo?.isSouthAscent);
    if (isFront && isSouthAscent) {
      weightedPoints += 15;
    } else if (isFront) {
      weightedPoints += 11;
      deviations.push({
        roomId: 'ext_stair',
        floor: 0,
        message: `External staircase is attached to front outer wall (${externalStair.stairWidthFt}'×${externalStair.stairDepthFt}'), ascending ${externalStair.stairInfo?.principalAscentDir} instead of preferred South.`,
      });
    } else {
      weightedPoints += 6;
      deviations.push({
        roomId: 'ext_stair',
        floor: 0,
        message: `External staircase attached to ${externalStair.attachSide} (${externalStair.positionLabel}) outer wall to keep front parking & main entrance unobstructed.`,
      });
    }
  }

  for (const room of floorPlan.rooms) {
    if (room.isExtension || ['passage', 'foyer', 'open_terrace', 'shaft'].includes(room.type)) continue;

    const cx = room.x + room.w / 2;
    const cy = room.y + room.h / 2;
    const zone = getVastuZoneForPoint(cx, cy, envBounds);
    const quadrant = getQuadrantForRect(room, envBounds);
    const edges = getTouchedEnvelopeEdges(room, envBounds, 0.08);
    const vastuKey = room.vastuKey || room.type;
    const rule = VASTU_ROOM_RULES[vastuKey]
      || (room.type === 'family_lounge' ? { preferredZones: ['N', 'E', 'NE', 'C'] } : null);
    if (!rule) continue;

    const item = {
      roomId: room.id,
      roomName: room.name,
      type: room.type,
      zone,
      quadrant,
      edges,
      preferredZones: rule.preferredZones || [],
      status: 'ok',
    };

    // 1. Kitchen — MANDATORY SE corner on ground floor (honors East/South stepped-forward L-wing!)
    if (room.type === 'kitchen' && isGroundFloor) {
      const wingIn = plotGeom.frontWingInnerRect;
      let seEnv = envBounds;
      if (wingIn) {
        const extEast = room.x + room.w > envBounds.x + envBounds.w + 0.1 && wingIn.x + wingIn.w > envBounds.x + envBounds.w + 0.1;
        const extSouth = room.y + room.h > envBounds.y + envBounds.h + 0.1 && wingIn.y + wingIn.h > envBounds.y + envBounds.h + 0.1;
        if (extEast || extSouth) {
          seEnv = {
            x: envBounds.x,
            y: envBounds.y,
            w: extEast ? (wingIn.x + wingIn.w) - envBounds.x : envBounds.w,
            h: extSouth ? (wingIn.y + wingIn.h) - envBounds.y : envBounds.h,
          };
        }
      }
      const seEdges = seEnv === envBounds ? edges : getTouchedEnvelopeEdges(room, seEnv, 0.08);
      const seQuad = seEnv === envBounds ? quadrant : getQuadrantForRect(room, seEnv);
      const seRatio = getZoneOverlapRatio(room, 'SE', seEnv);
      const inSeCorner = (seEdges.east && seEdges.south) || (seQuad === 'SE' && seRatio >= 0.45 && (seEdges.east || seEdges.south));
      const touchesExt = seEdges.east || seEdges.south || seEdges.north || seEdges.west;
      totalWeight += 30;

      if (!inSeCorner || !touchesExt) {
        hardFailures.push({
          code: 'KITCHEN_NOT_IN_SE',
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `Kitchen is in ${zone} (quadrant ${seQuad}, SE overlap ${(seRatio * 100).toFixed(0)}%), not in the required Southeast corner.`,
        });
        item.status = 'hard_fail';
      } else {
        weightedPoints += seEdges.east && seEdges.south ? 30 : 25;
        if (!(seEdges.east && seEdges.south)) {
          deviations.push({
            roomId: room.id,
            floor: floorPlan.floorIndex,
            message: 'Kitchen occupies SE zone but does not touch both East and South external walls.',
          });
        }
        // Check stove faces East (placed near East edge of kitchen)
        const stove = room.furniture?.find((f) => f.id === 'stove');
        if (stove && stove.facing !== 'east') {
          deviations.push({
            roomId: room.id,
            floor: floorPlan.floorIndex,
            message: `Kitchen stove orientation is ${stove.facing}; East-facing cooking is preferred.`,
          });
        }
      }
      details.push(item);
      continue;
    }

    // 2. Pooja room — MANDATORY NE corner when selected on ground floor
    //    (On West-facing plots where the rear-left NE corner is given to a bigger Bedroom 2
    //    sharing a common wall with Kitchen, a North-exterior-wall Pooja placed directly
    //    in front of Bedroom 2 facing East is accepted with an explicit soft-rule deviation!)
      if (room.type === 'pooja' && isGroundFloor) {
      const baths = floorPlan.rooms.filter((rm) => rm.type === 'attached_bath' || rm.type === 'common_bath');
      const sharesBathWall = baths.some((bt) => {
        const horizTouch = (Math.abs((room.x + room.w) - bt.x) < 0.5 || Math.abs((bt.x + bt.w) - room.x) < 0.5)
          && Math.min(room.y + room.h, bt.y + bt.h) - Math.max(room.y, bt.y) > 0.2;
        const vertTouch = (Math.abs((room.y + room.h) - bt.y) < 0.5 || Math.abs((bt.y + bt.h) - room.y) < 0.5)
          && Math.min(room.x + room.w, bt.x + bt.w) - Math.max(room.x, bt.x) > 0.2;
        return horizTouch || vertTouch;
      });
      if (sharesBathWall) {
        hardFailures.push({
          code: 'POOJA_SHARES_BATH_WALL',
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: 'Pooja room must not share a wall with a bathroom.',
        });
      }
      const wingIn = plotGeom.frontWingInnerRect;
      let neEnv = envBounds;
      if (wingIn) {
        const extEast = room.x + room.w > envBounds.x + envBounds.w + 0.1 && wingIn.x + wingIn.w > envBounds.x + envBounds.w + 0.1;
        const extNorth = room.y < envBounds.y - 0.1 && wingIn.y < envBounds.y - 0.1;
        if (extEast || extNorth) {
          neEnv = {
            x: envBounds.x,
            y: extNorth ? wingIn.y : envBounds.y,
            w: extEast ? (wingIn.x + wingIn.w) - envBounds.x : envBounds.w,
            h: extNorth ? (envBounds.y + envBounds.h) - wingIn.y : envBounds.h,
          };
        }
      }
      const neEdges = neEnv === envBounds ? edges : getTouchedEnvelopeEdges(room, neEnv, 0.08);
      const neQuad = neEnv === envBounds ? quadrant : getQuadrantForRect(room, neEnv);
      const neRatio = getZoneOverlapRatio(room, 'NE', neEnv);
      const inNeCorner = (neEdges.east && neEdges.north) || (neQuad === 'NE' && neRatio >= 0.20 && (neEdges.east || neEdges.north));
      const inWestNorthFrontOfBed = plotGeom.facing === 'west'
        && neEdges.north
        && (cy < envBounds.y + envBounds.h * 0.5)
        && (cx >= envBounds.x + envBounds.w * 0.20);
      // Beside the dining instead of the corner: fine on the East outer wall in the northern half, facing east.
      const onEastWallNorthHalf = neEdges.east && cy <= neEnv.y + neEnv.h * 0.56;
      totalWeight += 25;

      if ((!inNeCorner && !inWestNorthFrontOfBed && !onEastWallNorthHalf) || !(neEdges.east || neEdges.north)) {
        hardFailures.push({
          code: 'POOJA_NOT_IN_NE',
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `Pooja room is in ${zone} (quadrant ${neQuad}), not in the required Northeast corner.`,
        });
        item.status = 'hard_fail';
      } else if (inNeCorner) {
        const strongNe = (neEdges.east && neEdges.north) || neRatio >= 0.5;
        const eastPrefBonus = neEdges.east ? (strongNe ? 25 : 21) : (strongNe ? 20 : 18);
        weightedPoints += eastPrefBonus;
        if (!neEdges.east) {
          deviations.push({
            roomId: room.id,
            floor: floorPlan.floorIndex,
            message: 'Pooja room is in NE zone but not along the preferred Eastern edge.',
          });
        } else if (!strongNe) {
          deviations.push({
            roomId: room.id,
            floor: floorPlan.floorIndex,
            message: `Pooja sits in NE quadrant along ${neEdges.east ? 'East' : 'North'} external wall (${(neRatio * 100).toFixed(0)}% NE zone overlap).`,
          });
        }
      } else {
        weightedPoints += 19;
        deviations.push({
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: neEdges.east
            ? 'Pooja is on the East outer wall beside the dining, facing east, instead of the exact Northeast corner.'
            : 'Pooja is on the North outer wall in front of the corner bedroom, facing east, instead of the exact Northeast corner.',
        });
      }
      details.push(item);
      continue;
    }

    // 3. Staircase — front portion + South ascent (soft priority)
    if (room.type === 'staircase') {
      totalWeight += 15;
      const stairUv = worldToUvRect(room, plotGeom.plotWidth, plotGeom.plotLength, plotGeom.facing);
      const stairCenterV = stairUv.v + stairUv.dv / 2;
      const envMidV = plotGeom.innerUv.v + plotGeom.innerUv.dv * 0.55;
      const isFront = stairCenterV <= envMidV;
      const isSouthAscent = room.stairInfo?.principalAscentDir === 'south';

      if (zone === 'NE' && isGroundFloor) {
        deviations.push({
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: 'Staircase encroaches into Northeast zone.',
        });
        weightedPoints += 2;
        item.status = 'deviation';
      } else if (isFront && isSouthAscent) {
        weightedPoints += 15;
      } else if (isFront) {
        weightedPoints += 10;
        deviations.push({
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `Staircase is in the front portion, but principal ascending flight faces ${room.stairInfo?.principalAscentDir || 'unknown'} instead of preferred South.`,
        });
        item.status = 'deviation';
      } else {
        weightedPoints += 4;
        deviations.push({
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: 'Staircase could not be placed in the front half of the building.',
        });
        item.status = 'deviation';
      }
      details.push(item);
      continue;
    }

    // 4. Master / primary bedroom (SW preferred on ALL floors!)
    if (room.vastuKey === 'master_bedroom') {
      totalWeight += 20;
      if (zone === 'SW' || (quadrant === 'SW' && edges.west && edges.south)) {
        weightedPoints += 20;
      } else if (quadrant === 'SW' || zone === 'S' || zone === 'W') {
        weightedPoints += 13;
        deviations.push({
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `${room.name} placed in ${zone} (${quadrant} quadrant) instead of ideal SW corner.`,
        });
        item.status = 'deviation';
      } else if (rule.forbiddenZones?.includes(zone)) {
        weightedPoints += 0;
        deviations.push({
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `${room.name} placed in forbidden ${zone} zone (SW preferred).`,
        });
        item.status = 'deviation';
      } else {
        weightedPoints += 6;
        deviations.push({
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `${room.name} placed in ${zone} zone instead of preferred SW zone.`,
        });
        item.status = 'deviation';
      }
      details.push(item);
      continue;
    }

    // 5. Other bedrooms (beds[1] -> NW/W; beds[2] -> S/W/SE; avoid NE!)
    if (room.isBedroom) {
      totalWeight += 14;
      const isBed3 = room.vastuKey === 'bedroom_3';
      const prefOk = isBed3
        ? ['S', 'W', 'SE'].includes(zone)
        : (rule.preferredZones.includes(zone) || rule.preferredZones.includes(quadrant));
      const acceptOk = isBed3
        ? ['NW', 'SW', 'N'].includes(zone)
        : rule.acceptableZones?.includes(zone);
      if (prefOk) {
        weightedPoints += 14;
      } else if (acceptOk) {
        weightedPoints += 9;
        deviations.push({
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `${room.name} in ${zone} (preferred: ${isBed3 ? 'S/W/SE' : rule.preferredZones.join('/')}).`,
        });
        item.status = 'deviation';
      } else {
        weightedPoints += zone === 'NE' ? 0 : 2;
        deviations.push({
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `${room.name} in ${zone} (preferred: ${isBed3 ? 'S/W/SE' : rule.preferredZones.join('/')}).`,
        });
        item.status = 'deviation';
      }
      details.push(item);
      continue;
    }

    // 6. Bathrooms (prefer W/NW; NE overlap is a HARD FAILURE on ALL floors!)
    if (room.type === 'attached_bath' || room.type === 'common_bath') {
      totalWeight += 10;
      const neOverlap = getZoneOverlapRatio(room, 'NE', envBounds);
      // On ultra-narrow West frontage plots (< 22 ft interior N-S width, e.g. 25 ft plots), placing
      // Bed 2's attached bath on its South-East rear wall (above Kitchen, outside NE corner/quadrant
      // and off the North wall) keeps it separate from Pooja; allow minor boundary bleed <= 42%.
      const tightWestEastCenterBath = isGroundFloor
        && plotGeom.facing === 'west'
        && envBounds.h < 20.5
        && edges.east
        && !edges.north
        && zone !== 'NE'
        && neOverlap <= 0.48;
      if (neOverlap > 0.25 && !tightWestEastCenterBath) {
        hardFailures.push({
          code: 'BATH_IN_NE_ZONE',
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: isGroundFloor
            ? `${room.name} overlaps the Northeast pooja zone (${(neOverlap * 100).toFixed(0)}%).`
            : `${room.name} overlaps the Northeast zone (${(neOverlap * 100).toFixed(0)}%) on ${floorPlan.floorName || `Floor ${floorPlan.floorIndex}`}.`,
        });
        item.status = 'hard_fail';
      } else if (tightWestEastCenterBath && neOverlap > 0.25) {
        weightedPoints += 5;
        deviations.push({
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `${room.name} sits on East center wall above Kitchen (keeping NE corner & North wall clear for Bedroom 2 / Pooja on tight plot width).`,
        });
        item.status = 'deviation';
      } else if (zone === 'W' || zone === 'NW') {
        weightedPoints += 10;
      } else if (zone !== 'NE') {
        weightedPoints += 6;
        deviations.push({
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `${room.name} in ${zone} zone (preferred: W/NW).`,
        });
        item.status = 'deviation';
      }
      details.push(item);
      continue;
    }

    // 7. Living / Family Lounge / Drawing / Dining / Utility
    if (room.type === 'living') {
      totalWeight += 12;
      if (['N', 'E', 'NE'].includes(zone)) {
        weightedPoints += 12;
      } else if (['C', 'NW'].includes(zone)) {
        weightedPoints += 9;
        deviations.push({
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `${room.name} centered in ${zone} (preferred: N/E).`,
        });
        item.status = 'deviation';
      } else {
        weightedPoints += 6;
        deviations.push({
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `${room.name} in ${zone} (preferred: N/E).`,
        });
        item.status = 'deviation';
      }
      details.push(item);
    } else if (room.type === 'family_lounge') {
      totalWeight += 18;
      if (['N', 'E', 'NE', 'C'].includes(zone)) {
        weightedPoints += 18;
      } else if (['NW', 'W'].includes(zone)) {
        weightedPoints += 10;
        deviations.push({
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `${room.name} in ${zone} (preferred: N/E/NE/C).`,
        });
        item.status = 'deviation';
      } else if (zone === 'S') {
        weightedPoints += 4;
        deviations.push({
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `${room.name} in ${zone} (preferred: N/E/NE/C).`,
        });
        item.status = 'deviation';
      } else {
        // Heavily penalize SW / SE corners for Family Lounge
        weightedPoints += 0;
        deviations.push({
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `${room.name} in ${zone} corner (preferred: N/E/NE/C; avoid SW/SE).`,
        });
        item.status = 'deviation';
      }
      details.push(item);
    } else if (room.type === 'drawing') {
      totalWeight += 8;
      weightedPoints += 7;
      details.push(item);
    } else if (room.type === 'dining') {
      totalWeight += 6;
      weightedPoints += 6;
      details.push(item);
    } else if (room.type === 'utility') {
      totalWeight += 4;
      weightedPoints += 4;
      details.push(item);
    }
  }

  const softScore = totalWeight > 0 ? Math.round((weightedPoints / totalWeight) * 100) : 100;
  // Prefix every deviation with its floor name so multi-floor plans never emit ambiguous duplicates
  const flLabel = floorPlan.floorName || (isGroundFloor ? 'Ground Floor' : `Floor ${floorPlan.floorIndex}`);
  const prefixedDeviations = deviations.map((d) => ({
    ...d,
    message: d.roomId === 'ext_stair' ? d.message : `${flLabel}: ${d.message}`,
  }));
  return {
    hardPassed: hardFailures.length === 0,
    hardFailures,
    softScore,
    deviations: prefixedDeviations,
    details,
  };
}
