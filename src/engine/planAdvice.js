/**
 * What to change when a house does not fit its plot. Every change is tried with the planner first, so
 * the advice always leads to a plan.
 */

import { getAllowedBhks } from './config/floorBhkConfig.js';
import { PLOT_LIMITS } from './config/widthProfiles.js';
import { formatLength, fromFeet } from './config/units.js';

const ENOUGH = 3;
const FLOOR_WORDS = { G: '1 floor', 'G+1': '2 floors (G+1)', 'G+2': '3 floors (G+2)' };

/** Changes of one choice each, the easiest for the customer first. */
function singleChanges(input) {
  const out = [];
  if (input.parking !== 'bike') out.push({ text: 'choose Bikes only for parking', change: { parking: 'bike' } });
  if (input.hasDrawing) out.push({ text: 'leave out the drawing room', change: { hasDrawing: false } });
  if (input.hasPooja) out.push({ text: 'leave out the pooja room', change: { hasPooja: false } });
  const taller = { G: 'G+1', 'G+1': 'G+2' }[input.floors];
  if (taller && getAllowedBhks(taller).includes(input.bhk)) {
    out.push({ text: `build ${input.bhk} BHK on ${FLOOR_WORDS[taller]}`, change: { floors: taller } });
  }
  const fewer = getAllowedBhks(input.floors).filter((n) => n < input.bhk).pop();
  if (fewer) out.push({ text: `choose ${fewer} BHK`, change: { bhk: fewer } });
  return out;
}

/** @param fits runs the planner for changed choices and tells whether it found a plan */
export function planAdvice(input, fits) {
  const good = [];
  const singles = singleChanges(input);
  for (const s of singles) if (good.length < ENOUGH && fits(s.change)) good.push(s);

  if (good.length < ENOUGH) {
    for (const more of [5, 10, 15]) {
      const length = Math.ceil(input.plotLength + more);
      if (length > PLOT_LIMITS.maxLength) break;
      if (!fits({ plotLength: fromFeet(length, input.unit) })) continue;
      good.push({ text: `use a plot that is ${formatLength(length, input.unit)} from front to back` });
      break;
    }
  }
  if (!good.length) {
    for (const [i, a] of singles.entries()) {
      for (const b of singles.slice(i + 1)) {
        if (good.length < ENOUGH && fits({ ...a.change, ...b.change })) good.push({ text: `${a.text} and ${b.text}` });
      }
    }
  }
  if (!good.length) return ['Use a larger plot, or choose fewer bedrooms and floors.'];
  return good.map(({ text }) => `${text[0].toUpperCase()}${text.slice(1)}.`);
}
