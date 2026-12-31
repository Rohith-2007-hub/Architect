/**
 * Baked light and room reflections for the generated house.
 *
 * The soft light (sky, bounce, lamps) is stored in each vertex: by blender/light_baker.py on
 * the server, or by webhouse/softLight.js in the browser. The standard Three.js material is taught to read it here, plus
 * box-projected reflections so polished floors mirror the room they are in, not the sky.
 *
 * The additions sit behind `defines`, so other materials and the construction animation's
 * own shader edits are untouched.
 */

import * as THREE from '../vendor/three/three.module.js';
import { compileInPieces } from './inPieces.js';

const RANGE = 4.0; // must match light_baker.py

// Plain {x, y, z} objects are shared by reference between all materials' uniforms.
const day = { x: 1, y: 1, z: 1 };
const lamps = { x: 1, y: 0.76, z: 0.5 };
const probeMin = { x: 0, y: 0, z: 0 };
const probeMax = { x: 0, y: 0, z: 0 };
const probeAt = { x: 0, y: 0, z: 0 };

const set = (o, x, y, z) => { o.x = x; o.y = y; o.z = z; };

let installed = false;

function install() {
  if (installed) return;
  installed = true;
  const chunk = THREE.ShaderChunk;
  const need = (key, needle) => {
    if (!chunk[key]?.includes(needle)) throw new Error(`Three.js shader "${key}" has changed; baked light needs updating.`);
  };

  Object.assign(THREE.ShaderLib.physical.uniforms, {
    uBakedDay: { value: day },
    uBakedLamps: { value: lamps },
    uProbeMin: { value: probeMin },
    uProbeMax: { value: probeMax },
    uProbeAt: { value: probeAt },
  });

  chunk.color_pars_vertex += `
#ifdef HOUSE_MATERIAL
  varying vec3 vHouseWorld;
#endif
#ifdef BAKED_LIGHT
  attribute vec3 bakedLight;
  varying vec3 vBakedLight;
#endif`;
  chunk.worldpos_vertex += `
#ifdef HOUSE_MATERIAL
  vHouseWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
#endif
#ifdef BAKED_LIGHT
  vBakedLight = bakedLight;
#endif`;

  const reflectLine = 'reflectVec = transformDirectionByInverseViewMatrix( reflectVec, viewMatrix );';
  need('envmap_physical_pars_fragment', reflectLine);
  chunk.envmap_physical_pars_fragment = `
#ifdef HOUSE_MATERIAL
  varying vec3 vHouseWorld;
  uniform vec3 uProbeMin;
  uniform vec3 uProbeMax;
  uniform vec3 uProbeAt;
  // Where the reflected ray meets the room's walls, seen from the point the room was captured at.
  vec3 insideRoom( vec3 dir ) {
    if ( uProbeMax.y <= uProbeMin.y ) return dir;
    vec3 p = clamp( vHouseWorld, uProbeMin + 0.01, uProbeMax - 0.01 );
    vec3 far = max( ( uProbeMax - p ) / dir, ( uProbeMin - p ) / dir );
    float t = min( min( far.x, far.y ), far.z );
    return normalize( p + dir * t - uProbeAt );
  }
#endif
#ifdef BAKED_LIGHT
  varying vec3 vBakedLight;
  uniform vec3 uBakedDay;
  uniform vec3 uBakedLamps;
#endif
` + chunk.envmap_physical_pars_fragment.replace(reflectLine, `${reflectLine}
			#ifdef HOUSE_MATERIAL
				reflectVec = insideRoom( reflectVec );
			#endif`);

  need('normal_fragment_begin', 'nonPerturbedNormal');
  chunk.lights_fragment_maps += `
#ifdef BAKED_LIGHT
  float warmth = ( vBakedLight.b - 0.5 ) * 2.4;
  vec3 baked = vBakedLight.r * vBakedLight.r * ${RANGE.toFixed(1)} * max( vec3( 1.0 + warmth, 1.0, 1.0 - warmth ), 0.0 ) * uBakedDay
    + vBakedLight.g * vBakedLight.g * ${RANGE.toFixed(1)} * uBakedLamps;
  // Relief from normal maps: soft light mostly arrives from above.
  vec3 upView = ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz;
  baked *= clamp( 1.0 + 0.8 * dot( normal - nonPerturbedNormal, upView ), 0.5, 1.5 );
  irradiance = vec3( 0.0 );
  iblIrradiance = PI * baked;
  // A surface that receives little light cannot mirror a bright surrounding either.
  float bakedLum = dot( baked, vec3( 0.2126, 0.7152, 0.0722 ) );
  float open = uProbeMax.y > uProbeMin.y ? mix( 0.45, 1.0, saturate( bakedLum * 2.5 ) ) : saturate( bakedLum * 1.25 );
  radiance *= open;
  #ifdef USE_CLEARCOAT
    clearcoatRadiance *= open;
  #endif
#endif`;
}

/** Switch every mesh of a loaded house or room from vertex colours to baked light. */
export function applyBakedLight(root) {
  install();
  root.traverse((o) => {
    if (!o.isMesh) return;
    const light = o.geometry.getAttribute('color') || o.geometry.getAttribute('bakedLight');
    if (o.geometry.getAttribute('color')) {
      o.geometry.setAttribute('bakedLight', light);
      o.geometry.deleteAttribute('color');
    }
    const m = o.material;
    if (!m?.isMeshStandardMaterial) return;
    m.vertexColors = false;
    m.defines = { ...m.defines, HOUSE_MATERIAL: '' };
    if (light) m.defines.BAKED_LIGHT = '';
    m.needsUpdate = true;
  });
}

/** `dayLevel` scales sky and bounce light, `lampLevel` the lamps. */
export function setBakedLevels(dayLevel, lampLevel, dayTint = [1, 1, 1]) {
  set(day, dayLevel * dayTint[0], dayLevel * dayTint[1], dayLevel * dayTint[2]);
  set(lamps, lampLevel, lampLevel * 0.76, lampLevel * 0.5);
}

/**
 * Reflections of the room the visitor stands in. The room is drawn once into a small cube,
 * one side per frame so walking stays smooth, and kept until the light changes.
 */
export class RoomReflections {
  constructor(renderer, { size = 128, keep = 6 } = {}) {
    this.renderer = renderer;
    this.size = size;
    this.keep = keep;
    this.cache = new Map();
    this.job = null;
    this.activeId = null;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.cube = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false });
    this.cam = new THREE.CubeCamera(0.05, 60, this.cube);
    this.cam.coordinateSystem = renderer.coordinateSystem;
    this.cam.updateCoordinateSystem();
  }

  /** Let the graphics chip prepare what it needs indoors, so that the first step into a room does not stall. */
  async warmUp(scene, camera, rest, wanted) {
    const r = this.renderer;
    const ready = (change) => compileInPieces(r, scene, camera, scene, {
      rest,
      wanted,
      set: () => {
        const before = [r.getRenderTarget(), r.toneMapping, scene.environment];
        change();
        return () => {
          r.setRenderTarget(before[0]);
          [, r.toneMapping, scene.environment] = before;
        };
      },
    });
    const empty = this.pmrem.fromCubemap(this.cube.texture);
    await rest();
    await ready(() => { scene.environment = empty.texture; }); // standing in a room
    await ready(() => { // drawing the room for its own reflections
      scene.environment = this.sky || scene.environment;
      r.toneMapping = THREE.NoToneMapping;
      r.setRenderTarget(this.cube, 0);
    });
    empty.dispose();
  }

  /** room: { id, min, max } in world metres. Returns true while reflections are ready. */
  enter(scene, room) {
    if (!room) {
      this.leave(scene);
      return;
    }
    if (this.activeId === room.id) return;
    const hit = this.cache.get(room.id);
    if (hit) this._use(scene, hit);
    else if (this.job?.room.id !== room.id) this.job = { room, side: 0 };
  }

  /** Draw the next side of a pending room (call once per frame). */
  step(scene) {
    const { job } = this;
    if (!job) return;
    const { room } = job;
    const r = this.renderer;
    if (job.side < 6) {
      const at = [(room.min.x + room.max.x) / 2, room.min.y + Math.min(1.35, (room.max.y - room.min.y) * 0.5), (room.min.z + room.max.z) / 2];
      this.cam.position.set(...at);
      this.cam.updateMatrixWorld(true);
      const before = [r.getRenderTarget(), r.toneMapping, scene.environment];
      const box = [{ ...probeMin }, { ...probeMax }];
      // The capture itself must not contain the previous room's reflections.
      set(probeMax, 0, -1, 0);
      set(probeMin, 0, 0, 0);
      scene.environment = this.sky || scene.environment;
      r.toneMapping = THREE.NoToneMapping;
      r.setRenderTarget(this.cube, job.side);
      r.clear();
      r.render(scene, this.cam.children[job.side]);
      r.setRenderTarget(before[0]);
      [, r.toneMapping, scene.environment] = before;
      Object.assign(probeMin, box[0]);
      Object.assign(probeMax, box[1]);
      job.side += 1;
      return;
    }
    const rt = this.pmrem.fromCubemap(this.cube.texture);
    const entry = { id: room.id, rt, min: { ...room.min }, max: { ...room.max }, at: this.cam.position.clone() };
    this.cache.get(room.id)?.rt.dispose();
    this.cache.set(room.id, entry);
    this.job = null;
    if (this.cache.size > this.keep) {
      const oldest = [...this.cache.keys()].find((k) => k !== room.id && k !== this.activeId);
      this.cache.get(oldest)?.rt.dispose();
      this.cache.delete(oldest);
    }
    this._use(scene, entry);
  }

  /** Draw all sides now: for a single small room. */
  captureNow(scene, room) {
    const hit = this.cache.get(room.id);
    if (hit) {
      this.job = null;
      this._use(scene, hit);
      return;
    }
    this.job = { room, side: 0 };
    while (this.job) this.step(scene);
  }

  _use(scene, entry) {
    this.activeId = entry.id;
    scene.environment = entry.rt.texture;
    set(probeMin, entry.min.x, entry.min.y, entry.min.z);
    set(probeMax, entry.max.x, entry.max.y, entry.max.z);
    set(probeAt, entry.at.x, entry.at.y, entry.at.z);
  }

  /** Back to the sky. */
  leave(scene) {
    this.job = null;
    this.activeId = null;
    set(probeMin, 0, 0, 0);
    set(probeMax, 0, -1, 0);
    if (scene && this.sky) scene.environment = this.sky;
  }

  clear(scene) {
    this.leave(scene);
    for (const e of this.cache.values()) e.rt.dispose();
    this.cache.clear();
  }

  dispose(scene) {
    this.clear(scene);
    this.cube.dispose();
    this.pmrem.dispose();
  }
}
