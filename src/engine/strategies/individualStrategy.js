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
import { evaluateFloorVastu } from '../vastuRuleEngine.js';
import { validatePlanGeometry } from '../geometryValidator.js';
import { validateMultiFloor } from '../multiFloorValidator.js';
import { scoreCandidate, selectTopCandidates } from '../candidateRanker.js';
import { createRefinements, planPenalty } from '../planRefiner.js';
import { buildParkingLayout } from '../parkingManager.js';
import { worldToUvRect } from '../directionMapper.js';
import { buildInfeasibilityReport } from '../infeasibilityAnalyzer.js';

const MAX_VALID_PER_KIND = 8;

export function runIndividualHouseStrategy(input) {
  const requirements = buildIndividualRoomRequirements(input);
  const rawCandidates = generateRawCandidates(input, requirements);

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

  const topCandidates = selectTopCandidates(preferFrontReception(validEvaluated, input), 3, input);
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

/** Run one layout through doors, windows, furniture and every rule check. */
function evaluateCandidate(raw, input, requirements) {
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
  const { innerRect, frontWingInnerRect: wing } = candidate.plotGeom;
  const rooms = candidate.floors[0].rooms;
  const y1 = Math.max(innerRect.y + innerRect.h, wing ? wing.y + wing.h : 0);
  return rooms.some((r) => !r.isExtension && ['living', 'drawing'].includes(r.type)
    && r.y + r.h / 2 >= innerRect.y + (y1 - innerRect.y) * 0.5);
}

function preferFrontReception(valid, input) {
  if (input.facing !== 'south') return valid;
  const front = valid.filter(hasFrontReception);
  if (!front.length) return valid;
  // On wide plots the compact layout only makes an oversized hall, so prefer the full layouts.
  const full = input.plotWidth > 40 ? front.filter((c) => c.strategyId !== 'S_FRONT_LIVING') : [];
  return full.length ? full : front;
}
