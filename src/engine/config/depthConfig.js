/**
 * Independent room-depth policy module (§8.5, §13).
 *
 * IMPORTANT: There is NO fixed room width×length pair table here.
 * Minimum, comfortable, and upper practical depths are derived dynamically from
 * each room's furniture footprints, movement clearances, and door swings —
 * completely decoupled from widthProfiles.js.
 */

import { FURNITURE_SPECS, DOOR_CLEARANCE_DEPTH } from './furnitureConfig.js';
import { STAIR_CONFIG } from './floorBhkConfig.js';

/**
 * Functional depth allowance parameters (excess comfort margin & practical upper limit multiplier).
 * These govern depth behavior only and can be adjusted independently of width rules.
 */
export const DEPTH_POLICY = Object.freeze({
  bedroomHeadMargin: 0.75,
  bedroomMaxExtraFt: 5.5,
  livingMaxExtraFt: 7.0,
  diningMaxExtraFt: 5.0,
  kitchenMaxExtraFt: 0.25,
  bathMaxExtraFt: 4.0,
  poojaMaxExtraFt: 3.0,
  drawingMaxExtraFt: 5.5,
  utilityMaxExtraFt: 4.0,
  foyerMaxExtraFt: 4.0,
  familyLoungeMaxExtraFt: 5.5,
  // Threshold beyond which deep plots keep open front/rear garden space instead of bloating rooms
  maxElongationRatioWarning: 2.0,
});

/**
 * Compute functional depth bounds { min, preferred, max } for a room given its
 * assigned clear frontage width `assignedWidthFt` and optional room context.
 * Note: depth is strictly the dimension along the plot-depth axis, solved independently.
 */
export function computeFunctionalDepthRange(roomType, assignedWidthFt = 10, options = {}) {
  const spec = FURNITURE_SPECS[roomType];
  switch (roomType) {
    case 'master_bedroom': {
      const bed = spec.items.find((i) => i.id === 'bed');
      const wardrobe = spec.items.find((i) => i.id === 'wardrobe');
      // If room is wide enough to place wardrobe on a side wall perpendicular to bed, depth needs bed + foot aisle.
      // Otherwise wardrobe stands opposite the bed foot.
      const canWardrobeOnSide = assignedWidthFt >= bed.w + 2 * spec.minBedSideClearance + wardrobe.d * 0.5;
      const min = canWardrobeOnSide
        ? Math.max(bed.d + spec.minFootClearance + 0.5, 9.5)
        : Math.max(bed.d + spec.minFootClearance + wardrobe.d, 10.5);
      const preferred = Math.max(min + 1.5, 11.5);
      const max = preferred + DEPTH_POLICY.bedroomMaxExtraFt;
      return { min: roundHalf(min), preferred: roundHalf(preferred), max: roundHalf(max) };
    }
    case 'other_bedroom': {
      const bed = spec.items.find((i) => i.id === 'bed');
      const wardrobe = spec.items.find((i) => i.id === 'wardrobe');
      const canWardrobeOnSide = assignedWidthFt >= bed.w + 2 * spec.minBedSideClearance;
      const min = canWardrobeOnSide
        ? Math.max(bed.d + spec.minFootClearance + 0.5, 9.0)
        : Math.max(bed.d + spec.minFootClearance + wardrobe.d - 0.25, 9.75);
      const preferred = Math.max(min + 1.25, 10.75);
      const max = preferred + DEPTH_POLICY.bedroomMaxExtraFt - 0.5;
      return { min: roundHalf(min), preferred: roundHalf(preferred), max: roundHalf(max) };
    }
    case 'living': {
      const sofa = spec.items.find((i) => i.id === 'sofa_main');
      const coffee = spec.items.find((i) => i.id === 'coffee');
      const tv = spec.items.find((i) => i.id === 'tv_unit');
      const min = Math.max(sofa.d + spec.minTvViewingGap + tv.d + 2.25, 9.5);
      // Coffee + circulation comfort
      const preferred = Math.max(sofa.d + coffee.d + spec.minWalkAisle + tv.d + 3.0, 12.0);
      const max = preferred + DEPTH_POLICY.livingMaxExtraFt;
      return { min: roundHalf(min), preferred: roundHalf(preferred), max: roundHalf(max) };
    }
    case 'drawing': {
      const sofa = spec.items.find((i) => i.id === 'sofa_main');
      const coffee = spec.items.find((i) => i.id === 'coffee');
      const min = Math.max(sofa.d + coffee.d + spec.minWalkAisle + DOOR_CLEARANCE_DEPTH - 0.5, 9.0);
      const preferred = Math.max(min + 2.0, 11.5);
      const max = preferred + DEPTH_POLICY.drawingMaxExtraFt;
      return { min: roundHalf(min), preferred: roundHalf(preferred), max: roundHalf(max) };
    }
    case 'dining': {
      const t4 = spec.items.find((i) => i.id === 'table_4');
      const min = Math.max(t4.d + 2 * spec.chairPulloutFt + 1.0, 7.25);
      const preferred = Math.max(t4.d + 2 * spec.chairPulloutFt + spec.minWalkAisle + 0.75, 9.5);
      const max = preferred + DEPTH_POLICY.diningMaxExtraFt;
      return { min: roundHalf(min), preferred: roundHalf(preferred), max: roundHalf(max) };
    }
    case 'kitchen': {
      // Hard requirement: kitchen plot-depth length stays within 6.5–7.5 ft across all plots/facings.
      return { min: 6.5, preferred: 7.25, max: 7.5 };
    }
    case 'attached_bath':
    case 'common_bath': {
      // If width along frontage is narrow (4–5 ft), fixtures stack along depth requiring ~6.5–7.5 ft.
      // If width along frontage is >= 6 ft, depth can be more compact (~4.0–4.5 ft) with fixtures side-by-side.
      const narrow = assignedWidthFt < 5.75;
      const min = narrow ? 6.25 : 4.0;
      const preferred = narrow ? 7.25 : 5.0;
      const max = preferred + DEPTH_POLICY.bathMaxExtraFt;
      return { min: roundHalf(min), preferred: roundHalf(preferred), max: roundHalf(max) };
    }
    case 'pooja': {
      const altar = spec.items.find((i) => i.id === 'altar');
      const min = Math.max(altar.d + spec.minPrayerSpaceFt + 0.25, 4.0);
      const preferred = 5.0;
      const max = preferred + DEPTH_POLICY.poojaMaxExtraFt;
      return { min: roundHalf(min), preferred: roundHalf(preferred), max: roundHalf(max) };
    }
    case 'utility': {
      const washer = spec.items.find((i) => i.id === 'washer');
      const min = Math.max(washer.d + spec.minClearFt, 4.0);
      const preferred = 5.5;
      const max = preferred + DEPTH_POLICY.utilityMaxExtraFt;
      return { min: roundHalf(min), preferred: roundHalf(preferred), max: roundHalf(max) };
    }
    case 'foyer': {
      const min = 4.0;
      const preferred = 5.5;
      const max = preferred + DEPTH_POLICY.foyerMaxExtraFt;
      return { min, preferred, max };
    }
    case 'family_lounge': {
      const min = 8.0;
      const preferred = 10.5;
      const max = preferred + DEPTH_POLICY.familyLoungeMaxExtraFt;
      return { min, preferred, max };
    }
    case 'passage': {
      const min = 3.0;
      const preferred = 3.5;
      const max = 5.0;
      return { min, preferred, max };
    }
    case 'staircase': {
      const stairType = options.stairType || 'dogleg';
      const wFlight = options.flightWidth || 3.5;
      const risersHalf = Math.ceil(STAIR_CONFIG.preferredRisers / 2);
      if (stairType === 'straight') {
        const treads = STAIR_CONFIG.preferredRisers - 1;
        const len = treads * STAIR_CONFIG.treadFt + 2.5;
        return { min: roundHalf(len), preferred: roundHalf(len + 0.5), max: roundHalf(len + 2.0) };
      }
      if (stairType === 'l_shape') {
        const leg = (risersHalf - 1) * STAIR_CONFIG.treadFt + wFlight;
        return { min: roundHalf(leg), preferred: roundHalf(leg + 0.75), max: roundHalf(leg + 2.0) };
      }
      // Dog-leg U-shaped stair: 7 treads + landing width (flight width)
      const len = (risersHalf - 1) * STAIR_CONFIG.treadFt + wFlight + 0.25;
      return { min: roundHalf(Math.max(len, 9.0)), preferred: roundHalf(Math.max(len + 0.5, 9.75)), max: roundHalf(len + 2.5) };
    }
    default:
      return { min: 4.0, preferred: 6.0, max: 12.0 };
  }
}

function roundHalf(x) {
  return Math.round(x * 4) / 4; // quarter-foot precision (3")
}
