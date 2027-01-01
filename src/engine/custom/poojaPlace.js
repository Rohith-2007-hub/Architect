/** Vastu: a pooja room stands neither before the door of a bathroom nor against its wall. */

import { isBath } from './roomKinds.js';

const CLOSE = 0.8; // thicker than any wall
const AHEAD = 16; // feet looked along, straight out of a bathroom door
const ACROSS = 3; // doors this far out of line still face each other
const OPEN = new Set(['living', 'family_lounge', 'dining', 'passage', 'drawing', 'foyer']);

const middle = (d) => ({ x: (d.x + d.xEnd) / 2, y: (d.y + d.yEnd) / 2 });
const holds = (r, p, pad) => p.x > r.x - pad && p.x < r.x + r.w + pad && p.y > r.y - pad && p.y < r.y + r.h + pad;

function shareWall(a, b) {
  const x = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const y = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return Math.max(x, y) > 0.5 && Math.min(x, y) > -CLOSE;
}

/** @returns {{ pooja, bath, how: 'front' | 'wall' }[]} for one floor, each pair once, the door in front first */
export function poojaByBath({ rooms, connectivity }) {
  const poojas = rooms.filter((r) => r.type === 'pooja');
  if (!poojas.length) return [];
  const out = new Map();
  const note = (pooja, bath, how) => {
    const key = `${pooja.room ?? pooja.id}|${bath.room ?? bath.id}`;
    if (!out.has(key)) out.set(key, { pooja, bath, how });
  };
  const byId = new Map(rooms.map((r) => [r.id, r]));
  const open = rooms.filter((r) => OPEN.has(r.type));
  const isClear = (a, b) => {
    const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.25);
    for (let k = 3; k < n - 2; k++) {
      const p = { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n };
      if (!open.some((r) => holds(r, p, 0.45))) return false;
    }
    return true;
  };
  for (const d of connectivity.doors) {
    const bath = [d.roomA, d.roomB].map((id) => byId.get(id)).find((r) => r && isBath(r.type));
    if (!bath) continue;
    const at = middle(d);
    const [dx, dy] = d.orientation === 'h' ? [0, Math.sign(at.y - bath.y - bath.h / 2)] : [Math.sign(at.x - bath.x - bath.w / 2), 0];
    for (const pooja of poojas) {
      for (let k = 0.5; k < AHEAD; k += 0.25) {
        const p = { x: at.x + dx * k, y: at.y + dy * k };
        if (holds(pooja, p, 0.5)) {
          note(pooja, bath, 'front');
          break;
        }
        if (k > 1 && !open.some((r) => holds(r, p, 0.45))) break;
      }
      for (const e of connectivity.doors) {
        if (e.roomA !== pooja.id && e.roomB !== pooja.id) continue;
        const to = middle(e);
        const ahead = (to.x - at.x) * dx + (to.y - at.y) * dy;
        const aside = Math.abs((to.x - at.x) * dy) + Math.abs((to.y - at.y) * dx);
        if (ahead > 0.5 && ahead <= AHEAD && aside <= ACROSS && isClear(at, to)) note(pooja, bath, 'front');
      }
    }
  }
  for (const pooja of poojas) for (const bath of rooms.filter((r) => isBath(r.type))) if (shareWall(pooja, bath)) note(pooja, bath, 'wall');
  return [...out.values()];
}
