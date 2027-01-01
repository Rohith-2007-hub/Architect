/**
 * Keeps the open design saved in the signed-in person's account.
 *
 * Every newly drawn plan becomes a version of the project; changing the option or floor on
 * show only updates the current version. Without accounts (the bare engine) it does nothing.
 */

import { PLAN_SHEET, renderFloorPlanSvg } from '../renderer/svgPlanRenderer.js';
import { api, ask, esc, goToLogin, toast, when } from '../web/kit.js';
import { svgMarkupToCanvas } from './exportUtils.js';

const RETRY_SEC = [5, 15, 45];

/** The picture of a project on its card. */
export async function savePicture(projectId, v, candidate) {
  // Only the plot itself: margins, road and title would leave a tiny house on the card.
  const { plotWidth, plotLength } = candidate.plotGeom;
  const [w, h] = [plotWidth * PLAN_SHEET.scale, plotLength * PLAN_SHEET.scale];
  const svg = renderFloorPlanSvg(candidate, 0, { showFurniture: true, showDimensions: false })
    .replace(/viewBox="[^"]+" width="[^"]+" height="[^"]+"/, `viewBox="${PLAN_SHEET.padLeft} ${PLAN_SHEET.padTop} ${w} ${h}" width="${w}" height="${h}"`);
  const canvas = await svgMarkupToCanvas(svg, 900);
  const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.85));
  await api(`/api/projects/${projectId}/plans/${v}/image`, { method: 'PUT', body: blob });
}

export function initProjectSession({ getView, restore }) {
  const here = location.pathname;
  const on = here === '/studio' || here === '/design';
  const els = {
    bar: document.getElementById('projectBar'),
    name: document.getElementById('projectName'),
    state: document.getElementById('saveState'),
    retry: document.getElementById('btnSaveAgain'),
    versions: document.getElementById('btnVersions'),
  };
  let id = on ? new URLSearchParams(location.search).get('project') : null;
  let version = 0;
  let name = '';
  let pending = null; // the newest plan that is not saved yet
  let lastDrawn = null; // the plan on screen, saved or not
  let viewDirty = false;
  let working = null;
  let failures = 0;
  let timer = null;

  function tell(kind, text) {
    els.state.dataset.kind = kind;
    els.state.textContent = text;
    els.retry.hidden = kind !== 'bad';
  }

  const autoName = (i) =>
    `${i.plotWidth}×${i.plotLength} ${i.unit === 'ft' ? '' : `${i.unit} `}${i.facing[0].toUpperCase()}${i.facing.slice(1)}${i.bhk ? ` ${i.bhk} BHK` : ''}${i.design ? ', my design' : ''}`;

  function setName(next) {
    name = next;
    els.name.value = next;
    document.title = `${next || 'Design studio'} | PlanMyHome`;
  }

  async function saveAll() {
    while (pending || viewDirty) {
      if (!id) {
        const typed = name;
        const r = await api('/api/projects', { method: 'POST', body: { name: typed || autoName(pending.input) } });
        id = r.project.id;
        if (name === typed) setName(r.project.name);
        else await api(`/api/projects/${id}`, { method: 'PATCH', body: { name } }); // renamed while it was being made
        history.replaceState(null, '', `${here}?project=${id}`);
        els.versions.hidden = false;
      }
      const view = getView();
      if (pending) {
        const job = pending;
        viewDirty = false; // a choice made from here on is saved after this
        const r = await api(`/api/projects/${id}/plans`, { method: 'POST', body: { plan: job, option: view.option, floor: view.floor } });
        version = r.version;
        if (pending === job) pending = null;
        // A missing thumbnail is not worth calling the plan unsaved.
        await savePicture(id, version, job.result.candidates[view.option] || job.result.candidates[0]).catch(() => {});
      } else {
        viewDirty = false;
        try {
          await api(`/api/projects/${id}/plans/${version}`, { method: 'PATCH', body: view });
        } catch (err) {
          viewDirty = true;
          throw err;
        }
      }
    }
  }

  /** Saves whatever is waiting. Resolves true when everything is stored. */
  function save() {
    clearTimeout(timer);
    if (!on || (!pending && !viewDirty)) return working || Promise.resolve(true);
    working ||= (async () => {
      tell('busy', 'Saving…');
      try {
        await saveAll();
        failures = 0;
        tell('ok', 'Saved');
        return true;
      } catch (err) {
        if (err.status === 401) {
          tell('bad', 'Not saved: you are logged out');
          const back = await ask({ title: 'Please log in again', text: 'Your session has ended and your latest change is not saved yet. Log in on a new tab, then press “Save again” here.', confirm: 'Open login' });
          if (back) window.open('/login', '_blank', 'noopener');
          return false;
        }
        if (err.status === 404 && id) {
          // Deleted in another tab or on another device: the drawing here can still be kept.
          id = null;
          version = 0;
          viewDirty = false;
          pending ||= lastDrawn;
          tell('bad', 'This project was deleted. “Save again” keeps it as a new one');
          return false;
        }
        const final = (err.status >= 400 && err.status < 500 && err.status !== 429) || failures >= RETRY_SEC.length;
        tell('bad', final ? `Not saved. ${err.message}` : 'Not saved yet. Trying again…');
        if (!final) timer = setTimeout(save, RETRY_SEC[failures++] * 1000);
        return false;
      } finally {
        working = null;
      }
    })();
    return working;
  }

  async function open(wantedVersion = null) {
    const r = await api(`/api/projects/${id}${wantedVersion ? `?version=${wantedVersion}` : ''}`);
    if (!wantedVersion) {
      setName(r.project.name);
      els.versions.hidden = false;
    }
    return r.plan;
  }

  async function showVersions() {
    if (!(await save())) return;
    const box = document.createElement('dialog');
    box.className = 'box versions';
    box.setAttribute('aria-labelledby', 'versionsTitle');
    box.innerHTML = '<h2 id="versionsTitle">Earlier versions</h2><p>Every plan you draw is kept here, up to the newest 20.</p><div class="version-list"><div class="wait" style="height:90px"></div></div><div class="box-actions"><button class="btn btn-quiet" type="button" data-close>Close</button></div>';
    document.body.append(box);
    box.addEventListener('close', () => box.remove());
    box.querySelector('[data-close]').addEventListener('click', () => box.close());
    box.showModal();
    const list = box.querySelector('.version-list');
    try {
      const { versions } = await api(`/api/projects/${id}/plans`);
      list.innerHTML = versions.length
        ? versions.map((v) => `<div class="version">${v.imageUrl ? `<img src="${esc(v.imageUrl)}" alt="" loading="lazy">` : '<span></span>'}
            <span>Version ${v.version}<small>${esc(when(v.createdAt))}</small></span>
            ${v.version === version ? '<b>Open now</b>' : `<button class="btn btn-quiet" type="button" data-version="${v.version}">Bring back</button>`}</div>`).join('')
        : '<p>No plans drawn yet.</p>';
    } catch (err) {
      list.textContent = err.message;
    }
    list.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-version]');
      if (!b || b.disabled) return;
      b.disabled = true;
      try {
        const plan = await open(Number(b.dataset.version));
        box.close();
        restore(plan);
        planDrawn({ input: plan.input, result: plan.result });
        toast(`Version ${b.dataset.version} is back, saved as the newest one.`);
      } catch (err) {
        b.disabled = false;
        list.prepend(Object.assign(document.createElement('p'), { textContent: err.message, className: 'box-error' }));
      }
    });
  }

  /** `later`: wait this many milliseconds for more changes before saving. */
  function planDrawn({ input, result }, later = 0) {
    if (!on) return;
    if (!result?.feasible) {
      tell(id ? 'ok' : '', id ? 'Your last plan that fits is saved' : '');
      return;
    }
    pending = { input, result };
    lastDrawn = pending;
    failures = 0;
    if (later) {
      if (!working) tell('', 'Not saved yet');
      clearTimeout(timer);
      timer = setTimeout(save, later);
    } else save();
  }

  if (on) {
    document.body.classList.add('in-account');
    els.bar.hidden = false;
    tell('', id ? 'Opening…' : 'Saves by itself once you draw');
    els.retry.addEventListener('click', () => {
      failures = 0;
      save();
    });
    els.versions.addEventListener('click', showVersions);
    els.name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') els.name.blur();
    });
    els.name.addEventListener('change', async () => {
      const next = els.name.value.trim();
      if (!next) {
        setName(name);
        return;
      }
      const before = name;
      setName(next);
      if (!id) return;
      try {
        await api(`/api/projects/${id}`, { method: 'PATCH', body: { name: next } });
        toast('Project renamed.');
      } catch (err) {
        setName(before);
        if (err.status === 401) goToLogin();
        else toast(err.message, { bad: true });
      }
    });
    window.addEventListener('online', () => {
      failures = 0;
      save();
    });
    window.addEventListener('beforeunload', (e) => {
      if (pending || viewDirty) e.preventDefault();
    });
  }

  return {
    /** The saved plan to show first, or null to begin with a fresh one. */
    async start() {
      if (!on || !id) return null;
      try {
        const plan = await open();
        // Houses drawn by hand open in their own workspace, and generated plans in the studio.
        const home = plan?.input.design ? '/design' : '/studio';
        if (plan && home !== here) {
          location.replace(`${home}?project=${id}`);
          return new Promise(() => {});
        }
        version = plan?.version || 0;
        if (plan) lastDrawn = { input: plan.input, result: plan.result };
        tell(plan ? 'ok' : '', plan ? 'Saved' : 'Saves by itself once you draw');
        return plan;
      } catch (err) {
        if (err.status === 401) goToLogin();
        else {
          const missing = err.status === 404;
          tell('', '');
          await ask({ title: missing ? 'Project not found' : 'This project did not open', text: missing ? 'It may have been deleted, or it belongs to another account.' : err.message, confirm: 'Go to My projects' });
          location.assign('/projects');
        }
        return new Promise(() => {}); // the page is leaving; do not draw something else over it
      }
    },
    planDrawn,
    save,
    viewChanged() {
      if (!on || (!version && !working)) return; // nothing saved yet, nor being saved
      viewDirty = true;
      clearTimeout(timer);
      timer = setTimeout(save, 700);
    },
    /** For 3D: make sure the plan is stored, then say which project the house belongs to. */
    async projectForModel(plan) {
      if (!on) return null;
      if (!version && !pending) planDrawn(plan);
      await save();
      return id;
    },
  };
}
