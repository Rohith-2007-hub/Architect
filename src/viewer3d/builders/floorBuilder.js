/**
 * FloorBuilder — builds ground/lawn/road/parking site elements, building plinth,
 * per-floor structural slabs, room-specific tiled/wooden floor surfaces,
 * toggleable ceilings, and roof slab with parapet + overhead water tank.
 */

import * as THREE from '../../vendor/three/three.module.js';

/**
 * Scale top-face UVs of a horizontal BoxGeometry in real-world metres so
 * every room (small or huge) displays consistent physical tile/plank dimensions!
 */
export function scaleFloorTileUVs(geometry, wM, dM, tileSpanM = 1.2) {
  const uv = geometry.attributes?.uv;
  if (!uv) return;
  const rx = Math.max(0.5, wM / tileSpanM);
  const ry = Math.max(0.5, dM / tileSpanM);
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * rx, uv.getY(i) * ry);
  }
  uv.needsUpdate = true;
}

function getTileSpanM(roomType) {
  if (roomType === 'master_bedroom' || roomType === 'other_bedroom') return 1.5;
  if (roomType === 'attached_bath' || roomType === 'common_bath') return 0.9;
  if (roomType === 'kitchen' || roomType === 'utility') return 1.0;
  if (roomType === 'open_terrace') return 1.1;
  return 1.2;
}

function formatFtInShort(ft) {
  const totalIn = Math.round(ft * 12);
  const f = Math.floor(totalIn / 12);
  const i = totalIn % 12;
  return i === 0 ? `${f}'` : `${f}'-${i}"`;
}

/**
 * Create a clean, flat floor-decal mesh displaying room name + exact 2D clear dimensions.
 * Safe no-op in Node (headless tests) when `document` is unavailable.
 */
function makeFloorLabelMesh(name, dimsText, cx, y, cz, maxW, maxD) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 192;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);

  // Subtle translucent pill background so label reads cleanly on wood/tile
  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
  const rx = 24;
  ctx.beginPath();
  ctx.roundRect(18, 22, c.width - 36, c.height - 44, rx);
  ctx.fill();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 48px Inter, Segoe UI, sans-serif';
  ctx.fillText(name, c.width / 2, 76, c.width - 68);
  ctx.fillStyle = '#1e3a8a';
  ctx.font = '600 38px Inter, Segoe UI, sans-serif';
  ctx.fillText(dimsText, c.width / 2, 128, c.width - 68);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const planeW = Math.min(Math.max(1.1, maxW * 0.62), 2.5);
  const planeH = planeW * (c.height / c.width);
  if (planeH > maxD * 0.65) {
    const s = (maxD * 0.62) / planeH;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(planeW * s, planeH * s),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(cx, y, cz);
    return mesh;
  }
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(planeW, planeH),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(cx, y, cz);
  return mesh;
}

function addBox(group, w, h, d, cx, cy, cz, mat, castShadow = false, receiveShadow = true) {
  if (w <= 0.004 || h <= 0.004 || d <= 0.004) return null;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  mesh.position.set(cx, cy, cz);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  group.add(mesh);
  return mesh;
}

/**
 * Build the surrounding site ground, plot lawn, asphalt road with dashed centerline,
 * and plinth steps.
 */
export function buildSiteAndPlot(sceneData, mats) {
  const group = new THREE.Group();
  group.name = 'site_and_plot';
  const pb = sceneData.plot.bounds;
  const rb = sceneData.plot.roadBounds;

  // Extended subtle surrounding ground plane
  const groundSize = Math.max(pb.wM, pb.dM) * 4.5;
  const bg = new THREE.Mesh(new THREE.PlaneGeometry(groundSize, groundSize), mats.get('groundOutside'));
  bg.rotation.x = -Math.PI / 2;
  bg.position.y = -0.06;
  bg.receiveShadow = true;
  group.add(bg);

  // Plot grass/lawn base
  addBox(group, pb.wM, 0.06, pb.dM, pb.cxM, -0.02, pb.czM, mats.get('lawn'), false, true);

  // Real-world 1 m metric architectural ground grid (fixed spacing on EVERY plot so
  // large plots like 55×70 visibly span far more squares than compact 30×50 plots!)
  const gridSpanM = Math.ceil(Math.max(pb.wM, pb.dM) + 14);
  const grid = new THREE.GridHelper(gridSpanM, gridSpanM, 0x94a3b8, 0xcbd5e1);
  grid.position.set(0, -0.045, 0);
  if (grid.material) {
    const gm = Array.isArray(grid.material) ? grid.material : [grid.material];
    for (const m of gm) { m.transparent = true; m.opacity = 0.4; }
  }
  group.add(grid);

  // Road strip with white dashed centerline
  addBox(group, rb.wM, 0.08, rb.dM, rb.cxM, -0.03, rb.czM, mats.get('road'), false, true);
  const roadHoriz = rb.wM >= rb.dM;
  const dashCount = 7;
  const roadLen = roadHoriz ? rb.wM : rb.dM;
  for (let i = 0; i < dashCount; i++) {
    const t = ((i + 0.5) / dashCount) - 0.5;
    if (roadHoriz) {
      addBox(group, roadLen * 0.08, 0.015, 0.14, rb.cxM + t * roadLen * 0.9, 0.018, rb.czM, mats.get('roadLine'), false, false);
    } else {
      addBox(group, 0.14, 0.015, roadLen * 0.08, rb.cxM, 0.018, rb.czM + t * roadLen * 0.9, mats.get('roadLine'), false, false);
    }
  }

  return group;
}

/**
 * Build parking bay paving, pedestrian walkway, and clean stylized 3D cars/bikes.
 */
export function buildParkingArea(parking, mats) {
  const group = new THREE.Group();
  group.name = 'parking_area';
  if (!parking) return group;

  const bb = parking.bayBounds;
  addBox(group, bb.wM, 0.08, bb.dM, bb.cxM, 0.03, bb.czM, mats.get('paving'), false, true);

  if (parking.pedestrianPath) {
    const pp = parking.pedestrianPath;
    addBox(group, pp.wM, 0.09, pp.dM, pp.cxM, 0.035, pp.czM, mats.get('pedestrianPath'), false, true);
  }

  for (const v of parking.vehicles || []) {
    const vb = v.bounds;
    const vg = new THREE.Group();
    if (v.kind === 'car') {
      const horiz = vb.wM >= vb.dM;
      const len = horiz ? vb.wM : vb.dM;
      const wid = horiz ? vb.dM : vb.wM;
      // Lower chassis
      const body = new THREE.Mesh(new THREE.BoxGeometry(len * 0.92, 0.58, wid * 0.9), mats.get('carBody'));
      body.position.y = 0.52;
      body.castShadow = true;
      body.receiveShadow = true;
      vg.add(body);
      // Cabin roof
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(len * 0.52, 0.54, wid * 0.8), mats.get('carGlass'));
      cabin.position.set(-len * 0.03, 1.06, 0);
      cabin.castShadow = true;
      vg.add(cabin);
      // Roof cap
      const cap = new THREE.Mesh(new THREE.BoxGeometry(len * 0.44, 0.07, wid * 0.78), mats.get('carBody'));
      cap.position.set(-len * 0.03, 1.35, 0);
      vg.add(cap);
      // 4 wheels
      const wheelGeo = new THREE.CylinderGeometry(0.3, 0.3, 0.18, 14);
      wheelGeo.rotateX(Math.PI / 2);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const wh = new THREE.Mesh(wheelGeo, mats.get('carWheel'));
          wh.position.set(sx * len * 0.3, 0.3, sz * (wid * 0.46));
          wh.castShadow = true;
          vg.add(wh);
        }
      }
      if (!horiz) vg.rotation.y = Math.PI / 2;
      vg.position.set(vb.cxM, 0.06, vb.czM);
    } else {
      // Stylized two-wheeler scooter/bike
      const horiz = vb.wM >= vb.dM;
      const len = horiz ? vb.wM : vb.dM;
      const body = new THREE.Mesh(new THREE.BoxGeometry(len * 0.78, 0.45, 0.28), mats.get('carBody'));
      body.position.y = 0.58;
      body.castShadow = true;
      vg.add(body);
      const seat = new THREE.Mesh(new THREE.BoxGeometry(len * 0.36, 0.14, 0.24), mats.get('carWheel'));
      seat.position.set(-len * 0.08, 0.84, 0);
      vg.add(seat);
      const wheelGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.1, 12);
      wheelGeo.rotateX(Math.PI / 2);
      for (const sx of [-1, 1]) {
        const wh = new THREE.Mesh(wheelGeo, mats.get('carWheel'));
        wh.position.set(sx * len * 0.33, 0.28, 0);
        wh.castShadow = true;
        vg.add(wh);
      }
      if (!horiz) vg.rotation.y = Math.PI / 2;
      vg.position.set(vb.cxM, 0.06, vb.czM);
    }
    group.add(vg);
  }

  return group;
}

/**
 * Build the rear corner outdoor washroom (Options 1 & 3) if present in the 2D plan.
 */
export function buildRearCornerBath(rb, mats) {
  const group = new THREE.Group();
  group.name = 'rear_corner_bath';
  if (!rb) return group;
  const b = rb.bounds;
  const h = 2.45;
  const t = 0.15;
  const extMat = mats.get('wallExterior');
  const flMat = mats.get('floorBath');
  // Base slab
  addBox(group, b.wM, 0.14, b.dM, b.cxM, 0.07, b.czM, mats.get('plinth'), false, true);
  addBox(group, b.wM - 2 * t, 0.03, b.dM - 2 * t, b.cxM, 0.15, b.czM, flMat, false, true);
  // 4 low enclosure walls & slim roof slab
  addBox(group, b.wM, h, t, b.cxM, 0.14 + h / 2, b.minZM + t / 2, extMat, true, true);
  addBox(group, b.wM, h, t, b.cxM, 0.14 + h / 2, b.maxZM - t / 2, extMat, true, true);
  addBox(group, t, h, b.dM, b.minXM + t / 2, 0.14 + h / 2, b.czM, extMat, true, true);
  addBox(group, t, h, b.dM, b.maxXM - t / 2, 0.14 + h / 2, b.czM, extMat, true, true);
  addBox(group, b.wM + 0.12, 0.14, b.dM + 0.12, b.cxM, 0.14 + h + 0.07, b.czM, mats.get('roof'), true, true);
  return group;
}

/**
 * Build plinth base (under Ground Floor) including optional L-shape front wing.
 */
export function buildPlinth(envelope, mats) {
  const group = new THREE.Group();
  group.name = 'building_plinth';
  const h = envelope.plinthHeightM;
  const ob = envelope.outerBounds;
  addBox(group, ob.wM + 0.16, h, ob.dM + 0.16, ob.cxM, h / 2, ob.czM, mats.get('plinth'), true, true);
  if (envelope.frontWingOuterBounds) {
    const wb = envelope.frontWingOuterBounds;
    addBox(group, wb.wM + 0.12, h, wb.dM + 0.12, wb.cxM, h / 2, wb.czM, mats.get('plinth'), true, true);
  }
  return group;
}

/**
 * Build floor slab & room-specific tiled/wooden floor finish surfaces for one floor.
 */
export function buildFloorSlabsAndSurfaces(floorData, envelope, mats) {
  const slabGroup = new THREE.Group();
  slabGroup.name = `slab_f${floorData.floorIndex}`;
  const surfaceGroup = new THREE.Group();
  surfaceGroup.name = `surfaces_f${floorData.floorIndex}`;

  const yTop = floorData.baseElevM;
  const slabT = floorData.slabThicknessM;

  // Structural slab under every enclosed/terrace room part on this floor
  if (floorData.floorIndex > 0) {
    // Upper floors: build structural slab matching actual floor parts + slight fascia overhang
    for (const p of floorData.parts) {
      const b = p.bounds;
      addBox(slabGroup, b.wM + 0.25, slabT, b.dM + 0.25, b.cxM, yTop - slabT / 2, b.czM, mats.get('slab'), true, true);
    }
  } else {
    // Ground floor: plinth handles main mass; thin subfloor slab under outer envelope
    const ob = envelope.outerBounds;
    addBox(slabGroup, ob.wM, 0.08, ob.dM, ob.cxM, yTop - 0.04, ob.czM, mats.get('slab'), false, true);
    if (envelope.frontWingOuterBounds) {
      const wb = envelope.frontWingOuterBounds;
      addBox(slabGroup, wb.wM, 0.08, wb.dM, wb.cxM, yTop - 0.04, wb.czM, mats.get('slab'), false, true);
    }
  }

  // Room-specific floor tiles/wood scaled to TRUE real-world metric tile size!
  // (So big rooms visibly contain far more tiles/planks than small rooms!)
  const tileT = 0.025;
  for (const p of floorData.parts) {
    const b = p.bounds;
    const mat = mats.getFloorMaterial(p.type);
    const pad = p.mergeGroup ? 0.14 : 0.04;
    const fw = b.wM + pad;
    const fd = b.dM + pad;
    const geo = new THREE.BoxGeometry(fw, tileT, fd);
    scaleFloorTileUVs(geo, fw, fd, getTileSpanM(p.type));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(b.cxM, yTop + tileT / 2, b.czM);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    surfaceGroup.add(mesh);
  }

  // Subtle floor dimension decals matching the EXACT 2D plan clear dimensions
  for (const rm of floorData.rooms || []) {
    if (rm.type === 'passage' || rm.type === 'open_terrace') continue;
    const primary = rm.parts.find((x) => !x.isExtension) || rm.parts[0];
    if (!primary) continue;
    const pb = primary.bounds;
    const dimsText = rm.isMergedShape
      ? `${Math.round(rm.areaSqFt)} sq ft`
      : `${formatFtInShort(rm.bbox.wFt)} × ${formatFtInShort(rm.bbox.dFt)}`;
    const lbl = makeFloorLabelMesh(rm.name, dimsText, pb.cxM, yTop + tileT + 0.008, pb.czM, pb.wM, pb.dM);
    if (lbl) surfaceGroup.add(lbl);
  }

  return { slabGroup, surfaceGroup };
}

/**
 * Build toggleable ceiling / roof slab covering enclosed rooms ONLY (open terraces stay open sky!).
 */
export function buildFloorCeilingAndRoof(floorData, mats) {
  const ceilingGroup = new THREE.Group();
  ceilingGroup.name = `ceiling_f${floorData.floorIndex}`;
  const roofGroup = new THREE.Group();
  roofGroup.name = `roof_f${floorData.floorIndex}`;

  const yCeil = floorData.baseElevM + floorData.clearWallHeightM;
  const slabT = floorData.slabThicknessM;
  const isTop = floorData.isTopFloor;

  for (const p of floorData.parts) {
    if (p.type === 'open_terrace') continue;
    const b = p.bounds;
    const pad = p.mergeGroup ? 0.24 : 0.22;
    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(b.wM + pad, b.dM + pad), mats.get('ceiling'));
    ceil.rotation.x = Math.PI / 2;
    ceil.position.set(b.cxM, yCeil - 0.01, b.czM);
    ceilingGroup.add(ceil);

    if (isTop) {
      addBox(roofGroup, b.wM + 0.45, slabT, b.dM + 0.45, b.cxM, yCeil + slabT / 2, b.czM, mats.get('roof'), true, true);
    }
  }

  // Add subtle clean roof parapet & overhead water tank on top floor for realistic Indian house silhouette
  if (isTop && floorData.enclosedSlabs.length > 0) {
    const minX = Math.min(...floorData.enclosedSlabs.map((s) => s.minXM)) - 0.16;
    const maxX = Math.max(...floorData.enclosedSlabs.map((s) => s.maxXM)) + 0.16;
    const minZ = Math.min(...floorData.enclosedSlabs.map((s) => s.minZM)) - 0.16;
    const maxZ = Math.max(...floorData.enclosedSlabs.map((s) => s.maxZM)) + 0.16;
    const pH = 0.85;
    const pT = 0.15;
    const yBase = yCeil + slabT;
    const w = maxX - minX;
    const d = maxZ - minZ;
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const pMat = mats.get('parapet');
    const cMat = mats.get('compoundCap');

    addBox(roofGroup, w, pH, pT, cx, yBase + pH / 2, minZ + pT / 2, pMat, true, true);
    addBox(roofGroup, w, pH, pT, cx, yBase + pH / 2, maxZ - pT / 2, pMat, true, true);
    addBox(roofGroup, pT, pH, d, minX + pT / 2, yBase + pH / 2, cz, pMat, true, true);
    addBox(roofGroup, pT, pH, d, maxX - pT / 2, yBase + pH / 2, cz, pMat, true, true);
    addBox(roofGroup, w + 0.05, 0.06, pT + 0.05, cx, yBase + pH + 0.03, minZ + pT / 2, cMat, false, true);
    addBox(roofGroup, w + 0.05, 0.06, pT + 0.05, cx, yBase + pH + 0.03, maxZ - pT / 2, cMat, false, true);
    addBox(roofGroup, pT + 0.05, 0.06, d + 0.05, minX + pT / 2, yBase + pH + 0.03, cz, cMat, false, true);
    addBox(roofGroup, pT + 0.05, 0.06, d + 0.05, maxX - pT / 2, yBase + pH + 0.03, cz, cMat, false, true);

    // Overhead Sintex-style cylindrical water tank tucked on rear corner above slab
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 1.05, 20), mats.get('waterTank'));
    tank.position.set(minX + 1.15, yBase + 0.55, minZ + 1.15);
    tank.castShadow = true;
    roofGroup.add(tank);
  }

  return { ceilingGroup, roofGroup };
}
