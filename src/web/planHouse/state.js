/** The answers on the page, in the form that the planner takes. Sizes are in feet. */

import { suggestedSetbacks } from '../../engine/custom/roomKinds.js';
import { CATEGORIES, floorCount, usualLevel } from '../../engine/planner/program.js';

export const fresh = () => ({ category: '', plotWidth: 30, plotLength: 50, facing: 'east', floors: 'G', car: true, bike: false, garden: false, levels: [] });

/** What was filled in before a reload, or before going on to a plan and back. It stays with this page of the tab's history only. */
export function load() {
  const kept = history.state?.planHouse;
  return Array.isArray(kept?.state?.levels) ? { state: { ...fresh(), ...kept.state }, step: Number(kept.step) || 0 } : { state: fresh(), step: 0 };
}
export function keep(state, step) {
  history.replaceState({ planHouse: structuredClone({ state, step }) }, '');
}

/** The open ground that the planner leaves around the house. */
export function setbacksOf(s) {
  const u = suggestedSetbacks(Number(s.plotWidth) || 30, Number(s.plotLength) || 50);
  return { front: u.front, rear: u.rear, left: u.sideU0, right: u.sideU1 };
}

/** Another kind of house starts with its own usual rooms. */
export function setCategory(s, category) {
  s.category = category;
  s.levels = [];
  settle(s);
}

/** Gives every floor its rooms to begin with, and drops those of floors that are gone. */
export function settle(s) {
  if (!s.category) return;
  const { floors } = CATEGORIES[s.category];
  if (!floors.includes(s.floors)) [s.floors] = floors;
  const n = floorCount(s);
  while (s.levels.length < n) s.levels.push(usualLevel(s.category, s.levels.length));
  s.levels.length = n;
}

/** A house that the planner suggested, back in the form of the page. */
export const fromBrief = (s, brief) => structuredClone({ ...s, ...Object.fromEntries(Object.keys(fresh()).map((k) => [k, brief[k]])) });

export const get = (state, path) => path.split('.').reduce((at, k) => at?.[k], state);
