/**
 * Candidate Ranker & Diversity Selector (§21).
 *
 * Filters strictly to candidates passing ALL hard constraints, scores each
 * across Vastu, connectivity, furniture fit, space utilization, ventilation,
 * privacy, stair placement, and preferred dimensions, and selects up to 3
 * meaningfully different valid layouts.
 */

import { withAttachedBaths } from './attachedBaths.js';
import { roundFt } from './config/units.js';
import { getRoomFrontageAndDepth, getVastuZoneForPoint } from './directionMapper.js';
import { getRoomWidthRange } from './roomWidthManager.js';

export function scoreCandidate(evaluated, input) {
  const { vastu, connectivity, furniture, ventilation, geometry, multiFloor } = evaluated;

  // Preferred width adherence score
  let widthPts = 0;
  let widthTotal = 0;
  for (const r of evaluated.floors[0].rooms) {
    if (!r.widthRange || ['passage', 'open_terrace', 'foyer'].includes(r.type)) continue;
    const { width } = getRoomFrontageAndDepth(r, input.facing);
    const rng = getRoomWidthRange(r.type, input.plotWidth, { stairType: r.stairInfo?.stairType });
    widthTotal += 10;
    if (width >= rng.min - 0.1 && width <= rng.max + 0.1) {
      const distPref = Math.abs(width - rng.preferred) / Math.max(1, rng.max - rng.min);
      widthPts += Math.round(10 * (1 - 0.35 * Math.min(1, distPref)));
    } else if (width >= rng.min - 0.1) {
      widthPts += 6;
    } else {
      widthPts += 2;
    }
  }
  const preferredDimScore = widthTotal > 0 ? Math.round((widthPts / widthTotal) * 100) : 90;

  // Bonus for generous bedroom proportions (up to 14×16) and Bedroom 2 >= Dining
  let bedroomBalanceAdj = 0;
  const gRooms = evaluated.floors[0].rooms;
  const masterR = gRooms.find((r) => r.id === 'f0_bed_master');
  const bed2R = gRooms.find((r) => r.id === 'f0_bed_2');
  const diningR = gRooms.find((r) => r.id === 'f0_dining');
  if (masterR && masterR.w * masterR.h >= 135) bedroomBalanceAdj += 1.5;
  if (bed2R && bed2R.w * bed2R.h >= 120) bedroomBalanceAdj += 1.5;
  if (bed2R && diningR && bed2R.w * bed2R.h >= diningR.w * diningR.h) bedroomBalanceAdj += 2;
  if (gRooms.some((r) => r.id === 'f0_bath_bed2')) bedroomBalanceAdj += 1.5;
  if (input.facing === 'west' && !gRooms.some((r) => r.type === 'common_bath') && gRooms.some((r) => r.id === 'f0_bath_bed2')) {
    bedroomBalanceAdj += 4.0;
    if (evaluated.strategyId === 'W_SPINE_VASTU') bedroomBalanceAdj += 5.5;
  }
  // On 40–50 ft frontage plots, reward bedrooms >= 13.5 ft width and penalize giant unrequested Utility rooms!
  if (input.plotWidth >= 40 && input.plotWidth <= 50) {
    const gBeds = gRooms.filter((r) => r.isBedroom);
    const minBedFrontW = gBeds.length ? Math.min(...gBeds.map((r) => (input.facing === 'east' || input.facing === 'west') ? r.h : r.w)) : 0;
    if (minBedFrontW >= 13.45) bedroomBalanceAdj += 4.5;
    else if (minBedFrontW < 12.0) bedroomBalanceAdj -= 4.0;
  } else {
    const gBeds = gRooms.filter((r) => r.isBedroom);
    const minBedShort = gBeds.length ? Math.min(...gBeds.map((r) => Math.min(r.w, r.h))) : 0;
    if (input.plotWidth >= 34 && minBedShort >= 11.25) bedroomBalanceAdj += 3.5;
    else if (input.plotWidth >= 34 && input.plotLength >= 54 && minBedShort < 9.75) bedroomBalanceAdj -= 4.0;
  }
  const bigUtil = gRooms.find((r) => r.type === 'utility' && r.w * r.h >= 75);
  if (bigUtil && !gRooms.some((r) => r.id === 'f0_bed_3')) {
    bedroomBalanceAdj -= 6.0;
  }
  // Penalize bloated Ground Living Hall when bedrooms or kitchen are tight on compact/medium plots
  const gLivRooms = gRooms.filter((r) => r.type === 'living');
  const gLivArea = gLivRooms.reduce((sum, r) => sum + (r.w * r.h), 0);
  if (input.plotWidth <= 40 && gLivArea > 440) {
    bedroomBalanceAdj -= Math.min(6.0, (gLivArea - 440) * 0.05);
  }

  // Bonus for wide Vastu side setback (>= 3.5 ft on North for E/W, East for N/S)
  const isEW = input.facing === 'east' || input.facing === 'west';
  const wideSideFt = isEW ? evaluated.plotGeom.setbacks.sideU0 : evaluated.plotGeom.setbacks.sideU1;
  const sideBonus = wideSideFt >= 3.45 ? 1.0 : 0;

  // Strong upper-floor Vastu bonus: beds[0] SW, beds[1] NW/W/N, Family Lounge in N/E/NE/C (never SW/SE)
  let upperVastuAdj = 0;
  for (let fi = 1; fi < evaluated.floors.length; fi++) {
    const uRooms = evaluated.floors[fi].rooms;
    const env = evaluated.plotGeom.innerRect;
    const uLounge = uRooms.find((r) => r.type === 'family_lounge' && !r.isExtension);
    const uBeds = uRooms.filter((r) => r.isBedroom);
    if (uLounge) {
      const lz = getVastuZoneForPoint(uLounge.x + uLounge.w / 2, uLounge.y + uLounge.h / 2, env);
      if (['N', 'E', 'NE', 'C'].includes(lz)) upperVastuAdj += 2.5;
      else if (['SW', 'SE'].includes(lz)) upperVastuAdj -= 6.0;
    }
    if (uBeds[0]) {
      const bz0 = getVastuZoneForPoint(uBeds[0].x + uBeds[0].w / 2, uBeds[0].y + uBeds[0].h / 2, env);
      if (bz0 === 'SW') upperVastuAdj += 2.0;
    }
    if (uBeds[1]) {
      const bz1 = getVastuZoneForPoint(uBeds[1].x + uBeds[1].w / 2, uBeds[1].y + uBeds[1].h / 2, env);
      if (['NW', 'W', 'N'].includes(bz1)) upperVastuAdj += 1.0;
    }
    // Reward compact right-sized bathrooms (<= 48 sq ft) & balanced upper bedrooms/lounge
    const uBaths = uRooms.filter((r) => r.type === 'attached_bath' || r.type === 'common_bath');
    if (uBaths.length && uBaths.every((b) => (b.w * b.h) <= 48.2 && Math.min(b.w, b.h) <= 5.8)) {
      upperVastuAdj += 1.5;
    } else if (uBaths.some((b) => (b.w * b.h) > 52.0)) {
      upperVastuAdj -= 5.0;
    }
    // Prefer unified main Open Terrace deck without a detached Entry Balcony strip when rectangular
    if (!uRooms.some((r) => r.mergeGroup === 'entry_balcony') && uRooms.some((r) => r.type === 'open_terrace')) {
      upperVastuAdj += 1.5;
    }
    if (fi === 1 && uRooms.some((r) => r.isFrontSlabTerrace)) { // same slab on every upper floor: score it once
      upperVastuAdj += 1.0;
      if (input.facing !== 'west' && !uRooms.some((r) => r.type === 'open_terrace' && r.name !== 'Open Terrace')) {
        upperVastuAdj += 1.5;
      }
      const gMain = evaluated.floors[0]?.connectivity?.mainEntrance;
      const f1Entry = evaluated.floors[1]?.connectivity?.upperHouseEntryDoor;
      if (gMain && f1Entry && gMain.side === f1Entry.side) {
        const gMid = gMain.orientation === 'h' ? (gMain.x + gMain.xEnd) / 2 : (gMain.y + gMain.yEnd) / 2;
        const fMid = f1Entry.orientation === 'h' ? (f1Entry.x + f1Entry.xEnd) / 2 : (f1Entry.y + f1Entry.yEnd) / 2;
        if (Math.abs(gMid - fMid) <= 4.0) upperVastuAdj += 1.0;
      }
    }
  }

  // Weighted multi-objective score (§21 priorities)
  const aiAdj = computeAiPreferenceScoreAdj(evaluated, input);
  const rawScore =
    vastu.softScore * 0.24 +
    connectivity.connectivityScore * 0.16 +
    furniture.furnitureScore * 0.16 +
    geometry.utilizationScore * 0.12 +
    ventilation.ventilationScore * 0.12 +
    connectivity.privacyScore * 0.10 +
    multiFloor.alignmentScore * 0.05 +
    preferredDimScore * 0.05 +
    bedroomBalanceAdj +
    sideBonus +
    upperVastuAdj +
    aiAdj -
    // Short baths and narrow bedrooms, halls or lounges count against a plan (see planRefiner.js).
    Math.min(30, (evaluated.comfortPenalty || 0) * 0.2);
  const overall = Math.min(100, Math.max(0, Math.round(rawScore)));

  // Brief explanation string for UI
  const strengths = [];
  if (vastu.softScore >= 90) strengths.push('strong Vastu alignment');
  if (ventilation.ventilationScore >= 90) strengths.push('good cross-ventilation');
  if (connectivity.privacyScore >= 90) strengths.push('clean private/public separation');
  if (furniture.furnitureScore >= 92) strengths.push('comfortable furniture fit');
  if (evaluated.plotGeom.setbacks.rear > 3 || evaluated.plotGeom.setbacks.sideU0 > 2.5) {
    strengths.push('generous open setbacks');
  }
  const explanation = `${evaluated.strategyLabel}${strengths.length ? ` — ${strengths.join(', ')}` : ''}.`;

  return {
    overall,
    rankScore: Math.round(rawScore * 100) / 100,
    aiPreferenceBonus: roundFt(aiAdj, 2),
    vastu: vastu.softScore,
    connectivity: connectivity.connectivityScore,
    furnitureFit: furniture.furnitureScore,
    spaceUtilization: geometry.utilizationScore,
    ventilation: ventilation.ventilationScore,
    privacy: connectivity.privacyScore,
    multiFloorAlignment: multiFloor.alignmentScore,
    preferredDimensions: preferredDimScore,
    explanation,
  };
}

function computeAiPreferenceScoreAdj(evaluated, input) {
  const prefs = input?.aiPreferences;
  if (!prefs) return 0;
  let adj = 0;
  const gRooms = evaluated.floors[0].rooms;
  const allRooms = evaluated.floors.flatMap((fl) => fl.rooms);
  const env = evaluated.plotGeom.innerRect;

  // A change to something else should not cost Bedroom 2 the bath it already has.
  if (prefs.preferBathBed2 === undefined && prefs.baselineRooms?.some((r) => r.id === 'f0_bath_bed2')) {
    if (allRooms.some((r) => r.id === 'f0_bath_bed2') || withAttachedBaths(evaluated, prefs)) adj += 18;
  }
  if (prefs.preferBathBed2 === true) {
    adj += gRooms.some((r) => r.id === 'f0_bath_bed2') ? 16 : -14;
  } else if (prefs.preferBathBed2 === false) {
    adj += !gRooms.some((r) => r.id === 'f0_bath_bed2') ? 12 : -14;
  }

  if (prefs.disableUtility) {
    adj += !gRooms.some((r) => r.type === 'utility') ? 12 : -18;
  }

  if (prefs.presetBias && evaluated.presetId === prefs.presetBias) {
    adj += 10;
  }

  if (prefs.stairGapPreference) {
    const ext = evaluated.externalStair;
    const gap = ext?.stairToCompoundGapFt;
    if (Number.isFinite(gap)) {
      if (prefs.stairGapPreference === 'compact' && gap <= 2.25) adj += 10;
      if (prefs.stairGapPreference === 'open' && gap >= 3.85) adj += 10;
    }
  }

  if (prefs.preferStrategyId && evaluated.strategyId === prefs.preferStrategyId) adj += 10;
  if (prefs.avoidStrategyId && evaluated.strategyId === prefs.avoidStrategyId) adj -= 12;

  if (Number.isFinite(prefs.rearTargetFt)) {
    const rearDiff = Math.abs((evaluated.plotGeom.setbacks.rear || 0) - prefs.rearTargetFt);
    adj += rearDiff <= 0.35 ? 16 : rearDiff <= 1.0 ? 8 : -Math.min(12, rearDiff * 2.5);
  }
  if (Number.isFinite(prefs.wideSideTargetFt)) {
    const wideActual = Math.max(evaluated.plotGeom.setbacks.sideU0 || 0, evaluated.plotGeom.setbacks.sideU1 || 0);
    const sideDiff = Math.abs(wideActual - prefs.wideSideTargetFt);
    adj += sideDiff <= 0.35 ? 14 : sideDiff <= 1.0 ? 6 : -Math.min(10, sideDiff * 2.5);
  }

  if (prefs.maximizeVentilation) {
    adj += ((evaluated.ventilation?.ventilationScore || 80) - 80) * 0.45;
    if (evaluated.plotGeom.setbacks.rear >= 3.5) adj += 5;
    if (Math.max(evaluated.plotGeom.setbacks.sideU0, evaluated.plotGeom.setbacks.sideU1) >= 3.5) adj += 4;
  }

  if (prefs.zonePreferences) {
    for (const [key, wantZone] of Object.entries(prefs.zonePreferences)) {
      const match = allRooms.find((r) => !r.isExtension && (r.id === key || r.type === key));
      if (!match) continue;
      const actualZone = getVastuZoneForPoint(match.x + match.w / 2, match.y + match.h / 2, env);
      if (actualZone === wantZone) adj += 12;
      else if (wantZone.length === 1 && actualZone.includes(wantZone)) adj += 6;
      else adj -= 8;
    }
  }

  if (prefs.roomSizeBias) {
    const baseMap = new Map((prefs.baselineRooms || []).map((b) => [b.id, b]));
    const isEW = input.facing === 'east' || input.facing === 'west';
    for (const [key, b] of Object.entries(prefs.roomSizeBias)) {
      const isSpecificId = /^f\d+_/.test(key);
      const matched = allRooms.filter((r) => isSpecificId ? r.id === key : (r.id === key || r.type === key));
      if (matched.length === 0) continue;
      const areaAfter = matched.reduce((s, r) => s + r.w * r.h, 0);
      const primary = matched.find((r) => !r.isExtension) || matched[0];
      const base = baseMap.get(primary.id) || (!isSpecificId ? prefs.baselineRooms?.find((x) => x.type === primary.type) : null);
      const frontSize = isEW ? primary.h : primary.w;
      const depthSize = isEW ? primary.w : primary.h;
      if (Number.isFinite(b.targetWidthFt)) adj += 16 - Math.min(24, Math.abs(frontSize - b.targetWidthFt) * 8);
      const decWanted = (b.widthDelta ?? 0) < 0 || (b.depthDelta ?? 0) < 0;
      const incWanted = (b.widthDelta ?? 0) > 0 || (b.depthDelta ?? 0) > 0;
      if (base && decWanted && areaAfter < base.areaSqFt - 2) adj += 14;
      else if (base && decWanted && areaAfter > base.areaSqFt + 2) adj -= 16;
      if (Number.isFinite(b.widthDelta) && b.widthDelta !== 0) {
        if (base) {
          const baseFront = isEW ? base.h : base.w;
          const diff = frontSize - baseFront;
          if (Math.abs(diff - b.widthDelta) <= 0.3) adj += 12; // exactly what was asked for
          if ((b.widthDelta > 0 && diff > 0.2) || (b.widthDelta < 0 && diff < -0.2)) adj += 22;
          else if ((b.widthDelta > 0 && areaAfter > base.areaSqFt + 2) || (b.widthDelta < 0 && areaAfter < base.areaSqFt - 2)) adj += 6;
        } else if (incWanted) {
          adj += Math.min(8, Math.max(0, frontSize - 9) * 0.8);
        }
      }
      if (Number.isFinite(b.depthDelta) && b.depthDelta !== 0 && base) {
        const baseDepth = isEW ? base.w : base.h;
        const diff = depthSize - baseDepth;
        if ((b.depthDelta > 0 && diff > 0.2) || (b.depthDelta < 0 && diff < -0.2)) adj += 10;
        else if ((b.depthDelta > 0 && areaAfter > base.areaSqFt + 2) || (b.depthDelta < 0 && areaAfter < base.areaSqFt - 2)) adj += 6;
      }
    }
  }

  return adj;
}

/**
 * Compute a structural diversity signature so we don't return 3 near-identical plans.
 */
function structuralDistance(a, b) {
  let diff = 0;
  if (a.strategyId !== b.strategyId) diff += 4;
  if (Math.abs(a.plotGeom.outerUv.dv - b.plotGeom.outerUv.dv) >= 2.5) diff += 2;
  if (Math.abs(a.plotGeom.outerUv.du - b.plotGeom.outerUv.du) >= 2.5) diff += 2;
  const sA = a.floors[0].rooms.find((r) => r.type === 'staircase')?.stairInfo?.stairType;
  const sB = b.floors[0].rooms.find((r) => r.type === 'staircase')?.stairInfo?.stairType;
  if (sA && sB && sA !== sB) diff += 2;
  // Check Living / Dining / Master centroid shifts
  for (const id of ['f0_living', 'f0_dining', 'f0_bed_master']) {
    const ra = a.floors[0].rooms.find((r) => r.id === id);
    const rb = b.floors[0].rooms.find((r) => r.id === id);
    if (ra && rb) {
      const dist = Math.hypot((ra.x + ra.w / 2) - (rb.x + rb.w / 2), (ra.y + ra.h / 2) - (rb.y + rb.h / 2));
      if (dist >= 3.0) diff += 1.5;
    }
  }
  return roundFt(diff, 2);
}

/**
 * Select top `limit` (default 3) meaningfully distinct valid candidates ordered strictly as:
 *   Option 1 — Balanced (3–5 ft rear setback + Back Door + Rear Corner Bath)
 *   Option 2 — Spacious Living (2 ft rear setback, no back door, maximum interior room)
 *   Option 3 — Open Yard (6–9 ft rear setback + 3.5–6 ft wide North/East side + Back Door + Rear Corner Bath)
 */
export function selectTopCandidates(validEvaluated, limit = 3, input = null) {
  const sorted = [...validEvaluated].sort((a, b) => {
    if (input?.aiPreferences) {
      const aAi = a.scores?.aiPreferenceBonus || 0;
      const bAi = b.scores?.aiPreferenceBonus || 0;
      if (Math.abs(bAi - aAi) >= 1.5) return bAi - aAi;
    }
    return (b.scores?.rankScore ?? b.scores.overall) - (a.scores?.rankScore ?? a.scores.overall);
  });
  const picked = [];

  const pickBest = (pred, tag) => {
    const match = sorted.find((c) => !alreadyPicked(c) && pred(c));
    if (match) {
      picked.push({ ...match, optionTag: tag, _orig: match });
      return true;
    }
    return false;
  };
  const alreadyPicked = (c) => picked.some((p) => p._orig === c);

  if (input?.aiPreferences && sorted.length > 0) {
    // Ensure Option 1 is the top AI-matched hard-valid layout before filling distinct diversity slots!
    const topAi = sorted[0];
    const r = topAi.plotGeom.setbacks.rear;
    const tag = r <= 2.35 ? 'Spacious' : r <= 5.25 ? 'Balanced' : 'Open Yard';
    picked.push({ ...topAi, optionTag: tag, _orig: topAi });
  }

  // Slot 1: Balanced (rear 3–5.25 ft)
  pickBest((c) => c.plotGeom.setbacks.rear >= 2.95 && c.plotGeom.setbacks.rear <= 5.25 && c.strategyId !== 'S_REF_EAST_ENTRY', 'Balanced');
  // Slot 2: South Classic Reference (East-Side Entry) whenever available for South-facing 2BHK;
  // otherwise standard Spacious Living (rear ~2 ft).
  const hasSouthRef = sorted.some((c) => c.strategyId === 'S_REF_EAST_ENTRY');
  if (hasSouthRef) {
    pickBest((c) => c.strategyId === 'S_REF_EAST_ENTRY' && c.plotGeom.setbacks.rear >= 2.95 && c.plotGeom.setbacks.rear <= 5.25, 'Balanced · East Entry')
      || pickBest((c) => c.strategyId === 'S_REF_EAST_ENTRY' && c.plotGeom.setbacks.rear <= 2.35, 'Spacious · East Entry')
      || pickBest((c) => c.strategyId === 'S_REF_EAST_ENTRY', 'East Entry Ref');
  } else {
    pickBest((c) => !alreadyPicked(c) && c.plotGeom.setbacks.rear <= 2.35, 'Spacious');
  }
  // Slot 3: Open Yard (rear 5.5–9.05 ft, wider Vastu side setback, preferring L-shape front wing when present)
  const yards = sorted.filter((c) => !alreadyPicked(c) && c.plotGeom.setbacks.rear >= 5.5 && c.plotGeom.setbacks.rear <= 9.05);
  // A bigger yard is not worth cramped rooms: only compare yards among plans that live about equally well.
  const bestComfort = Math.min(...yards.map((c) => c.comfortPenalty || 0));
  const yardMatch = yards
    .filter((c) => (c.comfortPenalty || 0) <= bestComfort + 12)
    .sort((a, b) => {
      const wideA = Math.max(a.plotGeom.setbacks.sideU0, a.plotGeom.setbacks.sideU1);
      const wideB = Math.max(b.plotGeom.setbacks.sideU0, b.plotGeom.setbacks.sideU1);
      const wingA = a.plotGeom.frontWingRect ? 1 : 0;
      const wingB = b.plotGeom.frontWingRect ? 1 : 0;
      return (wideB - wideA) || (wingB - wingA) || (b.scores.overall - a.scores.overall);
    })[0];
  if (yardMatch) {
    picked.push({ ...yardMatch, optionTag: 'Open Yard', _orig: yardMatch });
  } else if (hasSouthRef) {
    pickBest((c) => !alreadyPicked(c) && c.plotGeom.setbacks.rear <= 2.35, 'Spacious');
  }

  // Fill any unfilled slots (e.g. tight 44–48 ft plots where 9 ft rear can't fit) with best distinct plans
  for (const cand of sorted) {
    if (picked.length >= limit) break;
    if (alreadyPicked(cand)) continue;
    if (picked.length === 0 || picked.every((p) => structuralDistance(p._orig, cand) >= 1.25)) {
      const r = cand.plotGeom.setbacks.rear;
      const tag = r <= 2.35 ? 'Spacious' : r <= 5.25 ? 'Balanced' : 'Open Yard';
      picked.push({ ...cand, optionTag: tag, _orig: cand });
    }
  }
  if (picked.length < limit) {
    for (const cand of sorted) {
      if (picked.length >= limit) break;
      if (alreadyPicked(cand)) continue;
      if (picked.every((p) => structuralDistance(p._orig, cand) >= 0.5)) {
        const r = cand.plotGeom.setbacks.rear;
        const tag = r <= 2.35 ? 'Spacious' : r <= 5.25 ? 'Balanced' : 'Open Yard';
        picked.push({ ...cand, optionTag: tag, _orig: cand });
      }
    }
  }

  return picked.map(({ _orig, ...c }, idx) => ({ ...c, rank: idx + 1 }));
}
