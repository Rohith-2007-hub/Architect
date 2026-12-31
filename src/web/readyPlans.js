/**
 * Ready-made plans: three common plot sizes, each for an east, north and west road.
 * They are ordinary studio answers, so opening one draws it afresh and everything can be changed.
 * The pictures in assets/site/plans are made by scripts/make-ready-plans.mjs.
 */
const SIZES = [
  { width: 30, length: 40, floors: 'G+1', bhk: 3, parking: 'bike' },
  { width: 30, length: 50, floors: 'G+1', bhk: 3, parking: 'single_car' },
  { width: 40, length: 60, floors: 'G+1', bhk: 4, parking: 'single_car' },
];
/** Which of the drawn options is the best one for each plan. */
const BEST = { '30x50-east': 1, '30x50-west': 1, '40x60-east': 1 };

export const READY_PLANS = Object.freeze(SIZES.flatMap(({ width, length, ...house }) => ['east', 'north', 'west'].map((facing) => {
  const id = `${width}x${length}-${facing}`;
  return Object.freeze({
    id,
    option: BEST[id] || 0,
    input: Object.freeze({ unit: 'ft', plotWidth: width, plotLength: length, facing, buildingType: 'individual', ...house, hasPooja: true, hasDrawing: false }),
  });
})));

export const readyPlan = (id) => READY_PLANS.find((p) => p.id === id) || null;
