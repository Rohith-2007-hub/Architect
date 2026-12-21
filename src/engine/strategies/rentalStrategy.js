/**
 * Rental Building Generation Strategy.
 * Runs the multi-unit residential pipeline reusing existing ventilation, furniture,
 * Vastu evaluation, and SVG rendering infrastructure.
 */

import { generateRentalCandidates, validateRentalCandidate } from '../rental/rentalLayoutSolver.js';
import { populateFloorVentilation } from '../ventilationManager.js';
import { populateFloorFurniture } from '../furnitureManager.js';
import { evaluateFloorVastu } from '../vastuRuleEngine.js';

function scoreRentalCandidate(cand) {
  let totalCarpet = 0;
  let totalGross = 0;
  let totalWindows = 0;
  let totalRooms = 0;
  let vastuSum = 0;
  let furnSum = 0;

  for (const fp of cand.floors) {
    const floorArea = cand.plotGeom.innerUv.du * cand.plotGeom.innerUv.dv;
    totalGross += floorArea;
    for (const u of fp.units || []) {
      totalCarpet += u.carpetAreaSqFt;
    }
    totalWindows += (fp.windows || []).length;
    totalRooms += fp.rooms.filter((r) => !r.isCommon).length;
    vastuSum += fp.validation?.vastu?.softScore ?? 75;
    furnSum += fp.validation?.furniture?.furnitureScore ?? 80;
  }

  const nFloors = Math.max(1, cand.floors.length);
  const efficiency = totalGross > 0 ? Math.min(100, Math.round((totalCarpet / totalGross) * 118)) : 70;
  const ventilation = totalRooms > 0 ? Math.min(100, Math.round((totalWindows / Math.max(1, totalRooms * 0.7)) * 88)) : 75;
  const vastu = Math.round(vastuSum / nFloors);
  const furnitureFit = Math.round(furnSum / nFloors);
  const connectivity = 92;
  const privacy = 88;
  const multiFloorAlignment = 95;
  const preferredDimensions = efficiency;

  const overall = Math.round(
    efficiency * 0.30 +
    ventilation * 0.20 +
    connectivity * 0.15 +
    furnitureFit * 0.12 +
    vastu * 0.13 +
    privacy * 0.10
  );

  return {
    overall,
    spaceUtilization: efficiency,
    ventilation,
    connectivity,
    furnitureFit,
    vastu,
    privacy,
    multiFloorAlignment,
    preferredDimensions,
    explanation: `Optimized for ${cand.input.totalUnits} independent rental unit(s) across ${nFloors} floor(s) with common circulation.`,
  };
}

export function runRentalBuildingStrategy(input) {
  const rawCandidates = generateRentalCandidates(input);
  const validEvaluated = [];
  const rejected = [];

  for (const raw of rawCandidates) {
    const geoRes = validateRentalCandidate(raw);
    if (!geoRes.hardPassed) {
      rejected.push({ strategyId: raw.strategyId, failures: geoRes.hardFailures });
      continue;
    }

    const deviations = [];
    for (const fp of raw.floors) {
      fp.windows = populateFloorVentilation(fp, raw.plotGeom, raw.externalStair);
      const furnRes = populateFloorFurniture(fp);
      const vastuRes = evaluateFloorVastu(fp, raw.plotGeom, fp.floorIndex === 0, raw.externalStair);
      deviations.push(...(vastuRes.deviations || []));
      fp.validation = {
        vastu: vastuRes,
        furniture: furnRes,
      };
    }

    const evaluated = {
      ...raw,
      hardPassed: true,
      hardFailures: [],
      deviations,
      softIssues: [],
      warnings: [],
      geometry: geoRes,
    };
    evaluated.scores = scoreRentalCandidate(evaluated);
    validEvaluated.push(evaluated);
  }

  validEvaluated.sort((a, b) => b.scores.overall - a.scores.overall);

  if (validEvaluated.length === 0) {
    const firstFailures = rejected[0]?.failures || [];
    return {
      ok: false,
      feasible: false,
      candidates: [],
      totalEvaluated: rawCandidates.length,
      totalValid: 0,
      rejectedCount: rejected.length,
      infeasibility: {
        summary: 'The requested rental building unit mix cannot fit comfortably inside the available buildable envelope.',
        conflicts: firstFailures.slice(0, 6).map((f) => f.message),
        suggestions: [
          'Reduce the number of units on tightly packed floors.',
          'Switch one or more larger units (3BHK/2BHK) to 1BHK or Studio.',
          'Select External Common Staircase to free indoor rentable floor area.',
          'Increase plot width or length to accommodate corridor and room minimums.',
        ],
        diagnostics: {
          maxInnerWidthFt: input.capacityEstimate?.maxInnerWidthFt ?? 0,
          maxInnerDepthWithParkingFt: input.capacityEstimate?.maxInnerDepthFt ?? 0,
          usableGroundAreaSqFt: input.capacityEstimate?.netAvailablePerFloorSqFt ?? 0,
          estimatedMinGroundAreaSqFt: input.capacityEstimate?.grossFloorAreaSqFt ?? 0,
        },
      },
    };
  }

  return {
    ok: true,
    feasible: true,
    candidates: validEvaluated.slice(0, 3),
    totalEvaluated: rawCandidates.length,
    totalValid: validEvaluated.length,
    rejectedCount: rejected.length,
    infeasibility: null,
  };
}
