/** The answers on the page, in the form that the planner takes. Sizes are in feet. */

import { getAllowedBhks } from '../../engine/config/floorBhkConfig.js';
import { suggestedSetbacks } from '../../engine/custom/roomKinds.js';

const family = (bedrooms) => ({
  bedrooms, attached: 'master', bathrooms: '', split: null, masterFloor: 'any', kitchenFloor: 0, kitchen: 'closed',
  dining: true, pooja: true, study: false, guest: false, balcony: true, utility: false, store: false, drawing: false,
});

export const fresh = () => ({
  category: '', plotWidth: 30, plotLength: 50, facing: 'east', floors: 'G', setbacks: null, roadWidth: '', city: '', state: '', budget: '',
  vastu: 'prefer', focus: 'balanced', light: false, car: true, bike: false, garden: false, terrace: false, expansion: false,
  sizes: {},
  individual: { bhk: 2, parking: 'single_car', pooja: true, drawing: false },
  duplex: family(3),
  rental: { floors: [{ homes: [{ use: 'owner', bhk: 2 }] }], balcony: true, laundry: false, pooja: false, meters: true, water: false, tenants: 'any', kitchen: 'closed' },
});

/** What was filled in before a reload, or before going on to a plan and back. It stays with this page of the tab's history only. */
export function load() {
  const kept = history.state?.planHouse;
  return kept?.state?.rental?.floors && kept.state.individual?.parking ? { state: { ...fresh(), ...kept.state }, step: Number(kept.step) || 0 } : { state: fresh(), step: 0 };
}
export function keep(state, step) {
  history.replaceState({ planHouse: structuredClone({ state, step }) }, '');
}

export const floorCount = (s) => ({ G: 1, 'G+1': 2, 'G+2': 3 })[s.floors];
export function setbacksOf(s) {
  if (s.setbacks) return s.setbacks;
  const u = suggestedSetbacks(Number(s.plotWidth) || 30, Number(s.plotLength) || 50);
  return { front: u.front, rear: u.rear, left: u.sideU0, right: u.sideU1 };
}

/** Keeps answers that depend on each other in step. */
export function settle(s) {
  if (s.category === 'duplex') s.floors = 'G+1';
  const n = floorCount(s);
  const { floors } = s.rental;
  while (floors.length < n) floors.push({ homes: [{ use: 'rent', bhk: 2 }] });
  floors.length = n;
  const allowed = getAllowedBhks(s.floors);
  if (!allowed.includes(s.individual.bhk)) [s.individual.bhk] = allowed;
}

/** The answers as the planner reads them. */
export const toBrief = (s) => ({ ...s, setbacks: setbacksOf(s) });

/** A brief that the planner suggested, back in the form of the page. */
export function fromBrief(s, brief) {
  const next = structuredClone({ ...s, ...brief, setbacks: s.setbacks });
  for (const k of ['roadWidth', 'budget']) next[k] ??= '';
  const d = brief.duplex;
  if (d) next.duplex = { ...s.duplex, ...d, masterFloor: d.masterFloor ?? 'any', bathrooms: d.bathrooms ?? '' };
  return next;
}

export function put(state, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  let at = state;
  for (const k of keys) at = at[k] ??= {};
  at[last] = value;
}
export const get = (state, path) => path.split('.').reduce((at, k) => at?.[k], state);
