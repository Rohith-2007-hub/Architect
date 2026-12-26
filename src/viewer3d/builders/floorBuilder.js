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
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(cx, y, cz);
    return mesh;
  }
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(planeW, planeH),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })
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

  // Tasteful real-world-metric landscaping along compound perimeter (fixed shrub size makes 30x50 vs 55x70 scale obvious!)
  const env = sceneData.envelope?.outerBounds;
  const frontSide = sceneData.facing || 'south';
  const corners = [
    { x: pb.minXM + 0.55, z: pb.minZM + 0.55 },
    { x: pb.maxXM - 0.55, z: pb.minZM + 0.55 },
    { x: pb.minXM + 0.55, z: pb.maxZM - 0.55 },
    { x: pb.maxXM - 0.55, z: pb.maxZM - 0.55 },
  ];
  const parkingBox = sceneData.parking?.bayBounds;
  const rearBathBox = sceneData.rearCornerBath?.bounds;
  for (let ci = 0; ci < corners.length; ci++) {
    const c = corners[ci];
    const hitsParking = parkingBox && c.x >= parkingBox.minXM - 0.9 && c.x <= parkingBox.maxXM + 0.9 && c.z >= parkingBox.minZM - 0.9 && c.z <= parkingBox.maxZM + 0.9;
    const hitsBath = rearBathBox && c.x >= rearBathBox.minXM - 0.8 && c.x <= rearBathBox.maxXM + 0.8 && c.z >= rearBathBox.minZM - 0.8 && c.z <= rearBathBox.maxZM + 0.8;
    const hitsHouse = env && c.x >= env.minXM - 0.55 && c.x <= env.maxXM + 0.55 && c.z >= env.minZM - 0.55 && c.z <= env.maxZM + 0.55;
    if (hitsParking || hitsBath || hitsHouse) continue;
    // Low concrete planter + subtle rounded evergreen shrub
    addBox(group, 0.72, 0.24, 0.72, c.x, 0.12, c.z, mats.get('planterBox'), true, true);
    const bush = new THREE.Mesh(new THREE.SphereGeometry(0.29, 10, 8), mats.get(ci % 2 === 0 ? 'shrubDark' : 'shrubLight'));
    bush.position.set(c.x, 0.42, c.z);
    bush.scale.set(1.0, 0.86, 1.0);
    bush.castShadow = true;
    bush.receiveShadow = true;
    group.add(bush);
  }
  // Subtle flanking roadside avenue accent trees outside plot corners (clear of gates & road!)
  const treeOffset = 1.65;
  const treeSpots = frontSide === 'north'
    ? [{ x: pb.minXM - treeOffset, z: pb.minZM + 0.8 }, { x: pb.maxXM + treeOffset, z: pb.minZM + 0.8 }]
    : frontSide === 'south'
      ? [{ x: pb.minXM - treeOffset, z: pb.maxZM - 0.8 }, { x: pb.maxXM + treeOffset, z: pb.maxZM - 0.8 }]
      : frontSide === 'east'
        ? [{ x: pb.maxXM - 0.8, z: pb.minZM - treeOffset }, { x: pb.maxXM - 0.8, z: pb.maxZM + treeOffset }]
        : [{ x: pb.minXM + 0.8, z: pb.minZM - treeOffset }, { x: pb.minXM + 0.8, z: pb.maxZM + treeOffset }];
  for (const tp of treeSpots) {
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.13, 1.6, 8), mats.get('bark'));
    trunk.position.set(tp.x, 0.8, tp.z);
    trunk.castShadow = true;
    group.add(trunk);
    const crown = new THREE.Mesh(new THREE.SphereGeometry(0.85, 12, 10), mats.get('shrubLight'));
    crown.position.set(tp.x, 2.05, tp.z);
    crown.scale.set(1.05, 0.92, 1.05);
    crown.castShadow = true;
    group.add(crown);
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
 * Build slim 9"×9" architectural RCC porch columns supporting Ground Floor extended ceiling slab.
 */
export function buildPorticoColumns(frontCeilingSlab, yCeilM, mats) {
  const group = new THREE.Group();
  group.name = 'portico_columns';
  const colliders = [];
  if (!frontCeilingSlab?.columns?.length) return { group, colliders };

  const shaftMat = mats.get('wallExterior');
  const plinthMat = mats.get('plinth');
  const trimMat = mats.get('wallTrim');
  const pedH = 0.14;
  const capH = 0.12;
  const shaftH = Math.max(0.5, yCeilM - pedH - capH);

  for (const col of frontCeilingSlab.columns) {
    const b = col.bounds;
    if (!b) continue;
    addBox(group, b.wM + 0.06, pedH, b.dM + 0.06, b.cxM, pedH / 2, b.czM, plinthMat, true, true);
    addBox(group, b.wM, shaftH, b.dM, b.cxM, pedH + shaftH / 2, b.czM, shaftMat, true, true);
    addBox(group, b.wM + 0.05, capH, b.dM + 0.05, b.cxM, yCeilM - capH / 2, b.czM, trimMat, true, true);
    colliders.push({
      minX: b.minXM,
      maxX: b.maxXM,
      minZ: b.minZM,
      maxZ: b.maxZM,
      minY: 0,
      maxY: yCeilM,
      floorIndex: 0,
    });
  }
  return { group, colliders };
}

/**
 * Build First-Floor cantilevered perimeter parapet / compound wall along the wider
 * Vastu setback side (`wideSetbackSide`), plus slim cantilevered RCC tie beams so
 * the Ground Floor setback remains open to sky for ventilation & natural light.
 */
export function buildUpperCompoundWalls(ucw, baseElevM, mats) {
  const group = new THREE.Group();
  group.name = 'upper_compound_walls';
  const colliders = [];
  if (!ucw?.segments?.length) return { group, colliders };

  const wallMat = mats.get('parapet');
  const capMat = mats.get('compoundCap');
  const beamMat = mats.get('slab');
  const pH = ucw.heightM || 0.99;
  const ledgeH = 0.16;
  const beamH = 0.22;

  for (const seg of ucw.segments) {
    const b = seg.bounds;
    if (!b) continue;
    // Continuous structural cantilevered edge ledge directly under the parapet
    addBox(group, b.wM, ledgeH, b.dM, b.cxM, baseElevM - ledgeH / 2, b.czM, beamMat, true, true);
    // Thin perimeter compound / parapet wall at F1 level
    addBox(group, b.wM, pH, b.dM, b.cxM, baseElevM + pH / 2, b.czM, wallMat, true, true);
    // Coping cap
    addBox(group, b.wM + 0.04, 0.06, b.dM + 0.04, b.cxM, baseElevM + pH + 0.03, b.czM, capMat, true, true);
    colliders.push({
      minX: b.minXM,
      maxX: b.maxXM,
      minZ: b.minZM,
      maxZ: b.maxZM,
      minY: baseElevM,
      maxY: baseElevM + pH,
      floorIndex: 1,
    });
  }

  // Slim concrete tie beams tying the cantilevered wall back into the F1 slab/house edge
  for (const tb of ucw.tieBeams || []) {
    const b = tb.bounds;
    if (!b) continue;
    addBox(group, b.wM, beamH, b.dM, b.cxM, baseElevM - beamH / 2, b.czM, beamMat, true, true);
  }

  return { group, colliders };
}

/**
 * Build floor slab & room-specific tiled/wooden floor finish surfaces for one floor.
 */
export function buildFloorSlabsAndSurfaces(floorData, envelope, mats, plotBounds = null) {
  const slabGroup = new THREE.Group();
  slabGroup.name = `slab_f${floorData.floorIndex}`;
  const surfaceGroup = new THREE.Group();
  surfaceGroup.name = `surfaces_f${floorData.floorIndex}`;

  const yTop = floorData.baseElevM;
  const slabT = floorData.slabThicknessM;

  const clampSlabPad = (b, padEach) => {
    let x0 = b.minXM - padEach;
    let x1 = b.maxXM + padEach;
    let z0 = b.minZM - padEach;
    let z1 = b.maxZM + padEach;
    if (plotBounds) {
      if (x0 < plotBounds.minXM) x0 = plotBounds.minXM;
      if (x1 > plotBounds.maxXM) x1 = plotBounds.maxXM;
      if (z0 < plotBounds.minZM) z0 = plotBounds.minZM;
      if (z1 > plotBounds.maxZM) z1 = plotBounds.maxZM;
    }
    return { w: Math.max(0.05, x1 - x0), d: Math.max(0.05, z1 - z0), cx: (x0 + x1) / 2, cz: (z0 + z1) / 2 };
  };

  // Helper: coordinate-compressed strictly disjoint rectangle union (zero overlapping coplanar z-fighting!)
  const disjointUnionRects = (rawRects) => {
    const plates = rawRects.filter((r) => r && r.maxXM - r.minXM > 0.005 && r.maxZM - r.minZM > 0.005);
    if (!plates.length) return [];
    const xs = uniqueSortedCoords(plates.flatMap((p) => [p.minXM, p.maxXM]));
    const zs = uniqueSortedCoords(plates.flatMap((p) => [p.minZM, p.maxZM]));
    const nx = xs.length - 1;
    const nz = zs.length - 1;
    if (nx <= 0 || nz <= 0) return [];
    const used = Array.from({ length: nz }, () => new Array(nx).fill(false));
    const filled = Array.from({ length: nz }, (_, iz) => {
      const cz = (zs[iz] + zs[iz + 1]) / 2;
      return Array.from({ length: nx }, (_, ix) => {
        const cx = (xs[ix] + xs[ix + 1]) / 2;
        return plates.some((p) => cx >= p.minXM && cx <= p.maxXM && cz >= p.minZM && cz <= p.maxZM);
      });
    });
    const out = [];
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        if (!filled[iz][ix] || used[iz][ix]) continue;
        let xEnd = ix + 1;
        while (xEnd < nx && filled[iz][xEnd] && !used[iz][xEnd]) xEnd++;
        let zEnd = iz + 1;
        while (zEnd < nz) {
          let rowOk = true;
          for (let k = ix; k < xEnd; k++) {
            if (!filled[zEnd][k] || used[zEnd][k]) { rowOk = false; break; }
          }
          if (!rowOk) break;
          zEnd++;
        }
        for (let r = iz; r < zEnd; r++) for (let c = ix; c < xEnd; c++) used[r][c] = true;
        out.push({
          minXM: xs[ix], maxXM: xs[xEnd], minZM: zs[iz], maxZM: zs[zEnd],
          wM: xs[xEnd] - xs[ix], dM: zs[zEnd] - zs[iz],
          cxM: (xs[ix] + xs[xEnd]) / 2, czM: (zs[iz] + zs[zEnd]) / 2,
        });
      }
    }
    return out;
  };

  // Structural slab under every enclosed/terrace room part on this floor (strictly disjoint union -> zero z-fighting!)
  if (floorData.floorIndex > 0) {
    const slabInputs = [];
    for (const p of floorData.parts) {
      if (p.isFrontSlabTerrace) continue;
      const sb = clampSlabPad(p.bounds, 0.125);
      slabInputs.push({ minXM: sb.cx - sb.w / 2, maxXM: sb.cx + sb.w / 2, minZM: sb.cz - sb.d / 2, maxZM: sb.cz + sb.d / 2 });
    }
    const f1SlabOuters = envelope.frontCeilingSlab?.upperOuterBoundsList?.length
      ? envelope.frontCeilingSlab.upperOuterBoundsList
      : (envelope.frontCeilingSlab?.outerBoundsList || []);
    if (floorData.floorIndex === 1 && f1SlabOuters.length) {
      for (const ob of f1SlabOuters) {
        slabInputs.push({ minXM: ob.minXM, maxXM: ob.maxXM, minZM: ob.minZM, maxZM: ob.maxZM });
      }
    }
    for (const tb of floorData.terraceBridges || []) {
      const b = tb.bounds;
      slabInputs.push({ minXM: b.minXM - 0.02, maxXM: b.maxXM + 0.02, minZM: b.minZM - 0.02, maxZM: b.maxZM + 0.02 });
    }
    for (const u of disjointUnionRects(slabInputs)) {
      addBox(slabGroup, u.wM, slabT, u.dM, u.cxM, yTop - slabT / 2, u.czM, mats.get('slab'), true, true);
    }
  } else {
    // Ground floor: plinth handles main mass; disjoint subfloor slab under outer envelope
    const gInputs = [{ minXM: envelope.outerBounds.minXM, maxXM: envelope.outerBounds.maxXM, minZM: envelope.outerBounds.minZM, maxZM: envelope.outerBounds.maxZM }];
    if (envelope.frontWingOuterBounds) {
      const wb = envelope.frontWingOuterBounds;
      gInputs.push({ minXM: wb.minXM, maxXM: wb.maxXM, minZM: wb.minZM, maxZM: wb.maxZM });
    }
    for (const u of disjointUnionRects(gInputs)) {
      addBox(slabGroup, u.wM, 0.08, u.dM, u.cxM, yTop - 0.04, u.czM, mats.get('slab'), false, true);
    }
  }

  // Room-specific floor tiles/wood: coordinate-compressed strictly disjoint rectangles
  // so ZERO coplanar overlap occurs anywhere while keeping merged wings seamless!
  const tileT = 0.025;
  const tileCandidates = [];
  for (const p of floorData.parts) {
    const b = p.bounds;
    tileCandidates.push({ minXM: b.minXM, maxXM: b.maxXM, minZM: b.minZM, maxZM: b.maxZM, type: p.type, mg: p.mergeGroup || null });
  }
  for (const tb of floorData.terraceBridges || []) {
    const b = tb.bounds;
    tileCandidates.push({ minXM: b.minXM, maxXM: b.maxXM, minZM: b.minZM, maxZM: b.maxZM, type: 'open_terrace', mg: null });
  }
  // Fill thin (<= 0.14 m) gaps strictly between adjacent parts of the same mergeGroup OR open_terrace bays
  const seamFills = [];
  for (let i = 0; i < tileCandidates.length; i++) {
    for (let j = i + 1; j < tileCandidates.length; j++) {
      const a = tileCandidates[i];
      const b = tileCandidates[j];
      const sameSeam = (a.type === 'open_terrace' && b.type === 'open_terrace') || (a.mg && b.mg && a.mg === b.mg);
      if (!sameSeam) continue;
      const ovZ0 = Math.max(a.minZM, b.minZM);
      const ovZ1 = Math.min(a.maxZM, b.maxZM);
      const ovX0 = Math.max(a.minXM, b.minXM);
      const ovX1 = Math.min(a.maxXM, b.maxXM);
      const gapX = Math.max(a.minXM - b.maxXM, b.minXM - a.maxXM, 0);
      const gapZ = Math.max(a.minZM - b.maxZM, b.minZM - a.maxZM, 0);
      if (ovZ1 - ovZ0 > 0.02 && gapX > 0.002 && gapX <= 0.25) {
        seamFills.push({ minXM: Math.min(a.maxXM, b.maxXM), maxXM: Math.max(a.minXM, b.minXM), minZM: ovZ0, maxZM: ovZ1, type: a.type });
      } else if (ovX1 - ovX0 > 0.02 && gapZ > 0.002 && gapZ <= 0.25) {
        seamFills.push({ minXM: ovX0, maxXM: ovX1, minZM: Math.min(a.maxZM, b.maxZM), maxZM: Math.max(a.minZM, b.minZM), type: a.type });
      }
    }
  }
  const allTiles = [...tileCandidates, ...seamFills];
  const tXs = uniqueSortedCoords(allTiles.flatMap((t) => [t.minXM, t.maxXM]));
  const tZs = uniqueSortedCoords(allTiles.flatMap((t) => [t.minZM, t.maxZM]));
  const tNx = tXs.length - 1;
  const tNz = tZs.length - 1;
  if (tNx > 0 && tNz > 0) {
    const cellType = Array.from({ length: tNz }, (_, iz) => {
      const cz = (tZs[iz] + tZs[iz + 1]) / 2;
      return Array.from({ length: tNx }, (_, ix) => {
        const cx = (tXs[ix] + tXs[ix + 1]) / 2;
        const hit = allTiles.find((t) => cx >= t.minXM && cx <= t.maxXM && cz >= t.minZM && cz <= t.maxZM);
        return hit ? hit.type : null;
      });
    });
    const tUsed = Array.from({ length: tNz }, () => new Array(tNx).fill(false));
    for (let iz = 0; iz < tNz; iz++) {
      for (let ix = 0; ix < tNx; ix++) {
        const tp = cellType[iz][ix];
        if (!tp || tUsed[iz][ix]) continue;
        let xEnd = ix + 1;
        while (xEnd < tNx && cellType[iz][xEnd] === tp && !tUsed[iz][xEnd]) xEnd++;
        let zEnd = iz + 1;
        while (zEnd < tNz) {
          let ok = true;
          for (let k = ix; k < xEnd; k++) {
            if (cellType[zEnd][k] !== tp || tUsed[zEnd][k]) { ok = false; break; }
          }
          if (!ok) break;
          zEnd++;
        }
        for (let r = iz; r < zEnd; r++) for (let c = ix; c < xEnd; c++) tUsed[r][c] = true;
        const fw = tXs[xEnd] - tXs[ix];
        const fd = tZs[zEnd] - tZs[iz];
        if (fw <= 0.004 || fd <= 0.004) continue;
        const geo = new THREE.BoxGeometry(fw, tileT, fd);
        scaleFloorTileUVs(geo, fw, fd, getTileSpanM(tp));
        const mesh = new THREE.Mesh(geo, mats.getFloorMaterial(tp));
        mesh.position.set((tXs[ix] + tXs[xEnd]) / 2, yTop + tileT / 2, (tZs[iz] + tZs[zEnd]) / 2);
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        surfaceGroup.add(mesh);
      }
    }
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

function subtractIntervals1D(lo, hi, cov) {
  const clean = cov
    .map(([a, b]) => [Math.max(lo, a), Math.min(hi, b)])
    .filter(([a, b]) => b - a > 0.02)
    .sort((a, b) => a[0] - b[0]);
  const res = [];
  let cur = lo;
  for (const [a, b] of clean) {
    if (a > cur + 0.02) res.push([cur, a]);
    cur = Math.max(cur, b);
  }
  if (hi > cur + 0.02) res.push([cur, hi]);
  return res.filter(([a, b]) => b - a >= 0.08);
}

function uniqueSortedCoords(vals, tol = 0.005) {
  const sorted = vals.slice().sort((a, b) => a - b);
  const out = [];
  for (const v of sorted) {
    if (out.length === 0 || v - out[out.length - 1] > tol) out.push(v);
  }
  return out;
}

function mergeContiguousSpans(spans, tol = 0.015) {
  if (!spans.length) return [];
  const sorted = spans.slice().sort((a, b) => a[0] - b[0]);
  const merged = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i++) {
    const [a, b] = sorted[i];
    const last = merged[merged.length - 1];
    if (a <= last[1] + tol) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

/**
 * Trace the exact exterior boundary of the 2D union of rectilinear `plates`
 * via coordinate compression so contiguous rooms NEVER produce crenellated wall slots!
 */
function buildUnionRoofParapets(roofGroup, plates, pH, pT, yBase, pMat, cMat, cutouts = [], floorIndex = 0) {
  const colliders = [];
  if (!plates.length) return colliders;

  const xs = uniqueSortedCoords(plates.flatMap((p) => [p.minXM, p.maxXM]));
  const zs = uniqueSortedCoords(plates.flatMap((p) => [p.minZM, p.maxZM]));
  const nx = xs.length - 1;
  const nz = zs.length - 1;
  if (nx <= 0 || nz <= 0) return colliders;

  const filled = Array.from({ length: nz }, (_, iz) => {
    const cz = (zs[iz] + zs[iz + 1]) / 2;
    return Array.from({ length: nx }, (_, ix) => {
      const cx = (xs[ix] + xs[ix + 1]) / 2;
      return plates.some((p) => cx >= p.minXM && cx <= p.maxXM && cz >= p.minZM && cz <= p.maxZM);
    });
  });

  const edgeBuckets = new Map();
  const pushEdge = (side, coord, a, b) => {
    const key = `${side}:${coord.toFixed(3)}`;
    if (!edgeBuckets.has(key)) edgeBuckets.set(key, { side, coord, spans: [] });
    edgeBuckets.get(key).spans.push([a, b]);
  };

  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      if (!filled[iz][ix]) continue;
      if (iz === 0 || !filled[iz - 1][ix]) pushEdge('north', zs[iz], xs[ix], xs[ix + 1]);
      if (iz === nz - 1 || !filled[iz + 1][ix]) pushEdge('south', zs[iz + 1], xs[ix], xs[ix + 1]);
      if (ix === 0 || !filled[iz][ix - 1]) pushEdge('west', xs[ix], zs[iz], zs[iz + 1]);
      if (ix === nx - 1 || !filled[iz][ix + 1]) pushEdge('east', xs[ix + 1], zs[iz], zs[iz + 1]);
    }
  }

  // Emit horizontal parapets first and record their occupied [minZ, maxZ]×[minX, maxX] corner bands
  // so vertical parapets trim cleanly flush with zero corner z-fighting or coping overlap!
  const hBands = [];
  const entries = Array.from(edgeBuckets.values());
  const hEntries = entries.filter((e) => e.side === 'north' || e.side === 'south');
  const vEntries = entries.filter((e) => e.side === 'west' || e.side === 'east');

  const getCutoutCov = (side, coord, isH) => {
    const cov = [];
    for (const c of cutouts) {
      if (!c) continue;
      const touches = side === 'north'
        ? (Math.abs(c.maxZM - coord) <= 0.08 || (c.minZM <= coord + 0.06 && c.maxZM >= coord - 0.06))
        : side === 'south'
          ? (Math.abs(c.minZM - coord) <= 0.08 || (c.minZM <= coord + 0.06 && c.maxZM >= coord - 0.06))
          : side === 'west'
            ? (Math.abs(c.maxXM - coord) <= 0.08 || (c.minXM <= coord + 0.06 && c.maxXM >= coord - 0.06))
            : (Math.abs(c.minXM - coord) <= 0.08 || (c.minXM <= coord + 0.06 && c.maxXM >= coord - 0.06));
      if (touches) cov.push(isH ? [c.minXM - 0.04, c.maxXM + 0.04] : [c.minZM - 0.04, c.maxZM + 0.04]);
    }
    return cov;
  };

  for (const { side, coord, spans } of hEntries) {
    const cov = getCutoutCov(side, coord, true);
    const cz = side === 'north' ? coord + pT / 2 : coord - pT / 2;
    for (const [s0, s1] of mergeContiguousSpans(spans)) {
      for (const [a, b] of subtractIntervals1D(s0, s1, cov)) {
        const len = b - a;
        const mid = (a + b) / 2;
        addBox(roofGroup, len, pH, pT, mid, yBase + pH / 2, cz, pMat, true, true);
        addBox(roofGroup, len, 0.06, pT + 0.04, mid, yBase + pH + 0.03, cz, cMat, false, true);
        hBands.push({ minX: a - 0.02, maxX: b + 0.02, minZ: cz - pT / 2 - 0.02, maxZ: cz + pT / 2 + 0.02 });
        colliders.push({ minX: a, maxX: b, minZ: cz - pT / 2, maxZ: cz + pT / 2, minY: yBase, maxY: yBase + pH, floorIndex });
      }
    }
  }

  for (const { side, coord, spans } of vEntries) {
    const cx = side === 'west' ? coord + pT / 2 : coord - pT / 2;
    const cov = getCutoutCov(side, coord, false);
    for (const hb of hBands) {
      if (cx + pT / 2 > hb.minX && cx - pT / 2 < hb.maxX) {
        cov.push([hb.minZ, hb.maxZ]);
      }
    }
    for (const [s0, s1] of mergeContiguousSpans(spans)) {
      for (const [a, b] of subtractIntervals1D(s0, s1, cov)) {
        const len = b - a;
        const mid = (a + b) / 2;
        addBox(roofGroup, pT, pH, len, cx, yBase + pH / 2, mid, pMat, true, true);
        addBox(roofGroup, pT + 0.04, 0.06, Math.max(0.02, len - 0.004), cx, yBase + pH + 0.03, mid, cMat, false, true);
        colliders.push({ minX: cx - pT / 2, maxX: cx + pT / 2, minZ: a, maxZ: b, minY: yBase, maxY: yBase + pH, floorIndex });
      }
    }
  }
  return colliders;
}

/**
 * Build toggleable ceiling / roof slab covering enclosed rooms + Ground Floor portico overhang
 * (upper-floor open terraces stay genuinely open-to-sky!).
 */
export function buildFloorCeilingAndRoof(floorData, mats, envelope = null, externalStair = null, plotBounds = null) {
  const ceilingGroup = new THREE.Group();
  ceilingGroup.name = `ceiling_f${floorData.floorIndex}`;
  const roofGroup = new THREE.Group();
  roofGroup.name = `roof_f${floorData.floorIndex}`;
  const colliders = [];

  const yCeil = floorData.baseElevM + floorData.clearWallHeightM;
  const slabT = floorData.slabThicknessM;
  const isTop = floorData.isTopFloor;
  const frontSlabOuters = floorData.floorIndex === 0 ? (envelope?.frontCeilingSlab?.outerBoundsList || []) : [];

  const clampPlate = (b, padEach) => {
    let minXM = b.minXM - padEach;
    let maxXM = b.maxXM + padEach;
    let minZM = b.minZM - padEach;
    let maxZM = b.maxZM + padEach;
    if (plotBounds) {
      if (minXM < plotBounds.minXM) minXM = plotBounds.minXM;
      if (maxXM > plotBounds.maxXM) maxXM = plotBounds.maxXM;
      if (minZM < plotBounds.minZM) minZM = plotBounds.minZM;
      if (maxZM > plotBounds.maxZM) maxZM = plotBounds.maxZM;
    }
    return { minXM, maxXM, minZM, maxZM, wM: Math.max(0.05, maxXM - minXM), dM: Math.max(0.05, maxZM - minZM), cxM: (minXM + maxXM) / 2, czM: (minZM + maxZM) / 2 };
  };

  const buildDisjointRects = (rawRects) => {
    const plates = rawRects.filter((r) => r && r.maxXM - r.minXM > 0.005 && r.maxZM - r.minZM > 0.005);
    if (!plates.length) return [];
    const xs = uniqueSortedCoords(plates.flatMap((p) => [p.minXM, p.maxXM]));
    const zs = uniqueSortedCoords(plates.flatMap((p) => [p.minZM, p.maxZM]));
    const nx = xs.length - 1;
    const nz = zs.length - 1;
    if (nx <= 0 || nz <= 0) return [];
    const used = Array.from({ length: nz }, () => new Array(nx).fill(false));
    const filled = Array.from({ length: nz }, (_, iz) => {
      const cz = (zs[iz] + zs[iz + 1]) / 2;
      return Array.from({ length: nx }, (_, ix) => {
        const cx = (xs[ix] + xs[ix + 1]) / 2;
        return plates.some((p) => cx >= p.minXM && cx <= p.maxXM && cz >= p.minZM && cz <= p.maxZM);
      });
    });
    const out = [];
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        if (!filled[iz][ix] || used[iz][ix]) continue;
        let xEnd = ix + 1;
        while (xEnd < nx && filled[iz][xEnd] && !used[iz][xEnd]) xEnd++;
        let zEnd = iz + 1;
        while (zEnd < nz) {
          let rowOk = true;
          for (let k = ix; k < xEnd; k++) {
            if (!filled[zEnd][k] || used[zEnd][k]) { rowOk = false; break; }
          }
          if (!rowOk) break;
          zEnd++;
        }
        for (let r = iz; r < zEnd; r++) for (let c = ix; c < xEnd; c++) used[r][c] = true;
        out.push({
          minXM: xs[ix], maxXM: xs[xEnd], minZM: zs[iz], maxZM: zs[zEnd],
          wM: xs[xEnd] - xs[ix], dM: zs[zEnd] - zs[iz],
          cxM: (xs[ix] + xs[xEnd]) / 2, czM: (zs[iz] + zs[zEnd]) / 2,
        });
      }
    }
    return out;
  };

  // Emit strictly disjoint ceiling planes & roof slab plates (ZERO overlapping coplanar z-fighting!)
  const ceilPlates = [];
  const roofPlates = [];
  for (const p of floorData.parts) {
    if (p.type === 'open_terrace') continue;
    const b = p.bounds;
    const cp = clampPlate(b, p.mergeGroup ? 0.12 : 0.11);
    ceilPlates.push(cp);
    if (isTop) roofPlates.push(clampPlate(b, 0.225));
  }
  for (const ob of frontSlabOuters) {
    ceilPlates.push({ minXM: ob.minXM, maxXM: ob.maxXM, minZM: ob.minZM, maxZM: ob.maxZM });
    if (isTop) roofPlates.push({ minXM: ob.minXM, maxXM: ob.maxXM, minZM: ob.minZM, maxZM: ob.maxZM });
  }
  for (const u of buildDisjointRects(ceilPlates)) {
    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(u.wM, u.dM), mats.get('ceiling'));
    ceil.rotation.x = Math.PI / 2;
    ceil.position.set(u.cxM, yCeil - 0.01, u.czM);
    ceilingGroup.add(ceil);
  }
  if (isTop) {
    for (const u of buildDisjointRects(roofPlates)) {
      addBox(roofGroup, u.wM, slabT, u.dM, u.cxM, yCeil + slabT / 2, u.czM, mats.get('roof'), true, true);
    }
  }

  // Add subtle clean roof parapet & overhead water tank on top floor for realistic Indian house silhouette
  if (isTop && floorData.enclosedSlabs.length > 0) {
    const pH = 0.85;
    const pT = 0.15;
    const yBase = yCeil + slabT;
    const pMat = mats.get('parapet');
    const cMat = mats.get('compoundCap');

    if (floorData.floorIndex === 0) {
      // G-only roof terrace: combine house outerBounds (+ frontWing + frontCeilingSlab) into ONE smooth union parapet,
      // keeping external stair arrival & optional roof stair gate open!
      const plates = frontSlabOuters.length > 0 && envelope?.outerBounds
        ? [envelope.outerBounds, envelope.frontWingOuterBounds, ...frontSlabOuters].filter(Boolean)
        : floorData.enclosedSlabs.map((s) => ({
            minXM: s.minXM - 0.225,
            maxXM: s.maxXM + 0.225,
            minZM: s.minZM - 0.225,
            maxZM: s.maxZM + 0.225,
          }));
      const cutouts = [externalStair?.outerBounds, externalStair?.stairTerraceGate?.bounds].filter(Boolean);
      colliders.push(...buildUnionRoofParapets(roofGroup, plates, pH, pT, yBase, pMat, cMat, cutouts, floorData.floorIndex));

      const minX = Math.min(...floorData.enclosedSlabs.map((s) => s.minXM)) - 0.16;
      const minZ = Math.min(...floorData.enclosedSlabs.map((s) => s.minZM)) - 0.16;
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 1.05, 20), mats.get('waterTank'));
      tank.position.set(minX + 1.15, yBase + 0.55, minZ + 1.15);
      tank.castShadow = true;
      roofGroup.add(tank);
    } else {
      // Upper top-floor roof parapet: trace exact outer perimeter of unioned enclosed roof slabs
      // clamped inside plot edge so zero-lot boundary wall finishes flush with plot!
      const plates = floorData.enclosedSlabs.map((s) => clampPlate(s, 0.225));
      colliders.push(...buildUnionRoofParapets(roofGroup, plates, pH, pT, yBase, pMat, cMat, [], floorData.floorIndex));

      // Overhead Sintex-style cylindrical water tank tucked on rear enclosed roof slab
      const tankSlab = floorData.enclosedSlabs
        .slice()
        .sort((a, b) => (a.minZM - b.minZM) || (a.minXM - b.minXM))[0];
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 1.05, 20), mats.get('waterTank'));
      tank.position.set(tankSlab.minXM + 0.85, yBase + 0.55, tankSlab.minZM + 0.85);
      tank.castShadow = true;
      roofGroup.add(tank);
    }
  }

  return { ceilingGroup, roofGroup, colliders };
}
