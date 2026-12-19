/**
 * Cardinal Direction Mapper & North-Up Coordinate System (§5).
 *
 * Canonical world coordinate system (feet):
 *   - Origin (0, 0) is the NORTHWEST corner of the plot.
 *   - +x = EAST (right)
 *   - +y = SOUTH (down)
 *   - -y = NORTH (up)
 *   - -x = WEST (left)
 *
 * Facing-relative frame (u, v) is used ONLY as a clean parametric projection
 * onto frontage/depth axes — every room keeps true cardinal (x, y) coordinates
 * and cardinal zone evaluations never rely on blind rotation.
 *   - u ∈ [0, plotWidth] along road-frontage axis
 *   - v ∈ [0, plotLength] from road/front (0) toward rear (plotLength)
 */

import { EPS } from './config/units.js';

export function getWorldPlotDimensions(plotWidth, plotLength, facing) {
  if (facing === 'east' || facing === 'west') {
    return { plotW: plotLength, plotH: plotWidth };
  }
  return { plotW: plotWidth, plotH: plotLength };
}

/** Map facing-relative sides (front/rear/left/right) to cardinal edges. */
export function getCardinalSides(facing) {
  switch (facing) {
    case 'north':
      return { front: 'north', rear: 'south', sideU0: 'west', sideU1: 'east' };
    case 'south':
      return { front: 'south', rear: 'north', sideU0: 'west', sideU1: 'east' };
    case 'east':
      return { front: 'east', rear: 'west', sideU0: 'north', sideU1: 'south' };
    case 'west':
      return { front: 'west', rear: 'east', sideU0: 'north', sideU1: 'south' };
    default:
      throw new Error(`Unknown facing: ${facing}`);
  }
}

export function oppositeCardinal(dir) {
  return { north: 'south', south: 'north', east: 'west', west: 'east' }[dir];
}

/** Transform a facing-relative rectangle { u, v, du, dv } into world { x, y, w, h }. */
export function uvToWorldRect(u, v, du, dv, plotWidth, plotLength, facing) {
  switch (facing) {
    case 'north':
      return { x: u, y: v, w: du, h: dv };
    case 'south':
      return { x: u, y: plotLength - (v + dv), w: du, h: dv };
    case 'east':
      return { x: plotLength - (v + dv), y: u, w: dv, h: du };
    case 'west':
      return { x: v, y: u, w: dv, h: du };
    default:
      throw new Error(`Unknown facing: ${facing}`);
  }
}

/** Inverse transform: world { x, y, w, h } -> facing-relative { u, v, du, dv }. */
export function worldToUvRect(rect, plotWidth, plotLength, facing) {
  switch (facing) {
    case 'north':
      return { u: rect.x, v: rect.y, du: rect.w, dv: rect.h };
    case 'south':
      return { u: rect.x, v: plotLength - (rect.y + rect.h), du: rect.w, dv: rect.h };
    case 'east':
      return { u: rect.y, v: plotLength - (rect.x + rect.w), du: rect.h, dv: rect.w };
    case 'west':
      return { u: rect.y, v: rect.x, du: rect.h, dv: rect.w };
    default:
      throw new Error(`Unknown facing: ${facing}`);
  }
}

/** Extract room's frontage width (along road-frontage axis) and depth (along plot-depth axis). */
export function getRoomFrontageAndDepth(rect, facing) {
  if (facing === 'east' || facing === 'west') {
    return { width: rect.h, depth: rect.w };
  }
  return { width: rect.w, depth: rect.h };
}

/** Which facing-relative axis direction (+u/-u/+v/-v) maps to a cardinal direction. */
export function cardinalToUvDir(cardinal, facing) {
  const table = {
    north: { east: '+u', west: '-u', south: '+v', north: '-v' },
    south: { east: '+u', west: '-u', north: '+v', south: '-v' },
    east:  { south: '+u', north: '-u', west: '+v', east: '-v' },
    west:  { south: '+u', north: '-u', east: '+v', west: '-v' },
  };
  return table[facing][cardinal];
}

export function uvDirToCardinal(uvDir, facing) {
  const table = {
    north: { '+u': 'east', '-u': 'west', '+v': 'south', '-v': 'north' },
    south: { '+u': 'east', '-u': 'west', '+v': 'north', '-v': 'south' },
    east:  { '+u': 'south', '-u': 'north', '+v': 'west', '-v': 'east' },
    west:  { '+u': 'south', '-u': 'north', '+v': 'east', '-v': 'west' },
  };
  return table[facing][uvDir];
}

/** Which cardinal corner corresponds to each (front/rear, sideU0/sideU1) quadrant. */
export function getCornerZones(facing) {
  switch (facing) {
    case 'north': return { frontU0: 'NW', frontU1: 'NE', rearU0: 'SW', rearU1: 'SE' };
    case 'south': return { frontU0: 'SW', frontU1: 'SE', rearU0: 'NW', rearU1: 'NE' };
    case 'east':  return { frontU0: 'NE', frontU1: 'SE', rearU0: 'NW', rearU1: 'SW' };
    case 'west':  return { frontU0: 'NW', frontU1: 'SW', rearU0: 'NE', rearU1: 'SE' };
    default: throw new Error(`Unknown facing: ${facing}`);
  }
}

/**
 * Determine which 3×3 cardinal Vastu zone a point or rectangle center falls into
 * relative to the building envelope bounds { x, y, w, h }.
 */
export function getVastuZoneForPoint(px, py, envBounds) {
  const rx = (px - envBounds.x) / envBounds.w;
  const ry = (py - envBounds.y) / envBounds.h;

  const col = rx < 1 / 3 ? 'W' : rx > 2 / 3 ? 'E' : 'C';
  const row = ry < 1 / 3 ? 'N' : ry > 2 / 3 ? 'S' : 'M';

  if (row === 'N' && col === 'E') return 'NE';
  if (row === 'N' && col === 'W') return 'NW';
  if (row === 'N' && col === 'C') return 'N';
  if (row === 'S' && col === 'E') return 'SE';
  if (row === 'S' && col === 'W') return 'SW';
  if (row === 'S' && col === 'C') return 'S';
  if (row === 'M' && col === 'E') return 'E';
  if (row === 'M' && col === 'W') return 'W';
  return 'C';
}

/** Compute the 3×3 world rectangle for a specific Vastu zone within envBounds. */
export function getVastuZoneRect(zoneId, envBounds) {
  const cw = envBounds.w / 3;
  const ch = envBounds.h / 3;
  const map = {
    NW: [0, 0], N: [1, 0], NE: [2, 0],
    W:  [0, 1], C: [1, 1], E:  [2, 1],
    SW: [0, 2], S: [1, 2], SE: [2, 2],
  };
  const [col, row] = map[zoneId];
  return {
    x: envBounds.x + col * cw,
    y: envBounds.y + row * ch,
    w: cw,
    h: ch,
  };
}

/** Check which cardinal quadrant (NE/NW/SE/SW) contains a rectangle's centroid. */
export function getQuadrantForRect(rect, envBounds) {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const east = cx >= envBounds.x + envBounds.w / 2 - EPS;
  const south = cy >= envBounds.y + envBounds.h / 2 - EPS;
  if (!south && east) return 'NE';
  if (!south && !east) return 'NW';
  if (south && east) return 'SE';
  return 'SW';
}

/** Check which outer cardinal edges of envBounds a room touches. */
export function getTouchedEnvelopeEdges(rect, envBounds, tol = 0.05) {
  return {
    west:  Math.abs(rect.x - envBounds.x) <= tol,
    east:  Math.abs((rect.x + rect.w) - (envBounds.x + envBounds.w)) <= tol,
    north: Math.abs(rect.y - envBounds.y) <= tol,
    south: Math.abs((rect.y + rect.h) - (envBounds.y + envBounds.h)) <= tol,
  };
}
