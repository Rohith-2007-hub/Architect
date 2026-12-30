/**
 * A design is kept the way it is seen: feet from the left edge and from the back edge, with the
 * road along the bottom. The rest of the engine uses the compass, so rectangles are turned here.
 */

import { r3 } from './shapes.js';

const rect = (x, y, w, h) => ({ x: r3(x), y: r3(y), w: r3(w), h: r3(h) });

export function toWorld(r, { facing, plotWidth: W, plotLength: L }) {
  if (facing === 'north') return rect(W - r.x - r.w, L - r.y - r.h, r.w, r.h);
  if (facing === 'east') return rect(r.y, W - r.x - r.w, r.h, r.w);
  if (facing === 'west') return rect(L - r.y - r.h, r.x, r.h, r.w);
  return rect(r.x, r.y, r.w, r.h);
}

export function toView(r, { facing, plotWidth: W, plotLength: L }) {
  if (facing === 'north') return rect(W - r.x - r.w, L - r.y - r.h, r.w, r.h);
  if (facing === 'east') return rect(W - r.y - r.h, r.x, r.h, r.w);
  if (facing === 'west') return rect(r.y, L - r.x - r.w, r.h, r.w);
  return rect(r.x, r.y, r.w, r.h);
}

/** Which way each edge of the drawing looks. */
export const VIEW_SIDES = Object.freeze({
  south: { top: 'north', bottom: 'south', left: 'west', right: 'east' },
  north: { top: 'south', bottom: 'north', left: 'east', right: 'west' },
  east: { top: 'west', bottom: 'east', left: 'south', right: 'north' },
  west: { top: 'east', bottom: 'west', left: 'north', right: 'south' },
});
