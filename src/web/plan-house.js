/** "Plan My House": four screens from the kind of house to plans that can be compared and edited. */

import { cleanBrief } from '../engine/planner/brief.js';
import { withBedrooms } from '../engine/planner/program.js';
import { api, goToLogin, showError, toast } from './kit.js';
import { makeHousePlans } from './planHouse/make.js';
import { noPlanHtml, plansHtml, sheet, waitHtml } from './planHouse/results.js';
import { plotSketch } from './planHouse/sketch.js';
import { fromBrief, keep, load, setCategory, settle } from './planHouse/state.js';
import { STEPS } from './planHouse/steps.js';

const $ = (id) => document.getElementById(id);
const [form, side, out, body, steps] = ['phForm', 'phSide', 'phOut', 'phBody', 'phSteps'].map($);
let { state, step } = load();
const LAST = STEPS.length - 1;
let made = null; // the plans on show
let floor = 0;
let running = null;
const saved = new Map(); // option number -> project, so that a second press does not save it twice

const errorsOf = (i) => cleanBrief(state).errors.filter((e) => e.step === STEPS[i].id);
/** The first step before `i` that still has something to put right. */
const firstWrong = (i) => STEPS.slice(0, i).findIndex((_, k) => errorsOf(k).length);

// --- Drawing the page ---

function drawSteps(now) {
  steps.innerHTML = [...STEPS.map((s) => s.short), 'Plans'].map((name, i) => `<li class="${i < now ? 'is-done' : ''}">${i < now
    ? `<button type="button" data-go="${i}"><i>${i + 1}</i>${name}</button>` : `<span${i === now ? ' aria-current="step"' : ''}><i>${i + 1}</i>${name}</span>`}</li>`).join('');
  steps.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
}

const drawSide = () => { side.innerHTML = plotSketch(state); };

function draw({ focus = null } = {}) {
  settle(state);
  const s = STEPS[step];
  body.hidden = false;
  out.hidden = true;
  form.innerHTML = `<h2 tabindex="-1">${s.title}</h2>${s.html(state)}<div class="ph-nav">${step ? '<button class="btn btn-quiet" type="button" data-prev>Back</button>' : '<span></span>'}<button class="btn btn-main btn-big" type="submit">${step === LAST ? 'Make my plans' : 'Next'}</button></div>`;
  drawSteps(step);
  drawSide();
  if (focus) form.querySelector(focus)?.focus();
}

function goTo(i, { isSilent = false } = {}) {
  step = Math.max(0, Math.min(LAST, i));
  keep(state, step);
  draw();
  if (isSilent) return;
  form.querySelector('h2').focus({ preventScroll: true });
  $('planHouse').scrollIntoView({ block: 'start' });
}

function showErrors(errors) {
  form.querySelectorAll('[data-err]').forEach((e) => { e.hidden = true; });
  form.querySelectorAll('[aria-invalid]').forEach((e) => e.removeAttribute('aria-invalid'));
  for (const { field, message } of errors) {
    const at = form.querySelector(`[data-err="${field}"]`);
    if (!at) {
      toast(message, { bad: true });
      continue;
    }
    at.textContent = message;
    at.hidden = false;
    at.closest('details')?.setAttribute('open', '');
    form.querySelector(`[data-field="${field}"]`)?.setAttribute('aria-invalid', 'true');
  }
  const first = form.querySelector('[aria-invalid="true"]') || form.querySelector('[data-err]:not([hidden])')?.closest('fieldset, .field, .ph-group, form')?.querySelector('input, select, button');
  first?.focus();
}

// --- Answers ---

form.addEventListener('input', (e) => {
  const f = e.target;
  const d = f.dataset;
  const at = (path) => path.split('.');
  let again = null; // what to draw the screen again for, and where to go on
  if ('category' in d) {
    setCategory(state, f.value);
    again = '[data-category]:checked';
  } else if (d.beds) {
    const [floorAt, i] = at(d.beds);
    const home = state.levels[floorAt].homes[i];
    home.rooms = withBedrooms(home.rooms, Number(f.value));
  } else if (d.room) {
    const [floorAt, i, key] = at(d.room);
    const home = state.levels[floorAt].homes[i];
    home.rooms = f.checked ? [...home.rooms, key] : home.rooms.filter((k) => k !== key);
  } else if (d.balcony) state.levels[d.balcony].balcony = f.checked;
  else if (d.k) {
    state[d.k] = f.type === 'checkbox' ? f.checked : f.type === 'number' && f.value !== '' ? Number(f.value) : f.value;
    if (d.k === 'floors') again = '[data-k="floors"]:checked';
  } else return undefined;
  f.removeAttribute('aria-invalid');
  const err = f.closest('.field, .ph-rooms, .ph-group')?.querySelector('[data-err]');
  if (err) err.hidden = true;
  if (again) settle(state);
  keep(state, step);
  return again ? draw({ focus: again }) : drawSide();
});

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const errors = errorsOf(step);
  if (errors.length) return showErrors(errors);
  if (step < LAST) return goTo(step + 1);
  const wrong = firstWrong(LAST);
  if (wrong < 0) return make(state);
  goTo(wrong);
  return showErrors(errorsOf(wrong));
});

$('planHouse').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return undefined;
  const d = b.dataset;
  if (d.go) {
    running?.abort();
    return goTo(Number(d.go));
  }
  if ('prev' in d) return goTo(step - 1);
  if ('back' in d) return goTo(LAST);
  if ('stop' in d) return running?.abort();
  if (d.add) {
    state.levels[d.add].homes.push({ rooms: withBedrooms(['hall', 'kitchen'], 1) });
    keep(state, step);
    return draw({ focus: `[data-beds="${d.add}.${state.levels[d.add].homes.length - 1}"]:checked` });
  }
  if (d.drop) {
    const [f, i] = d.drop.split('.');
    state.levels[f].homes.splice(i, 1);
    keep(state, step);
    return draw({ focus: `[data-add="${f}"]` });
  }
  if (d.tip) {
    state = fromBrief(state, made.suggestions[d.tip].brief);
    keep(state, step);
    return make(state);
  }
  if (d.floor) {
    floor = Number(d.floor);
    for (const x of out.querySelectorAll('[data-floor]')) x.setAttribute('aria-pressed', String(Number(x.dataset.floor) === floor));
    for (const x of out.querySelectorAll('[data-big]')) x.innerHTML = sheet(made.options[x.dataset.big], floor);
    return undefined;
  }
  if (d.big) return enlarge(Number(d.big));
  if (d.save) return save(Number(d.save), b);
  if (d['3d']) return walk(Number(d['3d']), b);
  return undefined;
});

// --- Plans ---

function show(html) {
  body.hidden = true;
  out.hidden = false;
  out.innerHTML = html;
  drawSteps(STEPS.length);
  out.querySelector('h2').focus({ preventScroll: true });
  $('planHouse').scrollIntoView({ block: 'start' });
}

async function make(brief) {
  running?.abort();
  const mine = running = new AbortController();
  saved.clear();
  show(waitHtml);
  try {
    const result = await makeHousePlans(brief, mine.signal);
    if (mine.signal.aborted) return;
    made = result;
    floor = 0;
    if (result.errors.length) {
      goTo(Math.max(0, STEPS.findIndex((s) => s.id === result.errors[0].step)));
      showErrors(result.errors);
    } else show(result.ok ? plansHtml(result, floor) : noPlanHtml(result));
  } catch (err) {
    if (running === mine && out.querySelector('[data-stop]')) goTo(LAST);
    if (err.name !== 'AbortError') toast('The plans could not be worked out. Change an answer and try again.', { bad: true });
  }
}

function enlarge(i) {
  const box = document.createElement('dialog');
  box.className = 'box ph-large';
  box.setAttribute('aria-label', `Plan ${i + 1}`);
  box.innerHTML = `<div>${sheet(made.options[i], floor)}</div><div class="box-actions"><button class="btn btn-quiet" type="button">Close</button></div>`;
  document.body.append(box);
  box.addEventListener('close', () => box.remove());
  box.addEventListener('click', (e) => (e.target === box || e.target.closest('button')) && box.close());
  box.showModal();
}

async function whileBusy(button, work) {
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    await work();
  } catch (err) {
    if (err.status === 401) goToLogin();
    else showError(err);
  }
  button.disabled = false;
  button.removeAttribute('aria-busy');
}

const nameOf = ({ plotWidth, plotLength, category, facing }, { input }) =>
  `${plotWidth}×${plotLength} ${facing[0].toUpperCase()}${facing.slice(1)} ${category === 'rental' ? 'rental house' : category === 'duplex' ? `${input.bhk} BHK duplex` : `${input.bhk} BHK house`}`;

const save = (i, button) => whileBusy(button, async () => {
  const o = made.options[i];
  if (!saved.has(i)) saved.set(i, { id: (await api('/api/projects', { method: 'POST', body: { name: nameOf(made.brief, o) } })).project.id });
  const project = saved.get(i);
  if (!project.version) {
    const plan = { input: o.input, result: { ok: true, feasible: true, candidates: [o.candidate] } };
    project.version = (await api(`/api/projects/${project.id}/plans`, { method: 'POST', body: { plan, option: 0, floor: 0 } })).version;
    // A missing picture on the card is not worth stopping for.
    await import('../ui/projectSession.js').then((m) => m.savePicture(project.id, project.version, o.candidate)).catch(() => {});
  }
  location.href = `/design?project=${project.id}`;
});

let viewer = null;
const walk = (i, button) => whileBusy(button, async () => {
  try {
    if (!viewer) {
      const look = new Promise((done, failed) => {
        document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/src/viewer3d/viewer3d.css', onload: done, onerror: failed }));
      });
      const [{ Viewer3DModal }] = await Promise.all([import('../viewer3d/viewerUI.js'), look]);
      viewer = new Viewer3DModal();
    }
    viewer.open(made.options[i].candidate, 'ft');
  } catch {
    toast('The 3D view could not be loaded. Check your connection and try again.', { bad: true });
  }
});

const wrong = firstWrong(step);
goTo(wrong >= 0 ? wrong : step, { isSilent: true });
