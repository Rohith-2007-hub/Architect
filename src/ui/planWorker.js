/** Draws plans away from the page, so that scrolling and typing never wait for it. */

import { generateFloorPlans } from '../engine/floorPlanEngine.js';

self.addEventListener('message', ({ data: { id, input } }) => {
  try {
    self.postMessage({ id, result: generateFloorPlans(input) });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
});
self.postMessage({ ready: true });
