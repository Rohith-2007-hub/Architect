/** What stands outside the house: the car, bikes and outside stairs, and the space that leaves for building. */

import { r3 } from '../custom/shapes.js';
import { THICK } from '../custom/walls.js';

const CAR = { w: 8.5, h: 15.5 };
const BIKE = { w: 6, h: 7 };
const STAIR = { w: 7, h: 10.75 };
const EDGE = 0.5; // the compound wall
const PATH = 3.3;

/**
 * Ways to use the plot. `x0..x1` and `y0..y1` are the inner faces of the outer walls, with the road at
 * large y. `notch` is the front corner that the car takes out of that rectangle, seen from the car's side.
 */
export function sites(brief, { stairsOutside = false } = {}) {
  const { plotWidth: W, plotLength: L, setbacks: s, car, bike, garden } = brief;
  const size = brief.sizes.parking ? { w: Math.min(brief.sizes.parking.w, brief.sizes.parking.h), h: Math.max(brief.sizes.parking.w, brief.sizes.parking.h) } : CAR;
  const rear = Math.max(s.rear, garden ? Math.max(8, s.rear) : 0);
  const out = [];
  const add = (site) => {
    site.w = r3(site.x1 - site.x0);
    site.h = r3(site.y1 - site.y0);
    if (site.w >= 11.4 && site.h >= 12 && Math.min(...site.yard.map((i) => Math.min(i.x, i.y, W - i.x - i.w, L - i.y - i.h)), 1) >= -0.01) out.push(site);
  };
  const x0 = r3(s.left + THICK);
  const x1 = r3(W - s.right - THICK);
  const y0 = r3(rear + THICK);
  const stairAt = (x, y1) => ({ type: 'stairs', x: r3(x), y: r3(y1 + THICK), ...STAIR });

  /** Places for outside stairs and bikes in front of the house, keeping a way to the door. */
  const front = (site, taken) => {
    const spots = (w) => {
      const edges = [site.x0, r3(site.x1 - w), ...taken.flatMap((t) => [r3(t.x - 3.1 - w), r3(t.x + t.w + 3.1)])];
      return [...new Set(edges)].filter((x) => x >= EDGE && x + w <= W - EDGE && taken.every((t) => x + w + 0.5 <= t.x || t.x + t.w + 0.5 <= x));
    };
    const isOpen = (items) => {
      let from = site.x0;
      for (const t of [...items].sort((a, b) => a.x - b.x)) {
        if (t.x - from >= PATH) return true;
        from = Math.max(from, t.x + t.w);
      }
      return site.x1 - from >= PATH;
    };
    for (const x of stairsOutside ? spots(STAIR.w).slice(0, 3) : [null]) {
      const items = [...taken, ...(x === null ? [] : [stairAt(x, site.y1)])];
      if (!bike || site.hasBike) {
        if (isOpen(items)) add({ ...site, yard: [...items, ...(site.hasBike ? [site.hasBike] : [])] });
        continue;
      }
      for (const bx of [EDGE, r3(W - EDGE - BIKE.w), ...items.flatMap((t) => [r3(t.x + t.w + 0.6), r3(t.x - 0.6 - BIKE.w)])]) {
        const b = { type: 'bike', x: bx, y: r3(L - BIKE.h - 0.4), ...BIKE };
        if (bx < EDGE - 0.01 || bx + b.w > W - EDGE + 0.01 || b.y < site.y1 + THICK || items.some((t) => bx < t.x + t.w + 0.5 && t.x < bx + b.w + 0.5)) continue;
        if (!isOpen([...items, b])) continue;
        add({ ...site, yard: [...items, b] });
        break;
      }
    }
  };

  const stairDeep = stairsOutside ? STAIR.h + 1.2 : 0;
  const bikeDeep = bike ? BIKE.h + 0.6 : 0;
  if (!car) {
    const y1 = r3(L - Math.max(s.front, stairDeep, bikeDeep) - THICK);
    front({ use: 'open front', x0, x1, y0, y1 }, []);
    return out;
  }
  for (const side of ['right', 'left']) {
    const carX = r3(side === 'right' ? W - EDGE - size.w : EDGE);
    const at = { type: 'car', x: carX, y: r3(L - size.h - 0.4), w: size.w, h: size.h };
    // The car in front of the house.
    const deep = Math.max(s.front, size.h + 0.6, stairDeep, bikeDeep);
    const y1 = r3(L - deep - THICK);
    front({ use: 'car in front', carSide: side, x0, x1, y0, y1 }, [at]);
    // The house comes forward beside the car, which stands in a corner of it.
    const ahead = r3(L - s.front - THICK);
    const notch = { w: r3(side === 'right' ? x1 - (carX - 0.6 - THICK) : carX + size.w + 0.6 + THICK - x0), h: r3(ahead - (at.y - 0.6 - THICK)) };
    if (!stairsOutside && !bike && notch.h >= 4 && x1 - x0 - notch.w >= 9) add({ use: 'hall beside the car', carSide: side, x0, x1, y0, y1: ahead, notch, yard: [at] });
    // The car beside the house, where the plot is wide enough.
    const room = side === 'right' ? { x0, x1: r3(carX - 0.6 - THICK) } : { x0: r3(carX + size.w + 0.6 + THICK), x1 };
    const sideFront = r3(L - Math.max(s.front, stairDeep) - THICK);
    const hasBike = bike ? { type: 'bike', x: r3(carX + 0.5), y: r3(at.y - BIKE.h - 0.6), ...BIKE } : null;
    front({ use: 'car beside the house', carSide: side, ...room, y0, y1: sideFront, hasBike }, [at]);
  }
  return out;
}

/** The space inside the setbacks when nothing else is asked of the plot. */
export const buildable = ({ plotWidth, plotLength, setbacks: s }) => Math.round(Math.max(0, plotWidth - s.left - s.right) * Math.max(0, plotLength - s.front - s.rear));
