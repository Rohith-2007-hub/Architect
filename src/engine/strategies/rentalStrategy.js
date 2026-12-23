/**
 * Rental Building Generation Strategy.
 * Runs the multi-unit residential pipeline reusing existing ventilation, furniture,
 * Vastu evaluation, and SVG rendering infrastructure.
 */

import { generateRentalCandidates, validateRentalCandidate } from '../rental/rentalLayoutSolver.js';
import { getFloorUnitCode, getUnitPalette, getUnitTypeLabel } from '../rental/rentalConfig.js';
import { populateFloorVentilation } from '../ventilationManager.js';
import { populateFloorFurniture } from '../furnitureManager.js';
import { evaluateFloorVastu } from '../vastuRuleEngine.js';
import { validateAndNormalizeInput } from '../inputValidator.js';
import { runIndividualHouseStrategy } from './individualStrategy.js';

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

function tryBuildSingleUnit2BhkFromIndividual(input) {
  const floorConfigs = input.rentalFloorConfigs || [];
  const floorCount = floorConfigs.length;
  if (floorCount < 1 || floorCount > 3) return null;

  const allSingle2Bhk = floorConfigs.every(
    (fc) => Array.isArray(fc.units) && fc.units.length === 1 && fc.units[0].unitType === '2bhk'
  );
  if (!allSingle2Bhk) return null;

  const floorKey = floorCount === 1 ? 'G' : floorCount === 2 ? 'G+1' : 'G+2';
  const rawIndividualInput = {
    unit: 'ft',
    plotWidth: input.plotWidth,
    plotLength: input.plotLength,
    facing: input.facing,
    buildingType: 'individual',
    floors: floorKey,
    bhk: floorCount * 2,
    parking: input.parking || 'single_car',
    hasPooja: false,
    hasDrawing: false,
  };

  const norm = validateAndNormalizeInput(rawIndividualInput);
  if (!norm.ok) return null;

  const indRes = runIndividualHouseStrategy(norm.normalized);
  if (!indRes.feasible || !indRes.candidates?.length) return null;

  const wrappedCandidates = indRes.candidates.map((cand) => {
    const wrappedFloors = cand.floors.map((fp, idx) => {
      const unitCode = getFloorUnitCode(idx, 0);
      const typeLabel = getUnitTypeLabel('2bhk');
      const unitLabel = `Unit ${unitCode}`;
      const unitColor = getUnitPalette(0);
      const unitId = `f${idx}_u0`;

      const taggedRooms = (fp.rooms || []).map((r) => ({
        ...r,
        unitId,
        unitIndex: 0,
        unitLabel,
        unitType: '2bhk',
        unitColor,
        isCommon: r.type === 'open_terrace' || r.type === 'staircase',
      }));

      const indoorRooms = taggedRooms.filter((r) => !r.isCommon && r.type !== 'parking');
      const carpetAreaSqFt = Math.round(
        indoorRooms.reduce((sum, r) => sum + (Number(r.w) || 0) * (Number(r.h) || 0), 0)
      );

      let worldBounds = cand.plotGeom?.innerRect
        ? {
            x: cand.plotGeom.innerRect.x,
            y: cand.plotGeom.innerRect.y,
            w: cand.plotGeom.innerRect.w,
            h: cand.plotGeom.innerRect.h,
          }
        : { x: 0, y: 0, w: 0, h: 0 };
      if (indoorRooms.length > 0) {
        const minX = Math.min(...indoorRooms.map((r) => Number(r.x) || 0));
        const minY = Math.min(...indoorRooms.map((r) => Number(r.y) || 0));
        const maxX = Math.max(...indoorRooms.map((r) => (Number(r.x) || 0) + (Number(r.w) || 0)));
        const maxY = Math.max(...indoorRooms.map((r) => (Number(r.y) || 0) + (Number(r.h) || 0)));
        worldBounds = { x: minX, y: minY, w: Math.max(0, maxX - minX), h: Math.max(0, maxY - minY) };
      }

      const unitObj = {
        unitId,
        unitIndex: 0,
        unitCode,
        unitLabel,
        typeLabel,
        unitType: '2bhk',
        unitColor,
        palette: unitColor,
        worldBounds,
        carpetAreaSqFt,
        hasEntrance: Boolean(fp.connectivity?.mainEntrance || idx > 0),
        rooms: indoorRooms,
      };

      return {
        ...fp,
        floorName: floorConfigs[idx]?.floorName || fp.floorName,
        isRentalFloor: true,
        rooms: taggedRooms,
        units: [unitObj],
      };
    });

    return {
      ...cand,
      buildingType: 'rental',
      strategyLabel: `${cand.strategyLabel} (Individual 2BHK Template)`,
      floors: wrappedFloors,
      input: {
        ...input,
        totalUnits: floorCount,
      },
      scores: {
        ...cand.scores,
        explanation: `Using the Individual House 2BHK Vastu template for ${floorCount} single-unit 2BHK floor(s).`,
      },
    };
  });

  return {
    ...indRes,
    candidates: wrappedCandidates,
  };
}

export function runRentalBuildingStrategy(input) {
  const individual2BhkRes = tryBuildSingleUnit2BhkFromIndividual(input);
  if (individual2BhkRes) {
    return individual2BhkRes;
  }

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
