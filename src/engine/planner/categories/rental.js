/** Separate homes in one building, set up floor by floor. Everybody uses the same outside stairs. */

import { floorCount } from './family.js';

const FLOORS = ['Ground floor', 'First floor', 'Second floor'];
export const MOST_A_FLOOR = 4;

function clean(raw, { brief, bad, pick }) {
  const n = floorCount(brief);
  const list = Array.isArray(raw.floors) ? raw.floors : [];
  const floors = Array.from({ length: n }, (_, f) => {
    const homes = (Array.isArray(list[f]?.homes) ? list[f].homes : []).slice(0, MOST_A_FLOOR + 1);
    if (!homes.length) bad('house', `floor-${f}`, `${FLOORS[f]}: add at least one home.`);
    if (homes.length > MOST_A_FLOOR) bad('house', `floor-${f}`, `${FLOORS[f]}: up to ${MOST_A_FLOOR} homes fit one floor.`);
    return { homes: homes.slice(0, MOST_A_FLOOR).map((h) => ({ use: pick(h?.use, ['owner', 'rent'], 'rent'), bhk: [1, 2, 3].includes(Number(h?.bhk)) ? Number(h.bhk) : 1 })) };
  });
  return {
    floors,
    balcony: raw.balcony === true,
    laundry: raw.laundry === true,
    pooja: raw.pooja === true,
    meters: raw.meters === true,
    water: raw.water === true,
    tenants: pick(raw.tenants, ['any', 'families', 'professionals', 'students'], 'any'),
    kitchen: pick(raw.kitchen, ['open', 'closed', 'modular'], 'closed'),
  };
}

function roomsOf(home, number, own) {
  const isOwner = home.use === 'owner';
  const rooms = [{ type: 'living', name: isOwner ? 'Hall (Owner)' : `Hall (Home ${number})`, key: 'hall' }];
  const add = (type, name, key = type, more = {}) => rooms.push({ type, name, key, ...more });
  if (isOwner && home.bhk > 1) add('dining', 'Dining Area');
  add('kitchen', 'Kitchen');
  if (own.laundry) add('utility', 'Laundry');
  if (isOwner && own.pooja) add('pooja', 'Pooja Room');
  for (let i = 0; i < home.bhk; i++) add(i || home.bhk === 1 ? 'other_bedroom' : 'master_bedroom', home.bhk > 1 ? `Bedroom ${i + 1}` : 'Bedroom', `bed${i}`);
  // A one-bedroom home has one bathroom for everybody; larger ones add one inside the first bedroom.
  if (home.bhk > 1) add('attached_bath', 'Attached Bath', 'bath0', { bathFor: 'bed0' });
  add('common_bath', home.bhk > 1 ? 'Common Bath' : 'Bathroom', 'common0');
  return rooms;
}

function programs(brief) {
  const own = brief.rental;
  let unit = 0;
  let rented = 0;
  const floors = own.floors.map(({ homes }) => ({
    homes: homes.map((h) => {
      unit += 1;
      if (h.use === 'rent') rented += 1;
      return { unit, name: h.use === 'owner' ? `Owner’s home, ${h.bhk} BHK` : `Home ${rented}, ${h.bhk} BHK`, use: h.use, bhk: h.bhk, rooms: roomsOf(h, rented, own) };
    }),
  }));
  const bedrooms = own.floors.flatMap((f) => f.homes).reduce((s, h) => s + h.bhk, 0);
  return [{ floors, stairs: floors.length > 1 || brief.terrace || brief.expansion ? 'outside' : null, balcony: own.balcony && floors.length > 1, kitchen: own.kitchen, bedrooms }];
}

function easier(brief) {
  const own = brief.rental;
  const change = (text, more) => ({ text, brief: { ...brief, rental: { ...own, ...more } } });
  const out = [];
  if (own.laundry) out.push(change('Leave out the laundry areas', { laundry: false }));
  if (own.balcony) out.push(change('Leave out the balcony', { balcony: false }));
  if (own.pooja) out.push(change('Leave out the pooja room', { pooja: false }));
  own.floors.forEach(({ homes }, f) => {
    const put = (next) => ({ floors: own.floors.map((x, i) => (i === f ? { homes: next } : x)) });
    const big = homes.reduce((b, h, i) => (h.bhk > homes[b].bhk ? i : b), 0);
    if (homes[big].bhk > 1) out.push(change(`${FLOORS[f]}: make the ${homes[big].bhk} BHK home a ${homes[big].bhk - 1} BHK`, put(homes.map((h, i) => (i === big ? { ...h, bhk: h.bhk - 1 } : h)))));
    if (homes.length > 1) out.push(change(`${FLOORS[f]}: plan ${homes.length - 1} home${homes.length > 2 ? 's' : ''} instead of ${homes.length}`, put(homes.slice(0, -1))));
  });
  // The tightest floor is not known here, so the same smaller home everywhere is offered too.
  if (own.floors.length > 1 && own.floors.some((f) => f.homes.length > 1)) out.push(change('Plan one home on each floor', { floors: own.floors.map((f) => ({ homes: f.homes.slice(0, 1) })) }));
  return out;
}

export const rental = Object.freeze({ name: 'Rental house', floors: ['G', 'G+1', 'G+2'], clean, programs, easier });
