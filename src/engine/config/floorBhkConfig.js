/**
 * Floor count, BHK distribution, building type, and parking configuration (§9, §10, §11).
 */

export const FLOOR_OPTIONS = Object.freeze({
  G: {
    id: 'G',
    label: 'G (Ground Only)',
    floorCount: 1,
    floorNames: ['Ground Floor'],
    bhkMap: Object.freeze({
      1: [1],
      2: [2],
      3: [3],
    }),
  },
  'G+1': {
    id: 'G+1',
    label: 'G+1 (Two Floors)',
    floorCount: 2,
    floorNames: ['Ground Floor', 'First Floor'],
    bhkMap: Object.freeze({
      2: [1, 1],
      3: [2, 1],
      4: [2, 2],
      5: [3, 2],
      6: [3, 3],
    }),
  },
  'G+2': {
    id: 'G+2',
    label: 'G+2 (Three Floors)',
    floorCount: 3,
    floorNames: ['Ground Floor', 'First Floor', 'Second Floor'],
    bhkMap: Object.freeze({
      3: [1, 1, 1],
      5: [2, 2, 1],
      6: [2, 2, 2],
      7: [3, 2, 2],
      8: [3, 3, 2],
      9: [3, 3, 3],
    }),
  },
});

export const BUILDING_TYPES = Object.freeze({
  individual: {
    id: 'individual',
    label: 'Individual House',
    implemented: true,
    description: 'Single-family residence with main kitchen/living on ground floor.',
  },
  rental: {
    id: 'rental',
    label: 'Rental Building',
    implemented: true,
    description: 'Multi-unit residential building with independent rental units across floors.',
  },
  duplex: {
    id: 'duplex',
    label: 'Duplex House',
    implemented: false,
    description: 'Interconnected double-height duplex layout — strategy slot reserved for future phase.',
  },
});

/**
 * Physical parking bay requirements (feet).
 * Includes door-opening and access clearances so vehicles can genuinely enter/exit.
 */
export const PARKING_CONFIG = Object.freeze({
  bike: Object.freeze({
    id: 'bike',
    label: 'Bike Parking',
    vehicles: 2, // comfortably fits up to 2 two-wheelers
    orientation: 'parallel_or_angled',
    bayMinWidth: 7.0,
    bayPrefWidth: 8.5,
    bayMinDepth: 4.5,
    bayPrefDepth: 6.0,
    vehicleLength: 6.5,
    vehicleWidth: 2.3,
    sideClearance: 0.75,
    pedestrianMinWidth: 3.5,
    allowRecessedPorch: false,
  }),
  single_car: Object.freeze({
    id: 'single_car',
    label: 'Single-Car Parking',
    vehicles: 1,
    orientation: 'perpendicular',
    bayMinWidth: 8.75,
    bayPrefWidth: 10.0,
    bayMinDepth: 14.5,
    bayPrefDepth: 16.0,
    vehicleLength: 13.5,
    vehicleWidth: 5.8,
    sideClearance: 1.5, // door opening clearance
    pedestrianMinWidth: 3.5,
    allowRecessedPorch: true,
  }),
  two_car: Object.freeze({
    id: 'two_car',
    label: 'Two-Car Porch',
    vehicles: 2,
    orientation: 'side_by_side',
    bayMinWidth: 17.5,
    bayPrefWidth: 19.5,
    bayMinDepth: 15.0,
    bayPrefDepth: 16.5,
    vehicleLength: 13.5,
    vehicleWidth: 5.8,
    sideClearance: 1.5,
    pedestrianMinWidth: 3.25,
    allowRecessedPorch: true,
  }),
});

export const STAIR_CONFIG = Object.freeze({
  floorToFloorHeight: 10.0, // ft (120 in)
  maxRiserInches: 7.5,      // 16 risers × 7.5" = 120"
  preferredRisers: 16,
  treadInches: 10.0,        // 10" tread (0.833 ft)
  treadFt: 10 / 12,
  railGapFt: 0.5,           // central gap between flights in dog-leg stair
  entryClearanceFt: 3.0,    // approach clearance at bottom/top
  minHeadroomFt: 7.0,
  // Individual house external staircase attached flush to main outer wall
  externalMinWidthFt: 11.0,
  externalPreferredWidthFt: 12.0,
  externalMaxWidthFt: 13.0,
  externalMinDepthFt: 7.0,
  externalMaxDepthShortPlotFt: 7.5, // for plots with plotLength < 60 ft
  externalPreferredDepthFt: 9.5,
  externalMaxDepthFt: 10.0,
  externalCompactGapMinFt: 2.0,     // Option 1 (Balanced) & Option 2 (Spacious) min gap
  externalCompactGapMaxFt: 2.0,     // Option 1 (Balanced) & Option 2 (Spacious) target gap
  externalYardGapMinFt: 4.0,        // Option 3 (Open Yard) min gap
  externalYardGapMaxFt: 6.0,        // Option 3 (Open Yard) max gap
});

export function getAllowedBhks(floorKey) {
  const def = FLOOR_OPTIONS[floorKey];
  if (!def) return [];
  return Object.keys(def.bhkMap).map(Number).sort((a, b) => a - b);
}

export function getBedroomDistribution(floorKey, bhk) {
  const def = FLOOR_OPTIONS[floorKey];
  if (!def) return null;
  return def.bhkMap[Number(bhk)] || null;
}
