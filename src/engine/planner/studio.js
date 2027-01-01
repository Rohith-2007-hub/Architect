/** Individual houses: the strategies of the design studio, as they are, with the facts that the guided page compares. */

import { FLOOR_OPTIONS, getAllowedBhks } from '../config/floorBhkConfig.js';
import { estimateCost, findLocation, measurePlan } from '../costEstimator.js';
import { generateFloorPlans } from '../floorPlanEngine.js';

const MOST_TRIED = 12000; // ms to look for changes that help

/** What the studio is asked for; a saved plan opens there with these answers. */
export const studioInput = ({ plotWidth, plotLength, facing, floors, individual: own }) => ({
  unit: 'ft', plotWidth, plotLength, facing, buildingType: 'individual', floors, bhk: own.bhk, parking: own.parking, hasPooja: own.pooja, hasDrawing: own.drawing,
});

function factsOf(candidate, brief) {
  const cost = estimateCost(measurePlan(candidate), { location: findLocation(`${brief.city} ${brief.state}`) });
  const space = (test) => Math.round(candidate.floors.flatMap((f) => f.rooms).filter(test).reduce((t, r) => t + r.w * r.h, 0));
  const names = candidate.vastu.details.filter((d) => d.status !== 'ok').map((d) => `${d.roomName} is in the ${d.zone}. ${d.preferredZones.join(' or ')} is better.`);
  return {
    cost: cost.total, builtUp: cost.builtUpSqFt, openGround: Math.round(brief.plotWidth * brief.plotLength - (candidate.plotGeom.outerAreaSqFt || 0)),
    overBudget: brief.budget ? Math.max(0, Math.round(cost.total - brief.budget)) : null,
    vastu: names, bedroomArea: space((r) => /^(master|other)_bedroom$/.test(r.type)), hallArea: space((r) => r.type === 'living'),
    airy: 0, hasSideDoor: false, homes: [], parking: brief.individual.parking === 'single_car' ? 'car in front' : null,
  };
}

/** Smaller wishes, one at a time. */
function easier(brief) {
  const own = brief.individual;
  const change = (text, more, floors = brief.floors) => ({ text, brief: { ...brief, floors, individual: { ...own, ...more } } });
  const all = Object.keys(FLOOR_OPTIONS);
  const next = all[all.indexOf(brief.floors) + 1];
  return [
    own.drawing && change('Leave out the drawing room', { drawing: false }),
    own.pooja && change('Leave out the pooja room', { pooja: false }),
    own.parking !== 'bike' && change('Park bikes only, no car', { parking: 'bike' }),
    getAllowedBhks(brief.floors).includes(own.bhk - 1) && change(`Plan ${own.bhk - 1} bedrooms instead of ${own.bhk}`, { bhk: own.bhk - 1 }),
    next && getAllowedBhks(next).includes(own.bhk) && change(`Build one more floor (${next}) with the same bedrooms`, {}, next),
    // Two together, where one is not enough.
    own.parking !== 'bike' && own.drawing && change('Park bikes only, and leave out the drawing room', { parking: 'bike', drawing: false }),
    own.parking !== 'bike' && next && getAllowedBhks(next).includes(own.bhk) && change(`Park bikes only, and build one more floor (${next})`, { parking: 'bike' }, next),
    own.parking !== 'bike' && getAllowedBhks(brief.floors).includes(own.bhk - 1) && change(`Park bikes only, and plan ${own.bhk - 1} bedrooms`, { parking: 'bike', drawing: false, bhk: own.bhk - 1 }),
  ].filter(Boolean);
}

function suggest(brief) {
  const end = Date.now() + MOST_TRIED;
  const out = [];
  for (const e of easier(brief)) {
    if (out.length >= 3 || Date.now() > end) break;
    if (generateFloorPlans(studioInput(e.brief)).feasible) out.push(e);
  }
  return out;
}

/** @returns the same as `planHouse`; `input` and `result` are what the studio saves */
export function planStudioHouse(brief, most) {
  const input = studioInput(brief);
  const result = generateFloorPlans(input);
  if (!result.feasible) {
    return { ok: false, options: [], reasons: result.infeasibility?.conflicts || result.validationErrors.map((e) => e.message), suggestions: suggest(brief) };
  }
  const options = result.candidates.slice(0, most).map((candidate) => ({ input, candidate, problems: [], facts: factsOf(candidate, brief) }));
  return { ok: true, options, result, reasons: [], suggestions: [] };
}
