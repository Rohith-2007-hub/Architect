/** Plans from the background worker, or drawn on the page itself where a browser has no module workers. */

import { generateFloorPlans } from '../engine/floorPlanEngine.js';

const READY_WITHIN_MS = 8000;
const jobs = new Map();
let worker = null;
let usable = typeof Worker === 'function';
let lastId = 0;

const drawHere = (input) => new Promise((resolve, reject) => {
  // One painted frame first, so that the page can say that it is drawing.
  requestAnimationFrame(() => setTimeout(() => {
    try {
      resolve(generateFloorPlans(input));
    } catch (err) {
      reject(err);
    }
  }));
});

/** The worker cannot be used: draw what was asked of it here. */
function giveUp() {
  usable = false;
  worker?.terminate();
  worker = null;
  const open = [...jobs.values()];
  jobs.clear();
  for (const job of open) drawHere(job.input).then(job.resolve, job.reject);
}

function startWorker() {
  worker = new Worker(new URL('./planWorker.js', import.meta.url), { type: 'module' });
  const late = setTimeout(giveUp, READY_WITHIN_MS);
  worker.addEventListener('error', () => {
    clearTimeout(late);
    giveUp();
  });
  worker.addEventListener('message', ({ data }) => {
    clearTimeout(late);
    const job = jobs.get(data.id);
    if (!job) return;
    jobs.delete(data.id);
    if (data.error) job.reject(new Error(data.error));
    else job.resolve(data.result);
  });
}

export function makePlans(input) {
  if (!usable) return drawHere(input);
  try {
    if (!worker) startWorker();
  } catch {
    usable = false;
    return drawHere(input);
  }
  return new Promise((resolve, reject) => {
    const id = ++lastId;
    jobs.set(id, { input, resolve, reject });
    worker.postMessage({ id, input });
  });
}
