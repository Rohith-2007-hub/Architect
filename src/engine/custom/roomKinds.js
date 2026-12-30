/** What a customer can place on the empty plot, with a sensible size to begin with (feet). */

export const ROOM_KINDS = Object.freeze({
  living: { name: 'Hall', w: 12, h: 15, least: 9 },
  master_bedroom: { name: 'Master Bedroom', w: 12, h: 12, least: 9 },
  other_bedroom: { name: 'Bedroom', w: 11, h: 11, least: 9 },
  kitchen: { name: 'Kitchen', w: 8, h: 10, least: 6 },
  dining: { name: 'Dining Area', w: 8, h: 8, least: 6.5 },
  attached_bath: { name: 'Attached Bath', w: 5, h: 7.5, least: 3.75 },
  common_bath: { name: 'Common Bath', w: 4.5, h: 6.5, least: 3.5 },
  pooja: { name: 'Pooja Room', w: 5, h: 5, least: 3 },
  drawing: { name: 'Drawing Room', w: 11, h: 10, least: 8 },
  utility: { name: 'Utility Area', w: 5, h: 6.5, least: 3.5 },
  store: { name: 'Store Room', w: 5, h: 6, least: 3 },
  room: { name: 'Room', w: 10, h: 10, least: 5 },
  passage: { name: 'Passage', w: 4, h: 9, least: 3 },
  open_terrace: { name: 'Balcony', w: 10, h: 4, least: 3, upperOnly: true },
  stairs: { name: 'Stairs', w: 7.5, h: 11, least: 7, single: true, fixed: true, groundOnly: true },
  car: { name: 'Car Parking', w: 9, h: 16, least: 8, single: true, groundOnly: true, outdoor: true },
  bike: { name: 'Bike Parking', w: 6, h: 7, least: 3, single: true, groundOnly: true, outdoor: true },
});

export const isBedroom = (type) => type === 'master_bedroom' || type === 'other_bedroom';
export const isBath = (type) => type === 'attached_bath' || type === 'common_bath';
export const isHouse = (type) => type !== 'stairs' && !ROOM_KINDS[type]?.outdoor;

export const FLOOR_NAMES = ['Ground Floor', 'First Floor', 'Second Floor'];
export const FLOOR_KEYS = ['G', 'G+1', 'G+2'];

/** Open ground usually left on each side of an Indian house plot of this size. */
export function suggestedSetbacks(plotWidth, plotLength) {
  const side = plotWidth < 22 ? 0 : plotWidth < 28 ? 1.5 : plotWidth < 40 ? 2 : 3;
  return { front: plotLength < 35 ? 3 : 5, rear: plotLength < 35 ? 2 : 3, sideU0: side, sideU1: side };
}
