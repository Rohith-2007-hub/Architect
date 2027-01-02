/** The answers of the guided page, checked. Only known answers are kept. Sizes are in feet. */

import { suggestedSetbacks } from '../custom/roomKinds.js';
import { r3 } from '../custom/shapes.js';
import { CATEGORIES, cleanLevels } from './program.js';

export const PLOT = Object.freeze({ min: 15, max: 100 });
const FACINGS = ['north', 'east', 'south', 'west'];

/** @returns {{ brief: object, errors: { field: string, step: string, message: string }[] }} */
export function cleanBrief(raw) {
  const from = raw && typeof raw === 'object' ? raw : {};
  const errors = [];
  const bad = (step, field, message) => errors.push({ step, field, message });
  const side = (field, name) => {
    const n = from[field] === '' || from[field] === null ? NaN : Number(from[field]);
    if (n >= PLOT.min && n <= PLOT.max) return r3(n);
    bad('house', field, `${name} must be ${PLOT.min} to ${PLOT.max} feet.`);
    return null;
  };

  const category = Object.hasOwn(CATEGORIES, from.category) ? from.category : null;
  if (!category) bad('house', 'category', 'Choose a kind of house.');
  const plotWidth = side('plotWidth', 'Road side');
  const plotLength = side('plotLength', 'Front to back');
  const facing = FACINGS.includes(from.facing) ? from.facing : null;
  if (!facing) bad('house', 'facing', 'Choose the side the road is on.');
  const floors = category && CATEGORIES[category].floors.includes(from.floors) ? from.floors : null;
  if (category && !floors) bad('floors', 'floors', category === 'duplex' ? 'A duplex has two floors.' : 'Choose the number of floors.');

  const usual = suggestedSetbacks(plotWidth || 30, plotLength || 50);
  return {
    brief: {
      v: 2, category, plotWidth, plotLength, facing, floors,
      setbacks: { front: usual.front, rear: usual.rear, left: usual.sideU0, right: usual.sideU1 },
      car: from.car === true, bike: from.bike === true, garden: from.garden === true,
      levels: floors ? cleanLevels(from.levels, { category, floors }, bad) : [],
    },
    errors,
  };
}
