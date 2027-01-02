/**
 * Individual Residential House Generation Strategy (§10, §16 Stages B–I).
 * Runs the full constraint-based pipeline:
 *   Room Requirements -> Spatial Solver -> Connectivity & Doors ->
 *   Ventilation & Windows -> Furniture Placement -> Vastu Validation ->
 *   Geometry Validation -> Multi-Floor Validation -> Ranking & Diversity Selection.
 */

import { buildIndividualRoomRequirements } from '../roomRequirements.js';
import { generateRawCandidates } from '../spatialLayoutSolver.js';
import { buildFloorConnectivity, validateFloorConnectivity } from '../connectivityEngine.js';
import { populateFloorVentilation, validateFloorVentilation } from '../ventilationManager.js';
import { populateFloorFurniture } from '../furnitureManager.js';
import { DINING, arrangeHall, clearDrawing, compactDinings, hallVariants } from '../hallArranger.js';
import { withAttachedBaths, withBathWishes } from '../attachedBaths.js';
import { diningByPooja, openPassages, poojaByDining, shorterDining, slimPooja, widerFrontKitchen, withOpenKitchen, withoutUtility } from '../openLayouts.js';
import { evaluateFloorVastu } from '../vastuRuleEngine.js';
import { validatePlanGeometry } from '../geometryValidator.js';
import { validateMultiFloor } from '../multiFloorValidator.js';
import { scoreCandidate, selectTopCandidates } from '../candidateRanker.js';
import { createRefinements, planPenalty } from '../planRefiner.js';
import { buildParkingLayout } from '../parkingManager.js';
import { worldToUvRect } from '../directionMapper.js';
import { buildInfeasibilityReport } from '../infeasibilityAnalyzer.js';

const MAX_VALID_PER_KIND = 8;

export function runIndividualHouseStrategy(request) {
  const input = withBathWishes(request);
  const requirements = buildIndividualRoomRequirements(input);
  let rawCandidates = generateRawCandidates(input, requirements);
  let { validEvaluated, rejected } = evaluateAll(rawCandidates, input, requirements);
  if (!validEvaluated.length && input.plotLength >= 47) {
    rawCandidates = generateRawCandidates(input, requirements, { smallPlotOnly: true });
    const more = evaluateAll(rawCandidates, input, requirements);
    validEvaluated = more.validEvaluated;
    rejected = [...rejected, ...more.rejected];
  }

  if (validEvaluated.length === 0) {
    return {
      ok: false,
      feasible: false,
      candidates: [],
      totalEvaluated: rawCandidates.length,
      totalValid: 0,
      infeasibility: buildInfeasibilityReport(input, rejected),
    };
  }

  const topCandidates = selectTopCandidates(preferAttachedBaths(preferFrontReception(preferUsefulBedrooms(validEvaluated, input), input), input), 3, input)
    .map((c) => settleHall(widenKitchen(attachBaths(c, input, requirements), input, requirements), input, requirements));
  for (const c of topCandidates) c.floors.forEach((f) => clearDrawing(f));
  return {
    ok: true,
    feasible: true,
    candidates: topCandidates,
    totalEvaluated: rawCandidates.length,
    totalValid: validEvaluated.length,
    rejectedCount: rejected.length,
    infeasibility: null,
  };
}

/** Run every layout through the rules; returns those that passed and why the others did not. */
function evaluateAll(rawCandidates, input, requirements) {
  const validEvaluated = [];
  const rejected = [];
  const refinementCache = new Map();

  // Large plots give hundreds of candidates that differ only in a stair or wing size. Look at the most
  // comfortable of each kind first and stop once enough of that kind have passed.
  const queue = rawCandidates.map((candidate) => {
    const versions = createRefinements(candidate, input, refinementCache);
    const first = versions.first();
    return { candidate, versions, first, comfort: planPenalty(first, input) };
  });
  const limitPerKind = input.aiPreferences ? Infinity : MAX_VALID_PER_KIND;
  if (Number.isFinite(limitPerKind)) queue.sort((a, b) => a.comfort - b.comfort);
  const passed = new Map();

  for (const { candidate, versions, first } of queue) {
    const { du, dv } = candidate.plotGeom.outerUv;
    const kind = [candidate.strategyId, candidate.presetId, candidate.envelopeMode, Math.round(du / 2), Math.round(dv / 2)].join('|');
    if ((passed.get(kind) || 0) >= limitPerKind) continue;
    // Try the refined versions first; the builder's own layout is the last resort.
    let result = null;
    for (let version = first; version; version = versions.next(result.failures)) {
      result = evaluateCandidate(version, input, requirements);
      if (result.evaluated) break;
    }
    if (result.evaluated) {
      validEvaluated.push(result.evaluated);
      passed.set(kind, (passed.get(kind) || 0) + 1);
    } else rejected.push({ strategyId: candidate.strategyId, failures: result.failures });
  }
  return { validEvaluated, rejected };
}

/** A hall this comfortable needs no other layout; a new layout has to be clearly better to replace the first. */
const GOOD_HALL = 500;
const CLEARLY_BETTER = 15;
/** As good as a hall gets: stop looking. */
const BEST_HALL = 540;

/** What the customer asked the assistant for: a dining of a given size, a smaller one or a bigger one. */
function diningRequest(roomSizeBias = {}) {
  const bias = roomSizeBias?.f0_dining || roomSizeBias?.dining;
  if (!bias) return null;
  const targets = [bias.targetWidthFt, bias.targetDepthFt].filter(Number.isFinite);
  if (targets.length) return { sizes: [...new Set(targets)], upTo: Infinity };
  const change = (bias.widthDelta || 0) + (bias.depthDelta || 0);
  return change < 0 ? { sizes: [6, 7], upTo: change <= -6 ? 43 : 50 } : 'bigger';
}

/** Same plan with other ground-floor rooms, checked against every rule; null when it breaks one. */
export function withGroundRooms(candidate, rooms, input, requirements) {
  const copy = structuredClone({ ...candidate, floors: [{ ...candidate.floors[0], rooms }, ...candidate.floors.slice(1)] });
  const { evaluated } = evaluateCandidate(copy, input, requirements);
  return evaluated ? { ...candidate, ...evaluated } : null;
}

function attachBaths(candidate, input, requirements) {
  const rooms = withAttachedBaths(candidate, input.aiPreferences);
  return (rooms && withGroundRooms(candidate, rooms, input, requirements)) || candidate;
}

function widenKitchen(candidate, input, requirements) {
  if (input.facing !== 'south' || input.aiPreferences) return candidate;
  const rooms = widerFrontKitchen(candidate.floors[0].rooms);
  return (rooms && withGroundRooms(candidate, rooms, input, requirements)) || candidate;
}

/** A utility nobody asked for gives its floor to the hall, so that the sofa can stand well back from the TV. */
function withOpenUtility(candidate, input, requirements) {
  if (input.aiPreferences?.disableUtility === false) return candidate;
  for (const rooms of withoutUtility(candidate.floors[0].rooms)) {
    const plan = withGroundRooms(candidate, rooms, input, requirements);
    if (plan) return plan;
  }
  return candidate;
}

/** Furnish the halls. Where TV, sofa and dining do not sit well on the ground floor, share its open space differently. */
function settleHall(solved, input, requirements) {
  // A pooja needs no more than 5 ft a side, unless the customer asked for another size.
  const bias = input.aiPreferences?.roomSizeBias;
  const slim = bias?.f0_pooja || bias?.pooja ? solved.floors[0].rooms : slimPooja(solved.floors[0].rooms);
  const slimmed = (slim !== solved.floors[0].rooms && withGroundRooms(solved, slim, input, requirements)) || solved;
  const candidate = withOpenUtility(slimmed, input, requirements);
  let best = candidate;
  let comfort = candidate.floors.map((f) => arrangeHall(f))[0]?.comfort ?? 0;
  const asked = diningRequest(input.aiPreferences?.roomSizeBias);
  if (asked === 'bigger') return best;
  const { rooms: own } = candidate.floors[0];
  const diningArea = (rooms) => rooms.filter((r) => r.type === 'dining').reduce((a, r) => a + r.w * r.h, 0);
  const roomy = diningArea(own) > DINING.most;
  if (comfort >= GOOD_HALL && !roomy && !asked && !shorterDining(own)) return best;
  comfort = asked ? -Infinity : comfort + CLEARLY_BETTER;
  const consider = (options) => {
    for (const rooms of options) {
      const plan = withGroundRooms(candidate, withOpenKitchen(rooms), input, requirements);
      if (!plan) continue;
      const found = arrangeHall(plan.floors[0], comfort)?.comfort ?? 0;
      if (found > comfort) [best, comfort] = [plan, found];
      if (comfort >= BEST_HALL && best !== candidate) return;
    }
  };
  if (asked) consider([...compactDinings(own, asked), ...hallVariants(own).filter((rooms) => diningArea(rooms) <= asked.upTo && asked.upTo < Infinity)]);
  // The pooja and the dining side by side on the outer wall, the TV on the wall of the bedrooms and baths.
  if (!asked) {
    const opened = openPassages(own);
    for (const base of opened ? [opened, own] : [own]) {
      const beside = poojaByDining(base);
      consider([...(base === own ? [] : [base]), ...beside, ...hallVariants(base).filter(diningByPooja)]);
      if (roomy) consider([base, ...beside].flatMap((rooms) => compactDinings(rooms)));
    }
  }
  if (roomy && !(asked && best !== candidate)) consider(compactDinings(own));
  if (!asked && comfort < GOOD_HALL) consider(hallVariants(own).filter((rooms) => !diningByPooja(rooms)));
  // The dining gives a foot to the sofa beside it, where the utility was.
  const shorter = !asked && shorterDining(best.floors[0].rooms);
  const roomier = shorter && withGroundRooms(best, withOpenKitchen(shorter), input, requirements);
  if (roomier && (arrangeHall(roomier.floors[0])?.comfort ?? 0) > comfort - 40) best = roomier;
  if (best !== candidate) best.floors.slice(1).forEach((f) => arrangeHall(f));
  return best;
}

/** Run one layout through doors, windows, furniture and every rule check. */
export function evaluateCandidate(raw, input, requirements) {
  const hardFailures = [];
  const deviations = [];
  const softIssues = [];

  // Per-floor enrichment: connectivity -> ventilation -> furniture -> vastu
  let vastuScoreSum = 0;
  let connScoreSum = 0;
  let privacyScoreSum = 0;
  let furnScoreSum = 0;
  let ventScoreSum = 0;
  const vastuDetails = [];

  for (const fp of raw.floors) {
    // 1. Walls, doors, main entrance, connectivity graph (respects external attached staircase!)
    fp.connectivity = buildFloorConnectivity(fp, raw.plotGeom, {
      preferredEntryRoomIds: fp.floorIndex === 0 ? raw.preferredEntryRoomIds : [],
      preferredEntrySide: fp.floorIndex === 0 ? raw.preferredEntrySide : null,
      externalStair: raw.externalStair,
      parking: raw.parking,
    });

    // Re-position front parking bay opposite the ground main entrance door (and clear of external stair!)
    if (fp.floorIndex === 0 && fp.connectivity.mainEntrance && !fp.connectivity.mainEntrance.isSideEntry) {
      const me = fp.connectivity.mainEntrance;
      const meUv = worldToUvRect(
        { x: me.x, y: me.y, w: Math.max(0.5, me.xEnd - me.x), h: Math.max(0.5, me.yEnd - me.y) },
        raw.plotGeom.plotWidth,
        raw.plotGeom.plotLength,
        raw.plotGeom.facing
      );
      const stairUv = raw.externalStair?.positionLabel === 'front'
        ? worldToUvRect(raw.externalStair.rect, raw.plotGeom.plotWidth, raw.plotGeom.plotLength, raw.plotGeom.facing)
        : null;
      const rePark = buildParkingLayout(raw.plotGeom, input.parking, 'auto', meUv.u + meUv.du / 2, stairUv);
      if (rePark.ok) raw.parking = rePark.layout;
    }

    // 2. Windows & ventilators strictly on real unobstructed external walls (no windows behind external stair!)
    fp.windows = populateFloorVentilation(fp, raw.plotGeom, raw.externalStair, input.aiPreferences);

    // 3. Furniture & fixtures avoiding door swings & respecting windows
    const furnRes = populateFloorFurniture(fp);
    if (!furnRes.hardPassed) hardFailures.push(...furnRes.hardFailures);
    furnScoreSum += furnRes.furnitureScore;

    // 4. Connectivity validation
    const connRes = validateFloorConnectivity(fp, raw.plotGeom);
    if (!connRes.hardPassed) hardFailures.push(...connRes.hardFailures);
    softIssues.push(...connRes.softIssues);
    connScoreSum += connRes.connectivityScore;
    privacyScoreSum += connRes.privacyScore;

    // 5. Ventilation validation
    const ventRes = validateFloorVentilation(fp, raw.plotGeom);
    if (!ventRes.hardPassed) hardFailures.push(...ventRes.hardFailures);
    softIssues.push(...ventRes.softIssues);
    ventScoreSum += ventRes.ventilationScore;

    // 6. Vastu evaluation (against TRUE cardinal North-up coordinates + external stair!)
    const vastuRes = evaluateFloorVastu(fp, raw.plotGeom, fp.floorIndex === 0, raw.externalStair);
    if (!vastuRes.hardPassed) hardFailures.push(...vastuRes.hardFailures);
    deviations.push(...vastuRes.deviations);
    vastuDetails.push(...vastuRes.details);
    vastuScoreSum += vastuRes.softScore;

    // Store per-floor summary for renderer/UI inspection
    fp.validation = {
      vastu: vastuRes,
      connectivity: connRes,
      ventilation: ventRes,
      furniture: furnRes,
    };
  }

  // 7. Geometry validation (bounds, overlaps, gaps, setbacks, parking, stairs)
  const geoRes = validatePlanGeometry(raw);
  if (!geoRes.hardPassed) hardFailures.push(...geoRes.hardFailures);

  // 8. Multi-floor coordination validation
  const mfRes = validateMultiFloor(raw, input);
  if (!mfRes.hardPassed) hardFailures.push(...mfRes.hardFailures);
  softIssues.push(...mfRes.softIssues);

  // Verify requested optional rooms actually exist (§6.1, §6.7)
  if (input.hasPooja && !raw.floors[0].rooms.some((r) => r.type === 'pooja')) {
    hardFailures.push({ code: 'MISSING_POOJA', message: 'Selected pooja room is missing.' });
  }
  if (!input.hasPooja && raw.floors[0].rooms.some((r) => r.type === 'pooja')) {
    hardFailures.push({ code: 'UNWANTED_POOJA', message: 'Pooja room generated despite being disabled.' });
  }
  if (input.hasDrawing && !raw.floors[0].rooms.some((r) => r.type === 'drawing')) {
    hardFailures.push({ code: 'MISSING_DRAWING', message: 'Selected drawing room is missing.' });
  }
  if (!input.hasDrawing && raw.floors[0].rooms.some((r) => r.type === 'drawing')) {
    hardFailures.push({ code: 'UNWANTED_DRAWING', message: 'Drawing room generated despite being disabled.' });
  }

  if (hardFailures.length > 0) return { failures: hardFailures };

  const nFloors = raw.floors.length;
  const evaluated = {
    ...raw,
    input,
    plotWidthCategory: requirements.plotWidthCategory,
    hardPassed: true,
    hardFailures: [],
    deviations,
    softIssues,
    warnings: geoRes.warnings,
    vastu: { softScore: Math.round(vastuScoreSum / nFloors), details: vastuDetails },
    connectivity: {
      connectivityScore: Math.round(connScoreSum / nFloors),
      privacyScore: Math.round(privacyScoreSum / nFloors),
    },
    furniture: { furnitureScore: Math.round(furnScoreSum / nFloors) },
    ventilation: { ventilationScore: Math.round(ventScoreSum / nFloors) },
    geometry: geoRes,
    multiFloor: mfRes,
  };

  evaluated.comfortPenalty = Math.round(planPenalty(evaluated, input) * 10) / 10;
  evaluated.scores = scoreCandidate(evaluated, input);
  return { evaluated };
}

/**
 * Visitors should enter straight into the living (or drawing) room. South-facing layouts exist
 * that hide it at the back of the house; offer those only when nothing better fits the plot.
 */
export function hasFrontReception(candidate) {
  if (candidate.strategyId.endsWith('_SMALL_PLOT')) return true; // its hall runs from the front door to the back
  const { innerRect, frontWingInnerRect: wing } = candidate.plotGeom;
  const rooms = candidate.floors[0].rooms;
  const y1 = Math.max(innerRect.y + innerRect.h, wing ? wing.y + wing.h : 0);
  return rooms.some((r) => !r.isExtension && ['living', 'drawing'].includes(r.type)
    && r.y + r.h / 2 >= innerRect.y + (y1 - innerRect.y) * 0.5);
}

/**
 * With a bathroom in the backyard, choose layouts where both inside baths can belong to a bedroom,
 * as long as that does not make the rooms clearly more cramped.
 */
function preferAttachedBaths(valid, input) {
  if (input.aiPreferences?.preferBathBed2 === false || input.aiPreferences?.preferStrategyId) return valid;
  const deepYard = (c) => c.plotGeom.setbacks.rear > 5.25;
  // Vastu: no bath reaches into the northeast third.
  const inNortheast = (c) => {
    const e = c.plotGeom.innerRect;
    return c.floors[0].rooms.some((r) => /_bath$/.test(r.type)
      && Math.max(0, r.x + r.w - e.x - (e.w * 2) / 3) * Math.max(0, e.y + e.h / 3 - r.y) > 0.2);
  };
  const fits = (c) => (!c.floors[0].rooms.some((r) => r.type === 'common_bath') || Boolean(withAttachedBaths(c))) && !inNortheast(c);
  const easiest = (deep, ok) => Math.min(...valid.filter((c) => c.rearCornerBath && deepYard(c) === deep && fits(c) === ok).map((c) => c.comfortPenalty));
  const worthIt = new Map([true, false].map((deep) => [deep, easiest(deep, true) <= easiest(deep, false) + 45]));
  return valid.filter((c) => !c.rearCornerBath || fits(c) || !worthIt.get(deepYard(c)));
}

/** A bedroom under about 9.5 x 9.5 ft hardly takes a double bed: offer one only when nothing better fits the plot. */
const USEFUL_BEDROOM = 88;
function preferUsefulBedrooms(valid, input) {
  if (input.aiPreferences) return valid;
  const smallest = (c) => Math.min(...c.floors.flatMap((f) => f.rooms.filter((r) => r.isBedroom && !r.isExtension).map((r) => r.w * r.h)));
  const sizes = new Map(valid.map((c) => [c, smallest(c)]));
  const enough = Math.min(USEFUL_BEDROOM, Math.max(...sizes.values()) - 1);
  return valid.filter((c) => sizes.get(c) >= enough);
}

function preferFrontReception(valid, input) {
  if (input.facing !== 'south') return valid;
  const front = valid.filter(hasFrontReception);
  if (!front.length) return valid;
  // On wide plots the compact layout only makes an oversized hall, so prefer the full layouts.
  const full = input.plotWidth > 40 ? front.filter((c) => c.strategyId !== 'S_FRONT_LIVING') : [];
  return full.length ? full : front;
}
