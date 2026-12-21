/**
 * Building-Type Strategy Registry (§10).
 * Keeps Individual, Rental, and Duplex cleanly separated so future phases
 * can add Rental or Duplex without touching Individual-house solver logic.
 */

import { runIndividualHouseStrategy } from './individualStrategy.js';
import { runRentalBuildingStrategy } from './rentalStrategy.js';

export const STRATEGY_REGISTRY = Object.freeze({
  individual: runIndividualHouseStrategy,
  rental: runRentalBuildingStrategy,
  duplex: null,
});

export function getStrategy(buildingType) {
  return STRATEGY_REGISTRY[buildingType] || null;
}
