/** Which rooms go in which home on which floor, straight from what was ticked. */

import { FLOOR_KEYS } from '../custom/roomKinds.js';

/** Every kind of house and the floors it can have. `stairs` lists where they may stand, the most usual first. */
export const CATEGORIES = Object.freeze({
  individual: { name: 'Individual house', floors: ['G', 'G+1', 'G+2'], stairs: ['inside', 'outside'] },
  rental: { name: 'Rental house', floors: ['G', 'G+1', 'G+2'], stairs: ['outside'], mostHomes: 4 },
  duplex: { name: 'Duplex house', floors: ['G+1'], stairs: ['inside'] },
});
export const FLOOR_TITLES = ['Ground floor', 'First floor', 'Second floor'];
export const floorCount = ({ floors }) => FLOOR_KEYS.indexOf(floors) + 1;

/** The rooms of a home that can be ticked, in the order of the page. `bathFor` names the bedroom a bathroom opens to. */
export const ROOM_CHOICES = Object.freeze([
  { key: 'hall', name: 'Hall', type: 'living' },
  { key: 'kitchen', name: 'Kitchen', type: 'kitchen' },
  { key: 'dining', name: 'Dining area', type: 'dining' },
  { key: 'bed1', name: 'Master bedroom', type: 'master_bedroom' },
  { key: 'bed2', name: 'Bedroom 2', type: 'other_bedroom' },
  { key: 'bed3', name: 'Bedroom 3', type: 'other_bedroom' },
  { key: 'bed4', name: 'Bedroom 4', type: 'other_bedroom' },
  { key: 'guest', name: 'Guest bedroom', type: 'other_bedroom' },
  { key: 'bath1', name: 'Master bathroom', type: 'attached_bath', bathFor: 'bed1' },
  { key: 'bath2', name: 'Bedroom 2 bathroom', type: 'attached_bath', bathFor: 'bed2' },
  { key: 'common', name: 'Common bathroom', type: 'common_bath' },
  { key: 'pooja', name: 'Pooja room', type: 'pooja' },
  { key: 'drawing', name: 'Drawing room', type: 'drawing' },
  { key: 'study', name: 'Study room', type: 'study' },
  { key: 'store', name: 'Store room', type: 'store' },
  { key: 'utility', name: 'Utility area', type: 'utility' },
]);
const CHOICE = new Map(ROOM_CHOICES.map((c) => [c.key, c]));
/** What belongs to a whole floor: kept beside the rooms on the page. */
export const OUTSIDE = Object.freeze([
  { key: 'balcony', name: 'Balcony', isUpper: true },
  { key: 'car', name: 'Car parking' },
  { key: 'bike', name: 'Bike parking' },
  { key: 'garden', name: 'Garden at the back' },
]);
export const outsideOf = (floor) => OUTSIDE.filter((o) => Boolean(o.isUpper) === floor > 0);

const BEDS = ['bed1', 'bed2', 'bed3', 'bed4'];
export const bedroomsOf = (rooms) => rooms.filter((k) => BEDS.includes(k)).length;
const inOrder = (rooms) => ROOM_CHOICES.map((c) => c.key).filter((k) => rooms.includes(k));

/** A home with another number of bedrooms. Its other rooms stay as they were. */
export function withBedrooms(rooms, count) {
  const rest = rooms.filter((k) => !/^(bed|bath|common)/.test(k));
  return inOrder([...rest, ...BEDS.slice(0, count), ...(count > 1 ? ['bath1', 'common'] : count ? [rooms.includes('kitchen') ? 'common' : 'bath1'] : [])]);
}
/** What is ticked to begin with. No balcony: upper floors are built out like the ground floor until one is ticked. */
export function usualLevel(category, floor) {
  if (category === 'rental') return { homes: [{ rooms: withBedrooms(['hall', 'kitchen'], 2) }] };
  return floor ? { homes: [{ rooms: withBedrooms(['hall'], 2) }] }
    : { homes: [{ rooms: withBedrooms(['hall', 'kitchen', 'dining', 'pooja'], category === 'duplex' ? 1 : 2) }] };
}

/** The ticked rooms of every floor, checked. Only known rooms are kept. */
export function cleanLevels(raw, { category, floors }, bad) {
  const kind = CATEGORIES[category];
  const isRental = category === 'rental';
  const most = kind.mostHomes || 1;
  const list = Array.isArray(raw) ? raw : [];
  const levels = Array.from({ length: floorCount({ floors }) }, (_, f) => {
    const given = Array.isArray(list[f]?.homes) ? list[f].homes : [];
    if (!given.length || given.length > most) bad('floors', `floor-${f}`, `${FLOOR_TITLES[f]}: choose 1${most > 1 ? ` to ${most} homes` : ' home'}.`);
    const homes = given.slice(0, most).map((h, i) => {
      const ticked = Array.isArray(h?.rooms) ? h.rooms : [];
      const rooms = inOrder([...ticked, 'hall']); // every home is entered through its hall
      const say = (text) => bad('rooms', `rooms-${f}-${i}`, `${FLOOR_TITLES[f]}${given.length > 1 ? `, home ${i + 1}` : ''}: ${text}`);
      for (const k of rooms) if (CHOICE.get(k).bathFor && !rooms.includes(CHOICE.get(k).bathFor)) say(`tick ${CHOICE.get(CHOICE.get(k).bathFor).name.toLowerCase()} too, or leave out its bathroom.`);
      if (rooms.length < 2) say('tick at least one more room.');
      if (isRental) {
        if (!rooms.includes('kitchen')) say('a home of its own needs a kitchen.');
        if (!rooms.some((k) => /^(bath|common)/.test(k))) say('a home of its own needs a bathroom.');
      }
      return { rooms };
    });
    return { homes, ...(f ? { balcony: list[f]?.balcony === true } : {}) };
  });
  const all = levels.flatMap((l) => l.homes.flatMap((h) => h.rooms));
  if (!isRental && !all.includes('kitchen')) bad('rooms', 'rooms-0-0', 'Tick a kitchen on one of the floors.');
  if (!isRental && !all.some((k) => /^(bath|common)/.test(k))) bad('rooms', 'rooms-0-0', 'Tick a bathroom on one of the floors.');
  return levels;
}

function roomsOf({ rooms }, { floor, number, isRental }) {
  const beds = bedroomsOf(rooms);
  return rooms.map((key) => {
    const { name, type, bathFor } = CHOICE.get(key);
    const room = { key, type, name, ...(bathFor ? { bathFor } : {}) };
    if (key === 'hall') {
      // An upper floor without a kitchen has a smaller sitting room at the stairs.
      if (floor && !rooms.includes('kitchen')) Object.assign(room, { type: 'lounge', name: 'Family Lounge' });
      if (isRental) room.name = `Hall (Home ${number})`;
    }
    // A home with one bedroom has no master bedroom.
    if (isRental && key === 'bed1') Object.assign(room, beds > 1 ? { name: 'Bedroom 1' } : { type: 'other_bedroom', name: 'Bedroom' });
    if (isRental && key === 'bath1') room.name = 'Attached bathroom';
    return room;
  });
}

/** @returns one program for each place the stairs may have */
export function programs(brief) {
  const isRental = brief.category === 'rental';
  let number = 0;
  const floors = brief.levels.map(({ homes, balcony = false }, floor) => ({
    balcony,
    homes: homes.map((home) => {
      number += 1;
      return { unit: isRental ? number : 0, name: isRental ? `Home ${number}, ${bedroomsOf(home.rooms)} BHK` : 'House', rooms: roomsOf(home, { floor, number, isRental }) };
    }),
  }));
  const bedrooms = floors.flatMap((f) => f.homes.flatMap((h) => h.rooms)).filter((r) => /bedroom$/.test(r.type)).length;
  return (floors.length > 1 ? CATEGORIES[brief.category].stairs : [null]).map((stairs) => ({ floors, stairs, bedrooms }));
}

const OPTIONAL = ['drawing', 'store', 'study', 'utility', 'guest', 'bath2', 'dining', 'pooja'];
/** The same house with one wish less, the most painless first. */
export function easier(brief) {
  const out = [];
  const many = brief.levels.length > 1;
  const on = (f) => (many ? ` on the ${FLOOR_TITLES[f].toLowerCase()}` : '');
  const put = (f, level) => ({ ...brief, levels: brief.levels.map((l, i) => (i === f ? { ...l, ...level } : l)) });
  const change = (f, i, rooms) => put(f, { homes: brief.levels[f].homes.map((h, j) => (j === i ? { rooms } : h)) });
  const each = (fn) => brief.levels.forEach((l, f) => l.homes.forEach((h, i) => fn(h.rooms, f, i, l.homes.length > 1 ? ` of home ${i + 1}` : '')));
  if (brief.garden) out.push({ text: 'Leave out the garden', brief: { ...brief, garden: false } });
  for (const key of OPTIONAL) {
    each((rooms, f, i, whose) => {
      if (rooms.includes(key) && rooms.length > 2) out.push({ text: `Leave out the ${CHOICE.get(key).name.replace(/^B/, 'b').replace(/^[PDSUG]/, (c) => c.toLowerCase())}${whose}${on(f)}`, brief: change(f, i, rooms.filter((k) => k !== key)) });
    });
  }
  if (brief.bike && brief.car) out.push({ text: 'Leave out the bike parking', brief: { ...brief, bike: false } });
  brief.levels.forEach((l, f) => l.balcony && out.push({ text: `Leave out the balcony${on(f)}`, brief: put(f, { balcony: false }) }));
  if (brief.car) out.push({ text: 'Leave out the car parking', brief: { ...brief, car: false } });
  each((rooms, f, i, whose) => {
    const beds = bedroomsOf(rooms);
    if (beds > 1) out.push({ text: `Plan ${beds - 1} bedroom${beds > 2 ? 's' : ''} instead of ${beds}${whose}${on(f)}`, brief: change(f, i, withBedrooms(rooms, beds - 1)) });
  });
  brief.levels.forEach(({ homes }, f) => {
    if (homes.length > 1) out.push({ text: `Plan ${homes.length - 1} home${homes.length > 2 ? 's' : ''} instead of ${homes.length}${on(f)}`, brief: put(f, { homes: homes.slice(0, -1) }) });
  });
  return out;
}
