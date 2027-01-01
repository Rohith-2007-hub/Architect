/** The ways to get a plan, each drawn as a plot at its own stage of building. */
import { FEATURES } from '../../web/features.js';

const at = (x, y, z = 0) => `${((x - y) * 0.866).toFixed(1)} ${((x + y) * 0.5 - z).toFixed(1)}`;
const face = (points, cls) => `<path class="${cls}" d="M${points.map((p) => at(...p)).join('L')}Z"/>`;

/** One block in three visible faces: top, left and right. */
function block(x, y, z, w, d, h, cls = '') {
  return `<g class="blk ${cls}">${face([[x, y + d, z], [x + w, y + d, z], [x + w, y + d, z + h], [x, y + d, z + h]], 'l')}${face(
    [[x + w, y, z], [x + w, y + d, z], [x + w, y + d, z + h], [x + w, y, z + h]], 'r')}${face(
    [[x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h]], 't')}</g>`;
}

const grow = (i, inner) => `<g class="grow" style="--i:${i}">${inner}</g>`;

const slab = () => grow(0, block(12, 12, 0, 77, 77, 7));

/** A window or door on a wall that faces the road (front) or the side. */
const front = (y, x0, x1, z0, z1, cls = 'lit') => face([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], cls);
const side = (x, y0, y1, z0, z1) => face([[x, y0, z0], [x, y1, z0], [x, y1, z1], [x, y0, z1]], 'lit');

/** One plain roof with a low wall round its edge; what shows inside is the floor and the two far walls. */
function roof(x, y, z, w, d, h = 9, t = 3, cls = '') {
  const [x0, y0, x1, y1] = [x + t, y + t, x + w - t, y + d - t];
  const [top, low, deep] = [z + h, z + 3, h - 3];
  return `<g class="blk ${cls}">${block(x, y, z, w, d, h, cls)}${face([[x0, y0, top], [x1, y0, top], [x1, y1, top], [x0, y1, top]], 'inside')}${face(
    [[x0, y0, top], [x1, y0, top], [x1 - deep, y0, low], [x0, y0, low]], 'l')}${face([[x0, y0, top], [x0, y1, top], [x0, y1 - deep, low], [x0, y0, low]], 'r')}</g>`;
}

/** The house as we build it: a closed stair tower with glass, walls round the upper floor and one plain roof. */
function finished() {
  return (
    slab() +
    grow(1, block(16, 14, 7, 64, 42, 27) + front(56, 44, 54, 7, 27, 'door') + front(56, 60, 74, 14, 27) + side(80, 24, 34, 14, 27) + side(80, 40, 50, 14, 27)) +
    grow(2, block(12, 12, 34, 76, 44, 4)) +
    grow(3, block(16, 14, 38, 64, 42, 25) + front(56, 44, 54, 38, 58, 'door') + front(56, 60, 74, 44, 57) + side(80, 24, 34, 47, 58) + side(80, 40, 50, 47, 58) + block(85, 12, 38, 3, 44, 9)) +
    grow(2, block(80, 78, 7, 5, 5, 27) + block(38, 56, 34, 50, 30, 4)) +
    grow(3, block(80, 78, 38, 5, 5, 25) + block(85, 56, 38, 3, 30, 9) + block(38, 83, 38, 50, 3, 9)) +
    grow(4, block(14, 60, 7, 24, 28, 56) + front(88, 21, 31, 13, 57) + [24, 35, 46].map((z) => front(88, 21, 31, z, z + 1.6, 'bar')).join('')) +
    grow(5, roof(12, 12, 63, 76, 78))
  );
}

/** An empty plot with loose rooms, one of them on its way in. */
function rooms() {
  return slab() + grow(1, block(16, 16, 7, 40, 34, 20)) + grow(2, block(16, 54, 7, 26, 30, 20)) + grow(3, block(46, 54, 7, 38, 30, 20)) + grow(4, block(60, 16, 44, 24, 34, 20, 'wood'));
}

/** A drawing on paper, with the first walls standing up from it. */
function paper() {
  const line = (...p) => `<path class="ink" d="M${p.map(([x, y]) => at(x, y, 2)).join('L')}"/>`;
  return (
    grow(0, block(6, 6, 0, 88, 88, 2, 'sheet')) +
    grow(1, line([16, 16], [84, 16], [84, 84], [16, 84], [16, 16]) + line([16, 50], [84, 50]) + line([50, 50], [50, 84])) +
    grow(2, block(16, 14, 2, 68, 5, 24)) + grow(3, block(14, 14, 2, 5, 70, 24)) + grow(4, block(19, 48, 2, 32, 4, 24))
  );
}

/** Three finished houses side by side, to choose from. */
function choice() {
  const house = (x, y, h, i, cls) => grow(i, block(x, y, 7, 24, 24, h, cls) + front(y + 24, x + 3, x + 8, 10, 4 + h) + front(y + 24, x + 13, x + 20, 7, 7 + Math.min(13, h - 3), 'door') + roof(x - 2, y - 2, 7 + h, 28, 28, 5, 2, cls));
  return slab() + house(18, 18, 34, 1) + house(56, 18, 20, 2) + house(18, 56, 20, 3) + house(56, 56, 14, 4, 'wood');
}

/** One building, ready on the left and still open to choose on the right. */
function planned() {
  return (
    slab() + grow(1, block(16, 16, 7, 68, 32, 30)) + grow(2, block(16, 52, 7, 32, 32, 30)) + grow(3, block(52, 52, 7, 32, 32, 12, 'wood')) +
    grow(4, block(13, 13, 37, 74, 37, 4)) + grow(4, block(13, 50, 37, 37, 37, 4)) + grow(5, block(16, 16, 41, 68, 32, 24)) + grow(6, block(13, 13, 65, 74, 37, 4))
  );
}

const DRAWN = { 'house-plan': planned, 'home-plan': finished, 'own-plan': rooms, 'upload-plan': paper, 'ready-plans': choice };
const picture = (f) =>
  `<svg viewBox="-92 -78 184 188" aria-hidden="true"><g class="ground">${block(0, 0, -7, 100, 100, 7, 'land')}</g>${DRAWN[f.id]()}</svg>`;

/** The ways to start as big buttons, for the first screen and the dashboard. */
export const startLinks = () =>
  `<ul class="starts">${FEATURES.map((f) => `<li><a class="key" href="${f.route}"><span class="key-face">${picture(f)}<b>${f.title}</b></span><span class="key-go">${f.action}</span></a></li>`).join('')}</ul>`;

export const featurePlots = () =>
  `<ul class="plots">${FEATURES.map((f) => `<li><a class="key" href="${f.route}"><span class="key-face">${picture(f)}<h3>${f.title}</h3><span>${f.text}</span></span><span class="key-go">${f.action}</span></a></li>`).join('')}</ul>`;
