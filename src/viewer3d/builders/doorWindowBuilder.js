/**
 * DoorWindowBuilder — constructs detailed 3D door frames, wooden door panels
 * (with brass handles and slightly ajar architectural representation),
 * window frames, mullions, sills, glass panes, and bathroom ventilators.
 */

import * as THREE from '../../vendor/three/three.module.js';

function addBox(group, w, h, d, cx, cy, cz, mat, castShadow = true, receiveShadow = true) {
  if (w <= 0.002 || h <= 0.002 || d <= 0.002) return null;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  mesh.position.set(cx, cy, cz);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  group.add(mesh);
  return mesh;
}

/**
 * Build all openings (doors, arches, windows, ventilators) belonging to a wall segment.
 */
export function buildWallOpenings(wall, baseElevM, mats) {
  const group = new THREE.Group();
  group.name = `openings_${wall.id}`;
  group.userData = { wallId: wall.id, roomIds: wall.roomIds, orientation: wall.orientation, side: wall.side };

  const b = wall.bounds;
  const isHoriz = wall.orientation === 'h';
  const thickM = isHoriz ? b.dM : b.wM;

  for (const op of wall.openings || []) {
    if (op.kind === 'open_arch') {
      // Clean thin trim framing the open arch jambs & soffit
      buildArchTrim(group, op, thickM, baseElevM, mats);
    } else if (op.kind === 'window' || op.kind === 'ventilator') {
      buildWindowUnit(group, op, thickM, baseElevM, mats);
    } else {
      buildDoorUnit(group, op, thickM, baseElevM, mats);
    }
  }
  return group;
}

function buildArchTrim(group, op, thickM, baseElevM, mats) {
  const trim = mats.get('wallTrim');
  const jambT = 0.04;
  const h = op.heightM;
  const w = op.widthM;
  if (op.orientation === 'h') {
    addBox(group, jambT, h, thickM + 0.02, op.cxM - w / 2 + jambT / 2, baseElevM + h / 2, op.czM, trim, false, true);
    addBox(group, jambT, h, thickM + 0.02, op.cxM + w / 2 - jambT / 2, baseElevM + h / 2, op.czM, trim, false, true);
    addBox(group, w, jambT, thickM + 0.02, op.cxM, baseElevM + h - jambT / 2, op.czM, trim, false, true);
  } else {
    addBox(group, thickM + 0.02, h, jambT, op.cxM, baseElevM + h / 2, op.czM - w / 2 + jambT / 2, trim, false, true);
    addBox(group, thickM + 0.02, h, jambT, op.cxM, baseElevM + h / 2, op.czM + w / 2 - jambT / 2, trim, false, true);
    addBox(group, thickM + 0.02, jambT, w, op.cxM, baseElevM + h - jambT / 2, op.czM, trim, false, true);
  }
}

function buildDoorUnit(group, op, thickM, baseElevM, mats) {
  const frameMat = mats.get('doorFrame');
  const isMain = op.kind === 'main_door' || op.isMainEntrance;
  const panelMat = mats.get(isMain ? 'mainDoorPanel' : 'doorPanel');
  const brass = mats.get('brass');

  const isHoriz = op.orientation === 'h';
  const fT = 0.055; // frame width
  const fD = thickM + 0.03;
  const h = op.heightM;
  const w = op.widthM;

  // Frame posts & header
  if (isHoriz) {
    addBox(group, fT, h, fD, op.cxM - w / 2 + fT / 2, baseElevM + h / 2, op.czM, frameMat);
    addBox(group, fT, h, fD, op.cxM + w / 2 - fT / 2, baseElevM + h / 2, op.czM, frameMat);
    addBox(group, w, fT, fD, op.cxM, baseElevM + h - fT / 2, op.czM, frameMat);
    // Subtle granite threshold for exterior doors
    if (isMain || op.isRearDoor || op.isStairAccess) {
      addBox(group, w + 0.04, 0.035, thickM + 0.08, op.cxM, baseElevM + 0.017, op.czM, mats.get('windowSill'), false, true);
    }
  } else {
    addBox(group, fD, h, fT, op.cxM, baseElevM + h / 2, op.czM - w / 2 + fT / 2, frameMat);
    addBox(group, fD, h, fT, op.cxM, baseElevM + h / 2, op.czM + w / 2 - fT / 2, frameMat);
    addBox(group, fD, fT, w, op.cxM, baseElevM + h - fT / 2, op.czM, frameMat);
    if (isMain || op.isRearDoor || op.isStairAccess) {
      addBox(group, thickM + 0.08, 0.035, w + 0.04, op.cxM, baseElevM + 0.017, op.czM, mats.get('windowSill'), false, true);
    }
  }

  // Slightly ajar wooden door leaf (pivoted around hinge so openings stay readable & walkable!)
  const leafW = Math.max(0.4, w - 2 * fT);
  const leafH = Math.max(1.5, h - fT - 0.02);
  const leafT = 0.045;
  const openAngle = isMain ? 0.55 : 0.48; // ~28–32 deg ajar

  const pivot = new THREE.Group();
  let dirSign = 1;
  if (isHoriz) {
    const intoSouth = op.swingDir === 'south';
    dirSign = intoSouth ? 1 : -1;
    pivot.position.set(op.cxM - leafW / 2, baseElevM + 0.02, op.czM + dirSign * (thickM * 0.2));
    const leaf = new THREE.Mesh(new THREE.BoxGeometry(leafW, leafH, leafT), panelMat);
    leaf.position.set(leafW / 2, leafH / 2, 0);
    leaf.castShadow = true;
    leaf.receiveShadow = true;
    pivot.add(leaf);
    // Handle both sides
    const handle = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), brass);
    handle.position.set(leafW - 0.1, leafH * 0.45, 0.042);
    pivot.add(handle);
    const handle2 = handle.clone();
    handle2.position.z = -0.042;
    pivot.add(handle2);
    pivot.rotation.y = intoSouth ? -openAngle : openAngle;
  } else {
    const intoEast = op.swingDir === 'east';
    dirSign = intoEast ? 1 : -1;
    pivot.position.set(op.cxM + dirSign * (thickM * 0.2), baseElevM + 0.02, op.czM - leafW / 2);
    const leaf = new THREE.Mesh(new THREE.BoxGeometry(leafT, leafH, leafW), panelMat);
    leaf.position.set(0, leafH / 2, leafW / 2);
    leaf.castShadow = true;
    leaf.receiveShadow = true;
    pivot.add(leaf);
    const handle = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), brass);
    handle.position.set(0.042, leafH * 0.45, leafW - 0.1);
    pivot.add(handle);
    const handle2 = handle.clone();
    handle2.position.x = -0.042;
    pivot.add(handle2);
    pivot.rotation.y = intoEast ? openAngle : -openAngle;
  }
  group.add(pivot);
}

function buildWindowUnit(group, op, thickM, baseElevM, mats) {
  const frameMat = mats.get('windowFrame');
  const sillMat = mats.get('windowSill');
  const glassMat = mats.get('glass');
  const isHoriz = op.orientation === 'h';
  const isVent = op.kind === 'ventilator';

  const w = op.widthM;
  const h = op.heightM;
  const y0 = baseElevM + op.sillM;
  const yMid = y0 + h / 2;
  const fT = isVent ? 0.04 : 0.055;
  const fD = Math.min(thickM, 0.14);

  if (isHoriz) {
    // Sill projection
    addBox(group, w + 0.12, 0.055, thickM + 0.1, op.cxM, y0 + 0.02, op.czM, sillMat, true, true);
    // Outer frame
    addBox(group, w, fT, fD, op.cxM, y0 + h - fT / 2, op.czM, frameMat);
    addBox(group, w, fT, fD, op.cxM, y0 + fT / 2, op.czM, frameMat);
    addBox(group, fT, h, fD, op.cxM - w / 2 + fT / 2, yMid, op.czM, frameMat);
    addBox(group, fT, h, fD, op.cxM + w / 2 - fT / 2, yMid, op.czM, frameMat);
    // Mullion or louvers
    if (isVent) {
      const slats = 3;
      for (let i = 1; i <= slats; i++) {
        addBox(group, w - 2 * fT, 0.025, 0.08, op.cxM, y0 + (h * i) / (slats + 1), op.czM, frameMat, false, false);
      }
    } else if (w > 0.75) {
      addBox(group, 0.04, h - 2 * fT, fD * 0.7, op.cxM, yMid, op.czM, frameMat);
    }
    // Glass pane
    const pane = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.1, w - 2 * fT), Math.max(0.1, h - 2 * fT), 0.02), glassMat);
    pane.position.set(op.cxM, yMid, op.czM);
    group.add(pane);
  } else {
    addBox(group, thickM + 0.1, 0.055, w + 0.12, op.cxM, y0 + 0.02, op.czM, sillMat, true, true);
    addBox(group, fD, fT, w, op.cxM, y0 + h - fT / 2, op.czM, frameMat);
    addBox(group, fD, fT, w, op.cxM, y0 + fT / 2, op.czM, frameMat);
    addBox(group, fD, h, fT, op.cxM, yMid, op.czM - w / 2 + fT / 2, frameMat);
    addBox(group, fD, h, fT, op.cxM, yMid, op.czM + w / 2 - fT / 2, frameMat);
    if (isVent) {
      const slats = 3;
      for (let i = 1; i <= slats; i++) {
        addBox(group, 0.08, 0.025, w - 2 * fT, op.cxM, y0 + (h * i) / (slats + 1), op.czM, frameMat, false, false);
      }
    } else if (w > 0.75) {
      addBox(group, fD * 0.7, h - 2 * fT, 0.04, op.cxM, yMid, op.czM, frameMat);
    }
    const pane = new THREE.Mesh(new THREE.BoxGeometry(0.02, Math.max(0.1, h - 2 * fT), Math.max(0.1, w - 2 * fT)), glassMat);
    pane.position.set(op.cxM, yMid, op.czM);
    group.add(pane);
  }
}
