/**
 * Multi-Floor Coordination Validator (§20).
 * Ensures:
 *   - Staircase coordinates align identically across Ground, First, and Second floors.
 *   - Total bedroom count across ALL floors matches selected BHK count exactly.
 *   - Upper floors do not duplicate a full kitchen or float outside ground footprint.
 *   - Vertical plumbing alignment score (bathrooms stacked over wet areas).
 */

import { rectsOverlapArea, approxEq, intervalOverlap } from './config/units.js';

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

  // 3. External attached staircase alignment & Stair -> F1 Front Open Terrace -> F1 ENTRY continuity
  if (candidate.externalStair) {
    // External staircase is shared identically across Ground, First, and Second floors!
    for (let i = 1; i < floors.length; i++) {
      const fp = floors[i];
      const conn = fp.connectivity || {};
      const usd = conn.upperStairDoor;
      if (!usd) {
        hardFailures.push({
          code: 'MISSING_UPPER_STAIR_DOOR',
          floor: i,
          message: `Floor ${i} lacks an exterior access door connecting to the attached external staircase.`,
        });
        continue;
      }

      const uhed = conn.upperHouseEntryDoor;
      if (!uhed) {
        hardFailures.push({
          code: 'MISSING_UPPER_ENTRY_DOOR',
          floor: i,
          message: `Floor ${i} lacks a main entry door (F${i} ENTRY) into Family Lounge / Passage.`,
        });
        continue;
      }

      const roomsById = new Map(fp.rooms.map((r) => [r.id, r]));
      const hasFrontSlabTerrace = i === 1 && fp.rooms.some((r) => r.isFrontSlabTerrace);
      const ute = candidate.externalStair.stairInfo?.upperTerraceEdge || null;
      const ule = candidate.externalStair.stairInfo?.upperLandingEdge || null;
      const expectedArrivalEdge = (hasFrontSlabTerrace && candidate.externalStair.positionLabel === 'front' && ute)
        ? ute
        : ule;
      const expectedSide = (hasFrontSlabTerrace && candidate.externalStair.positionLabel === 'front' && ute)
        ? ute.side
        : candidate.externalStair.sharedEdge?.side;
      if (expectedArrivalEdge && expectedSide) {
        const d0 = usd.orientation === 'h' ? usd.x : usd.y;
        const d1 = usd.orientation === 'h' ? usd.xEnd : usd.yEnd;
        const ov = usd.orientation === expectedArrivalEdge.orientation
          ? intervalOverlap(d0, d1, expectedArrivalEdge.start - 0.15, expectedArrivalEdge.end + 0.15)
          : null;
        if (usd.side !== expectedSide || !ov || ov[1] - ov[0] < 1.8) {
          hardFailures.push({
            code: 'UPPER_STAIR_DOOR_MISALIGNED',
            floor: i,
            message: `Floor ${i} stair access door (${usd.side}) does not align with Flight 2's flat arrival edge (${expectedSide}).`,
          });
        }
      }
      if (hasFrontSlabTerrace && candidate.externalStair.positionLabel === 'front') {
        const usdRoom = roomsById.get(usd.roomA);
        if (!usdRoom || usdRoom.type !== 'open_terrace') {
          hardFailures.push({
            code: 'F1_STAIR_NOT_TO_FRONT_TERRACE',
            floor: i,
            message: 'First Floor external staircase must open directly onto Front Open Terrace.',
          });
        }
        const entryRoomA = roomsById.get(uhed.roomA);
        const entryRoomB = roomsById.get(uhed.roomB);
        const enclosedEntry = [entryRoomA, entryRoomB].find((rm) => rm && (rm.type === 'family_lounge' || rm.type === 'passage'));
        if (!uhed || !enclosedEntry || !uhed.side || (conn.reachable && !conn.reachable.has(enclosedEntry.id))) {
          hardFailures.push({
            code: 'F1_ENTRY_CONTINUITY_BROKEN',
            floor: i,
            message: 'First Floor Front Open Terrace lacks continuous F1 ENTRY access into Family Lounge / Passage.',
          });
        }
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

  // 4. Upper floors must NOT duplicate full kitchen, and F2+ must NEVER extend over open-sky F1 Front Open Terrace
  const f1FrontTerraces = (floors[1]?.rooms || []).filter((r) => r.isFrontSlabTerrace);
  const frontSlabOuters = candidate.plotGeom?.frontCeilingSlab?.outerRects || [];
  for (let i = 1; i < floors.length; i++) {
    if (floors[i].rooms.some((r) => r.type === 'kitchen')) {
      hardFailures.push({
        code: 'DUPLICATE_UPPER_KITCHEN',
        floor: i,
        message: `Upper floor ${i} duplicates a full kitchen on an individual house.`,
      });
    }
    if (i >= 2) {
      for (const r of floors[i].rooms) {
        if (r.isFrontSlabTerrace || f1FrontTerraces.some((ft) => rectsOverlapArea(r, ft) > 0.02) || frontSlabOuters.some((or) => rectsOverlapArea(r, or) > 0.02)) {
          hardFailures.push({
            code: 'F2_OVER_FRONT_TERRACE',
            floor: i,
            roomId: r.id,
            message: `Floor ${i} (${r.name}) extends over First Floor open-sky Front Open Terrace.`,
          });
          break;
        }
      }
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
