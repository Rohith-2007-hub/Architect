/**
 * Configurable Vastu rule definitions (§5, §6, §7, §17).
 * Separating rules here makes it straightforward to adjust conventions
 * (such as entrance pada systems) without altering solver code.
 */

export const CARDINAL_DIRECTIONS = Object.freeze(['north', 'east', 'south', 'west']);

export const VASTU_ZONES = Object.freeze({
  NE: { id: 'NE', label: 'Northeast (Ishanya)', col: 2, row: 0 },
  N:  { id: 'N',  label: 'North (Kubera)',      col: 1, row: 0 },
  NW: { id: 'NW', label: 'Northwest (Vayavya)', col: 0, row: 0 },
  W:  { id: 'W',  label: 'West (Varuna)',       col: 0, row: 1 },
  C:  { id: 'C',  label: 'Center (Brahmasthana)', col: 1, row: 1 },
  E:  { id: 'E',  label: 'East (Indra)',        col: 2, row: 1 },
  SW: { id: 'SW', label: 'Southwest (Nairutya)', col: 0, row: 2 },
  S:  { id: 'S',  label: 'South (Yama)',        col: 1, row: 2 },
  SE: { id: 'SE', label: 'Southeast (Agni)',    col: 2, row: 2 },
});

/**
 * Room Vastu rule table.
 * priority: 'hard' (must satisfy) | 'soft' (optimized and scored)
 */
export const VASTU_ROOM_RULES = Object.freeze({
  pooja: Object.freeze({
    priority: 'hard',
    preferredZones: ['NE'],
    preferEasternSide: true,
    mustTouchExternalWall: true,
    preferredExternalEdges: ['east', 'north'],
    worshipperFacing: 'east',
    forbiddenZones: ['SW', 'SE', 'W', 'S'],
    requiresWindow: true,
    cannotAccessVia: ['kitchen', 'attached_bath', 'common_bath'],
    forbidSharedToiletWall: true,
  }),
  kitchen: Object.freeze({
    priority: 'hard',
    preferredZones: ['SE'],
    mustTouchExternalWall: true,
    preferredExternalEdges: ['east', 'south'],
    stoveFacing: 'east',
    forbiddenZones: ['NE', 'SW', 'NW', 'N'],
    requiresWindow: true,
    cannotBePassage: true,
    mustConnectTo: ['dining'],
  }),
  master_bedroom: Object.freeze({
    priority: 'soft',
    preferredZones: ['SW'],
    acceptableZones: ['SW', 'S', 'W'],
    forbiddenZones: ['NE', 'SE'],
    requiresWindow: true,
    preferPrivacyFromEntrance: true,
  }),
  bedroom_2: Object.freeze({
    priority: 'soft',
    preferredZones: ['NW', 'W'],
    acceptableZones: ['NW', 'W', 'N', 'S'],
    forbiddenZones: ['NE', 'SE'],
    requiresWindow: true,
  }),
  bedroom_3: Object.freeze({
    priority: 'soft',
    preferredZones: ['S', 'W'],
    acceptableZones: ['S', 'W', 'NW', 'SW', 'N'],
    forbiddenZones: ['NE', 'SE'],
    requiresWindow: true,
  }),
  other_bedroom: Object.freeze({
    priority: 'soft',
    preferredZones: ['S', 'W', 'NW'],
    acceptableZones: ['S', 'W', 'NW', 'SW', 'N'],
    forbiddenZones: ['NE', 'SE'],
    requiresWindow: true,
  }),
  living: Object.freeze({
    priority: 'soft',
    preferredZones: ['N', 'E', 'NE'],
    acceptableZones: ['N', 'E', 'NE', 'C', 'NW', 'W', 'S'],
    requiresWindow: true,
  }),
  drawing: Object.freeze({
    priority: 'soft',
    preferredZones: ['N', 'E', 'NW', 'W', 'S'],
    nearEntrance: true,
    requiresWindow: true,
  }),
  dining: Object.freeze({
    priority: 'soft',
    preferredZones: ['E', 'C', 'S', 'W'],
    connectToAny: ['kitchen', 'living'],
  }),
  attached_bath: Object.freeze({
    priority: 'soft',
    preferredZones: ['W', 'NW'],
    acceptableZones: ['W', 'NW', 'S', 'SW', 'N'],
    forbiddenZones: ['NE'],
    mustTouchExternalWall: true,
    requiresVentilator: true,
    cannotFaceRoomTypes: ['kitchen', 'dining'],
  }),
  common_bath: Object.freeze({
    priority: 'soft',
    preferredZones: ['W', 'NW'],
    acceptableZones: ['W', 'NW', 'N', 'S'],
    forbiddenZones: ['NE'],
    mustTouchExternalWall: true,
    requiresVentilator: true,
    cannotFaceRoomTypes: ['kitchen', 'dining'],
    mustBeCommonAccessible: true,
  }),
  utility: Object.freeze({
    priority: 'soft',
    preferredZones: ['SE', 'S', 'E', 'NW', 'W'],
    nearRoomTypes: ['kitchen'],
    preferExternalWall: true,
  }),
  staircase: Object.freeze({
    priority: 'soft',
    preferredPosition: 'front',
    preferredAscentDirection: 'south', // geographic South (+y)
    forbiddenZones: ['NE'],
  }),
});

/**
 * Configurable entrance placement hook (pada convention left open per §5).
 * Returns allowed relative offset preferences along the road-facing edge.
 */
export const ENTRANCE_CONFIG = Object.freeze({
  convention: 'flexible_unobstructed', // Future hook: 'pada_3_4_east', '9_pada', etc.
  mainDoorWidthFt: 3.5,
  internalDoorWidthFt: 3.0,
  kitchenDoorWidthFt: 3.0,
  bathDoorWidthFt: 2.5,
  poojaDoorWidthFt: 2.5,
  utilityDoorWidthFt: 2.75,
  doorHingeMarginFt: 0.25,
  /**
   * Optional preferred normalized position along frontage (0..1) per facing.
   * Treated softly unless a strict pada convention is configured.
   */
  preferredOffsetRange: Object.freeze({
    east: [0.15, 0.72],
    west: [0.15, 0.80],
    north: [0.22, 0.82],
    south: [0.22, 0.80],
  }),
});
