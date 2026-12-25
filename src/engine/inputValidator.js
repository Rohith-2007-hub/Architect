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
  const aiPreferences = sanitizeAiPreferences(rawInput.aiPreferences);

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
    ...(aiPreferences ? { aiPreferences } : {}),
  };

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    normalized,
  };
}

const VALID_ZONES_PREF = new Set(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW', 'C', 'front', 'rear']);
const VALID_PRESET_PREF = new Set(['balanced', 'spacious', 'wide_yard']);

function sanitizeAiPreferences(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};

  if (raw.roomSizeBias && typeof raw.roomSizeBias === 'object' && !Array.isArray(raw.roomSizeBias)) {
    const bias = {};
    for (const [k, v] of Object.entries(raw.roomSizeBias)) {
      if (typeof k !== 'string' || !/^[a-z0-9_]{2,32}$/.test(k) || !v || typeof v !== 'object') continue;
      const entry = {};
      if (Number.isFinite(Number(v.widthDelta))) entry.widthDelta = Math.max(-4, Math.min(4, Number(v.widthDelta)));
      if (Number.isFinite(Number(v.depthDelta))) entry.depthDelta = Math.max(-4, Math.min(4, Number(v.depthDelta)));
      if (Number.isFinite(Number(v.targetWidthFt))) entry.targetWidthFt = Math.max(3, Math.min(20, Number(v.targetWidthFt)));
      if (Number.isFinite(Number(v.targetDepthFt))) entry.targetDepthFt = Math.max(3, Math.min(20, Number(v.targetDepthFt)));
      if (Number.isFinite(Number(v.flex))) entry.flex = Math.max(0.25, Math.min(3.5, Number(v.flex)));
      if (Object.keys(entry).length > 0) bias[k] = entry;
    }
    if (Object.keys(bias).length > 0) out.roomSizeBias = bias;
  }

  if (raw.zonePreferences && typeof raw.zonePreferences === 'object' && !Array.isArray(raw.zonePreferences)) {
    const zp = {};
    for (const [k, v] of Object.entries(raw.zonePreferences)) {
      if (typeof k !== 'string' || !/^[a-z0-9_]{2,32}$/.test(k)) continue;
      if (typeof v === 'string' && VALID_ZONES_PREF.has(v)) zp[k] = v;
    }
    if (Object.keys(zp).length > 0) out.zonePreferences = zp;
  }

  if (typeof raw.preferBathBed2 === 'boolean') out.preferBathBed2 = raw.preferBathBed2;
  if (typeof raw.disableUtility === 'boolean') out.disableUtility = raw.disableUtility;
  if (typeof raw.disableRearBath === 'boolean') out.disableRearBath = raw.disableRearBath;
  if (typeof raw.maximizeVentilation === 'boolean') out.maximizeVentilation = raw.maximizeVentilation;
  if (typeof raw.ventilationTarget === 'string' && /^[a-z0-9_]{2,32}$/.test(raw.ventilationTarget)) {
    out.ventilationTarget = raw.ventilationTarget;
  }
  if (typeof raw.presetBias === 'string' && VALID_PRESET_PREF.has(raw.presetBias)) {
    out.presetBias = raw.presetBias;
  }
  if (raw.stairGapPreference === 'compact' || raw.stairGapPreference === 'open') {
    out.stairGapPreference = raw.stairGapPreference;
  }
  if (Number.isFinite(Number(raw.rearTargetFt))) {
    out.rearTargetFt = Math.max(2, Math.min(9, Number(raw.rearTargetFt)));
  }
  if (Number.isFinite(Number(raw.wideSideTargetFt))) {
    out.wideSideTargetFt = Math.max(2, Math.min(6, Number(raw.wideSideTargetFt)));
  }
  if (typeof raw.preferStrategyId === 'string' && /^[A-Z0-9_]{3,32}$/.test(raw.preferStrategyId)) {
    out.preferStrategyId = raw.preferStrategyId;
  }
  if (typeof raw.avoidStrategyId === 'string' && /^[A-Z0-9_]{3,32}$/.test(raw.avoidStrategyId)) {
    out.avoidStrategyId = raw.avoidStrategyId;
  }
  if (raw.baselineRooms && Array.isArray(raw.baselineRooms)) {
    out.baselineRooms = raw.baselineRooms
      .slice(0, 40)
      .filter((r) => r && typeof r.id === 'string' && Number.isFinite(Number(r.w)) && Number.isFinite(Number(r.h)))
      .map((r) => ({
        id: String(r.id).slice(0, 40),
        type: String(r.type || '').slice(0, 32),
        w: Number(r.w),
        h: Number(r.h),
        areaSqFt: Number(r.areaSqFt) || Number(r.w) * Number(r.h),
        zone: typeof r.zone === 'string' ? r.zone.slice(0, 8) : '',
      }));
  }

  return Object.keys(out).length > 0 ? out : null;
}
