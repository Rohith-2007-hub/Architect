/** Plans from the worker, or made on the page where a browser cannot start one. */

const READY_WITHIN_MS = 8000;

const here = async (brief) => {
  const { planHouse } = await import('../../engine/planner/index.js');
  await new Promise((done) => setTimeout(done, 40)); // let the page say that it is working
  return planHouse(brief);
};

/** One worker for each request: stopping it is how a request is given up. */
export function makeHousePlans(brief, signal) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    } catch {
      resolve(here(brief));
      return;
    }
    let isReady = false;
    const end = (fn, value) => {
      clearTimeout(late);
      worker.terminate();
      fn(value);
    };
    const late = setTimeout(() => !isReady && end(resolve, here(brief)), READY_WITHIN_MS);
    signal?.addEventListener('abort', () => end(reject, new DOMException('Stopped', 'AbortError')));
    worker.addEventListener('error', () => (isReady ? end(reject, new Error('The plan could not be worked out.')) : end(resolve, here(brief))));
    worker.addEventListener('message', ({ data }) => {
      if (data.ready) {
        isReady = true;
        worker.postMessage({ id: 1, brief });
      } else if (data.error) end(reject, new Error(data.error));
      else end(resolve, data.result);
    });
  });
}
