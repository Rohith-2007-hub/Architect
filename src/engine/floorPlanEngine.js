/**
 * Public Floor-Plan Generation Engine Facade.
 * Completely independent of DOM / UI / SVG rendering.
 * Can run identically in browsers and Node.js automated tests.
 */

import { validateAndNormalizeInput } from './inputValidator.js';
import { validateAndNormalizeRentalInput } from './rental/rentalValidator.js';
import { getStrategy } from './strategies/index.js';

export function generateFloorPlans(rawInput) {
  // Stage A: Input validation & unit normalization
  const isRental = String(rawInput?.buildingType || '').toLowerCase() === 'rental';
  const validation = isRental
    ? validateAndNormalizeRentalInput(rawInput)
    : validateAndNormalizeInput(rawInput);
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
} from './config/units.js';
export {
  PLOT_LIMITS,
  WALL_CONFIG,
  ROOM_WIDTH_PROFILES,
  getPlotWidthCategory,
} from './config/widthProfiles.js';
export {
  RENTAL_FLOOR_NAMES,
  RENTAL_PLOT_LIMITS,
  RENTAL_MAX_FLOORS,
  RENTAL_MAX_UNITS_PER_FLOOR,
  RENTAL_STAIR_CONFIGS,
  RENTAL_ENTRANCE_CONFIGS,
  UNIT_TYPE_SPECS,
  UNIT_PALETTE,
  buildDefaultRentalFloors,
  getUnitPalette,
  getUnitTypeLabel,
} from './rental/rentalConfig.js';
export {
  validateAndNormalizeRentalInput,
} from './rental/rentalValidator.js';
