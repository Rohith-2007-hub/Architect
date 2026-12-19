/**
 * Input Validator & Normalizer (Stage A, §3, §9, §10).
 * Validates raw UI inputs, converts measurements to feet, and enforces
 * floor/BHK consistency and building-type support checks.
 */

import { toFeet, roundFt, SUPPORTED_UNITS } from './config/units.js';
import { PLOT_LIMITS } from './config/widthProfiles.js';
import {
  FLOOR_OPTIONS,
  BUILDING_TYPES,
  PARKING_CONFIG,
  getAllowedBhks,
  getBedroomDistribution,
} from './config/floorBhkConfig.js';
import { CARDINAL_DIRECTIONS } from './config/vastuConfig.js';

export function validateAndNormalizeInput(rawInput = {}) {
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
    if (plotWidthFt < PLOT_LIMITS.minWidth - 0.01 || plotWidthFt > PLOT_LIMITS.maxWidth + 0.01) {
      errors.push({
        field: 'plotWidth',
        code: 'PLOT_WIDTH_OUT_OF_RANGE',
        message: `Plot width (${plotWidthFt.toFixed(2)} ft) must be between ${PLOT_LIMITS.minWidth} ft and ${PLOT_LIMITS.maxWidth} ft.`,
      });
    }
  }
  if (Number.isFinite(rawL) && rawL > 0) {
    if (plotLengthFt < PLOT_LIMITS.minLength - 0.01 || plotLengthFt > PLOT_LIMITS.maxLength + 0.01) {
      errors.push({
        field: 'plotLength',
        code: 'PLOT_LENGTH_OUT_OF_RANGE',
        message: `Plot length (${plotLengthFt.toFixed(2)} ft) must be between ${PLOT_LIMITS.minLength} ft and ${PLOT_LIMITS.maxLength} ft.`,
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

  const buildingType = String(rawInput.buildingType || 'individual').toLowerCase();
  const btDef = BUILDING_TYPES[buildingType];
  if (!btDef) {
    errors.push({
      field: 'buildingType',
      code: 'INVALID_BUILDING_TYPE',
      message: `Unknown building type "${rawInput.buildingType}".`,
    });
  } else if (!btDef.implemented) {
    errors.push({
      field: 'buildingType',
      code: 'BUILDING_TYPE_NOT_IMPLEMENTED',
      message: `${btDef.label} generation is not implemented in this phase. Select "Individual House" for a validated individual residential floor plan.`,
    });
  }

  const floors = String(rawInput.floors || 'G');
  const floorDef = FLOOR_OPTIONS[floors];
  if (!floorDef) {
    errors.push({
      field: 'floors',
      code: 'INVALID_FLOORS',
      message: `Floor count must be one of: ${Object.keys(FLOOR_OPTIONS).join(', ')}.`,
    });
  }

  const bhk = Number(rawInput.bhk);
  const allowedBhks = floorDef ? getAllowedBhks(floors) : [];
  const bedroomDistribution = floorDef ? getBedroomDistribution(floors, bhk) : null;
  if (floorDef && !bedroomDistribution) {
    errors.push({
      field: 'bhk',
      code: 'INVALID_BHK_FOR_FLOORS',
      message: `For ${floors}, total BHK must be one of: ${allowedBhks.map((b) => `${b}BHK`).join(', ')}. Got ${rawInput.bhk}.`,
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

  const hasPooja = Boolean(rawInput.hasPooja);
  const hasDrawing = Boolean(rawInput.hasDrawing);

  if (plotWidthFt > 0 && plotLengthFt > 0 && plotLengthFt / plotWidthFt >= 1.75) {
    warnings.push({
      code: 'DEEP_RECTANGULAR_PLOT',
      message: `Deep plot ratio (${(plotLengthFt / plotWidthFt).toFixed(2)}:1). Extra depth will be allocated to balanced functional zones and open setbacks rather than elongated rooms.`,
    });
  }

  const normalized = {
    unit,
    rawPlotWidth: rawW,
    rawPlotLength: rawL,
    plotWidth: plotWidthFt,   // road frontage (ft)
    plotLength: plotLengthFt, // plot depth (ft)
    facing,
    floors,
    floorCount: floorDef ? floorDef.floorCount : 0,
    floorNames: floorDef ? floorDef.floorNames : [],
    bhk,
    bedroomDistribution,
    buildingType,
    parking,
    hasPooja,
    hasDrawing,
    plotAreaSqFt: roundFt(plotWidthFt * plotLengthFt, 2),
  };

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    normalized,
  };
}
