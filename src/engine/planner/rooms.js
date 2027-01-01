/** How big the planner makes each room (feet and square feet), and which ones a customer may size. */

/** `side` is the shortest side allowed; least, good and most are areas. */
export const SIZES = Object.freeze({
  living: { side: 9, least: 100, good: 190, most: 330 },
  lounge: { side: 7.5, least: 70, good: 130, most: 240 },
  drawing: { side: 8.5, least: 85, good: 120, most: 170 },
  master_bedroom: { side: 9, least: 100, good: 150, most: 215 },
  other_bedroom: { side: 9, least: 88, good: 125, most: 180 },
  kitchen: { side: 6.1, least: 50, good: 85, most: 125 },
  dining: { side: 6.75, least: 50, good: 82, most: 125 },
  attached_bath: { side: 4, least: 27, good: 37, most: 52 },
  common_bath: { side: 4, least: 27, good: 36, most: 56 },
  pooja: { side: 3.5, least: 15, good: 25, most: 46 },
  store: { side: 3.5, least: 15, good: 28, most: 50 },
  utility: { side: 3.75, least: 18, good: 32, most: 52 },
  study: { side: 7, least: 58, good: 85, most: 125 },
});

/** The rooms a customer can ask a size for. `floorTo` rooms of the brief use that size. */
export const SIZED = Object.freeze({
  master: { name: 'Master bedroom', types: ['master_bedroom'] },
  bedroom: { name: 'Other bedrooms', types: ['other_bedroom'] },
  living: { name: 'Hall', types: ['living'] },
  kitchen: { name: 'Kitchen', types: ['kitchen'] },
  dining: { name: 'Dining area', types: ['dining'] },
  bathroom: { name: 'Bathrooms', types: ['attached_bath', 'common_bath'] },
  pooja: { name: 'Pooja room', types: ['pooja'] },
  study: { name: 'Study room', types: ['study'] },
  balcony: { name: 'Balcony', types: ['open_terrace'] },
  parking: { name: 'Car parking', types: ['car'] },
});

/** The smallest and largest size that can be asked for, as [short side, long side]. */
export const SIZE_LIMITS = Object.freeze({
  master: [9, 22], bedroom: [9, 20], living: [9, 30], kitchen: [6.1, 18], dining: [6.75, 18],
  bathroom: [4, 12], pooja: [3.5, 10], study: [7, 16], balcony: [3, 20], parking: [8, 20],
});

/** What the drawing board calls each planner room. */
export const boardType = (type) => ({ lounge: 'living', study: 'room' })[type] || type;
