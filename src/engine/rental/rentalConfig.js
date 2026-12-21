/**
 * Rental Building Configuration Module.
 * Defines unit types (Studio, 1BHK, 2BHK, 3BHK), staircase options,
 * entrance configurations, unit visual palette, and floor naming.
 */

export const RENTAL_FLOOR_NAMES = Object.freeze([
  'Ground Floor',
  'First Floor',
  'Second Floor',
  'Third Floor',
  'Fourth Floor',
]);

export const RENTAL_PLOT_LIMITS = Object.freeze({
  minWidth: 25,
  maxWidth: 100,
  minLength: 35,
  maxLength: 120,
  minSideSetback: 2,
  minRearSetback: 2,
  minFrontSetbackNoCar: 3,
  minCorridorWidth: 3.5,
  preferredCorridorWidth: 4.0,
  minInternalStairWidth: 7.0,
  minInternalStairDepth: 10.5,
  minExternalStairWidth: 9.0,
  minExternalStairDepth: 6.5,
  liftShaftWidth: 5.0,
  liftShaftDepth: 5.25,
});

export function getFloorUnitCode(floorIndex = 0, unitIndex = 0) {
  const letter = String.fromCharCode(65 + (Math.max(0, floorIndex) % 26)); // A=GF, B=F1, C=F2, D=F3, E=F4
  return `${letter}${unitIndex + 1}`;
}

export const RENTAL_MAX_FLOORS = 5;
export const RENTAL_MAX_UNITS_PER_FLOOR = 4;

export const RENTAL_STAIR_CONFIGS = Object.freeze({
  external_common: Object.freeze({
    id: 'external_common',
    label: 'External Common Staircase',
    description: 'Attached outside building wall to maximize rentable indoor area.',
  }),
  internal_common: Object.freeze({
    id: 'internal_common',
    label: 'Internal Common Staircase',
    description: 'Central/front staircase core inside the building connected to common corridor.',
  }),
  rear_common: Object.freeze({
    id: 'rear_common',
    label: 'Rear Common Staircase',
    description: 'Quiet rear staircase core opening onto central corridor to all units.',
  }),
});

export const RENTAL_ENTRANCE_CONFIGS = Object.freeze({
  common: Object.freeze({
    id: 'common',
    label: 'Common Building Entrance',
    description: 'Shared main entrance into lobby/staircase serving every rental unit.',
  }),
  separate: Object.freeze({
    id: 'separate',
    label: 'Separate Unit Entrances',
    description: 'Ground-floor units get direct exterior entrances where frontage allows; upper units via common stair.',
  }),
});

/**
 * Unit type specifications (net internal room requirements, feet & sq ft).
 * Used for both validation AND proportional floor subdivision.
 */
export const UNIT_TYPE_SPECS = Object.freeze({
  studio: Object.freeze({
    id: 'studio',
    label: 'Studio',
    shortLabel: 'Studio',
    bedrooms: 0,
    bathrooms: 1,
    minAreaSqFt: 190,
    prefAreaSqFt: 280,
    minWidthFt: 10.0,
    minDepthFt: 14.0,
    weight: 1.0,
    rooms: ['living_bed', 'kitchen', 'common_bath'],
  }),
  '1bhk': Object.freeze({
    id: '1bhk',
    label: '1BHK',
    shortLabel: '1BHK',
    bedrooms: 1,
    bathrooms: 1,
    minAreaSqFt: 290,
    prefAreaSqFt: 430,
    minWidthFt: 12.0,
    minDepthFt: 18.0,
    weight: 1.45,
    rooms: ['living', 'kitchen', 'master_bedroom', 'common_bath'],
  }),
  '2bhk': Object.freeze({
    id: '2bhk',
    label: '2BHK',
    shortLabel: '2BHK',
    bedrooms: 2,
    bathrooms: 2,
    minAreaSqFt: 470,
    prefAreaSqFt: 680,
    minWidthFt: 16.0,
    minDepthFt: 21.0,
    weight: 2.2,
    rooms: ['living', 'kitchen', 'master_bedroom', 'attached_bath', 'other_bedroom', 'common_bath'],
  }),
  '3bhk': Object.freeze({
    id: '3bhk',
    label: '3BHK',
    shortLabel: '3BHK',
    bedrooms: 3,
    bathrooms: 2,
    minAreaSqFt: 680,
    prefAreaSqFt: 950,
    minWidthFt: 19.0,
    minDepthFt: 24.0,
    weight: 3.0,
    rooms: ['living', 'kitchen', 'master_bedroom', 'attached_bath', 'other_bedroom', 'other_bedroom', 'common_bath'],
  }),
});

/**
 * Distinct architectural color accents for identifying individual units on a floor.
 */
export const UNIT_PALETTE = Object.freeze([
  Object.freeze({
    id: 'u1',
    tint: '#e0f2fe',       // soft sky
    border: '#0284c7',     // deep sky
    badgeBg: '#0369a1',
    badgeText: '#ffffff',
    name: 'Blue',
  }),
  Object.freeze({
    id: 'u2',
    tint: '#dcfce7',       // soft emerald
    border: '#16a34a',     // deep green
    badgeBg: '#15803d',
    badgeText: '#ffffff',
    name: 'Green',
  }),
  Object.freeze({
    id: 'u3',
    tint: '#fef3c7',       // soft amber
    border: '#d97706',     // deep amber
    badgeBg: '#b45309',
    badgeText: '#ffffff',
    name: 'Amber',
  }),
  Object.freeze({
    id: 'u4',
    tint: '#f3e8ff',       // soft purple
    border: '#9333ea',     // deep purple
    badgeBg: '#7e22ce',
    badgeText: '#ffffff',
    name: 'Purple',
  }),
]);

export function getUnitPalette(unitIdx) {
  return UNIT_PALETTE[unitIdx % UNIT_PALETTE.length];
}

export function getUnitTypeLabel(type) {
  return UNIT_TYPE_SPECS[type]?.label || String(type || '1BHK').toUpperCase();
}

/**
 * Build default rental floor unit matrix tailored for typical Indian residential buildings:
 *   - Ground Floor: compact 1BHK units (easy elder/tenant access beside parking)
 *   - First Floor: 2BHK family units
 *   - Second Floor+: spacious 2BHK/3BHK (or owner's top-floor residence)
 */
export function buildDefaultRentalFloors(floorCount = 2, unitsPerFloor = 2, defaultType = null) {
  const nFloors = Math.max(1, Math.min(RENTAL_MAX_FLOORS, Number(floorCount) || 2));
  const upf = Math.max(1, Math.min(RENTAL_MAX_UNITS_PER_FLOOR, Number(unitsPerFloor) || 2));
  const floors = [];
  for (let i = 0; i < nFloors; i++) {
    const floorDefaultType = defaultType
      ? defaultType
      : i === 0
        ? '1bhk'
        : i === 1
          ? '2bhk'
          : (upf === 1 ? '3bhk' : '2bhk');
    const floorUpf = (!defaultType && i >= 2 && upf === 2) ? 1 : upf;
    const units = [];
    for (let u = 0; u < floorUpf; u++) {
      units.push({ unitType: floorDefaultType });
    }
    floors.push({
      floorIndex: i,
      floorName: RENTAL_FLOOR_NAMES[i] || `Floor ${i + 1}`,
      units,
    });
  }
  return floors;
}

/**
 * Estimate minimum net rentable area required by a floor's units + inter-unit walls.
 */
export function computeFloorMinUnitArea(units = []) {
  if (!units.length) return 0;
  const unitsArea = units.reduce((sum, u) => {
    const spec = UNIT_TYPE_SPECS[u.unitType] || UNIT_TYPE_SPECS['1bhk'];
    return sum + spec.minAreaSqFt;
  }, 0);
  // Small allowance for internal demising walls between units
  const wallAllowance = Math.max(0, units.length - 1) * 14;
  return Math.round(unitsArea + wallAllowance);
}
