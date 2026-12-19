/**
 * Independent room-width configuration module (§8).
 * SINGLE SOURCE OF TRUTH for minimum, preferred, and maximum clear internal room widths.
 *
 * NOTE: Width is ALWAYS the clear internal dimension along the plot-frontage axis
 * (excluding wall thickness). Room depth is solved separately in depthConfig.js / roomDepthSolver.js.
 */

export const WALL_CONFIG = Object.freeze({
  external: 0.75,   // 9 inches (230 mm) — exact in binary float
  internal: 0.375,  // 4.5 inches (115 mm) — exact in binary float
  compound: 0.5,    // 6 inches perimeter compound wall (drawn centered/inside plot line)
  parapet: 0.5,     // 6 inches upper-floor terrace parapet
});

export const PLOT_LIMITS = Object.freeze({
  minWidth: 25,
  maxWidth: 55,
  minLength: 40,
  maxLength: 70,
  minSideSetback: 2,
  minRearSetback: 2,
  minFrontSetbackNoCar: 3,
});

export const PLOT_WIDTH_CATEGORIES = Object.freeze([
  { id: 'small', label: 'Small (25–35 ft)', min: 25, max: 35 },
  { id: 'medium', label: 'Medium (36–45 ft)', min: 36, max: 45 },
  { id: 'large', label: 'Large (46–55 ft)', min: 46, max: 55 },
]);

/**
 * Clear internal room width profiles (feet) keyed by category -> roomType.
 * These are project configuration defaults per §8.2, §8.3, §8.4.
 */
export const ROOM_WIDTH_PROFILES = Object.freeze({
  small: Object.freeze({
    living:         Object.freeze({ min: 10, preferred: 12,   max: 14 }),
    master_bedroom: Object.freeze({ min: 10, preferred: 11,   max: 12 }),
    other_bedroom:  Object.freeze({ min: 9,  preferred: 10,   max: 12 }),
    kitchen:        Object.freeze({ min: 8,  preferred: 9,    max: 10 }),
    pooja:          Object.freeze({ min: 4,  preferred: 5,    max: 6 }),
    dining:         Object.freeze({ min: 8,  preferred: 9,    max: 10 }),
    drawing:        Object.freeze({ min: 10, preferred: 11,   max: 12 }),
    attached_bath:  Object.freeze({ min: 4,  preferred: 5,    max: 5 }),
    common_bath:    Object.freeze({ min: 4,  preferred: 5,    max: 5 }),
    utility:        Object.freeze({ min: 4,  preferred: 5,    max: 6 }),
    passage:        Object.freeze({ min: 3,  preferred: 3.5,  max: 4 }),
    staircase:      Object.freeze({ min: 3,  preferred: 3.5,  max: 4 }),
    family_lounge:  Object.freeze({ min: 9,  preferred: 11,   max: 14 }),
    foyer:          Object.freeze({ min: 4,  preferred: 5,    max: 8 }),
  }),
  medium: Object.freeze({
    living:         Object.freeze({ min: 11, preferred: 13,   max: 16 }),
    master_bedroom: Object.freeze({ min: 10, preferred: 12,   max: 14 }),
    other_bedroom:  Object.freeze({ min: 9,  preferred: 11,   max: 13 }),
    kitchen:        Object.freeze({ min: 8,  preferred: 10,   max: 12 }),
    pooja:          Object.freeze({ min: 4,  preferred: 5.5,  max: 7 }),
    dining:         Object.freeze({ min: 8,  preferred: 10,   max: 12 }),
    drawing:        Object.freeze({ min: 10, preferred: 12,   max: 14 }),
    attached_bath:  Object.freeze({ min: 4,  preferred: 5,    max: 6 }),
    common_bath:    Object.freeze({ min: 4,  preferred: 5,    max: 6 }),
    utility:        Object.freeze({ min: 4,  preferred: 6,    max: 7 }),
    passage:        Object.freeze({ min: 3,  preferred: 3.5,  max: 4.5 }),
    staircase:      Object.freeze({ min: 3,  preferred: 3.5,  max: 4.5 }),
    family_lounge:  Object.freeze({ min: 10, preferred: 12,   max: 16 }),
    foyer:          Object.freeze({ min: 4,  preferred: 6,    max: 10 }),
  }),
  large: Object.freeze({
    living:         Object.freeze({ min: 12, preferred: 15,   max: 18 }),
    master_bedroom: Object.freeze({ min: 11, preferred: 13,   max: 15 }),
    other_bedroom:  Object.freeze({ min: 10, preferred: 12,   max: 14 }),
    kitchen:        Object.freeze({ min: 9,  preferred: 11,   max: 13 }),
    pooja:          Object.freeze({ min: 4,  preferred: 6,    max: 8 }),
    dining:         Object.freeze({ min: 9,  preferred: 11,   max: 14 }),
    drawing:        Object.freeze({ min: 11, preferred: 14,   max: 16 }),
    attached_bath:  Object.freeze({ min: 4,  preferred: 5,    max: 6 }),
    common_bath:    Object.freeze({ min: 4,  preferred: 5,    max: 6 }),
    utility:        Object.freeze({ min: 4,  preferred: 6,    max: 8 }),
    passage:        Object.freeze({ min: 3,  preferred: 4,    max: 5 }),
    staircase:      Object.freeze({ min: 3.5, preferred: 4,   max: 5 }),
    family_lounge:  Object.freeze({ min: 11, preferred: 14,   max: 18 }),
    foyer:          Object.freeze({ min: 4.5, preferred: 6,   max: 12 }),
  }),
});

export function getPlotWidthCategory(plotWidthFt) {
  if (plotWidthFt <= 35) return 'small';
  if (plotWidthFt <= 45) return 'medium';
  return 'large';
}

export function getWidthProfileForPlot(plotWidthFt) {
  const category = getPlotWidthCategory(plotWidthFt);
  return { category, ranges: ROOM_WIDTH_PROFILES[category] };
}
