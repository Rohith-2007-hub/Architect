/**
 * A plan with a bathroom in the backyard does not need a second one opening to the hall: the inside
 * common bath becomes Bedroom 2's own, its door moves into the bedroom, and the hall gets the wall back.
 */

import { WALL_CONFIG } from './config/widthProfiles.js';
import { ENTRANCE_CONFIG } from './config/vastuConfig.js';

const T = WALL_CONFIG.internal;

/** How far two rooms stand side by side across one wall, in feet. */
export function sharedEdge(a, b) {
  const x = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const y = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return Math.abs(Math.max(-x, -y) - T) < 0.06 ? Math.max(x, y) : 0;
}

/**
 * While a layout is being solved that bath is still the common bath, so a wish about the bedroom's
 * bath (its size or zone) has to reach it under that name too.
 */
export function withBathWishes(input) {
  const prefs = input.aiPreferences;
  const own = (key) => /^f0_bath_bed\d$/.test(key);
  const both = (map) => {
    const key = map && !map.f0_bath_common && Object.keys(map).find(own);
    return key ? { ...map, f0_bath_common: map[key] } : map;
  };
  if (![prefs?.roomSizeBias, prefs?.zonePreferences].some((map) => map && Object.keys(map).some(own))) return input;
  const rooms = prefs.baselineRooms || [];
  const bath = !rooms.some((r) => r.id === 'f0_bath_common') && rooms.find((r) => own(r.id));
  return {
    ...input,
    aiPreferences: {
      ...prefs,
      roomSizeBias: both(prefs.roomSizeBias),
      zonePreferences: both(prefs.zonePreferences),
      baselineRooms: bath ? [...rooms, { ...bath, id: 'f0_bath_common', type: 'common_bath' }] : prefs.baselineRooms,
    },
  };
}

/** The ground-floor rooms with both inside baths attached, or null when that does not apply. */
export function withAttachedBaths(candidate, preferences) {
  if (!candidate.rearCornerBath || preferences?.preferBathBed2 === false) return null;
  const { rooms } = candidate.floors[0];
  const bath = rooms.find((r) => r.type === 'common_bath');
  if (!bath) return null;
  const owned = new Set(rooms.filter((r) => r.type === 'attached_bath').map((r) => r.attachedTo));
  const bed = rooms
    .filter((r) => r.type === 'other_bedroom' && !r.isExtension && !owned.has(r.id) && sharedEdge(bath, r) >= ENTRANCE_CONFIG.bathDoorWidthFt + 0.6)
    .sort((a, b) => a.bedroomNumber - b.bedroomNumber)[0];
  if (!bed) return null;
  const n = bed.bedroomNumber || 2;
  const own = { ...bath, id: `f0_bath_bed${n}`, name: `Attached Bath (Bed ${n})`, type: 'attached_bath', vastuKey: 'attached_bath', attachedTo: bed.id };
  return rooms.map((r) => (r === bath ? own : { ...r }));
}
