/**
 * Brings in the finished house without swapping or copying it. For the length of the
 * reveal its own materials get a cut line that rises from the ground; afterwards every material is
 * put back exactly as it was. Both shader versions are compiled beforehand, so neither change
 * causes a stutter.
 */

import * as THREE from '../../vendor/three/three.module.js';
import { compileInPieces } from '../inPieces.js';

const OPEN_SHEETS = /foliage|leaf|curtain|mirror|glass/i;
const UPLOADS_PER_FRAME = 8;
const TEXTURE_KEYS = ['map', 'roughnessMap', 'metalnessMap', 'normalMap', 'aoMap', 'emissiveMap'];

const VERTEX_VARYING = 'varying vec3 vHouseAt;\n#include <common>';
const VERTEX_AT = '#include <project_vertex>\n vHouseAt = (modelMatrix * vec4(transformed, 1.0)).xyz;';

const CUT = `
  uniform float uCutY;
  uniform float uCutR;
  uniform vec2 uMid;
  varying vec3 vHouseAt;
  #include <common>`;
const CUT_TEST = `#include <clipping_planes_fragment>
  float houseR = distance(vHouseAt.xz, uMid);
  if (vHouseAt.y >= uCutY || houseR >= uCutR) discard;`;

/** Waits for a frame, but not for ever: a hidden tab gets no frames. */
function nextFrame() {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 60);
    requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
  });
}

export class HouseReveal {
  constructor(root, fx) {
    this.root = root;
    this.fx = fx;
    this.materials = new Set();
    this.casters = [];
    this.patched = false;
    this.shown = false; // set once the house is meant to be seen
    root.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m) this.materials.add(m);
      if (o.castShadow) this.casters.push(o);
    });
    this.depth = new THREE.MeshDepthMaterial();
    this.depth.onBeforeCompile = (shader) => this._cut(shader);
  }

  _cut(shader) {
    Object.assign(shader.uniforms, this.fx);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', VERTEX_VARYING).replace('#include <project_vertex>', VERTEX_AT);
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', CUT).replace('#include <clipping_planes_fragment>', CUT_TEST);
  }

  _patch() {
    for (const m of this.materials) {
      const open = OPEN_SHEETS.test(m.name);
      m.onBeforeCompile = (shader) => {
        this._cut(shader);
        shader.fragmentShader = shader.fragmentShader
          // Just under the line a wall is still bare plaster, then its real finish comes up.
          .replace('#include <color_fragment>', `#include <color_fragment>
            ${open ? '' : `float finish = smoothstep(0.0, 0.85, uCutY - vHouseAt.y);
            diffuseColor.rgb = mix(vec3(0.84, 0.85, 0.85), diffuseColor.rgb, max(finish, 1.0 - step(0.05, vHouseAt.y)));`}`)
          .replace('#include <opaque_fragment>', `#include <opaque_fragment>
            ${open ? '' : `// Inside a cut wall: a flat section colour, as on an architect's section drawing.
            if (!gl_FrontFacing) gl_FragColor.rgb = vec3(0.030, 0.115, 0.205);`}
            // The land spreads out of the blueprint with a soft edge.
            gl_FragColor.rgb = mix(vec3(0.009, 0.069, 0.162), gl_FragColor.rgb, smoothstep(0.0, 7.0, uCutR - houseR));`);
      };
      m.customProgramCacheKey = () => (open ? 'house-reveal-open' : 'house-reveal');
      m.needsUpdate = true;
    }
    for (const o of this.casters) o.customDepthMaterial = this.depth;
    this.patched = true;
  }

  /** Compile and upload everything while the construction animation keeps running. */
  async prepare(renderer, camera, scene, isCancelled, ownLights = () => () => {}) {
    const pieces = { rest: nextFrame, wanted: () => !isCancelled() };
    await compileInPieces(renderer, this.root, camera, scene, { ...pieces, set: ownLights });
    const textures = new Set();
    for (const m of this.materials) for (const k of TEXTURE_KEYS) if (m[k]?.isTexture) textures.add(m[k]);
    for (const t of textures) {
      if (isCancelled()) return;
      renderer.initTexture(t);
      await nextFrame();
    }
    if (isCancelled()) return;
    this._patch();
    await compileInPieces(renderer, this.root, camera, scene, pieces);
    await this._upload(isCancelled);
  }

  /**
   * Draw the still fully cut-away (so invisible) house a few pieces at a time. That sends its
   * shapes to the graphics chip in small portions instead of all in the first visible frame.
   */
  async _upload(isCancelled) {
    const meshes = [];
    this.root.traverse((o) => { if (o.isMesh) meshes.push([o, o.visible, o.frustumCulled]); });
    for (const [o] of meshes) {
      o.visible = false;
      o.frustumCulled = false;
    }
    this.root.visible = true;
    for (let i = 0; i < meshes.length && !isCancelled(); i += UPLOADS_PER_FRAME) {
      for (const [o] of meshes.slice(i, i + UPLOADS_PER_FRAME)) o.visible = true;
      await nextFrame();
    }
    this.root.visible = this.shown;
    for (const [o, visible, culled] of meshes) {
      o.visible = visible;
      o.frustumCulled = culled;
    }
  }

  /** Give every material its own shader back. */
  finish() {
    if (!this.patched) return;
    this.patched = false;
    for (const m of this.materials) {
      delete m.onBeforeCompile;
      delete m.customProgramCacheKey;
      m.needsUpdate = true;
    }
    for (const o of this.casters) o.customDepthMaterial = undefined;
    this.depth.dispose();
  }
}
