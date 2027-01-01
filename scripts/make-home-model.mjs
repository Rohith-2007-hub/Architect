/**
 * Makes assets/site/house.json, the small model behind the website's live 3D house.
 * It is one real plan from our own engine, turned into boxes by the same code that animates
 * construction in the design studio. Run again after changing either: node scripts/make-home-model.mjs
 */
import fs from 'node:fs';
import { generateFloorPlans } from '../src/engine/floorPlanEngine.js';
import { adaptFloorPlanTo3D } from '../src/viewer3d/floorPlanDataAdapter.js';
import { MOTION, buildConstructionModel } from '../src/viewer3d/construction/constructionModel.js';
import { createWindows } from '../src/viewer3d/construction/constructionTimeline.js';

/** Tones after the studio's own (0 plaster to 5 set-out slab). */
const TONE = { INK: 6, FLOOR: 7, WOOD: 8, CLOTH: 9, WHITE: 10, METAL: 11, LEAF: 12, RAIL_GLASS: 13 };

const plan = generateFloorPlans({
  unit: 'ft', plotWidth: 40, plotLength: 60, facing: 'east', buildingType: 'individual',
  floors: 'G+1', bhk: 4, parking: 'single_car', hasPooja: true, hasDrawing: false,
}).candidates[0];
const scene = adaptFloorPlanTo3D(plan);
const w = createWindows(scene.floors.length);
const model = buildConstructionModel(scene, w);

const slabTop = (i) => scene.floors[i].baseElevM;
const roofFrom = slabTop(1) + 2.8;
/** Which layer of the pulled-apart house a part belongs to: 0 ground, 1 first floor, 2 roof. */
const levelOf = (y) => (y >= roofFrom ? 2 : y >= slabTop(1) - 0.2 ? 1 : 0);

/** The steel steps stay with the floor that they start from. */
const isOnSteps = ({ x0, x1, z0, z1 }) => [scene.roofSteps?.bounds, scene.roofSteps?.platform].some((r) => r && x0 > r.minXM - 0.02 && x1 < r.maxXM + 0.02 && z0 > r.minZM - 0.02 && z1 < r.maxZM + 0.02);
const boxes = model.boxes.map((b) => ({
  ...b,
  tone: b.isRailing && b.tone === 4 ? TONE.RAIL_GLASS : b.tone,
  level: isOnSteps(b) && b.y0 < roofFrom + 0.7 ? 1 : levelOf(b.y0),
}));
const edges = model.edges.map((e) => ({ ...e, level: levelOf(Math.min(e.a[1], e.b[1])) }));

const add = (x0, x1, y0, y1, z0, z1, tone, start, dur, level, motion = MOTION.RISE) =>
  boxes.push({ x0, x1, y0, y1, z0, z1, tone, start, dur, motion, base: y0, height: y1 - y0, level });

/* The plan itself: thin strokes that are drawn one after another, then rise with the slab. */
const INK = 0.055;
const strokes = [];
const stroke = (ax, az, bx, bz, t = INK) => strokes.push([ax, az, bx, bz, t]);
const p = scene.plot.bounds;
for (const [a, b, c, d] of [
  [p.minXM, p.minZM, p.maxXM, p.minZM], [p.maxXM, p.minZM, p.maxXM, p.maxZM],
  [p.maxXM, p.maxZM, p.minXM, p.maxZM], [p.minXM, p.maxZM, p.minXM, p.minZM],
]) stroke(a, b, c, d, 0.09);
for (const r of model.rooms) {
  stroke(r.x0, r.z0, r.x1, r.z0);
  stroke(r.x1, r.z0, r.x1, r.z1);
  stroke(r.x1, r.z1, r.x0, r.z1);
  stroke(r.x0, r.z1, r.x0, r.z0);
}
const outside = new Set([0, 1, 2, 3]);
const envelope = scene.envelope.outerBounds;
strokes.forEach(([ax, az, bx, bz, t], i) => {
  const flat = Math.abs(az - bz) < 1e-6;
  const box = flat
    ? [Math.min(ax, bx) - t / 2, Math.max(ax, bx) + t / 2, 0, 0, az - t / 2, az + t / 2]
    : [ax - t / 2, ax + t / 2, 0, 0, Math.min(az, bz) - t / 2, Math.max(az, bz) + t / 2];
  const start = outside.has(i) ? i * 0.35 : 1.2 + ((i - 4) / (strokes.length - 4)) * 2.4;
  // The plot's own outline is a little thicker and stays on the ground.
  add(box[0], box[1], 0.012, outside.has(i) ? 0.046 : 0.028, box[4], box[5], TONE.INK, start, 0.7, 0, flat ? MOTION.GROW_X : MOTION.GROW_Z);
});

/* Floors and furniture, seen when the house is pulled apart. */
const HIGH = { wardrobe: 2.1, tv_unit: 0.5, coffee_table: 0.38, side_table: 0.5, washer: 0.85, fridge: 1.7, altar: 1.1, counter: 0.86, basin: 0.8, wc: 0.42, shower: 0.06, sink: 0.9, stove: 0.92 };
const TONES = { wardrobe: TONE.WOOD, tv_unit: TONE.WOOD, coffee_table: TONE.WOOD, side_table: TONE.WOOD, altar: TONE.WOOD, counter: TONE.WHITE, washer: TONE.WHITE, fridge: TONE.METAL, stove: TONE.METAL, sink: TONE.METAL, basin: TONE.WHITE, wc: TONE.WHITE, shower: TONE.WHITE };
const at = w.openings.start;
scene.floors.forEach((floor, i) => {
  const y = slabTop(i) + 0.002;
  for (const part of floor.parts) {
    if (part.type === 'open_terrace') continue;
    const r = part.bounds;
    const wet = /bath|kitchen|utility/.test(part.type);
    add(r.minXM, r.maxXM, y, y + 0.02, r.minZM, r.maxZM, wet ? TONE.WHITE : TONE.FLOOR, at, 1, i);
    for (const f of part.furniture || []) {
      const { minXM: x0, maxXM: x1, minZM: z0, maxZM: z1 } = f.bounds;
      const s = y + 0.02;
      const side = f.side || 'north';
      /** A strip along the side the piece stands against, for headboards and sofa backs. */
      const back = (d) => ({ east: [x1 - d, x1, z0, z1], west: [x0, x0 + d, z0, z1], north: [x0, x1, z0, z0 + d], south: [x0, x1, z1 - d, z1] })[side];
      const put = (a, y0, y1, tone) => add(a[0], a[1], s + y0, s + y1, a[2], a[3], tone, at + 1, 1.2, i);
      if (f.kind === 'bed') {
        put([x0, x1, z0, z1], 0, 0.28, TONE.WOOD);
        put([x0 + 0.05, x1 - 0.05, z0 + 0.05, z1 - 0.05], 0.28, 0.52, TONE.CLOTH);
        put(back(0.5), 0.52, 0.62, TONE.WHITE);
        put(back(0.08), 0, 1.0, TONE.WOOD);
      } else if (f.kind === 'sofa') {
        put([x0, x1, z0, z1], 0, 0.42, TONE.CLOTH);
        put(back(0.22), 0.42, 0.82, TONE.CLOTH);
      } else if (f.kind === 'dining_table') {
        const m = 0.32;
        put([x0 + m, x1 - m, z0 + m, z1 - m], 0.7, 0.76, TONE.WOOD);
        put([x0 + m + 0.15, x1 - m - 0.15, z0 + m + 0.15, z1 - m - 0.15], 0, 0.7, TONE.WOOD);
        for (const cx of [x0 + (x1 - x0) * 0.33, x0 + (x1 - x0) * 0.67]) {
          for (const cz of [z0 + 0.14, z1 - 0.14]) put([cx - 0.18, cx + 0.18, cz - 0.13, cz + 0.13], 0, 0.5, TONE.CLOTH);
        }
      } else put([x0, x1, z0, z1], 0, HIGH[f.kind] ?? 0.6, TONES[f.kind] ?? TONE.WOOD);
    }
  }
});

const cm = (n) => Math.round(n * 100);
const house = {
  total: w.total,
  storey: scene.floors[0].floorToFloorM,
  slab: slabTop(0),
  slabAt: [w.foundation.start + 0.25, 2.3],
  plot: [p.minXM, p.maxXM, p.minZM, p.maxZM],
  house: [envelope.minXM, envelope.maxXM, envelope.minZM, envelope.maxZM],
  car: scene.parking.vehicles[0].bounds,
  boxes: boxes.flatMap((b) => [b.x0, b.x1, b.y0, b.y1, b.z0, b.z1, b.start, b.dur, b.base, b.height].map(cm).concat(b.tone, b.motion, b.level)),
  edges: edges.flatMap((e) => [...e.a, ...e.b, e.minY, e.start, e.dur, e.base, e.height, e.cx, e.cz].map(cm).concat(e.motion, e.level)),
};
fs.writeFileSync(new URL('../assets/site/house.json', import.meta.url), JSON.stringify(house));

/* The same plan as one flat drawing, for quiet backgrounds and browsers without 3D. */
const line = ([ax, az, bx, bz]) => `M${(ax * 10).toFixed(0)} ${(az * 10).toFixed(0)}L${(bx * 10).toFixed(0)} ${(bz * 10).toFixed(0)}`;
fs.writeFileSync(
  new URL('../assets/site/plan-lines.svg', import.meta.url),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-96 -66 192 132" fill="none" stroke="#5b83a5" stroke-width=".55" stroke-linecap="round"><style>path{stroke-dasharray:1;animation:d 7s ease-in-out both}@keyframes d{from{stroke-dashoffset:1}}@media (prefers-reduced-motion:reduce){path{animation:none}}</style>${strokes
    .map((s, i) => `<path pathLength="1" d="${line(s)}" style="animation-delay:${(i * 0.09).toFixed(2)}s"/>`)
    .join('')}</svg>`
);
console.log(`${boxes.length} parts, ${edges.length} edges, ${strokes.length} strokes`);
