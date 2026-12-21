/**
 * SceneBuilder — orchestrates the complete 3D house assembly AND independent
 * single-room 3D models using the EXACT same normalized geometry from
 * `floorPlanDataAdapter.js` (zero divergence between full house and room views!).
 */

import * as THREE from '../../vendor/three/three.module.js';
import { buildWallSegment, buildCornerPillars, buildCompoundWalls } from './wallBuilder.js';
import { buildWallOpenings } from './doorWindowBuilder.js';
import {
  buildSiteAndPlot,
  buildParkingArea,
  buildRearCornerBath,
  buildPlinth,
  buildFloorSlabsAndSurfaces,
  buildFloorCeilingAndRoof,
  scaleFloorTileUVs,
} from './floorBuilder.js';
import { buildExternalStaircase3D } from './staircaseBuilder.js';
import { buildRoomFurnitureGroup } from './furnitureBuilder.js';

/**
 * Build the complete multi-floor 3D house from validated normalized `sceneData`.
 */
export function buildHouseScene(sceneData, mats) {
  const root = new THREE.Group();
  root.name = 'vastu_house_root';

  const allColliders = [];

  // 1. Site, lawn, asphalt road & plot perimeter compound wall
  const siteGroup = buildSiteAndPlot(sceneData, mats);
  root.add(siteGroup);

  const compound = buildCompoundWalls(sceneData.plot, sceneData.parking, mats);
  root.add(compound.group);
  allColliders.push(...compound.colliders);

  // 2. Parking bay & vehicles + optional rear outdoor corner washroom
  const parkingGroup = buildParkingArea(sceneData.parking, mats);
  root.add(parkingGroup);

  const rearBathGroup = buildRearCornerBath(sceneData.rearCornerBath, mats);
  root.add(rearBathGroup);

  // 3. Building plinth
  const plinthGroup = buildPlinth(sceneData.envelope, mats);
  root.add(plinthGroup);

  // 4. External attached staircase spanning all floors
  const floorToFloorM = sceneData.floors[0]?.floorToFloorM || 3.048;
  const stairBuilt = buildExternalStaircase3D(sceneData.externalStair, floorToFloorM, mats);
  root.add(stairBuilt.group);
  allColliders.push(...stairBuilt.colliders);

  // 5. Floors (each floor is an independently toggleable & explodable THREE.Group!)
  const floorHandles = [];
  for (const floorData of sceneData.floors) {
    const fg = new THREE.Group();
    fg.name = `floor_${floorData.floorIndex}`;
    fg.userData = { floorIndex: floorData.floorIndex, baseOffsetY: 0 };

    const { slabGroup, surfaceGroup } = buildFloorSlabsAndSurfaces(floorData, sceneData.envelope, mats);
    const { ceilingGroup, roofGroup } = buildFloorCeilingAndRoof(floorData, mats);
    const wallsGroup = new THREE.Group();
    wallsGroup.name = `walls_f${floorData.floorIndex}`;
    const openingsGroup = new THREE.Group();
    openingsGroup.name = `openings_f${floorData.floorIndex}`;
    const furnitureGroup = new THREE.Group();
    furnitureGroup.name = `furniture_f${floorData.floorIndex}`;

    // Build walls with real openings + doors/windows
    for (const w of floorData.walls) {
      const built = buildWallSegment(w, floorData.baseElevM, mats, { floorIndex: floorData.floorIndex });
      wallsGroup.add(built.group);
      allColliders.push(...built.colliders);
      if (w.openings.length > 0) {
        openingsGroup.add(buildWallOpenings(w, floorData.baseElevM, mats));
      }
    }

    // Solid corner pillars sealing perpendicular exterior wall joins
    const pillars = buildCornerPillars(floorData.cornerPillars, floorData.baseElevM, floorData.clearWallHeightM, mats, false);
    wallsGroup.add(pillars);

    // Room-by-room furniture (keyed by room.id!)
    const roomFurnitureMap = new Map();
    for (const rm of floorData.rooms) {
      const rf = buildRoomFurnitureGroup(rm, floorData.baseElevM, mats);
      furnitureGroup.add(rf);
      roomFurnitureMap.set(rm.id, rf);
    }

    fg.add(slabGroup, surfaceGroup, wallsGroup, openingsGroup, furnitureGroup, ceilingGroup, roofGroup);
    root.add(fg);

    floorHandles.push({
      floorIndex: floorData.floorIndex,
      floorName: floorData.floorName,
      group: fg,
      slabGroup,
      surfaceGroup,
      wallsGroup,
      openingsGroup,
      furnitureGroup,
      ceilingGroup,
      roofGroup,
      roomFurnitureMap,
      stairTierGroup: stairBuilt.floorGroups[floorData.floorIndex] || null,
    });
  }

  // 6. Compute tight building-only bounding box (for camera fit / presets)
  const buildingBox = new THREE.Box3();
  buildingBox.expandByObject(plinthGroup);
  buildingBox.expandByObject(stairBuilt.group);
  for (const fh of floorHandles) buildingBox.expandByObject(fh.group);

  const plotBox = new THREE.Box3().setFromObject(compound.group);
  plotBox.union(buildingBox);

  // Subtle North arrow cone marker on ground just outside North compound wall
  const northMarker = new THREE.Group();
  northMarker.name = 'north_marker_3d';
  const pb = sceneData.plot.bounds;
  const cone = new THREE.Mesh(
    new THREE.ConeGeometry(0.42, 1.15, 4),
    new THREE.MeshBasicMaterial({ color: 0x1d4ed8 })
  );
  cone.rotation.x = -Math.PI / 2;
  cone.position.set(0, 0.08, pb.minZM - 1.45);
  northMarker.add(cone);
  root.add(northMarker);

  return {
    root,
    siteGroup,
    parkingGroup,
    rearBathGroup,
    plinthGroup,
    compoundGroup: compound.group,
    stairGroup: stairBuilt.group,
    stairWalkZones: stairBuilt.walkZones,
    floorHandles,
    colliders: allColliders,
    buildingBox,
    plotBox,
    northMarker,
  };
}

/**
 * Build an INDEPENDENT, isolated 3D model for one specific room directly from the
 * exact same `sceneData` geometry (walls, openings, floor, ceiling, furniture).
 *
 * Centered around (0, 0, 0) in local inspection space while keeping true North = -Z!
 */
export function buildRoomIsolatedModel(sceneData, roomId, mats) {
  const room = sceneData.roomsById.get(roomId);
  if (!room) {
    throw new Error(`Room "${roomId}" not found in 3D scene data.`);
  }
  const floorData = sceneData.floors[room.floorIndex];
  const root = new THREE.Group();
  root.name = `isolated_room_${room.id}`;

  // Shift room horizontally so its bbox center sits at (0, 0, 0) and floor sits at y = 0!
  const offX = -room.bbox.cxM;
  const offZ = -room.bbox.czM;
  const offY = -room.baseElevM;

  const content = new THREE.Group();
  content.position.set(offX, offY, offZ);
  root.add(content);

  // Subtle floor slab + exact room tile/wood surfaces across all merged parts
  const floorGroup = new THREE.Group();
  floorGroup.name = 'room_floor';
  const tileMat = mats.getFloorMaterial(room.type);
  const slabMat = mats.get('slab');
  for (const p of room.parts) {
    const b = p.bounds;
    const pad = room.isMergedShape ? 0.14 : 0.04;
    const sub = new THREE.Mesh(new THREE.BoxGeometry(b.wM + 0.16, 0.14, b.dM + 0.16), slabMat);
    sub.position.set(b.cxM, room.baseElevM - 0.07, b.czM);
    sub.receiveShadow = true;
    floorGroup.add(sub);

    const fw = b.wM + pad;
    const fd = b.dM + pad;
    const tileGeo = new THREE.BoxGeometry(fw, 0.025, fd);
    const tileSpan = (room.type === 'master_bedroom' || room.type === 'other_bedroom') ? 1.5
      : (room.type === 'attached_bath' || room.type === 'common_bath') ? 0.9
        : (room.type === 'kitchen' || room.type === 'utility') ? 1.0 : 1.2;
    scaleFloorTileUVs(tileGeo, fw, fd, tileSpan);
    const tile = new THREE.Mesh(tileGeo, tileMat);
    tile.position.set(b.cxM, room.baseElevM + 0.0125, b.czM);
    tile.receiveShadow = true;
    floorGroup.add(tile);
  }
  content.add(floorGroup);

  // Exact surrounding walls & openings (kept as array so Cutaway View can dynamically hide nearest walls!)
  const wallsGroup = new THREE.Group();
  wallsGroup.name = 'room_walls';
  const wallEntries = [];
  for (const w of room.walls) {
    const wg = new THREE.Group();
    const built = buildWallSegment(w, room.baseElevM, mats, { floorIndex: room.floorIndex });
    wg.add(built.group);
    if (w.openings.length > 0) {
      wg.add(buildWallOpenings(w, room.baseElevM, mats));
    }
    wallsGroup.add(wg);
    wallEntries.push({
      wall: w,
      group: wg,
      // Center relative to isolated origin (0, 0, 0)
      cx: w.bounds.cxM + offX,
      cz: w.bounds.czM + offZ,
      normalOutX: w.orientation === 'v' ? Math.sign(w.bounds.cxM + offX || 1) : 0,
      normalOutZ: w.orientation === 'h' ? Math.sign(w.bounds.czM + offZ || 1) : 0,
    });
  }
  content.add(wallsGroup);

  // Toggleable ceiling (hidden for open terraces)
  const ceilingGroup = new THREE.Group();
  ceilingGroup.name = 'room_ceiling';
  if (room.hasCeiling) {
    const yCeil = room.baseElevM + room.wallHeightM;
    for (const p of room.parts) {
      const b = p.bounds;
      const ceil = new THREE.Mesh(new THREE.PlaneGeometry(b.wM + 0.24, b.dM + 0.24), mats.get('ceiling'));
      ceil.rotation.x = Math.PI / 2;
      ceil.position.set(b.cxM, yCeil - 0.01, b.czM);
      ceilingGroup.add(ceil);

      const cap = new THREE.Mesh(new THREE.BoxGeometry(b.wM + 0.24, 0.08, b.dM + 0.24), mats.get('slab'));
      cap.position.set(b.cxM, yCeil + 0.04, b.czM);
      ceilingGroup.add(cap);
    }
  }
  content.add(ceilingGroup);

  // Exact furniture items from the same room data
  const furnitureGroup = buildRoomFurnitureGroup(room, room.baseElevM, mats);
  content.add(furnitureGroup);

  // Local bounding box for camera fitting & eye-level placement
  const roomBox = new THREE.Box3(
    new THREE.Vector3(-room.bbox.wM / 2 - 0.25, 0, -room.bbox.dM / 2 - 0.25),
    new THREE.Vector3(room.bbox.wM / 2 + 0.25, room.wallHeightM + 0.1, room.bbox.dM / 2 + 0.25)
  );

  // Safe human eye-level position inside the primary part of the room (never inside furniture!)
  const primaryPart = room.parts.find((p) => !p.isExtension) || room.parts[0];
  const interiorAnchor = new THREE.Vector3(
    primaryPart.bounds.cxM + offX,
    1.62,
    primaryPart.bounds.czM + offZ
  );

  return {
    root,
    room,
    floorData,
    floorGroup,
    wallsGroup,
    wallEntries,
    ceilingGroup,
    furnitureGroup,
    roomBox,
    interiorAnchor,
    offset: { x: offX, y: offY, z: offZ },
  };
}

/**
 * Recursively dispose geometries and any ad-hoc materials owned by an Object3D subtree.
 * (Skips shared MaterialManager materials — those are disposed by MaterialManager.dispose().)
 */
export function disposeObject3D(obj, sharedMaterials = null) {
  if (!obj) return;
  const sharedSet = sharedMaterials ? new Set(Object.values(sharedMaterials.materials || {})) : null;
  obj.traverse((child) => {
    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      const list = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of list) {
        if (!sharedSet || !sharedSet.has(m)) {
          if (m.map) m.map.dispose();
          m.dispose();
        }
      }
    }
  });
}
