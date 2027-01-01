/** Works out the plans away from the page, so that it stays usable. */

import { planHouse } from '../../engine/planner/index.js';

self.addEventListener('message', ({ data: { id, brief } }) => {
  try {
    self.postMessage({ id, result: planHouse(brief) });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
});
self.postMessage({ ready: true });
