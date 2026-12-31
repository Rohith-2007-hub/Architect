/**
 * GltfHouseLoader — opens the finished house and its single rooms, and binds doors, windows,
 * fans and floors from the named parts and the manifest.
 *
 * The house comes either as files from the server (`house.glb`, `rooms/*.glb`, made with Blender)
 * or, where the server cannot make them, from webhouse/webHouse.js, which builds the same parts
 * in this browser from the same rules.
 */

import * as THREE from '../vendor/three/three.module.js';
import { GLTFLoader } from '../vendor/three/loaders/GLTFLoader.js';
import { applyBakedLight } from './bakedLight.js';

// `nc_` marks merged receive-only meshes from blender/scene_optimizer.py.
const NO_SHADOW_CASTER_RE = /^(nc_.*|ground_outside|plot_lawn|road_asphalt|road_dash_\d+|parking_paving|pedestrian_path|.*apron.*|tile_f\d+_.*|rm_tile_.*|slab_f0_.*|rm_sub_.*|ceil_f\d+_.*|rm_ceil_.*)$/i;
const CURTAIN_NAME_RE = /_cur-?\d+$/i;
const COLOR_TEX_KEYS = new Set(['map', 'emissiveMap']);
const ALL_TEX_KEYS = ['map', 'roughnessMap', 'metalnessMap', 'normalMap', 'aoMap', 'emissiveMap'];

function configurePbrSubtree(root, { castShadow = true, receiveShadow = true, maxAnisotropy = 4 } = {}) {
  const configuredMats = new Map();
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    const isGroundPlane = Boolean(obj.name && NO_SHADOW_CASTER_RE.test(obj.name));
    const isCurtainName = Boolean(obj.name && CURTAIN_NAME_RE.test(obj.name));
    let meshCast = castShadow && !isGroundPlane && !isCurtainName;
    let meshReceive = receiveShadow;

    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat) continue;
      let flags = configuredMats.get(mat);
      if (!flags) {
        const matName = String(mat.name || '');
        const isGlass = /glass/i.test(matName);
        const isShowerGlass = /shower/i.test(matName);
        const isFoliage = /foliage|leaf|leaves|shrub|canopy|tree/i.test(matName);
        const isCurtain = /curtain|drape/i.test(matName);
        const isMetal = /steel|chrome|brass|metal|alum|iron|bronze|handle|rail/i.test(matName);
        const isGlossyStone = /marble|granite|counter|ceramic|porcelain/i.test(matName);
        const isMatteArch = /stucco|plaster|parapet|compound|lawn|grass|road|ground|asphalt|apron|paving|path|fabric|upholstery|rug/i.test(matName);

        // Preserve crisp PBR glass transparency & double-sided foliage / curtains
        if (isGlass) {
          mat.transparent = true;
          mat.opacity = isShowerGlass ? 0.34 : 0.24;
          mat.roughness = 0.06;
          mat.metalness = 0.1;
          mat.depthWrite = false;
          mat.side = THREE.DoubleSide;
          mat.forceSinglePass = true; // two passes set the material up again twice for every pane in every picture
          if ('envMapIntensity' in mat) mat.envMapIntensity = 1.35;
        } else if (isFoliage || isCurtain) {
          mat.side = THREE.DoubleSide;
          mat.forceSinglePass = true;
          if ('envMapIntensity' in mat) mat.envMapIntensity = 0.55;
        } else if ('envMapIntensity' in mat) {
          if (isMetal) mat.envMapIntensity = 1.15;
          else if (/floor|tile/i.test(mat.name)) mat.envMapIntensity = 0.3; // polished floors must not mirror blue sky indoors
          else if (isGlossyStone) mat.envMapIntensity = 0.85;
          else if (isMatteArch) mat.envMapIntensity = 0.45;
          else mat.envMapIntensity = 0.72;
        }

        for (const texKey of ALL_TEX_KEYS) {
          const tex = mat[texKey];
          if (!tex || !tex.isTexture) continue;
          tex.anisotropy = maxAnisotropy;
          const desiredSpace = COLOR_TEX_KEYS.has(texKey) ? THREE.SRGBColorSpace : THREE.NoColorSpace;
          if (COLOR_TEX_KEYS.has(texKey) && tex.colorSpace !== desiredSpace) {
            tex.colorSpace = desiredSpace;
            tex.needsUpdate = true;
          }
          if (tex.minFilter !== THREE.LinearMipmapLinearFilter && !tex.isDataTexture) {
            tex.minFilter = THREE.LinearMipmapLinearFilter;
            tex.generateMipmaps = true;
            tex.needsUpdate = true;
          }
        }

        flags = { isGlass, isCurtain };
        configuredMats.set(mat, flags);
      }

      if (flags.isGlass) {
        meshCast = false;
        meshReceive = false;
      } else if (flags.isCurtain) {
        meshCast = false;
      }
    }

    obj.castShadow = meshCast;
    obj.receiveShadow = meshReceive;
  });
}

function collectFanRotors(root) {
  const rotors = [];
  root.traverse((obj) => {
    if (obj.name && obj.name.startsWith('fan_rotor_')) {
      rotors.push(obj);
    }
  });
  return rotors;
}

function bindDoors(root, doorsMeta = []) {
  const interactables = [];
  for (const dm of doorsMeta) {
    const pivot = dm.nodeName ? root.getObjectByName(dm.nodeName) : null;
    if (!pivot) continue;
    const closedAngle = Number(dm.closedAngle ?? pivot.rotation.y ?? 0);
    const openAngle = Number(dm.openAngle ?? pivot.userData?.openAngle ?? 1.38);
    interactables.push({
      id: dm.id,
      label: dm.label || 'Door',
      pivot,
      closedAngle,
      openAngle,
      currentAngle: closedAngle,
      targetAngle: closedAngle,
      isOpen: false,
      worldCenter: dm.worldCenter
        ? new THREE.Vector3(dm.worldCenter.x, dm.worldCenter.y, dm.worldCenter.z)
        : pivot.getWorldPosition(new THREE.Vector3()),
      floorIndex: Number(dm.floorIndex || 0),
      collider: dm.collider || null,
    });
  }
  return interactables;
}

function bindWindows(root, windowsMeta = []) {
  const interactables = [];
  for (const wm of windowsMeta) {
    const sashGroup = wm.nodeName ? root.getObjectByName(wm.nodeName) : null;
    if (!sashGroup) continue;
    const axis = wm.axis === 'z' ? 'z' : 'x';
    const basePos = Number(sashGroup.position[axis] ?? wm.basePos ?? 0);
    const slideDist = Number(wm.slideDist ?? sashGroup.userData?.slideDist ?? 0);
    sashGroup.traverse((child) => {
      if (child.isMesh) {
        child.userData.interactableKind = 'window';
        child.userData.interactableId = wm.id;
      }
    });
    interactables.push({
      id: wm.id,
      sashGroup,
      axis,
      basePos,
      slideDist,
      currentOffset: 0,
      targetOffset: 0,
      isOpen: false,
      floorIndex: Number(wm.floorIndex || 0),
    });
  }
  return interactables;
}

function ensureBox3(bounds, minY = 0, maxY = 4) {
  if (!bounds) return new THREE.Box3(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, maxY, 5));
  return new THREE.Box3(
    new THREE.Vector3(bounds.minXM, minY, bounds.minZM),
    new THREE.Vector3(bounds.maxXM, maxY, bounds.maxZM)
  );
}

/** Box around the plot and house that the viewer frames, from the plan data or the finished model. */
export function buildingBoxFor(sceneData, manifest = null) {
  const ob = manifest?.buildingBounds || sceneData.envelope?.outerBounds;
  const pb = manifest?.plotBounds || sceneData.plot?.bounds;
  const fw = manifest?.frontWingOuterBounds || sceneData.envelope?.frontWingOuterBounds;
  const minXM = Math.min(ob.minXM, pb?.minXM ?? ob.minXM, fw?.minXM ?? ob.minXM);
  const maxXM = Math.max(ob.maxXM, pb?.maxXM ?? ob.maxXM, fw?.maxXM ?? ob.maxXM);
  const minZM = Math.min(ob.minZM, pb?.minZM ?? ob.minZM, fw?.minZM ?? ob.minZM);
  const maxZM = Math.max(ob.maxZM, pb?.maxZM ?? ob.maxZM, fw?.maxZM ?? ob.maxZM);
  return ensureBox3(
    { minXM, maxXM, minZM, maxZM },
    0,
    Math.max(3.6, Number(manifest?.totalHeightM || sceneData.envelope?.totalHeightM || 4.0) + 1.9) // top of the stair cover
  );
}

export function disposeGltfTree(root) {
  if (!root) return;
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();

  root.traverse((obj) => {
    if (obj.geometry) geometries.add(obj.geometry);
    if (obj.material) {
      const list = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of list) {
        if (!m) continue;
        materials.add(m);
        for (const k of ['map', 'roughnessMap', 'metalnessMap', 'normalMap', 'aoMap', 'emissiveMap']) {
          if (m[k] && m[k].isTexture) textures.add(m[k]);
        }
      }
    }
  });

  for (const g of geometries) g.dispose();
  for (const t of textures) {
    if (t.userData?.shared) continue; // still used by other rooms; webHouse.js lets go of these
    if (t.source?.data && typeof t.source.data.close === 'function') {
      try { t.source.data.close(); } catch { /* ignore */ }
    }
    t.dispose();
  }
  for (const m of materials) m.dispose();
}

export class GltfHouseLoader {
  constructor(renderer = null, webHouse = null) {
    this.webHouse = webHouse;
    this.loader = new GLTFLoader();
    this.baked = false; // older models carry no light of their own
    this.maxAnisotropy = renderer ? Math.min(16, renderer.capabilities.getMaxAnisotropy?.() || 4) : 4;
  }

  _loadAsync(url) {
    return new Promise((resolve, reject) => {
      this.loader.load(url, resolve, undefined, reject);
    });
  }

  async loadCompleteHouse(manifest, sceneData) {
    const root = this.webHouse ? this.webHouse.root : (await this._loadAsync(manifest.houseUrl)).scene;
    root.name = 'blender_house_root';
    configurePbrSubtree(root, { castShadow: true, receiveShadow: true, maxAnisotropy: this.maxAnisotropy });
    this.baked = manifest.lighting === 'baked-v1';
    if (this.baked) applyBakedLight(root);

    const floorHandles = [];
    for (const fl of manifest.floors || []) {
      const fi = fl.floorIndex;
      const group = root.getObjectByName(`floor_${fi}`);
      if (!group) continue;
      const ceilingGroup = root.getObjectByName(`ceiling_f${fi}`) || new THREE.Group();
      const roofGroup = root.getObjectByName(`roof_f${fi}`) || new THREE.Group();
      const furnitureGroup = root.getObjectByName(`furniture_f${fi}`) || new THREE.Group();
      const stairTierGroup = root.getObjectByName(`ext_stair_tier_${fi}`) || null;
      floorHandles.push({
        floorIndex: fi,
        floorName: fl.floorName,
        group,
        ceilingGroup,
        roofGroup,
        furnitureGroup,
        stairTierGroup,
      });
    }

    const doorInteractables = bindDoors(root, manifest.doors || []);
    const windowInteractables = bindWindows(root, manifest.windows || []);
    const fanRotors = collectFanRotors(root);

    const buildingBox = buildingBoxFor(sceneData, manifest);

    return {
      root,
      floorHandles,
      doorInteractables,
      windowInteractables,
      fanRotors,
      curtainMeshes: [],
      colliders: manifest.colliders || [],
      stairWalkZones: manifest.stairWalkZones || [],
      buildingBox,
    };
  }

  async loadRoomModel(meta) {
    let roomMeta = meta;
    let root;
    if (this.webHouse) {
      const made = await this.webHouse.room(meta.id);
      root = made.root;
      roomMeta = { ...meta, ...made.info };
    } else {
      root = (await this._loadAsync(meta.url)).scene;
    }
    root.name = `blender_room_${roomMeta.id}`;
    configurePbrSubtree(root, { castShadow: true, receiveShadow: true, maxAnisotropy: this.maxAnisotropy });
    if (this.baked) applyBakedLight(root);

    const ceilingGroup = root.getObjectByName('room_ceiling') || new THREE.Group();
    const furnitureGroup = root.getObjectByName('room_furniture') || new THREE.Group();

    const wallEntries = [];
    for (const we of roomMeta.wallEntries || []) {
      const node = we.nodeName ? root.getObjectByName(we.nodeName) : null;
      if (!node) continue;
      wallEntries.push({
        group: node,
        cx: Number(we.cx || 0),
        cz: Number(we.cz || 0),
        wall: { isParapet: Boolean(we.isParapet) },
      });
    }

    const doorInteractables = bindDoors(root, roomMeta.doors || []);
    const windowInteractables = bindWindows(root, roomMeta.windows || []);
    const fanRotors = collectFanRotors(root);

    // Compute exact room bounds centered at origin (0, floor=0, 0)
    const roomBox = new THREE.Box3().setFromObject(root);
    if (!Number.isFinite(roomBox.min.x)) {
      const hw = Math.max(1.2, (roomMeta.bbox?.wM || 3) / 2);
      const hd = Math.max(1.2, (roomMeta.bbox?.dM || 3) / 2);
      roomBox.set(new THREE.Vector3(-hw, 0, -hd), new THREE.Vector3(hw, roomMeta.wallHeightM || 2.9, hd));
    }

    const ia = roomMeta.interiorAnchor || { x: 0, y: 1.62, z: 0 };
    const interiorAnchor = new THREE.Vector3(ia.x, ia.y, ia.z);

    return {
      room: roomMeta,
      root,
      wallEntries,
      ceilingGroup,
      furnitureGroup,
      doorInteractables,
      windowInteractables,
      fanRotors,
      curtainMeshes: [],
      roomBox,
      interiorAnchor,
    };
  }
}
