/** Soft daylight gradient behind the house (screen-space, so it costs a single quad). */

import * as THREE from '../../vendor/three/three.module.js';

const DAYLIGHT = [[0, '#6fa6d8'], [0.45, '#b4d2ea'], [0.8, '#e4ecee'], [1, '#e4ecee']];

const DUSK = [[0, '#26335c'], [0.45, '#56608c'], [0.78, '#b58a8c'], [1, '#dba480']];

/** `dusk` = 1 paints the evening sky instead of daylight. */
export function createSkyTexture(dusk = 0) {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 256;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  paintSky(tex, null, 1, dusk ? DUSK : DAYLIGHT);
  return tex;
}

/** Paint the gradient, `t` of the way from the flat colour `from` (a THREE.Color) to daylight. */
export function paintSky(tex, from, t, stops = DAYLIGHT) {
  const c = tex.image;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, 256);
  for (const [at, hex] of stops) {
    const day = new THREE.Color(hex);
    grad.addColorStop(at, `#${(from ? from.clone().lerp(day, t) : day).getHexString()}`);
  }
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, 256);
  tex.needsUpdate = true;
}
