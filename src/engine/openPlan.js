/**
 * Which rooms flow into each other without a wall. The 2D plan and the 3D house both ask here, so that
 * they always show the same walls.
 */

import { Cells } from './custom/shapes.js';

const HUBS = new Set(['living', 'dining', 'passage', 'family_lounge']);
const OPENS_TO_HUBS = new Set(['dining', 'kitchen', 'passage']);

/** Bedrooms, baths, pooja, drawing, utility and terraces always keep their walls. */
export function isOpenPlan(a, b) {
  if (!a || !b) return false;
  return (OPENS_TO_HUBS.has(a) && HUBS.has(b)) || (OPENS_TO_HUBS.has(b) && HUBS.has(a));
}

/** True where the line between two rooms has no wall. */
export function isOpenSeam(wall, a, b) {
  if (a?.mergeGroup && a.mergeGroup === b?.mergeGroup) return true;
  if (a?.type === 'open_terrace' && b?.type === 'open_terrace') return true;
  return isOpenPlan(a?.type, b?.type) && !wall.keep;
}

const PLAIN = 1;
const SEAM = 2;
const FIRST_ROOM = 10;

/**
 * The small squares and strips between the rooms of a floor that belong to no wall: without them
 * an open hall would show a dot, or a bit of wall, where its parts meet.
 * @param inner the inside of the house, as rectangles
 */
export function openJoints(floor, inner) {
  const { rooms } = floor;
  const byId = new Map(rooms.map((r) => [r.id, r]));
  const walls = (floor.connectivity?.internalWalls || []).map((w) => ({
    rect: { x: w.x0, y: w.y0, w: w.x1 - w.x0, h: w.y1 - w.y0 },
    isOpen: isOpenSeam(w, byId.get(w.roomA), byId.get(w.roomB)),
  }));
  const g = Cells.around([...inner, ...rooms, ...walls.map((w) => w.rect)]);
  const firstWall = FIRST_ROOM + rooms.length;
  for (const r of inner) g.mark(r, PLAIN);
  walls.forEach((w, i) => g.mark(w.rect, w.isOpen ? SEAM : firstWall + i));
  rooms.forEach((r, i) => g.mark(r, FIRST_ROOM + i));

  const seen = new Uint8Array(g.v.length);
  const open = new Uint8Array(g.v.length);
  for (let start = 0; start < g.v.length; start++) {
    if (g.v[start] !== PLAIN || seen[start]) continue;
    const patch = [start];
    const around = new Set();
    seen[start] = 1;
    for (const k of patch) {
      const [i, j] = [k % g.nx, Math.floor(k / g.nx)];
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const v = g.at(i + di, j + dj);
        const next = k + di + dj * g.nx;
        if (v !== PLAIN) around.add(v);
        else if (!seen[next]) { seen[next] = 1; patch.push(next); }
      }
    }
    const near = [...around];
    const isFree = near.every((v) => v === SEAM || v >= firstWall || (v >= FIRST_ROOM && (HUBS.has(rooms[v - FIRST_ROOM].type) || rooms[v - FIRST_ROOM].type === 'kitchen')));
    // Where two walls meet, the square between them is their corner.
    if (isFree && near.filter((v) => v >= firstWall).length <= 1) for (const k of patch) open[k] = 1;
  }
  return g.rects((_, k) => open[k] === 1);
}
