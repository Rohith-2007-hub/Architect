/** The rooms of a one-family house: bedrooms spread over the floors, with one kitchen and the stairs inside. */

import { FLOOR_KEYS } from '../../custom/roomKinds.js';

const FLOOR_WORDS = ['ground', 'first', 'second'];
export const floorCount = (brief) => FLOOR_KEYS.indexOf(brief.floors) + 1;
const whole = (v, lo, hi) => (Number.isInteger(Number(v)) && v !== '' && v !== null && Number(v) >= lo && Number(v) <= hi ? Number(v) : null);

export function cleanFamily(raw, { brief, bad, pick }, { most = 8 } = {}) {
  const n = floorCount(brief);
  const bedrooms = whole(raw.bedrooms, 1, most);
  if (!bedrooms) bad('house', 'bedrooms', `Bedrooms must be a whole number from 1 to ${most}.`);
  const attached = pick(raw.attached, ['all', 'master', 'none'], 'master');
  const withBath = attached === 'all' ? bedrooms || 0 : attached === 'master' ? 1 : 0;
  const bathrooms = raw.bathrooms === undefined || raw.bathrooms === null || raw.bathrooms === '' ? null : whole(raw.bathrooms, 1, 10);
  if (raw.bathrooms && !bathrooms) bad('house', 'bathrooms', 'Bathrooms must be a whole number from 1 to 10.');
  else if (bathrooms && bathrooms < withBath) bad('house', 'bathrooms', `${withBath} bedrooms with their own bathroom need at least ${withBath} bathrooms.`);
  const floorOf = (v, name) => {
    if (v === undefined || v === null || v === '' || v === 'any') return null;
    const f = whole(v, 0, n - 1);
    if (f === null) bad('house', name, 'Choose a floor that this house has.');
    return f;
  };
  const split = Array.isArray(raw.split) ? raw.split.slice(0, n).map((v) => whole(v, 0, most)) : null;
  if (split && (split.length !== n || split.some((v) => v === null) || split.reduce((a, b) => a + b, 0) !== bedrooms)) {
    bad('house', 'split', `The bedrooms on each floor must add up to ${bedrooms || 'the number of bedrooms'}.`);
  }
  const masterFloor = floorOf(raw.masterFloor, 'masterFloor');
  if (split && masterFloor !== null && split[masterFloor] === 0) bad('house', 'masterFloor', `The ${FLOOR_WORDS[masterFloor]} floor has no bedroom for the master bedroom.`);
  return {
    bedrooms, attached, bathrooms, split, masterFloor,
    kitchenFloor: floorOf(raw.kitchenFloor, 'kitchenFloor') || 0,
    kitchen: pick(raw.kitchen, ['open', 'closed', 'modular'], 'closed'),
    ...Object.fromEntries(['dining', 'pooja', 'study', 'guest', 'balcony', 'utility', 'store', 'drawing'].map((k) => [k, raw[k] === true])),
  };
}

/** Ways to spread the bedrooms, the most usual first. The floor with the kitchen gets no more than the others need. */
function splits(own, n) {
  if (own.split) return [own.split];
  if (n === 1) return [[own.bedrooms]];
  const out = [];
  const go = (list, left) => {
    if (list.length === n - 1) out.push([...list, left]);
    else for (let i = 0; i <= left; i++) go([...list, i], left - i);
  };
  go([], own.bedrooms);
  const even = own.bedrooms / n;
  const ok = (s) => s.every((b, f) => b <= 4 && (f === 0 || b > 0 || own.bedrooms < n)) && (own.masterFloor === null || s[own.masterFloor] > 0) && (!own.guest || s[0] > 0);
  return out.filter(ok).sort((a, b) => a.reduce((t, v) => t + (v - even) ** 2, 0) - b.reduce((t, v) => t + (v - even) ** 2, 0) || b[0] - a[0]).slice(0, 4);
}

export function familyPrograms(brief, own) {
  const n = floorCount(brief);
  return splits(own, n).map((split) => {
    const master = own.masterFloor ?? (split[0] > (own.guest ? 1 : 0) || n === 1 ? 0 : split.findIndex((b, f) => f > 0 && b > 0));
    const beds = [];
    split.forEach((count, floor) => {
      for (let i = 0; i < count; i++) beds.push({ floor, isGuest: own.guest && floor === 0 && i === count - 1 && own.bedrooms > 1 });
    });
    const first = beds.find((b) => b.floor === master && !b.isGuest) || beds.find((b) => b.floor === master) || beds[0];
    first.isMaster = true;
    const order = [first, ...beds.filter((b) => b !== first)];
    const ownBath = own.attached === 'all' ? order : own.attached === 'master' ? [first] : [];
    ownBath.forEach((b) => { b.bath = true; });
    // The other bathrooms: first where a floor has none, then on the ground floor.
    const common = split.map(() => 0);
    const has = (f) => common[f] + beds.filter((b) => b.floor === f && b.bath).length;
    const needs = split.map((_, f) => f).filter((f) => !has(f) || beds.some((b) => b.floor === f && !b.bath));
    const left = own.bathrooms === null ? needs.length : own.bathrooms - ownBath.length;
    for (let i = 0; i < left; i++) common[i < needs.length ? needs[i] : 0] += 1;

    const floors = split.map((_, f) => {
      const rooms = [{ type: f === own.kitchenFloor || (f === 0 && own.kitchenFloor > 0) ? 'living' : 'lounge', name: f === 0 ? 'Hall' : 'Family Lounge', key: 'hall' }];
      const add = (type, name, key = type) => rooms.push({ type, name, key });
      if (f === own.kitchenFloor) {
        if (own.dining) add('dining', 'Dining Area');
        add('kitchen', own.kitchen === 'modular' ? 'Modular Kitchen' : 'Kitchen');
        if (own.utility) add('utility', 'Utility Area');
        if (own.store) add('store', 'Store Room');
      }
      if (f === 0 && own.pooja) add('pooja', 'Pooja Room');
      if (f === 0 && own.drawing) add('drawing', 'Drawing Room');
      if (own.study && f === n - 1) add('study', 'Study Room');
      order.forEach((b, i) => {
        if (b.floor !== f) return;
        rooms.push({ type: b.isMaster ? 'master_bedroom' : 'other_bedroom', name: b.isMaster ? 'Master Bedroom' : b.isGuest ? 'Guest Bedroom' : `Bedroom ${i + 1}`, key: `bed${i}` });
        if (b.bath) rooms.push({ type: 'attached_bath', name: 'Attached Bath', key: `bath${i}`, bathFor: `bed${i}` });
      });
      for (let i = 0; i < common[f]; i++) add('common_bath', 'Common Bath', `common${i}`);
      return { homes: [{ unit: 0, name: 'House', rooms }] };
    });
    return { floors, stairs: n > 1 || brief.terrace || brief.expansion ? 'inside' : null, balcony: own.balcony && n > 1, kitchen: own.kitchen, bedrooms: own.bedrooms };
  });
}

/** Smaller wishes, one at a time. */
export function easierFamily(brief, key) {
  const own = brief[key];
  const change = (text, more) => ({ text, brief: { ...brief, [key]: { ...own, ...more } } });
  const out = [];
  for (const [field, name] of [['drawing', 'drawing room'], ['store', 'store room'], ['utility', 'utility area'], ['study', 'study room'], ['dining', 'separate dining area'], ['pooja', 'pooja room'], ['balcony', 'balcony']]) {
    if (own[field]) out.push(change(`Leave out the ${name}`, { [field]: false }));
  }
  if (own.split) out.push(change('Let the planner choose which floor each bedroom is on', { split: null }));
  if (own.attached === 'all' && own.bedrooms > 1) out.push(change('Give only the master bedroom its own bathroom', { attached: 'master', bathrooms: null }));
  if (own.bathrooms) out.push(change('Let the planner choose the number of bathrooms', { bathrooms: null }));
  if (own.bedrooms > 1) out.push(change(`Plan ${own.bedrooms - 1} bedroom${own.bedrooms > 2 ? 's' : ''} instead of ${own.bedrooms}`, { bedrooms: own.bedrooms - 1, split: null, bathrooms: null }));
  return out;
}
