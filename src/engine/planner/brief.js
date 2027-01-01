/**
 * The answers of the guided page, checked. Only known fields are kept, and only those of the chosen
 * category, so that answers left over from another one never change the plan.
 */

import { suggestedSetbacks } from '../custom/roomKinds.js';
import { r3 } from '../custom/shapes.js';
import { CATEGORIES } from './categories/index.js';
import { SIZED, SIZE_LIMITS } from './rooms.js';

export const PLOT = Object.freeze({ min: 15, max: 100 });
const FACINGS = ['north', 'east', 'south', 'west'];
const SIDES = ['front', 'rear', 'left', 'right'];
const plain = (v, max) => (typeof v === 'string' ? v.normalize('NFC').replace(/[^\p{L}\p{M}\p{N} .,()'-]/gu, '').trim().slice(0, max) : '');

/** @returns {{ brief: object, errors: { field: string, step: string, message: string }[] }} sizes in feet */
export function cleanBrief(raw) {
  const from = raw && typeof raw === 'object' ? raw : {};
  const errors = [];
  const bad = (step, field, message) => errors.push({ step, field, message });
  const number = (v, lo, hi, step, field, name, unit = 'feet') => {
    const n = v === '' || v === null || v === undefined ? NaN : Number(v);
    if (Number.isFinite(n) && n >= lo - 0.001 && n <= hi + 0.001) return r3(n);
    bad(step, field, `${name} must be ${lo} to ${hi}${unit ? ` ${unit}` : ''}.`);
    return null;
  };
  const pick = (v, list, otherwise) => (list.includes(v) ? v : otherwise);

  const place = () => ({
    city: plain(from.city, 40),
    state: plain(from.state, 40),
    roadWidth: from.roadWidth === undefined || from.roadWidth === null || from.roadWidth === '' ? null : number(from.roadWidth, 5, 200, 'plot', 'roadWidth', 'Road width'),
    budget: from.budget === undefined || from.budget === null || from.budget === '' ? null : number(from.budget, 100000, 1e9, 'plot', 'budget', 'Budget', 'rupees'),
  });

  const category = Object.hasOwn(CATEGORIES, from.category) ? from.category : null;
  if (!category) bad('category', 'category', 'Choose a house category.');
  const kind = CATEGORIES[category];

  const range = kind?.plot || { width: [PLOT.min, PLOT.max], length: [PLOT.min, PLOT.max] };
  const plotWidth = number(from.plotWidth, ...range.width, 'plot', 'plotWidth', 'Road side');
  const plotLength = number(from.plotLength, ...range.length, 'plot', 'plotLength', 'Front to back');
  const facing = pick(from.facing, FACINGS, null);
  if (!facing) bad('plot', 'facing', 'Choose the side the road is on.');
  const allowed = kind?.floors || ['G', 'G+1', 'G+2'];
  const floors = pick(from.floors, allowed, null);
  if (!floors) bad('plot', 'floors', `Choose ${allowed.length > 1 ? 'the number of floors' : 'two floors: a duplex has two levels'}.`);

  // The strategies of the studio choose the open space and the room sizes themselves.
  if (kind?.isStudio) {
    const brief = { v: 1, category, plotWidth, plotLength, facing, floors, ...place() };
    if (floors) brief[category] = kind.clean(from[category] && typeof from[category] === 'object' ? from[category] : {}, { brief, bad, pick });
    return { brief, errors };
  }

  const usual = suggestedSetbacks(plotWidth || 30, plotLength || 50);
  const given = from.setbacks && typeof from.setbacks === 'object' ? from.setbacks : { front: usual.front, rear: usual.rear, left: usual.sideU0, right: usual.sideU1 };
  const setbacks = Object.fromEntries(SIDES.map((s) => [s, number(given[s], 0, 40, 'plot', `setback-${s}`, `Open space at the ${s === 'rear' ? 'back' : s}`) ?? 0]));

  const brief = {
    v: 1, category, plotWidth, plotLength, facing, floors, setbacks,
    vastu: pick(from.vastu, ['strict', 'prefer', 'none'], 'prefer'),
    car: from.car === true,
    bike: from.bike === true,
    garden: from.garden === true,
    terrace: from.terrace === true,
    expansion: from.expansion === true,
    focus: pick(from.focus, ['balanced', 'bedrooms', 'hall'], 'balanced'),
    light: from.light === true,
    ...place(),
    sizes: {},
  };

  // Sizes are "at least"; each must fit the plot by itself.
  for (const [key, size] of Object.entries(from.sizes && typeof from.sizes === 'object' ? from.sizes : {})) {
    if (!Object.hasOwn(SIZED, key) || !size || typeof size !== 'object') continue;
    if ([size.w, size.h].every((v) => v === '' || v === null || v === undefined)) continue;
    const [lo, hi] = SIZE_LIMITS[key];
    const { name } = SIZED[key];
    const w = number(size.w, lo, hi, 'rooms', `size-${key}-w`, `${name}, first side`);
    const h = number(size.h, lo, hi, 'rooms', `size-${key}-h`, `${name}, second side`);
    if (!w || !h || !plotWidth || !plotLength) continue;
    const room = [plotWidth - setbacks.left - setbacks.right - 1.5, plotLength - setbacks.front - setbacks.rear - 1.5].sort((a, b) => a - b);
    if (!['balcony', 'parking'].includes(key) && (Math.min(w, h) > room[0] || Math.max(w, h) > room[1])) {
      bad('rooms', `size-${key}-w`, `${name} of ${w} × ${h} feet is bigger than the space inside your plot’s open edges.`);
    } else brief.sizes[key] = { w, h };
  }

  if (kind && floors) brief[category] = kind.clean(from[category] && typeof from[category] === 'object' ? from[category] : {}, { brief, bad, pick });
  if (plotWidth && plotLength && (plotWidth - setbacks.left - setbacks.right < 12 || plotLength - setbacks.front - setbacks.rear < 12)) {
    bad('plot', 'setback-front', 'The open space around the house leaves less than 12 feet to build on. Make it smaller.');
  }
  return { brief, errors };
}
