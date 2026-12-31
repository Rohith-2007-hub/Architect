/** Draws the pictures of the ready-made plans: node scripts/make-ready-plans.mjs [id…] */
import fs from 'node:fs';
import { generateFloorPlans } from '../src/engine/floorPlanEngine.js';
import { PLAN_SHEET, renderFloorPlanSvg } from '../src/renderer/svgPlanRenderer.js';
import { READY_PLANS } from '../src/web/readyPlans.js';

const dir = new URL('../assets/site/plans/', import.meta.url);
fs.mkdirSync(dir, { recursive: true });
const wanted = process.argv.slice(2);
for (const { id, option, input } of READY_PLANS.filter((p) => !wanted.length || wanted.includes(p.id))) {
  const { candidates } = generateFloorPlans(input);
  const c = candidates[option];
  const [w, h] = [c.plotGeom.plotWidth * PLAN_SHEET.scale, c.plotGeom.plotLength * PLAN_SHEET.scale];
  const svg = renderFloorPlanSvg(c, 0, { showDimensions: false })
    .replace(/viewBox="[^"]+" width="[^"]+" height="[^"]+"/, `viewBox="${PLAN_SHEET.padLeft} ${PLAN_SHEET.padTop} ${w} ${h}" width="${w}" height="${h}"`);
  fs.writeFileSync(new URL(`${id}.svg`, dir), svg);
  console.log(id, 'scores', candidates.map((x) => x.scores.overall).join(' '), 'vastu', candidates.map((x) => x.scores.vastu).join(' '), 'shown', option + 1);
}
