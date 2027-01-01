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

function finished() {
  return (
    slab() + grow(1, block(16, 16, 7, 68, 68, 30)) +
    grow(2, `<path class="lit" d="M${at(28, 84, 14)}L${at(48, 84, 14)}L${at(48, 84, 30)}L${at(28, 84, 30)}Z"/><path class="lit" d="M${at(84, 60, 14)}L${at(84, 34, 14)}L${at(84, 34, 30)}L${at(84, 60, 30)}Z"/><path class="door" d="M${at(58, 84, 7)}L${at(70, 84, 7)}L${at(70, 84, 29)}L${at(58, 84, 29)}Z"/>`) +
    grow(3, block(12, 12, 37, 76, 76, 4)) + grow(4, block(16, 16, 41, 44, 68, 26)) +
    grow(5, `<path class="lit" d="M${at(24, 84, 47)}L${at(50, 84, 47)}L${at(50, 84, 60)}L${at(24, 84, 60)}Z"/>`) +
    grow(5, block(12, 12, 67, 52, 76, 4))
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
  const house = (x, y, h, i) => grow(i, block(x, y, 7, 24, 24, h) + block(x - 2, y - 2, 7 + h, 28, 28, 3));
  return slab() + house(18, 18, 34, 1) + house(56, 18, 20, 2) + house(18, 56, 20, 3) + grow(4, block(56, 56, 7, 24, 24, 12, 'wood') + block(54, 54, 19, 28, 28, 3, 'wood'));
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
