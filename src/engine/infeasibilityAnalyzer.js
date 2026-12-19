/**
 * Infeasibility Analyzer (§22).
 * When no valid candidate passes all hard constraints, inspects the rejection
 * causes and input geometry to produce an honest, specific conflict report
 * and practical relaxation suggestions — never fabricating an invalid plan.
 */

import { PARKING_CONFIG } from './config/floorBhkConfig.js';
import { PLOT_LIMITS, WALL_CONFIG } from './config/widthProfiles.js';
import { roundFt } from './config/units.js';

export function buildInfeasibilityReport(input, rejectedSummary = []) {
  const conflicts = [];
  const suggestions = [];

  const pSpec = PARKING_CONFIG[input.parking];
  const ext = WALL_CONFIG.external;
  const maxInnerW = roundFt(input.plotWidth - 2 * PLOT_LIMITS.minSideSetback - 2 * ext, 2);
  const maxInnerDWithParking = roundFt(
    input.plotLength - Math.max(pSpec.bayMinDepth, 8.25) - PLOT_LIMITS.minRearSetback - 2 * ext,
    2
  );
  const usableArea = roundFt(Math.max(0, maxInnerW * Math.max(0, maxInnerDWithParking)), 0);

  // Check parking + external staircase depth / width conflicts
  if (input.plotWidth - 1.0 < pSpec.bayMinWidth) {
    conflicts.push(
      `${pSpec.label} requires at least ${pSpec.bayMinWidth} ft frontage inside compound walls.`
    );
  }
  if (maxInnerDWithParking < 26) {
    conflicts.push(
      `Front open area (${pSpec.label} / external 11–13'×8–10' staircase) + ${PLOT_LIMITS.minRearSetback} ft rear setback leaves only ${maxInnerDWithParking} ft clear building depth on a ${input.plotLength} ft deep plot.`
    );
    suggestions.push(
      input.parking === 'two_car'
        ? `Switch parking to Single-Car or Bike, or increase plot length to at least ${Math.ceil(pSpec.bayMinDepth + 32 + 2)} ft.`
        : `Increase plot length to at least ${Math.ceil(Math.max(pSpec.bayMinDepth, 8.5) + 32 + 2)} ft.`
    );
  }

  // Check minimum area vs requested ground-floor program (staircase is OUTSIDE house; include ~65 sq ft interior wall allowance)
  const groundBeds = input.bedroomDistribution[0];
  const minEstArea =
    105 + // living
    60 +  // dining
    64 +  // kitchen
    (input.hasPooja ? 18 : 0) +
    (input.hasDrawing ? 95 : 0) +
    groundBeds * 96 +
    52 +  // 2 baths
    35 +  // passage / foyer
    65;   // internal partition walls allowance

  if (usableArea < minEstArea) {
    conflicts.push(
      `Usable ground-floor clear area (~${usableArea} sq ft) is below the estimated minimum (~${minEstArea} sq ft) needed for ${groundBeds} ground bedroom(s)` +
      `${input.hasPooja ? ', Pooja' : ''}${input.hasDrawing ? ', Drawing' : ''}, Kitchen, Living, Dining, and Bathrooms without shrinking rooms below configured minimums.`
    );
    if (input.hasDrawing) suggestions.push('Disable the separate Drawing Room option.');
    if (input.hasPooja) suggestions.push('Disable the optional Pooja Room if space is tight.');
    if (input.floors === 'G' && input.bhk === 3) suggestions.push('Switch from G to G+1 (3BHK: 2 ground + 1 upper bedroom).');
    if (input.floors === 'G+1' && groundBeds >= 3) suggestions.push('Switch to a lower BHK split so ground floor carries only 2 bedrooms, or move to G+2.');
    if (input.parking !== 'bike') suggestions.push(`Consider Bike Parking to recover ~${roundFt((pSpec.bayMinDepth - 4.5) * maxInnerW, 0)} sq ft on ground floor.`);
  }

  // Surface top hard-constraint failures recorded across attempted candidates
  const failCounts = new Map();
  for (const r of rejectedSummary) {
    for (const f of r.failures || []) {
      const key = `${f.code}: ${f.message}`;
      failCounts.set(key, (failCounts.get(key) || 0) + 1);
    }
  }
  const topReasons = [...failCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([msg, count]) => ({ message: msg, occurrences: count }));

  if (conflicts.length === 0 && topReasons.length > 0) {
    conflicts.push(
      `No candidate layout satisfied all hard constraints simultaneously (${topReasons[0].message}).`
    );
  } else if (conflicts.length === 0) {
    conflicts.push(
      `Plot dimensions (${input.plotWidth} × ${input.plotLength} ft, ${input.facing}-facing) could not accommodate ${input.floors} ${input.bhk}BHK with ${pSpec.label} while maintaining mandatory setbacks, Vastu zones, connectivity, and minimum room widths.`
    );
  }

  if (suggestions.length === 0) {
    const parts = ['increasing plot width or length by 4–6 ft'];
    if (input.parking !== 'bike') parts.push('changing parking to Bike Parking');
    if (input.hasDrawing) parts.push('disabling optional Drawing Room');
    if (input.hasPooja) parts.push('disabling optional Pooja Room');
    if (input.floors === 'G') parts.push('moving to a multi-floor (G+1) plan');
    else if (input.floors === 'G+1') parts.push('moving to a G+2 plan or reducing ground bedrooms');
    else if (input.floors === 'G+2') parts.push('reducing total BHK count');
    suggestions.push(`Try ${parts.slice(0, -1).join(', ')}, or ${parts[parts.length - 1]}.`);
  }

  return {
    feasible: false,
    summary: `Unable to generate a valid ${input.facing}-facing ${input.floors} ${input.bhk}BHK floor plan on ${input.plotWidth} × ${input.plotLength} ft with the current constraints.`,
    conflicts: [...new Set(conflicts)],
    suggestions: [...new Set(suggestions)],
    diagnostics: {
      maxInnerWidthFt: maxInnerW,
      maxInnerDepthWithParkingFt: maxInnerDWithParking,
      usableGroundAreaSqFt: usableArea,
      estimatedMinGroundAreaSqFt: minEstArea,
      attemptedCandidates: rejectedSummary.length,
      topHardFailures: topReasons,
    },
  };
}
