/**
 * ModelValidationService — validates BOTH:
 *   1. Incoming structured 3D scene data BEFORE invoking Blender.
 *   2. Exported Blender artifacts (`house.blend`, `house.glb`, floor/room GLBs, `manifest.json`)
 *      with pure-Node GLB JSON chunk inspection, node hierarchy checks, URI integrity,
 *      no-water-tank enforcement, and bounding-extent sanity checks.
 */

import fs from 'node:fs';
import path from 'node:path';

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const ALLOWED_FACINGS = new Set(['north', 'south', 'east', 'west']);
const GLB_MAGIC_UINT32 = 0x46546C67; // 'glTF' little-endian
const GLB_CHUNK_JSON = 0x4E4F534A;   // 'JSON' little-endian
const GLB_CHUNK_BIN = 0x004E4942;    // 'BIN\0' little-endian
const MAX_GLB_JSON_BYTES = 64 * 1024 * 1024;
const WATER_TANK_NAME_RE = /water_tank/i;

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function isSafeRelBundlePath(relPath) {
  if (!relPath || typeof relPath !== 'string') return false;
  if (relPath.includes('..') || relPath.includes('\0') || relPath.includes('\\') || relPath.startsWith('/')) {
    return false;
  }
  if (/%2e%2e|%5c|%00/i.test(relPath)) return false;
  return path.extname(relPath).toLowerCase() === '.glb';
}

function resolveInsideDir(baseDir, relPath) {
  if (!isSafeRelBundlePath(relPath)) return null;
  const resolvedBase = path.resolve(baseDir);
  const full = path.resolve(resolvedBase, relPath);
  if (!full.startsWith(`${resolvedBase}${path.sep}`)) return null;
  return full;
}

function isValidBounds(b) {
  return (
    isPlainObject(b) &&
    isFiniteNum(b.minXM) &&
    isFiniteNum(b.maxXM) &&
    isFiniteNum(b.minZM) &&
    isFiniteNum(b.maxZM) &&
    isFiniteNum(b.wM) &&
    isFiniteNum(b.dM) &&
    b.wM > 0 &&
    b.dM > 0 &&
    b.wM < 80 &&
    b.dM < 80
  );
}

export function sanitizeId(raw, fallback = 'item') {
  const s = String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return s || fallback;
}

/**
 * Strictly validate normalized `sceneData` before sending to Blender Python.
 */
export function validateSceneInputForBlender(sceneData) {
  const errors = [];
  if (!isPlainObject(sceneData)) {
    return { valid: false, errors: ['Missing scene data object.'] };
  }
  if (!ALLOWED_FACINGS.has(sceneData.facing)) {
    errors.push(`Invalid facing direction: ${String(sceneData.facing)}`);
  }
  if (!isValidBounds(sceneData.plot?.bounds)) {
    errors.push('Invalid plot boundary dimensions.');
  }
  if (!isValidBounds(sceneData.envelope?.outerBounds)) {
    errors.push('Invalid building outer envelope dimensions.');
  }
  if (!sceneData.cardinals?.north || sceneData.cardinals.north.z !== -1) {
    errors.push('Cardinal north vector must be (0, -1).');
  }
  if (!Array.isArray(sceneData.floors) || sceneData.floors.length < 1 || sceneData.floors.length > 3) {
    errors.push('House must contain between 1 and 3 floors (G, G+1, or G+2).');
  }

  let roomCount = 0;
  const seenRoomIds = new Set();
  for (let i = 0; i < (Array.isArray(sceneData.floors) ? sceneData.floors.length : 0); i++) {
    const fl = sceneData.floors[i];
    if (!isPlainObject(fl)) {
      errors.push(`Floor ${i} must be an object.`);
      continue;
    }
    if (fl.floorIndex !== i) errors.push(`Floor index mismatch at ${i}.`);
    if (!isFiniteNum(fl.baseElevM) || fl.baseElevM < 0 || fl.baseElevM > 25) {
      errors.push(`Invalid base elevation on floor ${i}.`);
    }
    if (!Array.isArray(fl.parts) || fl.parts.length === 0) {
      errors.push(`Floor ${i} has no room parts.`);
    }
    const rooms = Array.isArray(fl.rooms) ? fl.rooms : [];
    for (const rm of rooms) {
      if (!isPlainObject(rm)) {
        errors.push(`Invalid room entry on floor ${i}.`);
        continue;
      }
      roomCount += 1;
      const roomId = String(rm.id || '');
      if (!SAFE_ID_RE.test(roomId)) {
        errors.push(`Invalid room ID "${roomId}" on floor ${i}.`);
      } else if (seenRoomIds.has(roomId)) {
        errors.push(`Duplicate room ID "${roomId}" across floors.`);
      } else {
        seenRoomIds.add(roomId);
      }
      if (!isValidBounds(rm.bbox)) {
        errors.push(`Room "${roomId}" has invalid bounding box.`);
      }
    }
    const walls = Array.isArray(fl.walls) ? fl.walls : [];
    for (const w of walls) {
      if (!isPlainObject(w) || !isValidBounds(w.bounds) || !isFiniteNum(w.heightM) || w.heightM <= 0 || w.heightM > 8) {
        errors.push(`Wall "${String(w?.id || '?')}" on floor ${i} has invalid dimensions.`);
      }
    }
  }
  if (roomCount === 0) errors.push('Scene contains zero rooms.');
  if (roomCount > 120) errors.push('Scene exceeds maximum supported room count.');
  if (Array.isArray(sceneData.floors) && sceneData.floors.length > 1 && sceneData.isWithoutStairs !== true && !sceneData.externalStair?.flights?.length) {
    errors.push('Multi-floor house requires external staircase flight geometry.');
  }

  return { valid: errors.length === 0, errors };
}

function readExactSync(fd, buffer, length, position) {
  let total = 0;
  while (total < length) {
    const n = fs.readSync(fd, buffer, total, length - total, position + total);
    if (n <= 0) break;
    total += n;
  }
  return total;
}

/**
 * Pure-Node GLB 2.0 header + JSON chunk parser with strict bounds & BIN chunk verification.
 */
export function parseGlbJsonChunk(filePath) {
  const label = path.basename(filePath);
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return { valid: false, error: `Missing GLB file: ${label}` };
  }
  if (!stat.isFile()) {
    return { valid: false, error: `GLB path is not a regular file: ${label}` };
  }
  if (stat.size < 20) {
    return { valid: false, error: `GLB file truncated (${stat.size} bytes): ${label}` };
  }

  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(20);
    if (readExactSync(fd, header, 20, 0) !== 20) {
      return { valid: false, error: `Unable to read GLB header: ${label}` };
    }
    const magic = header.readUInt32LE(0);
    const version = header.readUInt32LE(4);
    const declaredLen = header.readUInt32LE(8);
    const chunk0Len = header.readUInt32LE(12);
    const chunk0Type = header.readUInt32LE(16);

    if (magic !== GLB_MAGIC_UINT32) {
      return { valid: false, error: `Invalid glTF magic in ${label}` };
    }
    if (version !== 2) {
      return { valid: false, error: `Unsupported glTF version ${version} in ${label}` };
    }
    if (declaredLen !== stat.size) {
      return { valid: false, error: `GLB length mismatch (${declaredLen} vs ${stat.size}) in ${label}` };
    }
    if (chunk0Type !== GLB_CHUNK_JSON) {
      return { valid: false, error: `First GLB chunk is not JSON in ${label}` };
    }
    if (chunk0Len === 0 || chunk0Len > MAX_GLB_JSON_BYTES || 20 + chunk0Len > stat.size) {
      return { valid: false, error: `Invalid GLB JSON chunk length (${chunk0Len}) in ${label}` };
    }

    const jsonBuf = Buffer.alloc(chunk0Len);
    if (readExactSync(fd, jsonBuf, chunk0Len, 20) !== chunk0Len) {
      return { valid: false, error: `Truncated GLB JSON chunk in ${label}` };
    }

    let json;
    try {
      const jsonText = jsonBuf.toString('utf8').replace(/[\u0000\s]+$/g, '');
      json = JSON.parse(jsonText);
    } catch {
      return { valid: false, error: `Corrupt JSON chunk in ${label}` };
    }
    if (!isPlainObject(json)) {
      return { valid: false, error: `GLB JSON root is not an object in ${label}` };
    }

    // Validate optional BIN (or subsequent) chunk boundaries strictly
    let offset = 20 + chunk0Len;
    let binLength = 0;
    const chunkHdr = Buffer.alloc(8);
    while (offset < stat.size) {
      if (offset + 8 > stat.size) {
        return { valid: false, error: `Truncated trailing GLB chunk header in ${label}` };
      }
      if (readExactSync(fd, chunkHdr, 8, offset) !== 8) {
        return { valid: false, error: `Unable to read trailing GLB chunk header in ${label}` };
      }
      const cLen = chunkHdr.readUInt32LE(0);
      const cType = chunkHdr.readUInt32LE(4);
      if (offset + 8 + cLen > stat.size) {
        return { valid: false, error: `GLB chunk exceeds file size in ${label}` };
      }
      if (cType === GLB_CHUNK_BIN) {
        binLength += cLen;
      }
      offset += 8 + cLen;
    }
    if (offset !== stat.size) {
      return { valid: false, error: `GLB chunk framing does not match file size in ${label}` };
    }

    return { valid: true, sizeBytes: stat.size, json, binLength };
  } catch {
    return { valid: false, error: `Failed to parse GLB file: ${label}` };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Verify a GLB file's magic bytes (`glTF`), version 2, JSON chunk structure, and minimum byte length.
 */
export function validateGlbFile(filePath, minBytes = 256) {
  const parsed = parseGlbJsonChunk(filePath);
  if (!parsed.valid) return parsed;
  if (parsed.sizeBytes < minBytes) {
    return { valid: false, error: `GLB file too small (${parsed.sizeBytes} bytes): ${path.basename(filePath)}` };
  }
  return { valid: true, sizeBytes: parsed.sizeBytes };
}

function validateEmbeddedResources(gltf, label, { requireImages = false, requireTextures = false } = {}) {
  const errors = [];
  const materials = Array.isArray(gltf.materials) ? gltf.materials : [];
  const images = Array.isArray(gltf.images) ? gltf.images : [];
  const textures = Array.isArray(gltf.textures) ? gltf.textures : [];
  const buffers = Array.isArray(gltf.buffers) ? gltf.buffers : [];
  const bufferViews = Array.isArray(gltf.bufferViews) ? gltf.bufferViews : [];

  if (materials.length === 0) {
    errors.push(`${label} contains zero materials.`);
  }
  if (requireImages && images.length === 0) {
    errors.push(`${label} contains zero embedded images.`);
  }
  if (requireTextures && textures.length === 0) {
    errors.push(`${label} contains zero textures.`);
  }

  for (let i = 0; i < buffers.length; i++) {
    const buf = buffers[i];
    if (buf && typeof buf.uri === 'string' && !/^data:/i.test(buf.uri)) {
      errors.push(`${label} references external buffer URI "${buf.uri}".`);
    }
  }

  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    if (!img || typeof img !== 'object') {
      errors.push(`${label} has invalid image entry at index ${i}.`);
      continue;
    }
    if (typeof img.uri === 'string') {
      if (!/^data:/i.test(img.uri)) {
        errors.push(`${label} has broken external image URI "${img.uri}".`);
      }
    } else if (typeof img.bufferView === 'number') {
      if (!Number.isInteger(img.bufferView) || img.bufferView < 0 || img.bufferView >= bufferViews.length) {
        errors.push(`${label} image ${i} references out-of-range bufferView ${img.bufferView}.`);
      }
    } else {
      errors.push(`${label} image ${i} has neither embedded bufferView nor data URI.`);
    }
  }

  for (let i = 0; i < textures.length; i++) {
    const tex = textures[i];
    if (!tex || typeof tex !== 'object') {
      errors.push(`${label} has invalid texture entry at index ${i}.`);
      continue;
    }
    if (typeof tex.source === 'number') {
      if (!Number.isInteger(tex.source) || tex.source < 0 || tex.source >= images.length) {
        errors.push(`${label} texture ${i} references out-of-range image ${tex.source}.`);
      }
    } else if (!tex.extensions) {
      errors.push(`${label} texture ${i} is missing image source.`);
    }
  }

  return errors;
}

// Column-major 4x4 matrix multiply: out = a * b
function mat4Mul(a, b) {
  const out = new Array(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function nodeLocalMatrix(node) {
  if (Array.isArray(node.matrix) && node.matrix.length === 16 && node.matrix.every(isFiniteNum)) {
    return node.matrix;
  }
  const t = Array.isArray(node.translation) && node.translation.length === 3 ? node.translation : [0, 0, 0];
  const r = Array.isArray(node.rotation) && node.rotation.length === 4 ? node.rotation : [0, 0, 0, 1];
  const s = Array.isArray(node.scale) && node.scale.length === 3 ? node.scale : [1, 1, 1];
  const [x, y, z, w] = r;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const [sx, sy, sz] = s;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    t[0], t[1], t[2], 1,
  ];
}

const IDENTITY_MAT4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function computeSubtreeBounds(gltf, rootNodeIndices) {
  const nodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
  const meshes = Array.isArray(gltf.meshes) ? gltf.meshes : [];
  const accessors = Array.isArray(gltf.accessors) ? gltf.accessors : [];

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let meshCount = 0;

  const stack = rootNodeIndices.map((idx) => [idx, IDENTITY_MAT4]);
  const visited = new Set();
  while (stack.length > 0) {
    const [idx, parentM] = stack.pop();
    if (!Number.isInteger(idx) || idx < 0 || idx >= nodes.length) continue;
    if (visited.has(idx)) continue;
    visited.add(idx);

    const node = nodes[idx];
    if (!isPlainObject(node)) continue;
    const worldM = mat4Mul(parentM, nodeLocalMatrix(node));

    if (Number.isInteger(node.mesh) && node.mesh >= 0 && node.mesh < meshes.length) {
      const mesh = meshes[node.mesh];
      for (const prim of Array.isArray(mesh?.primitives) ? mesh.primitives : []) {
        const posIdx = prim?.attributes?.POSITION;
        if (!Number.isInteger(posIdx) || posIdx < 0 || posIdx >= accessors.length) continue;
        const acc = accessors[posIdx];
        if (!Array.isArray(acc?.min) || !Array.isArray(acc?.max)) continue;
        if (acc.min.length < 3 || acc.max.length < 3) continue;
        const [lx0, ly0, lz0] = acc.min;
        const [lx1, ly1, lz1] = acc.max;
        if (![lx0, ly0, lz0, lx1, ly1, lz1].every(isFiniteNum)) continue;

        meshCount += 1;
        for (const px of [lx0, lx1]) {
          for (const py of [ly0, ly1]) {
            for (const pz of [lz0, lz1]) {
              const wx = worldM[0] * px + worldM[4] * py + worldM[8] * pz + worldM[12];
              const wy = worldM[1] * px + worldM[5] * py + worldM[9] * pz + worldM[13];
              const wz = worldM[2] * px + worldM[6] * py + worldM[10] * pz + worldM[14];
              if (wx < minX) minX = wx;
              if (wy < minY) minY = wy;
              if (wz < minZ) minZ = wz;
              if (wx > maxX) maxX = wx;
              if (wy > maxY) maxY = wy;
              if (wz > maxZ) maxZ = wz;
            }
          }
        }
      }
    }

    for (const childIdx of Array.isArray(node.children) ? node.children : []) {
      stack.push([childIdx, worldM]);
    }
  }

  if (meshCount === 0 || ![minX, minY, minZ, maxX, maxY, maxZ].every(isFiniteNum)) {
    return null;
  }
  return {
    meshCount,
    minX, minY, minZ,
    maxX, maxY, maxZ,
    wM: maxX - minX,
    hM: maxY - minY,
    dM: maxZ - minZ,
  };
}

function indexNodesByName(gltf) {
  const nodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
  const byName = new Map();
  const names = [];
  for (let i = 0; i < nodes.length; i++) {
    const name = nodes[i]?.name;
    if (typeof name === 'string' && name.length > 0) {
      names.push(name);
      if (!byName.has(name)) byName.set(name, i);
    }
  }
  return { byName, names };
}

/**
 * Validate complete exported directory produced by `generate_house.py`.
 */
export function validateExportedBundle(outputDir, sceneData) {
  const errors = [];
  const manifestPath = path.join(outputDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return { valid: false, errors: ['Missing manifest.json in Blender output directory.'], manifest: null };
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return { valid: false, errors: ['Invalid manifest.json in Blender output directory.'], manifest: null };
  }
  if (!isPlainObject(manifest)) {
    return { valid: false, errors: ['manifest.json root must be an object.'], manifest: null };
  }

  const blendPath = path.join(outputDir, 'house.blend');
  let blendOk = false;
  try {
    const bs = fs.statSync(blendPath);
    blendOk = bs.isFile() && bs.size >= 1024;
  } catch {
    blendOk = false;
  }
  if (!blendOk) {
    errors.push('Missing or empty house.blend native Blender project.');
  }

  const includeWaterTank = Boolean(sceneData?.includeWaterTank);
  const expectedFloors = Array.isArray(sceneData?.floors) ? sceneData.floors : [];
  const srcOuter = sceneData?.envelope?.outerBounds;
  const srcPlot = sceneData?.plot?.bounds;
  const srcFrontWing = sceneData?.envelope?.frontWingOuterBounds;

  // Verify building footprint dimensions in manifest match source 2D envelope within tolerance (0.35 m)
  const manOuter = manifest.buildingBounds;
  if (srcOuter) {
    if (!isPlainObject(manOuter) || !isFiniteNum(manOuter.wM) || !isFiniteNum(manOuter.dM)) {
      errors.push('manifest.json is missing valid buildingBounds dimensions.');
    } else {
      const dw = Math.abs(manOuter.wM - srcOuter.wM);
      const dd = Math.abs(manOuter.dM - srcOuter.dM);
      if (dw > 0.35 || dd > 0.35) {
        errors.push(`Exported building dimensions mismatch (${manOuter.wM}×${manOuter.dM}m vs source ${srcOuter.wM}×${srcOuter.dM}m).`);
      }
    }
  }

  // Deep-validate house.glb
  const houseGlbPath = path.join(outputDir, 'house.glb');
  const houseParsed = parseGlbJsonChunk(houseGlbPath);
  if (!houseParsed.valid) {
    errors.push(houseParsed.error);
  } else if (houseParsed.sizeBytes < 2048) {
    errors.push(`house.glb file too small (${houseParsed.sizeBytes} bytes).`);
  } else {
    const hg = houseParsed.json;
    const { byName, names } = indexNodesByName(hg);

    // Expected floor, wall, slab, and furniture containers
    for (const fl of expectedFloors) {
      const fi = fl.floorIndex;
      for (const reqNode of [`floor_${fi}`, `walls_f${fi}`, `slab_f${fi}`, `furniture_f${fi}`]) {
        if (!byName.has(reqNode)) {
          errors.push(`house.glb missing required node "${reqNode}".`);
        }
      }
    }

    // Materials, embedded images/textures, zero broken external URIs
    errors.push(...validateEmbeddedResources(hg, 'house.glb', { requireImages: true, requireTextures: true }));

    // Every door pivot & window sash listed in manifest must exist in house.glb
    for (const d of Array.isArray(manifest.doors) ? manifest.doors : []) {
      const expectedNode = d?.nodeName || (d?.id ? `door_pivot_${d.id}` : '');
      if (!expectedNode || !byName.has(expectedNode)) {
        errors.push(`house.glb missing door pivot node "${expectedNode || '(unnamed)'}".`);
      }
    }
    for (const w of Array.isArray(manifest.windows) ? manifest.windows : []) {
      const expectedNode = w?.nodeName || (w?.id ? `win_sash_${w.id}` : '');
      if (!expectedNode || !byName.has(expectedNode)) {
        errors.push(`house.glb missing window sash node "${expectedNode || '(unnamed)'}".`);
      }
    }

    // Enforce NO roof water tank unless explicitly enabled
    if (!includeWaterTank) {
      const tankNode = names.find((n) => WATER_TANK_NAME_RE.test(n));
      if (tankNode) {
        errors.push(`house.glb contains unexpected water tank node "${tankNode}" when includeWaterTank is false.`);
      }
    }

    // Bounding-extent sanity checks directly from GLB mesh accessors
    const floorRootIdxs = expectedFloors
      .map((fl) => byName.get(`floor_${fl.floorIndex}`))
      .filter((idx) => idx !== undefined);
    const floorsBounds = computeSubtreeBounds(hg, floorRootIdxs);
    const slab0Idx = byName.get('slab_f0');
    const slab0Bounds = slab0Idx !== undefined ? computeSubtreeBounds(hg, [slab0Idx]) : null;

    if (!floorsBounds) {
      errors.push('house.glb floor hierarchy has empty or invalid mesh bounds.');
    } else if (srcOuter) {
      const maxPlotW = Math.max(srcPlot?.wM || 0, srcOuter.wM, srcFrontWing?.wM || 0);
      const maxPlotD = Math.max(srcPlot?.dM || 0, srcOuter.dM, srcFrontWing?.dM || 0);
      const expTotalH = isFiniteNum(sceneData?.envelope?.totalHeightM)
        ? sceneData.envelope.totalHeightM
        : Math.max(3.0, expectedFloors.length * 3.05);

      if (floorsBounds.wM < srcOuter.wM - 0.35 || floorsBounds.dM < srcOuter.dM - 0.35) {
        errors.push(`house.glb footprint collapsed (${floorsBounds.wM.toFixed(2)}×${floorsBounds.dM.toFixed(2)}m < envelope ${srcOuter.wM.toFixed(2)}×${srcOuter.dM.toFixed(2)}m).`);
      }
      if (floorsBounds.wM > maxPlotW + 6.0 || floorsBounds.dM > maxPlotD + 6.0) {
        errors.push(`house.glb footprint grossly oversized (${floorsBounds.wM.toFixed(2)}×${floorsBounds.dM.toFixed(2)}m vs plot ${maxPlotW.toFixed(2)}×${maxPlotD.toFixed(2)}m).`);
      }
      if (floorsBounds.maxY < Math.max(2.2, expTotalH * 0.6)) {
        errors.push(`house.glb height collapsed (maxY=${floorsBounds.maxY.toFixed(2)}m vs expected ~${expTotalH.toFixed(2)}m).`);
      }
      if (floorsBounds.maxY > expTotalH + 4.5) {
        errors.push(`house.glb height grossly oversized (maxY=${floorsBounds.maxY.toFixed(2)}m vs expected ~${expTotalH.toFixed(2)}m).`);
      }
    }

    if (srcOuter && slab0Idx !== undefined) {
      if (!slab0Bounds) {
        errors.push('house.glb slab_f0 has empty or invalid mesh bounds.');
      } else {
        const maxSlabW = Math.max(srcPlot?.wM || 0, srcOuter.wM, srcFrontWing?.wM || 0);
        const maxSlabD = Math.max(srcPlot?.dM || 0, srcOuter.dM, srcFrontWing?.dM || 0);
        if (slab0Bounds.wM < srcOuter.wM - 0.35 || slab0Bounds.dM < srcOuter.dM - 0.35) {
          errors.push(`house.glb slab_f0 too small (${slab0Bounds.wM.toFixed(2)}×${slab0Bounds.dM.toFixed(2)}m vs envelope ${srcOuter.wM.toFixed(2)}×${srcOuter.dM.toFixed(2)}m).`);
        }
        if (slab0Bounds.wM > maxSlabW + 3.0 || slab0Bounds.dM > maxSlabD + 3.0) {
          errors.push(`house.glb slab_f0 oversized (${slab0Bounds.wM.toFixed(2)}×${slab0Bounds.dM.toFixed(2)}m).`);
        }
      }
    }
  }

  // Verify every expected floor GLB
  const manifestFloors = Array.isArray(manifest.floors) ? manifest.floors : [];
  const manifestFloorIdx = new Set(manifestFloors.map((f) => f?.floorIndex));
  for (const fl of expectedFloors) {
    if (!manifestFloorIdx.has(fl.floorIndex)) {
      errors.push(`manifest.json missing floor ${fl.floorIndex}.`);
    }
  }
  for (const fl of manifestFloors) {
    const fi = fl?.floorIndex;
    const fPath = resolveInsideDir(outputDir, fl?.file);
    if (!fPath) {
      errors.push(`Floor ${fi} has missing or invalid GLB filename.`);
      continue;
    }
    const fParsed = parseGlbJsonChunk(fPath);
    if (!fParsed.valid) {
      errors.push(fParsed.error);
      continue;
    }
    if (fParsed.sizeBytes < 512) {
      errors.push(`Floor GLB too small (${fParsed.sizeBytes} bytes): ${fl.file}`);
      continue;
    }
    const fg = fParsed.json;
    const { byName: fByName, names: fNames } = indexNodesByName(fg);
    for (const reqNode of [`floor_${fi}`, `walls_f${fi}`, `slab_f${fi}`, `furniture_f${fi}`]) {
      if (!fByName.has(reqNode)) {
        errors.push(`${fl.file} missing required node "${reqNode}".`);
      }
    }
    errors.push(...validateEmbeddedResources(fg, fl.file));
    if (!includeWaterTank) {
      const tankNode = fNames.find((n) => WATER_TANK_NAME_RE.test(n));
      if (tankNode) {
        errors.push(`${fl.file} contains unexpected water tank node "${tankNode}".`);
      }
    }
  }

  // Verify every expected room GLB
  const expectedRooms = expectedFloors.flatMap((f) => (Array.isArray(f.rooms) ? f.rooms : []));
  const manifestRooms = Array.isArray(manifest.rooms) ? manifest.rooms : [];
  const exportedIds = new Set(manifestRooms.map((r) => r?.id));
  for (const rm of expectedRooms) {
    if (!exportedIds.has(rm.id)) {
      errors.push(`Missing exported room model for "${rm.id}" (${rm.name || 'room'}).`);
    }
  }
  for (const rm of manifestRooms) {
    const rPath = resolveInsideDir(outputDir, rm?.file);
    if (!rPath) {
      errors.push(`Room "${rm?.id || '?'}" has missing or invalid GLB filename.`);
      continue;
    }
    const rParsed = parseGlbJsonChunk(rPath);
    if (!rParsed.valid) {
      errors.push(rParsed.error);
      continue;
    }
    if (rParsed.sizeBytes < 512) {
      errors.push(`Room GLB too small (${rParsed.sizeBytes} bytes): ${rm.file}`);
      continue;
    }
    const rg = rParsed.json;
    const { byName: rByName } = indexNodesByName(rg);
    const rootName = `isolated_room_${rm.id}`;
    for (const reqNode of [rootName, 'room_floor', 'room_walls', 'room_furniture']) {
      if (!rByName.has(reqNode)) {
        errors.push(`${rm.file} missing required node "${reqNode}".`);
      }
    }
    errors.push(...validateEmbeddedResources(rg, rm.file));

    const rFloorIdx = rByName.get('room_floor');
    const rBounds = rFloorIdx !== undefined ? computeSubtreeBounds(rg, [rFloorIdx]) : null;
    if (!rBounds) {
      errors.push(`${rm.file} has empty or invalid room_floor mesh bounds.`);
    } else if (isValidBounds(rm.bbox)) {
      if (rBounds.wM < rm.bbox.wM - 0.5 || rBounds.dM < rm.bbox.dM - 0.5) {
        errors.push(`${rm.file} room_floor collapsed (${rBounds.wM.toFixed(2)}×${rBounds.dM.toFixed(2)}m vs bbox ${rm.bbox.wM.toFixed(2)}×${rm.bbox.dM.toFixed(2)}m).`);
      }
    }
  }

  return { valid: errors.length === 0, errors, manifest };
}
