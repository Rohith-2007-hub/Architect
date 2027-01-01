/** Project cards with open, rename and delete, used by the dashboard and My projects. */
import { api, ask, esc, floorsText, plotSize, toast, when } from './kit.js';

const STATES = {
  draft: ['Not drawn yet', ''],
  planned: ['Plan saved', ''],
  generating: ['Building the 3D house…', ' is-building'],
  model_ready: ['3D house ready', ''],
  model_failed: ['Plan saved', ''], // the browser builds the house itself when the server could not
};

const openUrl = (p) => `/studio?project=${p.id}`;

/** The whole card opens the project's plan. The house picture sits on the plan once it is built. */
function card(p) {
  const [state, tone] = STATES[p.status] || STATES.draft;
  const facts = [plotSize(p), floorsText(p.floors), p.bhk ? `${p.bhk} BHK` : ''].filter(Boolean).join(', ');
  const plan = p.planImageUrl ? `<img class="plan" src="${esc(p.planImageUrl)}" alt="" loading="lazy">` : '';
  const house = p.model?.previewUrl ? `<img class="house" src="${esc(p.model.previewUrl)}" alt="" loading="lazy">` : '';
  return `<li class="project" data-id="${p.id}">
    <div class="project-pic">${plan + house || '<div class="no-pic"><span>No plan yet</span></div>'}</div>
    <div class="project-body">
      <h3><a class="project-open" href="${openUrl(p)}">${esc(p.name)}</a></h3>
      <span>${esc(facts || 'Plot not entered yet')}</span>
      <span class="project-state${tone}">${state}</span>
      <span class="muted">Changed ${esc(when(p.updatedAt))}</span>
      <div class="project-do">
        <button type="button" data-rename>Rename<span class="sr"> ${esc(p.name)}</span></button>
        <button class="is-bad" type="button" data-delete>Delete<span class="sr"> ${esc(p.name)}</span></button>
      </div>
    </div>
  </li>`;
}

export function drawWaiting(el, n = 4) {
  el.innerHTML = `<ul class="projects" aria-label="Loading">${'<li class="project"><div class="project-pic wait"></div><div class="project-body"><div class="wait" style="height:22px;width:70%"></div><div class="wait" style="height:16px"></div><div class="wait" style="height:40px;margin-top:10px"></div></div></li>'.repeat(n)}</ul>`;
}

export function drawFailed(el, err, retry) {
  el.innerHTML = `<div class="empty"><h3>Your projects did not load</h3><p>${esc(err.message)}</p><button class="btn btn-quiet" type="button">Try again</button></div>`;
  el.querySelector('button').addEventListener('click', retry);
}

export function drawEmpty(el) {
  el.innerHTML = '<div class="empty"><img src="/assets/site/plan-lines.svg?v=2" alt=""><h3>No projects yet</h3><p>Draw your first plan and it will be saved here by itself.</p><a class="btn btn-main" href="/studio">Draw my first plan</a></div>';
}

export function drawCards(el, list) {
  el.innerHTML = `<ul class="projects">${list.map(card).join('')}</ul>`;
}

/** Rename and delete for every card inside `root`. `changed` is told after either one works. */
export function listen(root, getProjects, changed) {
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-rename], [data-delete]');
    const p = b && getProjects().find((x) => x.id === b.closest('[data-id]').dataset.id);
    if (!p) return;
    if ('rename' in b.dataset) {
      const name = await ask({
        title: 'Rename project',
        confirm: 'Rename',
        field: { label: 'Project name', value: p.name, empty: 'Enter a name.' },
        run: (value) => api(`/api/projects/${p.id}`, { method: 'PATCH', body: { name: value } }),
      });
      if (name) toast('Project renamed.');
      if (name) changed();
      return;
    }
    const gone = await ask({
      title: `Delete “${p.name}”?`,
      text: 'Its plans, earlier versions and 3D house will be deleted for good.',
      confirm: 'Delete project',
      danger: true,
      run: () => api(`/api/projects/${p.id}`, { method: 'DELETE' }),
    });
    if (gone) {
      toast('Project deleted.');
      changed();
    }
  });
}

export function listenNew() {
  for (const b of document.querySelectorAll('[data-new-project]')) {
    b.addEventListener('click', () => {
      ask({
        title: 'New project',
        confirm: 'Create project',
        field: { label: 'Project name', value: '', empty: 'Give your project a name.' },
        run: async (name) => {
          const r = await api('/api/projects', { method: 'POST', body: { name } });
          location.assign(openUrl(r.project));
        },
      });
    });
  }
}

/** Loads the list, and keeps looking while a 3D house is being built. */
export function keepLoaded({ waiting, failed, done }) {
  let timer = null;
  let shown = false;
  async function load() {
    clearTimeout(timer);
    if (!shown) waiting();
    try {
      const { projects } = await api('/api/projects');
      shown = true;
      done(projects);
      if (projects.some((p) => p.status === 'generating')) timer = setTimeout(load, 6000);
    } catch (err) {
      if (err.status === 401 || !shown) failed(err, load);
      else timer = setTimeout(load, 15000);
    }
  }
  load();
  return load;
}
