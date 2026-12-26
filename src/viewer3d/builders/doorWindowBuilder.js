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
export function buildWallOpenings(wall, baseElevM, mats, opts = {}) {
  const group = new THREE.Group();
  group.name = `openings_${wall.id}`;
  group.userData = { wallId: wall.id, roomIds: wall.roomIds, orientation: wall.orientation, side: wall.side };

  const doorInteractables = [];
  const windowInteractables = [];
  const curtainMeshes = [];

  const b = wall.bounds;
  const isHoriz = wall.orientation === 'h';
  const thickM = isHoriz ? b.dM : b.wM;
  const isExternal = wall.kind === 'external' || wall.kind === 'terrace_boundary';
  const floorIndex = opts.floorIndex ?? 0;

  for (const op of wall.openings || []) {
    if (op.kind === 'open_arch') {
      buildArchTrim(group, op, thickM, baseElevM, mats, wall.isParapet);
    } else if (op.kind === 'window' || op.kind === 'ventilator') {
      const winInfo = buildWindowUnit(group, op, thickM, baseElevM, mats, { isExternal, wallSide: wall.side, floorIndex });
      if (winInfo?.interactable) windowInteractables.push(winInfo.interactable);
      if (winInfo?.curtains?.length) curtainMeshes.push(...winInfo.curtains);
    } else {
      const doorInfo = buildDoorUnit(group, op, thickM, baseElevM, mats, { floorIndex });
      if (doorInfo) doorInteractables.push(doorInfo);
    }
  }
  group.userData.doorInteractables = doorInteractables;
  group.userData.windowInteractables = windowInteractables;
  group.userData.curtainMeshes = curtainMeshes;
  return group;
}

function buildArchTrim(group, op, thickM, baseElevM, mats, isParapet = false) {
  const trim = mats.get('wallTrim');
  const jambT = 0.04;
  const h = op.heightM;
  const w = op.widthM;
  if (op.orientation === 'h') {
    addBox(group, jambT, h, thickM + 0.02, op.cxM - w / 2 + jambT / 2, baseElevM + h / 2, op.czM, trim, false, true);
    addBox(group, jambT, h, thickM + 0.02, op.cxM + w / 2 - jambT / 2, baseElevM + h / 2, op.czM, trim, false, true);
    if (!isParapet) {
      addBox(group, w, jambT, thickM + 0.02, op.cxM, baseElevM + h - jambT / 2, op.czM, trim, false, true);
    }
  } else {
    addBox(group, thickM + 0.02, h, jambT, op.cxM, baseElevM + h / 2, op.czM - w / 2 + jambT / 2, trim, false, true);
    addBox(group, thickM + 0.02, h, jambT, op.cxM, baseElevM + h / 2, op.czM + w / 2 - jambT / 2, trim, false, true);
    if (!isParapet) {
      addBox(group, thickM + 0.02, jambT, w, op.cxM, baseElevM + h - jambT / 2, op.czM, trim, false, true);
    }
  }
}

function buildDoorUnit(group, op, thickM, baseElevM, mats, opts = {}) {
  const frameMat = mats.get('doorFrame');
  const isMain = op.kind === 'main_door' || op.isMainEntrance;
  const isUpperMain = Boolean(op.isMainUpperEntry) && !isMain;
  const isEntryPass = isMain || isUpperMain || op.isRearDoor || op.isStairAccess;
  const panelMat = mats.get(isMain || isUpperMain ? 'mainDoorPanel' : 'doorPanel');
  const brass = mats.get('brass');
  const sillMat = mats.get('windowSill');

  const isHoriz = op.orientation === 'h';
  const fT = (isMain || isUpperMain) ? 0.075 : 0.055; // chunkier carved frame for main & upper entry doors
  const fD = thickM + ((isMain || isUpperMain) ? 0.07 : 0.03);
  const h = op.heightM;
  const w = op.widthM;
  const floorIndex = opts.floorIndex ?? 0;

  // Frame posts & header
  if (isHoriz) {
    addBox(group, fT, h, fD, op.cxM - w / 2 + fT / 2, baseElevM + h / 2, op.czM, frameMat);
    addBox(group, fT, h, fD, op.cxM + w / 2 - fT / 2, baseElevM + h / 2, op.czM, frameMat);
    addBox(group, w + ((isMain || isUpperMain) ? 0.14 : 0), (isMain || isUpperMain) ? 0.095 : fT, fD + ((isMain || isUpperMain) ? 0.03 : 0), op.cxM, baseElevM + h - ((isMain || isUpperMain) ? 0.0475 : fT / 2), op.czM, frameMat);
    // Decorative outer architrave surround & exterior entrance canopy + steps for Main Door
    if (isMain) {
      const extSign = op.side === 'north' ? -1 : 1;
      // Wide granite threshold + welcoming porch steps down toward front yard
      addBox(group, w + 0.24, 0.045, thickM + 0.16, op.cxM, baseElevM + 0.022, op.czM, sillMat, false, true);
      const stepH = baseElevM / 3;
      for (let s = 1; s <= 2; s++) {
        const sTop = baseElevM - s * stepH;
        const depthOut = s * 0.34;
        addBox(group, w + 0.4 + s * 0.12, Math.max(0.08, sTop), 0.34, op.cxM, Math.max(0.04, sTop) / 2, op.czM + extSign * (thickM / 2 + depthOut - 0.14), sillMat, true, true);
      }
      // Subtle modern exterior entrance canopy (chajja) over main door
      addBox(group, w + 0.65, 0.09, 0.68, op.cxM, baseElevM + h + 0.12, op.czM + extSign * (thickM / 2 + 0.3), mats.get('wallTrim'), true, true);
      // Warm teak side architrave moulding
      addBox(group, 0.08, h + 0.08, 0.04, op.cxM - w / 2 - 0.035, baseElevM + h / 2, op.czM + extSign * (thickM / 2 + 0.02), frameMat, false, true);
      addBox(group, 0.08, h + 0.08, 0.04, op.cxM + w / 2 + 0.035, baseElevM + h / 2, op.czM + extSign * (thickM / 2 + 0.02), frameMat, false, true);
    } else if (isUpperMain) {
      const extSign = op.swingDir === 'south' ? -1 : 1;
      addBox(group, w + 0.22, 0.04, thickM + 0.14, op.cxM, baseElevM + 0.02, op.czM, sillMat, false, true);
      addBox(group, w + 0.55, 0.08, 0.58, op.cxM, baseElevM + h + 0.11, op.czM + extSign * (thickM / 2 + 0.25), mats.get('wallTrim'), true, true);
      addBox(group, 0.075, h + 0.06, 0.04, op.cxM - w / 2 - 0.035, baseElevM + h / 2, op.czM + extSign * (thickM / 2 + 0.02), frameMat, false, true);
      addBox(group, 0.075, h + 0.06, 0.04, op.cxM + w / 2 + 0.035, baseElevM + h / 2, op.czM + extSign * (thickM / 2 + 0.02), frameMat, false, true);
    } else if (op.isRearDoor || op.isStairAccess) {
      addBox(group, w + 0.04, 0.035, thickM + 0.08, op.cxM, baseElevM + 0.017, op.czM, sillMat, false, true);
    }
  } else {
    addBox(group, fD, h, fT, op.cxM, baseElevM + h / 2, op.czM - w / 2 + fT / 2, frameMat);
    addBox(group, fD, h, fT, op.cxM, baseElevM + h / 2, op.czM + w / 2 - fT / 2, frameMat);
    addBox(group, fD + ((isMain || isUpperMain) ? 0.03 : 0), (isMain || isUpperMain) ? 0.095 : fT, w + ((isMain || isUpperMain) ? 0.14 : 0), op.cxM, baseElevM + h - ((isMain || isUpperMain) ? 0.0475 : fT / 2), op.czM, frameMat);
    if (isMain) {
      const extSign = op.side === 'west' ? -1 : 1;
      addBox(group, thickM + 0.16, 0.045, w + 0.24, op.cxM, baseElevM + 0.022, op.czM, sillMat, false, true);
      const stepH = baseElevM / 3;
      for (let s = 1; s <= 2; s++) {
        const sTop = baseElevM - s * stepH;
        const depthOut = s * 0.34;
        addBox(group, 0.34, Math.max(0.08, sTop), w + 0.4 + s * 0.12, op.cxM + extSign * (thickM / 2 + depthOut - 0.14), Math.max(0.04, sTop) / 2, op.czM, sillMat, true, true);
      }
      addBox(group, 0.68, 0.09, w + 0.65, op.cxM + extSign * (thickM / 2 + 0.3), baseElevM + h + 0.12, op.czM, mats.get('wallTrim'), true, true);
      addBox(group, 0.04, h + 0.08, 0.08, op.cxM + extSign * (thickM / 2 + 0.02), baseElevM + h / 2, op.czM - w / 2 - 0.035, frameMat, false, true);
      addBox(group, 0.04, h + 0.08, 0.08, op.cxM + extSign * (thickM / 2 + 0.02), baseElevM + h / 2, op.czM + w / 2 + 0.035, frameMat, false, true);
    } else if (isUpperMain) {
      const extSign = op.swingDir === 'east' ? -1 : 1;
      addBox(group, thickM + 0.14, 0.04, w + 0.22, op.cxM, baseElevM + 0.02, op.czM, sillMat, false, true);
      addBox(group, 0.58, 0.08, w + 0.55, op.cxM + extSign * (thickM / 2 + 0.25), baseElevM + h + 0.11, op.czM, mats.get('wallTrim'), true, true);
      addBox(group, 0.04, h + 0.06, 0.075, op.cxM + extSign * (thickM / 2 + 0.02), baseElevM + h / 2, op.czM - w / 2 - 0.035, frameMat, false, true);
      addBox(group, 0.04, h + 0.06, 0.075, op.cxM + extSign * (thickM / 2 + 0.02), baseElevM + h / 2, op.czM + w / 2 + 0.035, frameMat, false, true);
    } else if (op.isRearDoor || op.isStairAccess) {
      addBox(group, thickM + 0.08, 0.035, w + 0.04, op.cxM, baseElevM + 0.017, op.czM, sillMat, false, true);
    }
  }

  // Door leaf: true hinge-edge pivot with smooth automatic proximity open/close!
  // All doors start cleanly closed in Full House view and swing open automatically in Walkthrough.
  const leafW = Math.max(0.4, w - 2 * fT);
  const leafH = Math.max(1.5, h - ((isMain || isUpperMain) ? 0.095 : fT) - 0.025);
  const leafT = (isMain || isUpperMain) ? 0.055 : 0.045;
  const maxOpenAngle = 1.48; // ~85 deg natural architectural door swing
  const defaultOpen = false;

  const pivot = new THREE.Group();
  let dirSign = 1;
  let closedAngle = 0;
  let openAngle = 0;

  if (isHoriz) {
    const intoSouth = op.swingDir === 'south';
    dirSign = intoSouth ? 1 : -1;
    pivot.position.set(op.cxM - leafW / 2, baseElevM + 0.025, op.czM + dirSign * (thickM * 0.18));
    const leaf = new THREE.Mesh(new THREE.BoxGeometry(leafW, leafH, leafT), panelMat);
    leaf.position.set(leafW / 2, leafH / 2, 0);
    leaf.castShadow = true;
    leaf.receiveShadow = true;
    pivot.add(leaf);
    if (isMain || isUpperMain) {
      // Architectural teak horizontal plank accents & sleek brass inlay strips on BOTH faces
      for (const yf of [0.22, 0.44, 0.66, 0.84]) {
        addBox(pivot, leafW * 0.86, 0.028, leafT + 0.012, leafW / 2, leafH * yf, 0, frameMat, false, false);
        addBox(pivot, leafW * 0.72, 0.01, leafT + 0.016, leafW / 2, leafH * (yf + 0.03), 0, brass, false, false);
      }
      for (const sz of [-1, 1]) {
        const pull = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.48, 10), brass);
        pull.position.set(leafW - 0.14, leafH * 0.48, sz * (leafT / 2 + 0.04));
        pivot.add(pull);
        addBox(pivot, 0.03, 0.024, 0.04, leafW - 0.14, leafH * 0.48 + 0.18, sz * (leafT / 2 + 0.02), brass, false, false);
        addBox(pivot, 0.03, 0.024, 0.04, leafW - 0.14, leafH * 0.48 - 0.18, sz * (leafT / 2 + 0.02), brass, false, false);
      }
    } else {
      // Interior moulded wood panel reliefs + brass lever handle on escutcheon plate
      addBox(pivot, leafW * 0.72, leafH * 0.34, leafT + 0.01, leafW / 2, leafH * 0.7, 0, frameMat, false, false);
      addBox(pivot, leafW * 0.72, leafH * 0.3, leafT + 0.01, leafW / 2, leafH * 0.25, 0, frameMat, false, false);
      for (const sz of [-1, 1]) {
        addBox(pivot, 0.045, 0.15, 0.012, leafW - 0.1, leafH * 0.45, sz * (leafT / 2 + 0.008), brass, false, false);
        addBox(pivot, 0.11, 0.022, 0.024, leafW - 0.145, leafH * 0.46, sz * (leafT / 2 + 0.034), brass, false, false);
      }
    }
    closedAngle = 0;
    openAngle = intoSouth ? -maxOpenAngle : maxOpenAngle;
  } else {
    const intoEast = op.swingDir === 'east';
    dirSign = intoEast ? 1 : -1;
    pivot.position.set(op.cxM + dirSign * (thickM * 0.18), baseElevM + 0.025, op.czM - leafW / 2);
    const leaf = new THREE.Mesh(new THREE.BoxGeometry(leafT, leafH, leafW), panelMat);
    leaf.position.set(0, leafH / 2, leafW / 2);
    leaf.castShadow = true;
    leaf.receiveShadow = true;
    pivot.add(leaf);
    if (isMain || isUpperMain) {
      for (const yf of [0.22, 0.44, 0.66, 0.84]) {
        addBox(pivot, leafT + 0.012, 0.028, leafW * 0.86, 0, leafH * yf, leafW / 2, frameMat, false, false);
        addBox(pivot, leafT + 0.016, 0.01, leafW * 0.72, 0, leafH * (yf + 0.03), leafW / 2, brass, false, false);
      }
      for (const sx of [-1, 1]) {
        const pull = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.48, 10), brass);
        pull.position.set(sx * (leafT / 2 + 0.04), leafH * 0.48, leafW - 0.14);
        pivot.add(pull);
        addBox(pivot, 0.04, 0.024, 0.03, sx * (leafT / 2 + 0.02), leafH * 0.48 + 0.18, leafW - 0.14, brass, false, false);
        addBox(pivot, 0.04, 0.024, 0.03, sx * (leafT / 2 + 0.02), leafH * 0.48 - 0.18, leafW - 0.14, brass, false, false);
      }
    } else {
      addBox(pivot, leafT + 0.01, leafH * 0.34, leafW * 0.72, 0, leafH * 0.7, leafW / 2, frameMat, false, false);
      addBox(pivot, leafT + 0.01, leafH * 0.3, leafW * 0.72, 0, leafH * 0.25, leafW / 2, frameMat, false, false);
      for (const sx of [-1, 1]) {
        addBox(pivot, 0.012, 0.15, 0.045, sx * (leafT / 2 + 0.008), leafH * 0.45, leafW - 0.1, brass, false, false);
        addBox(pivot, 0.024, 0.022, 0.11, sx * (leafT / 2 + 0.034), leafH * 0.46, leafW - 0.145, brass, false, false);
      }
    }
    closedAngle = 0;
    openAngle = intoEast ? maxOpenAngle : -maxOpenAngle;
  }

  const initialAngle = defaultOpen ? openAngle : closedAngle;
  pivot.rotation.y = initialAngle;
  group.add(pivot);

  const label = isMain
    ? 'Main Door'
    : isUpperMain
      ? 'Upper Entry Door'
      : op.isRearDoor
        ? 'Back Door'
        : 'Door';
  const interactable = {
    id: op.id || `door_${floorIndex}_${op.cxM.toFixed(2)}_${op.czM.toFixed(2)}`,
    kind: 'door',
    label,
    pivot,
    closedAngle,
    openAngle,
    currentAngle: initialAngle,
    targetAngle: initialAngle,
    isOpen: defaultOpen,
    worldCenter: { x: op.cxM, y: baseElevM + h * 0.5, z: op.czM },
    floorIndex,
    collider: isHoriz
      ? { minX: op.cxM - w / 2, maxX: op.cxM + w / 2, minZ: op.czM - thickM / 2 - 0.04, maxZ: op.czM + thickM / 2 + 0.04, minY: baseElevM, maxY: baseElevM + h, floorIndex }
      : { minX: op.cxM - thickM / 2 - 0.04, maxX: op.cxM + thickM / 2 + 0.04, minZ: op.czM - w / 2, maxZ: op.czM + w / 2, minY: baseElevM, maxY: baseElevM + h, floorIndex },
  };
  pivot.traverse((ch) => {
    ch.userData.interactableId = interactable.id;
    ch.userData.interactableKind = 'door';
  });
  return interactable;
}

function buildWindowUnit(group, op, thickM, baseElevM, mats, opts = {}) {
  const frameMat = mats.get('windowFrame');
  const sillMat = mats.get('windowSill');
  const glassMat = mats.get('glass');
  const isHoriz = op.orientation === 'h';
  const isVent = op.kind === 'ventilator';
  const isExternal = Boolean(opts.isExternal);
  const floorIndex = opts.floorIndex ?? 0;

  const w = op.widthM;
  const h = op.heightM;
  const y0 = baseElevM + op.sillM;
  const yMid = y0 + h / 2;
  const fT = isVent ? 0.04 : 0.055;
  const fD = Math.min(thickM, 0.14);
  let sashGroup = null;
  const curtains = [];
  const extSign = isHoriz
    ? (opts.wallSide === 'north' ? -1 : 1)
    : (opts.wallSide === 'west' ? -1 : 1);

  if (isHoriz) {
    // Sill projection
    addBox(group, w + 0.14, 0.055, thickM + 0.12, op.cxM, y0 + 0.02, op.czM, sillMat, true, true);
    // Subtle modern exterior sunshade chajja over external windows
    if (isExternal && !isVent && opts.wallSide) {
      addBox(group, w + 0.28, 0.06, 0.34, op.cxM, y0 + h + 0.06, op.czM + extSign * (thickM / 2 + 0.15), mats.get('wallTrim'), true, true);
    }
    // Outer frame
    addBox(group, w, fT, fD, op.cxM, y0 + h - fT / 2, op.czM, frameMat);
    addBox(group, w, fT, fD, op.cxM, y0 + fT / 2, op.czM, frameMat);
    addBox(group, fT, h, fD, op.cxM - w / 2 + fT / 2, yMid, op.czM, frameMat);
    addBox(group, fT, h, fD, op.cxM + w / 2 - fT / 2, yMid, op.czM, frameMat);
    if (isVent) {
      const slats = 3;
      for (let i = 1; i <= slats; i++) {
        addBox(group, w - 2 * fT, 0.025, 0.08, op.cxM, y0 + (h * i) / (slats + 1), op.czM, frameMat, false, false);
      }
      const pane = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.1, w - 2 * fT), Math.max(0.1, h - 2 * fT), 0.02), glassMat);
      pane.position.set(op.cxM, yMid, op.czM);
      group.add(pane);
    } else if (w > 0.75) {
      // Sliding dual-panel aluminum window (right sash glides smoothly!)
      const halfW = Math.max(0.2, (w - 2 * fT) / 2);
      const paneH = Math.max(0.2, h - 2 * fT);
      const fixedPane = new THREE.Mesh(new THREE.BoxGeometry(halfW, paneH, 0.018), glassMat);
      fixedPane.position.set(op.cxM - halfW / 2, yMid, op.czM - 0.018);
      group.add(fixedPane);
      addBox(group, 0.032, paneH, 0.038, op.cxM - 0.016, yMid, op.czM - 0.018, frameMat, false, false);

      sashGroup = new THREE.Group();
      sashGroup.position.set(op.cxM + halfW / 2, yMid, op.czM + 0.018);
      const slidePane = new THREE.Mesh(new THREE.BoxGeometry(halfW, paneH, 0.018), glassMat);
      sashGroup.add(slidePane);
      addBox(sashGroup, 0.032, paneH, 0.038, -halfW / 2 + 0.016, 0, 0, frameMat, false, false);
      addBox(sashGroup, 0.032, paneH, 0.038, halfW / 2 - 0.016, 0, 0, frameMat, false, false);
      group.add(sashGroup);
    } else {
      const pane = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.1, w - 2 * fT), Math.max(0.1, h - 2 * fT), 0.02), glassMat);
      pane.position.set(op.cxM, yMid, op.czM);
      group.add(pane);
    }
    // Delicate architectural sheer curtains flanking wide interior windows
    if (isExternal && !isVent && w >= 1.0 && opts.wallSide) {
      const inSign = -extSign;
      const rodZ = op.czM + inSign * (thickM / 2 + 0.065);
      addBox(group, w + 0.28, 0.02, 0.02, op.cxM, y0 + h + 0.14, rodZ, frameMat, false, false);
      for (const sx of [-1, 1]) {
        const cw = Math.min(0.24, w * 0.18);
        const ch = h + 0.36;
        const cMesh = addBox(group, cw, ch, 0.025, op.cxM + sx * (w / 2 - cw / 2 + 0.08), y0 + h + 0.12 - ch / 2, rodZ + inSign * 0.012, mats.get('curtainSheer'), false, false);
        if (cMesh) curtains.push({ mesh: cMesh, basePos: cMesh.position.x, phase: (op.cxM + op.czM) * 0.7 + sx, axis: 'z', baseRot: 0 });
      }
    }
  } else {
    addBox(group, thickM + 0.12, 0.055, w + 0.14, op.cxM, y0 + 0.02, op.czM, sillMat, true, true);
    if (isExternal && !isVent && opts.wallSide) {
      addBox(group, 0.34, 0.06, w + 0.28, op.cxM + extSign * (thickM / 2 + 0.15), y0 + h + 0.06, op.czM, mats.get('wallTrim'), true, true);
    }
    addBox(group, fD, fT, w, op.cxM, y0 + h - fT / 2, op.czM, frameMat);
    addBox(group, fD, fT, w, op.cxM, y0 + fT / 2, op.czM, frameMat);
    addBox(group, fD, h, fT, op.cxM, yMid, op.czM - w / 2 + fT / 2, frameMat);
    addBox(group, fD, h, fT, op.cxM, yMid, op.czM + w / 2 - fT / 2, frameMat);
    if (isVent) {
      const slats = 3;
      for (let i = 1; i <= slats; i++) {
        addBox(group, 0.08, 0.025, w - 2 * fT, op.cxM, y0 + (h * i) / (slats + 1), op.czM, frameMat, false, false);
      }
      const pane = new THREE.Mesh(new THREE.BoxGeometry(0.02, Math.max(0.1, h - 2 * fT), Math.max(0.1, w - 2 * fT)), glassMat);
      pane.position.set(op.cxM, yMid, op.czM);
      group.add(pane);
    } else if (w > 0.75) {
      const halfW = Math.max(0.2, (w - 2 * fT) / 2);
      const paneH = Math.max(0.2, h - 2 * fT);
      const fixedPane = new THREE.Mesh(new THREE.BoxGeometry(0.018, paneH, halfW), glassMat);
      fixedPane.position.set(op.cxM - 0.018, yMid, op.czM - halfW / 2);
      group.add(fixedPane);
      addBox(group, 0.038, paneH, 0.032, op.cxM - 0.018, yMid, op.czM - 0.016, frameMat, false, false);

      sashGroup = new THREE.Group();
      sashGroup.position.set(op.cxM + 0.018, yMid, op.czM + halfW / 2);
      const slidePane = new THREE.Mesh(new THREE.BoxGeometry(0.018, paneH, halfW), glassMat);
      sashGroup.add(slidePane);
      addBox(sashGroup, 0.038, paneH, 0.032, 0, 0, -halfW / 2 + 0.016, frameMat, false, false);
      addBox(sashGroup, 0.038, paneH, 0.032, 0, 0, halfW / 2 - 0.016, frameMat, false, false);
      group.add(sashGroup);
    } else {
      const pane = new THREE.Mesh(new THREE.BoxGeometry(0.02, Math.max(0.1, h - 2 * fT), Math.max(0.1, w - 2 * fT)), glassMat);
      pane.position.set(op.cxM, yMid, op.czM);
      group.add(pane);
    }
    if (isExternal && !isVent && w >= 1.0 && opts.wallSide) {
      const inSign = -extSign;
      const rodX = op.cxM + inSign * (thickM / 2 + 0.065);
      addBox(group, 0.02, 0.02, w + 0.28, rodX, y0 + h + 0.14, op.czM, frameMat, false, false);
      for (const sz of [-1, 1]) {
        const cw = Math.min(0.24, w * 0.18);
        const ch = h + 0.36;
        const cMesh = addBox(group, 0.025, ch, cw, rodX + inSign * 0.012, y0 + h + 0.12 - ch / 2, op.czM + sz * (w / 2 - cw / 2 + 0.08), mats.get('curtainSheer'), false, false);
        if (cMesh) curtains.push({ mesh: cMesh, basePos: cMesh.position.z, phase: (op.cxM + op.czM) * 0.7 + sz, axis: 'x', baseRot: 0 });
      }
    }
  }

  let interactable = null;
  if (sashGroup) {
    const slideDist = Math.max(0.2, (w - 2 * fT) * 0.44);
    interactable = {
      id: op.id || `win_${floorIndex}_${op.cxM.toFixed(2)}_${op.czM.toFixed(2)}`,
      kind: 'window',
      label: 'Sliding Window',
      sashGroup,
      axis: isHoriz ? 'x' : 'z',
      basePos: isHoriz ? sashGroup.position.x : sashGroup.position.z,
      slideDist: -slideDist,
      currentOffset: 0,
      targetOffset: 0,
      isOpen: false,
      worldCenter: { x: op.cxM, y: yMid, z: op.czM },
      floorIndex,
    };
    sashGroup.traverse((ch) => {
      ch.userData.interactableId = interactable.id;
      ch.userData.interactableKind = 'window';
    });
  }
  return { interactable, curtains };
}
