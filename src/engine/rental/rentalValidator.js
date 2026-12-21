/**
 * Rental Building Input Validator & Feasibility Checker.
 * Validates plot bounds, floor count, unit counts, staircase/circulation requirements,
 * and available floor area before generating multi-unit floor plans.
 */

import { toFeet, roundFt, SUPPORTED_UNITS } from '../config/units.js';
import { WALL_CONFIG } from '../config/widthProfiles.js';
import { PARKING_CONFIG } from '../config/floorBhkConfig.js';
import { CARDINAL_DIRECTIONS } from '../config/vastuConfig.js';
import {
  RENTAL_FLOOR_NAMES,
  RENTAL_PLOT_LIMITS,
  RENTAL_MAX_FLOORS,
  RENTAL_MAX_UNITS_PER_FLOOR,
  RENTAL_STAIR_CONFIGS,
  RENTAL_ENTRANCE_CONFIGS,
  UNIT_TYPE_SPECS,
  buildDefaultRentalFloors,
  computeFloorMinUnitArea,
  getFloorUnitCode,
} from './rentalConfig.js';

export function validateAndNormalizeRentalInput(rawInput = {}) {
  const errors = [];
  const warnings = [];

  const unit = rawInput.unit && SUPPORTED_UNITS[rawInput.unit] ? rawInput.unit : 'ft';
  if (rawInput.unit && !SUPPORTED_UNITS[rawInput.unit]) {
    errors.push({
      field: 'unit',
      code: 'INVALID_UNIT',
      message: `Unsupported measurement unit "${rawInput.unit}". Choose ft, m, or yd.`,
    });
  }

  const rawW = Number(rawInput.plotWidth);
  const rawL = Number(rawInput.plotLength);
  if (!Number.isFinite(rawW) || rawW <= 0) {
    errors.push({
      field: 'plotWidth',
      code: 'INVALID_PLOT_WIDTH',
      message: 'Plot width must be a positive number.',
    });
  }
  if (!Number.isFinite(rawL) || rawL <= 0) {
    errors.push({
      field: 'plotLength',
      code: 'INVALID_PLOT_LENGTH',
      message: 'Plot length must be a positive number.',
    });
  }

  const plotWidthFt = Number.isFinite(rawW) ? roundFt(toFeet(rawW, unit), 3) : 0;
  const plotLengthFt = Number.isFinite(rawL) ? roundFt(toFeet(rawL, unit), 3) : 0;

  if (Number.isFinite(rawW) && rawW > 0) {
    if (plotWidthFt < RENTAL_PLOT_LIMITS.minWidth - 0.01 || plotWidthFt > RENTAL_PLOT_LIMITS.maxWidth + 0.01) {
      errors.push({
        field: 'plotWidth',
        code: 'PLOT_WIDTH_OUT_OF_RANGE',
        message: `Rental plot width (${plotWidthFt.toFixed(1)} ft) must be between ${RENTAL_PLOT_LIMITS.minWidth} ft and ${RENTAL_PLOT_LIMITS.maxWidth} ft.`,
      });
    }
  }
  if (Number.isFinite(rawL) && rawL > 0) {
    if (plotLengthFt < RENTAL_PLOT_LIMITS.minLength - 0.01 || plotLengthFt > RENTAL_PLOT_LIMITS.maxLength + 0.01) {
      errors.push({
        field: 'plotLength',
        code: 'PLOT_LENGTH_OUT_OF_RANGE',
        message: `Rental plot length (${plotLengthFt.toFixed(1)} ft) must be between ${RENTAL_PLOT_LIMITS.minLength} ft and ${RENTAL_PLOT_LIMITS.maxLength} ft.`,
      });
    }
  }

  const facing = String(rawInput.facing || 'east').toLowerCase();
  if (!CARDINAL_DIRECTIONS.includes(facing)) {
    errors.push({
      field: 'facing',
      code: 'INVALID_FACING',
      message: `Road-facing direction must be one of: ${CARDINAL_DIRECTIONS.join(', ')}.`,
    });
  }

  // Floors & unit configuration
  const floorCount = Math.round(Number(rawInput.rentalFloors ?? rawInput.floorCount ?? 2));
  if (!Number.isFinite(floorCount) || floorCount < 1 || floorCount > RENTAL_MAX_FLOORS) {
    errors.push({
      field: 'rentalFloors',
      code: 'INVALID_RENTAL_FLOORS',
      message: `Number of floors for a Rental Building must be between 1 and ${RENTAL_MAX_FLOORS}.`,
    });
  }

  const stairConfig = String(rawInput.stairConfig || 'internal_common').toLowerCase();
  if (!RENTAL_STAIR_CONFIGS[stairConfig]) {
    errors.push({
      field: 'stairConfig',
      code: 'INVALID_STAIR_CONFIG',
      message: `Staircase configuration must be one of: ${Object.keys(RENTAL_STAIR_CONFIGS).join(', ')}.`,
    });
  }

  const entranceConfig = String(rawInput.entranceConfig || 'separate').toLowerCase();
  if (!RENTAL_ENTRANCE_CONFIGS[entranceConfig]) {
    errors.push({
      field: 'entranceConfig',
      code: 'INVALID_ENTRANCE_CONFIG',
      message: `Entrance configuration must be one of: ${Object.keys(RENTAL_ENTRANCE_CONFIGS).join(', ')}.`,
    });
  }

  const parking = String(rawInput.parking || 'bike').toLowerCase();
  if (!PARKING_CONFIG[parking]) {
    errors.push({
      field: 'parking',
      code: 'INVALID_PARKING',
      message: `Parking option must be one of: ${Object.keys(PARKING_CONFIG).join(', ')}.`,
    });
  }

  // Normalize floor-by-floor units array
  const safeFloorCount = Math.max(1, Math.min(RENTAL_MAX_FLOORS, Number.isFinite(floorCount) ? floorCount : 2));
  const rawUnitsPerFloor = Math.max(1, Math.min(RENTAL_MAX_UNITS_PER_FLOOR, Number(rawInput.unitsPerFloor) || 2));
  let rentalFloorConfigs = Array.isArray(rawInput.rentalFloorConfigs) && rawInput.rentalFloorConfigs.length > 0
    ? rawInput.rentalFloorConfigs
    : buildDefaultRentalFloors(safeFloorCount, rawUnitsPerFloor, '1bhk');

  const normalizedFloors = [];
  let totalUnits = 0;

  for (let i = 0; i < safeFloorCount; i++) {
    const src = rentalFloorConfigs[i] || { units: buildDefaultRentalFloors(1, rawUnitsPerFloor, '1bhk')[0].units };
    const srcUnits = Array.isArray(src.units) ? src.units : [];
    if (srcUnits.length < 1 || srcUnits.length > RENTAL_MAX_UNITS_PER_FLOOR) {
      errors.push({
        field: `floor_${i}`,
        code: 'INVALID_UNITS_ON_FLOOR',
        message: `${RENTAL_FLOOR_NAMES[i] || `Floor ${i + 1}`} must have between 1 and ${RENTAL_MAX_UNITS_PER_FLOOR} rental units (got ${srcUnits.length}).`,
      });
      continue;
    }

    const normUnits = [];
    for (let u = 0; u < srcUnits.length; u++) {
      const rawType = typeof srcUnits[u] === 'string' ? srcUnits[u] : srcUnits[u]?.unitType;
      const unitType = String(rawType || '1bhk').toLowerCase();
      if (!UNIT_TYPE_SPECS[unitType]) {
        errors.push({
          field: `floor_${i}_unit_${u}`,
          code: 'INVALID_UNIT_TYPE',
          message: `Invalid unit type "${rawType}" on ${RENTAL_FLOOR_NAMES[i]}. Allowed: Studio, 1BHK, 2BHK, 3BHK.`,
        });
        continue;
      }
      const unitCode = getFloorUnitCode(i, u);
      normUnits.push({
        unitIndex: u,
        unitId: `f${i}_u${u + 1}`,
        unitCode,
        unitLabel: `Unit ${unitCode}`,
        unitType,
      });
    }

    totalUnits += normUnits.length;
    normalizedFloors.push({
      floorIndex: i,
      floorName: RENTAL_FLOOR_NAMES[i] || `Floor ${i + 1}`,
      units: normUnits,
    });
  }

  // Validate explicit totalUnits if caller passed one and it mismatches
  if (rawInput.totalUnits != null && rawInput.totalUnits !== '' && Number(rawInput.totalUnits) !== totalUnits) {
    const reqTotal = Number(rawInput.totalUnits);
    if (!Number.isFinite(reqTotal) || reqTotal < safeFloorCount) {
      errors.push({
        field: 'totalUnits',
        code: 'TOTAL_UNITS_FLOOR_MISMATCH',
        message: `Total rental units (${rawInput.totalUnits}) cannot be fewer than the number of floors (${safeFloorCount}).`,
      });
    } else if (reqTotal !== totalUnits) {
      errors.push({
        field: 'totalUnits',
        code: 'TOTAL_UNITS_CONFIG_MISMATCH',
        message: `Total rental units (${reqTotal}) does not match the sum of configured units across all floors (${totalUnits}).`,
      });
    }
  }

  const hasLift = Boolean(rawInput.hasLift) && safeFloorCount > 1;
  const wantBalcony = rawInput.wantBalcony !== undefined ? Boolean(rawInput.wantBalcony) : true;
  const preferAttachedBath = rawInput.preferAttachedBath !== undefined ? Boolean(rawInput.preferAttachedBath) : true;
  const wantUtility = rawInput.wantUtility !== undefined ? Boolean(rawInput.wantUtility) : true;
  const wantCommonTerrace = rawInput.wantCommonTerrace !== undefined ? Boolean(rawInput.wantCommonTerrace) : true;
  const separateMeters = rawInput.separateMeters !== undefined ? Boolean(rawInput.separateMeters) : true;
  const openSpaceMode = ['standard', 'generous'].includes(String(rawInput.openSpaceMode || 'standard').toLowerCase())
    ? String(rawInput.openSpaceMode || 'standard').toLowerCase()
    : 'standard';

  // Space & circulation feasibility check (minimum setbacks + external walls + staircase + lift + corridor)
  const extW = WALL_CONFIG.external;
  const minSide = openSpaceMode === 'generous' ? RENTAL_PLOT_LIMITS.minSideSetback + 1.0 : RENTAL_PLOT_LIMITS.minSideSetback;
  const minRear = openSpaceMode === 'generous' ? RENTAL_PLOT_LIMITS.minRearSetback + 1.0 : RENTAL_PLOT_LIMITS.minRearSetback;
  const minFront = stairConfig === 'external_common'
    ? RENTAL_PLOT_LIMITS.minExternalStairDepth + 1.5
    : parking === 'bike'
      ? 3.5
      : 5.0; // compact front setback for multi-unit access / recessed bay

  const maxInnerW = Math.max(0, roundFt(plotWidthFt - 2 * minSide - 2 * extW, 2));
  const maxInnerD = Math.max(0, roundFt(plotLengthFt - minFront - minRear - 2 * extW, 2));
  const maxInnerArea = roundFt(maxInnerW * maxInnerD, 1);

  // Reserve approximate stair + lift + corridor overhead inside inner envelope
  const stairOverhead = stairConfig === 'external_common'
    ? 0
    : RENTAL_PLOT_LIMITS.minInternalStairWidth * RENTAL_PLOT_LIMITS.minInternalStairDepth;
  const liftOverhead = hasLift
    ? RENTAL_PLOT_LIMITS.liftShaftWidth * RENTAL_PLOT_LIMITS.liftShaftDepth
    : 0;
  const corridorOverhead = normalizedFloors.some((f) => f.units.length > 1)
    ? Math.max(maxInnerW, 10) * RENTAL_PLOT_LIMITS.minCorridorWidth
    : 0;
  const netAvailablePerFloor = Math.max(0, roundFt(maxInnerArea - stairOverhead - liftOverhead - corridorOverhead, 1));

  if (errors.length === 0 && maxInnerW < 10) {
    errors.push({
      field: 'plotWidth',
      code: 'INSUFFICIENT_BUILDABLE_WIDTH',
      message: `After ${minSide} ft side setbacks and 9" external walls, only ${maxInnerW} ft buildable width remains (minimum 10 ft required).`,
    });
  }
  if (errors.length === 0 && maxInnerD < 14) {
    errors.push({
      field: 'plotLength',
      code: 'INSUFFICIENT_BUILDABLE_DEPTH',
      message: `After front/rear setbacks and 9" external walls, only ${maxInnerD} ft buildable depth remains (minimum 14 ft required).`,
    });
  }

  // Per-floor capacity validation
  if (errors.length === 0) {
    for (const fl of normalizedFloors) {
      const reqMinArea = computeFloorMinUnitArea(fl.units);
      if (reqMinArea > netAvailablePerFloor + 5) {
        const unitSummary = fl.units.map((u) => UNIT_TYPE_SPECS[u.unitType].label).join(' + ');
        errors.push({
          field: `floor_${fl.floorIndex}`,
          code: 'FLOOR_UNITS_EXCEED_CAPACITY',
          message: `${fl.floorName} (${unitSummary}) needs at least ~${reqMinArea} sq ft of net unit area plus staircase & corridor, but only ~${Math.round(netAvailablePerFloor)} sq ft is available on this ${plotWidthFt.toFixed(0)}×${plotLengthFt.toFixed(0)} ft plot. Reduce units on this floor, choose smaller unit types, or increase plot size.`,
        });
      }
    }
  }

  if (errors.length === 0 && parking !== 'bike' && plotWidthFt < 30 && stairConfig === 'external_common') {
    warnings.push({
      code: 'TIGHT_FRONTAGE_PARKING',
      message: `Frontage of ${plotWidthFt.toFixed(0)} ft is compact for external staircase plus car parking. Staircase may be compactly placed beside the entrance.`,
    });
  }

  const floorLabel = safeFloorCount === 1 ? 'G' : `G+${safeFloorCount - 1}`;
  const normalized = {
    buildingType: 'rental',
    unit,
    rawPlotWidth: rawW,
    rawPlotLength: rawL,
    plotWidth: plotWidthFt,
    plotLength: plotLengthFt,
    facing,
    floors: floorLabel,
    floorCount: safeFloorCount,
    floorNames: normalizedFloors.map((f) => f.floorName),
    rentalFloorConfigs: normalizedFloors,
    totalUnits,
    unitsPerFloor: rawUnitsPerFloor,
    stairConfig,
    entranceConfig,
    parking,
    hasLift,
    wantBalcony,
    preferAttachedBath,
    wantUtility,
    wantCommonTerrace,
    separateMeters,
    openSpaceMode,
    plotAreaSqFt: roundFt(plotWidthFt * plotLengthFt, 2),
    capacityEstimate: {
      maxInnerWidthFt: maxInnerW,
      maxInnerDepthFt: maxInnerD,
      grossFloorAreaSqFt: maxInnerArea,
      netAvailablePerFloorSqFt: netAvailablePerFloor,
    },
  };

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    normalized,
  };
}
