/** Builds the house in the background, so the page stays smooth. Spoken to by webHouse.js. */

import { HouseBuilder } from './houseBuilder.js';

let builder = null;

/** Arrays as the graphics chip likes them, handed over without copying. */
export function pack(model) {
  const buffers = new Set();
  for (const m of model.meshes) {
    const n = new Int16Array((m.n.length / 3) * 4);
    for (let i = 0, k = 0; i < m.n.length; i += 3, k += 4) {
      n[k] = m.n[i];
      n[k + 1] = m.n[i + 1];
      n[k + 2] = m.n[i + 2];
    }
    m.n = n;
    delete m.world;
    for (const a of [m.p, m.n, m.uv, m.idx, m.light]) if (a) buffers.add(a.buffer);
  }
  return [...buffers];
}

if (typeof WorkerGlobalScope !== 'undefined' && globalThis instanceof WorkerGlobalScope) {
  globalThis.onmessage = ({ data: { id, task, ...rest } }) => {
    try {
      if (task === 'start') builder = new HouseBuilder(rest.sceneData, rest.models, rest.settings);
      const result = task === 'room' ? builder.room(rest.roomId) : builder.house();
      globalThis.postMessage({ id, result }, pack(result.model));
    } catch (err) {
      globalThis.postMessage({ id, error: String(err?.message || err) });
    }
  };
  globalThis.postMessage({ ready: true });
}
