/**
 * The 3D house, made on the visitor's own phone or computer. Nothing has to be installed and the
 * server only hands out files. Gives the viewer the same tree of named parts, materials and light
 * as a house file from the server (gltfHouseLoader.js), so every feature works the same.
 */

import * as THREE from '../../vendor/three/three.module.js';

const MODELS_URL = '/assets/models/web/models.bin';
const WAIT_FOR_WORKER_MS = 15000;

const cancelled = () => new DOMException('Cancelled', 'AbortError');

/** Runs the builder in the background, or on the page itself where that is not possible. */
class Builder {
  constructor() {
    this.waiting = new Map();
    this.next = 1;
  }

  async start() {
    try {
      this.worker = new Worker(new URL('./houseWorker.js', import.meta.url), { type: 'module' });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('slow')), WAIT_FOR_WORKER_MS);
        this.worker.onerror = () => reject(new Error('no worker'));
        this.worker.onmessage = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.worker.onmessage = ({ data }) => {
        const job = this.waiting.get(data.id);
        this.waiting.delete(data.id);
        if (data.error) job?.reject(new Error(data.error));
        else job?.resolve(data.result);
      };
      this.worker.onerror = () => this._failAll(new Error('This device ran out of room for the 3D house.'));
    } catch {
      this.worker?.terminate();
      this.worker = null;
      if (this.closed) throw cancelled();
      const [{ HouseBuilder }, { pack }] = await Promise.all([import('./houseBuilder.js'), import('./houseWorker.js')]);
      this.local = { HouseBuilder, pack };
    }
  }

  async run(task, rest = {}) {
    if (this.closed) throw cancelled();
    if (this.worker) {
      return new Promise((resolve, reject) => {
        const id = this.next++;
        this.waiting.set(id, { resolve, reject });
        this.worker.postMessage({ id, task, ...rest });
      });
    }
    await new Promise((resolve) => { setTimeout(resolve, 30); }); // let the page draw first
    if (task === 'start') this.house = new this.local.HouseBuilder(rest.sceneData, rest.models, rest.settings);
    const result = task === 'room' ? this.house.room(rest.roomId) : this.house.house();
    this.local.pack(result.model);
    return result;
  }

  _failAll(err) {
    for (const job of this.waiting.values()) job.reject(err);
    this.waiting.clear();
  }

  close() {
    this.closed = true;
    this.worker?.terminate();
    this.worker = null;
    this.house = null;
    this._failAll(cancelled());
  }
}

/** Pictures for floors, walls and furniture: each is fetched once and shared by house and rooms. */
class Pictures {
  constructor(maxSize) {
    this.maxSize = maxSize;
    this.known = new Map();
  }

  get(url, color) {
    if (!this.known.has(url)) this.known.set(url, this._load(url, color));
    return this.known.get(url);
  }

  async _load(url, color) {
    const tex = new THREE.Texture();
    tex.name = url;
    tex.flipY = false;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.userData.shared = true;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      tex.image = await this._bitmap(blob);
      tex.needsUpdate = true;
      return tex;
    } catch {
      this.known.delete(url); // a missing picture leaves a plain colour, not a missing house
      return null;
    }
  }

  async _bitmap(blob) {
    try {
      const plain = { colorSpaceConversion: 'none', premultiplyAlpha: 'none' };
      const full = await createImageBitmap(blob, plain);
      const by = this.maxSize / Math.max(full.width, full.height);
      if (by >= 1) return full;
      const small = await createImageBitmap(blob, { ...plain, resizeWidth: Math.round(full.width * by), resizeHeight: Math.round(full.height * by), resizeQuality: 'high' });
      full.close();
      return small;
    } catch {
      // Older browsers.
      const img = new Image();
      const src = URL.createObjectURL(blob);
      try {
        img.src = src;
        await img.decode();
        return img;
      } finally {
        URL.revokeObjectURL(src);
      }
    }
  }

  async dispose() {
    const all = [...this.known.values()];
    this.known.clear();
    for (const tex of await Promise.all(all)) {
      tex?.image?.close?.();
      tex?.dispose();
    }
  }
}

export class WebHouse {
  /** Resolves with the house built and its pictures loaded, at half size where memory is short. */
  static async build(sceneData, { signal, mobile = false, smallPictures = mobile, onProgress } = {}) {
    const house = new WebHouse(mobile || smallPictures);
    const stop = () => house.dispose();
    signal?.addEventListener('abort', stop, { once: true });
    try {
      onProgress?.({ stage: 'building', status: 'running' });
      const { roomsById, allRooms, ...plan } = sceneData;
      const [models] = await Promise.all([
        fetch(MODELS_URL).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null),
        house.builder.start(),
      ]);
      const settings = mobile ? { detail: 1.5, light: { cells: 1.0e6, rays: 24 } } : { detail: 1, light: { cells: 1.8e6, rays: 40 } };
      const { manifest, model } = await house.builder.run('start', { sceneData: JSON.parse(JSON.stringify(plan)), models, settings });
      onProgress?.({ stage: 'texturing', status: 'running' });
      house.manifest = manifest;
      house.root = await house._tree(model);
      if (signal?.aborted) throw cancelled();
      return house;
    } catch (err) {
      house.dispose();
      throw signal?.aborted ? cancelled() : err;
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }

  constructor(smallPictures) {
    this.builder = new Builder();
    this.pictures = new Pictures(smallPictures ? 512 : 1024);
  }

  /** One room on its own: { root, info } with the same details a house file carries. */
  async room(roomId) {
    const { info, model } = await this.builder.run('room', { roomId });
    return { root: await this._tree(model), info };
  }

  async _tree({ nodes, meshes, materials }) {
    const made = {};
    await Promise.all(Object.entries(materials).map(async ([name, m]) => { made[name] = await this._material(m); }));
    const root = new THREE.Group();
    const groups = nodes.map((n) => {
      const g = new THREE.Group();
      g.name = n.name;
      g.position.fromArray(n.position);
      g.quaternion.fromArray(n.quaternion);
      if (n.extras) Object.assign(g.userData, n.extras);
      return g;
    });
    nodes.forEach((n, i) => (n.parent < 0 ? root : groups[n.parent]).add(groups[i]));
    for (const m of meshes) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(m.p, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(m.n, 4, true));
      geo.setAttribute('uv', new THREE.BufferAttribute(m.uv, 2));
      if (m.light) geo.setAttribute('color', new THREE.BufferAttribute(m.light, 4, true));
      geo.setIndex(new THREE.BufferAttribute(m.idx, 1));
      const mesh = new THREE.Mesh(geo, made[m.mat]);
      mesh.name = m.name;
      (m.node < 0 ? root : groups[m.node]).add(mesh);
    }
    return root;
  }

  async _material(m) {
    const [map, roughnessMap, normalMap] = await Promise.all([
      m.maps?.albedo && this.pictures.get(m.maps.albedo, true),
      m.maps?.rough && this.pictures.get(m.maps.rough, false),
      m.maps?.normal && this.pictures.get(m.maps.normal, false),
    ]);
    const level = m.specular * 2;
    const mat = new THREE.MeshPhysicalMaterial({
      name: m.name,
      roughness: roughnessMap ? 1 : m.roughness,
      metalness: m.metallic,
      clearcoat: m.coat,
      clearcoatRoughness: m.coatRoughness,
      specularIntensity: Math.min(1, level),
      side: m.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    });
    mat.color.setRGB(...(map ? m.tint || [1, 1, 1] : m.color).slice(0, 3));
    if (level > 1) mat.specularColor.setRGB(level, level, level);
    if (map) mat.map = map;
    if (roughnessMap) mat.roughnessMap = roughnessMap;
    if (roughnessMap && m.metalMap) mat.metalnessMap = roughnessMap;
    if (normalMap) {
      mat.normalMap = normalMap;
      mat.normalScale.set(m.normalStrength, m.normalStrength);
    }
    if (m.emission) {
      mat.emissive.setRGB(...m.emission.slice(0, 3));
      mat.emissiveIntensity = m.emissionStrength;
    }
    if (m.alpha < 0.99) {
      mat.transparent = true;
      mat.opacity = m.alpha;
    }
    return mat;
  }

  dispose() {
    this.builder.close();
    this.pictures.dispose();
  }
}
