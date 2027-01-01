/** The plans side by side, or why there is none and what would help. */

import { lakhs } from '../../engine/costEstimator.js';
import { renderFloorPlanSvg } from '../../renderer/svgPlanRenderer.js';
import { esc } from '../kit.js';

const n = (v) => Math.round(v).toLocaleString('en-IN');
const FLOOR = ['ground floor', 'first floor', 'second floor'];

const concept = '<p class="say ph-concept"><b>These are concept plans.</b> Have a qualified architect and a structural engineer check them, and get them approved by your local office, before you build.</p>';

const ROWS = [
  ['Built-up area', (f) => `${n(f.builtUp)} sq ft`],
  ['Cost, standard finish', (f) => `About ${lakhs(f.cost)}`],
  ['Against your budget', (f) => (f.overBudget === null ? null : f.overBudget ? `${lakhs(f.overBudget)} over` : 'Within it')],
  ['Hall space', (f) => `${n(f.hallArea)} sq ft`],
  ['Bedroom space', (f) => `${n(f.bedroomArea)} sq ft`],
  ['Open ground', (f) => `${n(f.openGround)} sq ft`],
  ['Vastu points to check', (f) => (f.vastu.length ? String(f.vastu.length) : 'None')],
  ['Main door', (f) => (f.hasSideDoor ? 'In the narrow side gap' : null)],
  ['Car', (f) => ({ 'car in front': 'In front of the house', 'car beside the house': 'Beside the house', 'hall beside the car': 'Beside the hall' })[f.parking] || null],
];

export function plansHtml({ options, notes }, floor) {
  const floors = options[0].candidate.floors;
  return `<div class="ph-out-head"><h2 tabindex="-1">${options.length > 1 ? `${options.length} plans for your plot` : 'A plan for your plot'}</h2>
    <button class="btn btn-quiet" type="button" data-back>Change my answers</button></div>
  ${floors.length > 1 ? `<div class="shared-floors" role="group" aria-label="Floor">${floors.map((f, i) => `<button type="button" data-floor="${i}" aria-pressed="${i === floor}">${esc(f.floorName)}</button>`).join('')}</div>` : ''}
  <div class="ph-plans" data-count="${options.length}">${options.map((o, i) => `
    <article class="ph-plan"><h3>Plan ${i + 1}</h3>
      <ul class="ph-marks">${o.highlights.slice(0, 3).map((h) => `<li>${esc(h)}</li>`).join('')}</ul>
      <button class="ph-sheet" type="button" data-big="${i}" aria-label="Plan ${i + 1}: see it larger">${sheet(o, floor)}</button>
      <div class="ph-do"><button class="btn btn-main" type="button" data-save="${i}">Save and edit</button><button class="btn btn-quiet" type="button" data-3d="${i}">See in 3D</button></div>
      <dl>${ROWS.map(([name, of]) => [name, of(o.facts)]).filter(([, v]) => v !== null).map(([name, v]) => `<div><dt>${name}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
      <div>${o.facts.homes.length > 1 && o.facts.homes[0].unit ? `<details><summary>${o.facts.homes.length} homes</summary><ul>${o.facts.homes.map((h) => `<li>${esc(h.name)}, ${FLOOR[h.floor]}: ${n(h.area)} sq ft inside</li>`).join('')}</ul></details>` : ''}
      ${o.facts.vastu.length ? `<details><summary>Vastu points</summary><ul>${o.facts.vastu.map((v) => `<li>${esc(v)}</li>`).join('')}</ul></details>` : ''}</div>
    </article>`).join('')}</div>
  ${notes.length ? `<section class="ph-notes"><h3>For your architect</h3><ul>${notes.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></section>` : ''}
  ${concept}`;
}

export const sheet = (o, floor) => renderFloorPlanSvg(o.candidate, floor, { unit: 'ft', showFurniture: true });

export const noPlanHtml = ({ reasons, suggestions }) => `
  <div class="ph-out-head"><h2 tabindex="-1">This house does not fit your plot yet</h2><button class="btn btn-quiet" type="button" data-back>Change my answers</button></div>
  <ul class="ph-why">${reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
  ${suggestions.length ? `<section class="ph-tips"><h3>Any one of these makes it fit</h3><p class="muted">We tried each of them with the rest of your answers.</p><ul>${suggestions.map((s, i) => `<li><span>${esc(s.text)}</span><button class="btn btn-main btn-small" type="button" data-tip="${i}">Plan it this way</button></li>`).join('')}</ul></section>`
    : '<p>Leaving out one thing is not enough here. Try fewer rooms, another floor, or no car.</p>'}`;

export const waitHtml = `<div class="ph-wait" role="status"><div class="ph-build" aria-hidden="true"><i></i><i></i><i></i><i></i></div><h2 tabindex="-1">Placing your rooms</h2><p>We try many layouts on your plot and keep only the ones that work. This can take a few seconds.</p><button class="btn btn-quiet" type="button" data-stop>Stop</button></div>`;
