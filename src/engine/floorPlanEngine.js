/**
 * Public Floor-Plan Generation Engine Facade.
 * Completely independent of DOM / UI / SVG rendering.
 * Can run identically in browsers and Node.js automated tests.
 */

import { validateAndNormalizeInput } from './inputValidator.js';
import { getStrategy } from './strategies/index.js';
import { planAdvice } from './planAdvice.js';

export function generateFloorPlans(rawInput) {
  // Stage A: Input validation & unit normalization
  const validation = validateAndNormalizeInput(rawInput);
  if (!validation.ok) {
    return {
      ok: false,
      feasible: false,
      validationErrors: validation.errors,
      warnings: validation.warnings,
      input: validation.normalized,
      candidates: [],
      infeasibility: null,
    };
  }

  const input = validation.normalized;
  const strategy = getStrategy(input.buildingType);
  if (!strategy) {
    return {
      ok: false,
      feasible: false,
      validationErrors: [
        {
          field: 'buildingType',
          code: 'STRATEGY_NOT_IMPLEMENTED',
          message: `Generation strategy for "${input.buildingType}" is not yet implemented. Use "individual" for validated house plans.`,
        },
      ],
      warnings: validation.warnings,
      input,
      candidates: [],
      infeasibility: null,
    };
  }

  const result = strategy(input);
  if (result.infeasibility) {
    result.infeasibility.suggestions = planAdvice(input, (change) => {
      const next = validateAndNormalizeInput({ ...rawInput, ...change });
      return next.ok && strategy(next.normalized).feasible;
    });
  }
  return {
    ...result,
    validationErrors: [],
    warnings: validation.warnings,
    input,
  };
}

export {
  validateAndNormalizeInput,
} from './inputValidator.js';
export {
  FLOOR_OPTIONS,
  BUILDING_TYPES,
  PARKING_CONFIG,
  getAllowedBhks,
  getBedroomDistribution,
} from './config/floorBhkConfig.js';
export {
  SUPPORTED_UNITS,
  toFeet,
  fromFeet,
  formatLength,
  formatDims,
  formatArea,
  formatCents,
  toCents,
} from './config/units.js';
export {
  PLOT_LIMITS,
  WALL_CONFIG,
  ROOM_WIDTH_PROFILES,
  getPlotWidthCategory,
} from './config/widthProfiles.js';
