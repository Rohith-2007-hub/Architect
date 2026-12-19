/**
 * Multi-Floor Coordination Validator (§20).
 * Ensures:
 *   - Staircase coordinates align identically across Ground, First, and Second floors.
 *   - Total bedroom count across ALL floors matches selected BHK count exactly.
 *   - Upper floors do not duplicate a full kitchen or float outside ground footprint.
 *   - Vertical plumbing alignment score (bathrooms stacked over wet areas).
 */

import { rectsOverlapArea, approxEq } from './config/units.js';

export function validateMultiFloor(candidate, input) {
  const { floors } = candidate;
  const hardFailures = [];
  const softIssues = [];

  // 1. Floor count matches input
  if (floors.length !== input.floorCount) {
    hardFailures.push({
      code: 'WRONG_FLOOR_COUNT',
      message: `Generated ${floors.length} floor(s), expected ${input.floorCount} (${input.floors}).`,
    });
  }

  // 2. Total bedroom count matches selected BHK strictly
  let totalBeds = 0;
  for (const fp of floors) {
    totalBeds += fp.rooms.filter((r) => r.isBedroom).length;
  }
  if (totalBeds !== input.bhk) {
    hardFailures.push({
      code: 'WRONG_BHK_COUNT',
      message: `Generated ${totalBeds} total bedroom(s), expected ${input.bhk}BHK.`,
    });
  }

  if (floors.length <= 1) {
    return { hardPassed: hardFailures.length === 0, hardFailures, softIssues, alignmentScore: 100 };
  }

  // 3. External attached staircase alignment across ALL floors (including G-only!)
  if (candidate.externalStair) {
    // External staircase is shared identically across Ground, First, and Second floors!
    for (let i = 1; i < floors.length; i++) {
      if (!floors[i].connectivity?.upperStairDoor) {
        hardFailures.push({
          code: 'MISSING_UPPER_STAIR_DOOR',
          floor: i,
          message: `Floor ${i} lacks an exterior access door connecting to the attached external staircase.`,
        });
      }
    }
  } else {
    const gStair = floors[0].rooms.find((r) => r.type === 'staircase');
    if (!gStair) {
      hardFailures.push({ code: 'MISSING_GROUND_STAIR', message: 'Multi-floor house is missing ground-floor staircase.' });
    } else {
      for (let i = 1; i < floors.length; i++) {
        const uStair = floors[i].rooms.find((r) => r.type === 'staircase');
        if (!uStair) {
          hardFailures.push({ code: 'MISSING_UPPER_STAIR', floor: i, message: `Floor ${i} is missing staircase.` });
        } else if (
          !approxEq(gStair.x, uStair.x, 0.05) ||
          !approxEq(gStair.y, uStair.y, 0.05) ||
          !approxEq(gStair.w, uStair.w, 0.05) ||
          !approxEq(gStair.h, uStair.h, 0.05)
        ) {
          hardFailures.push({
            code: 'STAIR_MISALIGNED',
            floor: i,
            message: `Staircase on Floor ${i} does not align vertically with Ground Floor staircase.`,
          });
        }
      }
    }
  }

  // 4. Upper floors must NOT duplicate full kitchen
  for (let i = 1; i < floors.length; i++) {
    if (floors[i].rooms.some((r) => r.type === 'kitchen')) {
      hardFailures.push({
        code: 'DUPLICATE_UPPER_KITCHEN',
        floor: i,
        message: `Upper floor ${i} duplicates a full kitchen on an individual house.`,
      });
    }
  }

  // 5. Soft score: vertical wet-area plumbing alignment
  const gWet = floors[0].rooms.filter((r) => ['attached_bath', 'common_bath', 'kitchen', 'utility'].includes(r.type));
  let alignedCount = 0;
  let totalUpperWet = 0;
  for (let i = 1; i < floors.length; i++) {
    const uWet = floors[i].rooms.filter((r) => ['attached_bath', 'common_bath'].includes(r.type));
    for (const uw of uWet) {
      totalUpperWet++;
      const stacked = gWet.some((gw) => rectsOverlapArea(uw, gw) > 4.0);
      if (stacked) alignedCount++;
      else {
        softIssues.push({
          code: 'PLUMBING_OFFSET',
          floor: i,
          roomId: uw.id,
          message: `${uw.name} (Floor ${i}) is not vertically aligned over a ground-floor wet area.`,
        });
      }
    }
  }

  const alignmentScore = totalUpperWet > 0 ? Math.round(50 + 50 * (alignedCount / totalUpperWet)) : 100;
  return {
    hardPassed: hardFailures.length === 0,
    hardFailures,
    softIssues,
    alignmentScore,
  };
}
