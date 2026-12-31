/** A plan that someone shared: to look at and to walk through, not to change. */
import { formatDims } from '../engine/config/units.js';
import { renderFloorPlanSvg } from '../renderer/svgPlanRenderer.js';
import { esc, toast } from './kit.js';
import { unpackPlan } from './shareLink.js';

const $ = (id) => document.getElementById(id);
const FLOORS = { G: 'one floor', 'G+1': 'two floors', 'G+2': 'three floors' };

async function draw({ input, option }) {
  if (input.design) {
    const { buildCustomPlan } = await import('../engine/custom/plan.js');
    const { candidate, canBuild } = buildCustomPlan(input.design, input);
    return { candidate, canBuild };
  }
  const { makePlans } = await import('../ui/planMaker.js');
  const { candidates = [], feasible } = await makePlans(input);
  return feasible ? { candidate: candidates[option] || candidates[0], canBuild: true } : {};
}

function notThere() {
  $('planTitle').textContent = 'This link does not hold a plan';
  $('planAbout').textContent = 'Part of the link may be missing. Ask for it again and open it from the message itself.';
  $('planSheet').hidden = true;
}

const viewerLook = () => new Promise((done, failed) => {
  document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/src/viewer3d/viewer3d.css', onload: done, onerror: failed }));
});

async function start() {
  const plan = await unpackPlan(location.hash.slice(1));
  const { candidate, canBuild } = plan ? await draw(plan) : {};
  if (!candidate) return notThere();
  const { unit, facing, floors, bhk } = plan.input;
  const { plotWidth, plotLength } = candidate.plotGeom;
  $('planTitle').textContent = `${bhk ? `${bhk} bedroom house` : 'House'} on a ${formatDims(plotWidth, plotLength, unit)} plot`;
  $('planAbout').textContent = `Road on the ${facing} side, ${FLOORS[floors]}`;

  const show = (i) => {
    $('planSheet').innerHTML = renderFloorPlanSvg(candidate, i, { unit });
    for (const b of $('planFloors').children) b.setAttribute('aria-pressed', String(Number(b.dataset.floor) === i));
  };
  if (candidate.floors.length > 1) {
    $('planFloors').innerHTML = candidate.floors.map((f, i) => `<button type="button" data-floor="${i}">${esc(f.floorName)}</button>`).join('');
    $('planFloors').hidden = false;
    $('planFloors').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) show(Number(b.dataset.floor));
    });
  }
  show(0);
  if (!canBuild) return undefined;

  $('planDo').hidden = false;
  let viewer = null;
  $('openHouse').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    try {
      if (!viewer) {
        const [{ Viewer3DModal }] = await Promise.all([import('../viewer3d/viewerUI.js'), viewerLook()]);
        viewer = new Viewer3DModal();
      }
      viewer.open(candidate, unit);
    } catch {
      toast('The 3D view could not be loaded. Check your connection and try again.', { bad: true });
    }
    button.disabled = false;
    button.removeAttribute('aria-busy');
  });
  return undefined;
}

addEventListener('hashchange', () => location.reload());
start().catch(notThere).finally(() => $('shared').removeAttribute('aria-busy'));
