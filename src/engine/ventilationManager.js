/**
 * Ventilation, Natural Light & External-Wall Manager (§15).
 * Places windows and ventilators STRICTLY on true external building walls
 * (never on internal partition walls) and evaluates cross-ventilation & daylight.
 */

import { roundFt } from './config/units.js';
import { WALL_CONFIG } from './config/widthProfiles.js';

/**
 * Populate windows and ventilators on real external walls for one floor.
 */
export function populateFloorVentilation(floorPlan, plotGeom, externalStair = null, aiPreferences = null) {
  const externalWalls = floorPlan.connectivity?.externalWalls || [];
  const doors = floorPlan.connectivity?.doors || [];
  const roomsById = new Map(floorPlan.rooms.map((r) => [r.id, r]));
  const windows = [];
  let winSeq = 1;
  const maxVent = Boolean(aiPreferences?.maximizeVentilation);

  // Exclude the outer wall span occupied by the attached external staircase (no windows behind solid stair!)
  const blockedEdge = externalStair?.sharedEdge || null;
  function getUnblockedSubwall(wall) {
    if (!blockedEdge || wall.side !== blockedEdge.side) return wall;
    const w0 = wall.orientation === 'h' ? wall.x0 : wall.y0;
    const w1 = wall.orientation === 'h' ? wall.x1 : wall.y1;
    const b0 = blockedEdge.start - 0.1;
    const b1 = blockedEdge.end + 0.1;
    if (b1 <= w0 || b0 >= w1) return wall;
    const leftLen = Math.max(0, b0 - w0);
    const rightLen = Math.max(0, w1 - b1);
    if (Math.max(leftLen, rightLen) < 2.2) return null;
    if (leftLen >= rightLen) {
      return wall.orientation === 'h'
        ? { ...wall, x1: roundFt(b0, 3), length: roundFt(leftLen, 3) }
        : { ...wall, y1: roundFt(b0, 3), length: roundFt(leftLen, 3) };
    }
    return wall.orientation === 'h'
      ? { ...wall, x0: roundFt(b1, 3), length: roundFt(rightLen, 3) }
      : { ...wall, y0: roundFt(b1, 3), length: roundFt(rightLen, 3) };
  }

  for (const rawWall of externalWalls) {
    const wall = getUnblockedSubwall(rawWall);
    if (!wall) continue;
    const room = roomsById.get(wall.roomId);
    if (!room) continue;
    if (['passage', 'foyer', 'staircase', 'open_terrace', 'shaft'].includes(room.type)) {
      // Staircase can receive natural stair light window if >= 3.5 ft wall
      if (room.type === 'staircase' && wall.length >= 3.5 && !hasDoorOnWall(wall, doors)) {
        windows.push(makeWindow(`win_${winSeq++}`, wall, 'window', Math.min(3.5, wall.length - 1.2)));
      }
      continue;
    }

    // Skip if main entrance door takes most of this wall
    const doorOnWall = doors.find((d) => d.wallId === wall.id);
    if (doorOnWall && wall.length < doorOnWall.width + 2.8) continue;

    if (room.type === 'attached_bath' || room.type === 'common_bath') {
      if (wall.length >= 2.2) {
        windows.push(makeWindow(`vent_${winSeq++}`, wall, 'ventilator', Math.min(2.0, wall.length - 0.8)));
      }
    } else if (room.type === 'pooja') {
      if (wall.length >= 2.5) {
        windows.push(makeWindow(`win_${winSeq++}`, wall, 'window', Math.min(2.25, wall.length - 1.0)));
      }
    } else if (room.type === 'kitchen') {
      if (wall.length >= 3.2) {
        const capW = maxVent ? 4.75 : 3.75;
        windows.push(makeWindow(`win_${winSeq++}`, wall, 'window', Math.min(capW, wall.length - 1.25)));
      }
    } else if (room.type === 'utility') {
      if (wall.length >= 2.6) {
        windows.push(makeWindow(`vent_${winSeq++}`, wall, 'ventilator', Math.min(maxVent ? 3.0 : 2.5, wall.length - 1.0)));
      }
    } else if (room.isBedroom || room.type === 'living' || room.type === 'drawing' || room.type === 'dining' || room.type === 'family_lounge') {
      if (wall.length >= 4.0) {
        const baseCap = room.type === 'living' ? (maxVent ? 6.0 : 5.0) : (maxVent ? 5.0 : 4.25);
        const wLen = Math.min(baseCap, wall.length - 1.75);
        // Offset away from main door if sharing the same wall
        const offsetMode = doorOnWall ? 'avoid_door' : 'center';
        windows.push(makeWindow(`win_${winSeq++}`, wall, 'window', wLen, offsetMode, doorOnWall));
      }
    }
  }

  return windows;
}

function hasDoorOnWall(wall, doors) {
  return doors.some((d) => d.wallId === wall.id);
}

function makeWindow(id, wall, kind, width, offsetMode = 'center', avoidDoor = null) {
  const w = roundFt(width, 3);
  let pos = (wall.length - w) / 2;

  if (offsetMode === 'avoid_door' && avoidDoor) {
    // Pick whichever side of the door has more room
    const startCoord = wall.orientation === 'h' ? wall.x0 : wall.y0;
    const doorStart = (wall.orientation === 'h' ? avoidDoor.x : avoidDoor.y) - startCoord;
    const doorEnd = (wall.orientation === 'h' ? avoidDoor.xEnd : avoidDoor.yEnd) - startCoord;
    const spaceBefore = doorStart - 0.5;
    const spaceAfter = wall.length - doorEnd - 0.5;
    if (spaceAfter >= spaceBefore && spaceAfter >= w) {
      pos = doorEnd + 0.5;
    } else if (spaceBefore >= w) {
      pos = 0.5;
    }
  }

  const extT = WALL_CONFIG.external;
  if (wall.orientation === 'h') {
    const x0 = roundFt(wall.x0 + pos, 3);
    const yOuter = wall.side === 'north' ? wall.y0 - extT : wall.y0;
    return {
      id,
      wallId: wall.id,
      roomId: wall.roomId,
      kind,
      side: wall.side,
      orientation: 'h',
      x: x0,
      y: yOuter,
      xEnd: roundFt(x0 + w, 3),
      yEnd: roundFt(yOuter + extT, 3),
      width: w,
    };
  }

  const y0 = roundFt(wall.y0 + pos, 3);
  const xOuter = wall.side === 'west' ? wall.x0 - extT : wall.x0;
  return {
    id,
    wallId: wall.id,
    roomId: wall.roomId,
    kind,
    side: wall.side,
    orientation: 'v',
    x: xOuter,
    y: y0,
    xEnd: roundFt(xOuter + extT, 3),
    yEnd: roundFt(y0 + w, 3),
    width: w,
  };
}

/**
 * Validate external wall & ventilation requirements for one floor (§15).
 */
export function validateFloorVentilation(floorPlan, plotGeom) {
  const externalWalls = floorPlan.connectivity?.externalWalls || [];
  const extWallById = new Map(externalWalls.map((w) => [w.id, w]));
  const windows = floorPlan.windows || [];
  const hardFailures = [];
  const softIssues = [];
  let scorePts = 0;
  let totalPts = 0;

  // Verify every window sits on a REAL external wall (never internal!)
  for (const win of windows) {
    if (!extWallById.has(win.wallId)) {
      hardFailures.push({
        code: 'WINDOW_NOT_ON_EXTERIOR',
        roomId: win.roomId,
        floor: floorPlan.floorIndex,
        message: `Opening ${win.id} is not attached to a valid external wall.`,
      });
    }
  }

  for (const room of floorPlan.rooms) {
    if (room.isExtension || ['passage', 'foyer', 'staircase', 'open_terrace', 'shaft'].includes(room.type)) continue;
    const roomExtWalls = externalWalls.filter((w) => w.roomId === room.id || w.roomId.startsWith(`${room.id}_wing_`));
    const roomWins = windows.filter((w) => w.roomId === room.id || w.roomId.startsWith(`${room.id}_wing_`));
    const sidesWithWin = new Set(roomWins.map((w) => w.side));

    // Mandatory external wall + opening: kitchen, pooja, attached_bath, common_bath
    const isHardVent = ['kitchen', 'pooja', 'attached_bath', 'common_bath'].includes(room.type);
    if (isHardVent) {
      totalPts += 20;
      if (roomExtWalls.length === 0) {
        hardFailures.push({
          code: 'NO_EXTERNAL_WALL',
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `${room.name} has no external wall for ventilation.`,
        });
      } else if (roomWins.length === 0) {
        hardFailures.push({
          code: 'NO_VENTILATION_OPENING',
          roomId: room.id,
          floor: floorPlan.floorIndex,
          message: `${room.name} has an external wall but lacks a window or ventilator opening.`,
        });
      } else {
        scorePts += 20;
      }
      continue;
    }

    // Soft/high priority natural light & cross ventilation for bedrooms, living, drawing, dining
    totalPts += 15;
    if (roomWins.length >= 2 && sidesWithWin.size >= 2) {
      scorePts += 15; // Cross-ventilation!
    } else if (roomWins.length >= 1) {
      scorePts += 12;
    } else {
      softIssues.push({
        code: 'NO_DIRECT_WINDOW',
        roomId: room.id,
        floor: floorPlan.floorIndex,
        message: `${room.name} receives borrowed light/ventilation only (no direct exterior window).`,
      });
      scorePts += 4;
    }
  }

  return {
    hardPassed: hardFailures.length === 0,
    hardFailures,
    softIssues,
    ventilationScore: totalPts > 0 ? Math.round((scorePts / totalPts) * 100) : 100,
  };
}
