/** The tools on the homepage, each drawn as a plot at its own stage of building. */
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
const corners = [[14, 14], [80, 14], [14, 80], [80, 80]];

const pegs = () =>
  grow(0, [[12, 12], [86, 12], [12, 86], [86, 86]].map(([x, y]) => block(x, y, 0, 3, 3, 15, 'wood')).join('')) +
  grow(1, `<path class="string" d="M${at(13, 13, 12)}L${at(87, 13, 12)}L${at(87, 87, 12)}L${at(13, 87, 12)}Z"/>`);
const slab = () => grow(0, block(12, 12, 0, 77, 77, 7));
const columns = (h) => slab() + corners.map(([x, y], i) => grow(i + 1, block(x, y, 7, 7, 7, h))).join('');
const walls = (h) => slab() + grow(1, block(14, 14, 7, 72, 6, h)) + grow(2, block(14, 20, 7, 6, 66, h)) + grow(3, block(20, 80, 7, 66, 6, h * 0.55)) + grow(3, block(80, 20, 7, 6, 60, h * 0.55));

function finished() {
  return (
    slab() + grow(1, block(16, 16, 7, 68, 68, 30)) +
    grow(2, `<path class="lit" d="M${at(28, 84, 14)}L${at(48, 84, 14)}L${at(48, 84, 30)}L${at(28, 84, 30)}Z"/><path class="lit" d="M${at(84, 60, 14)}L${at(84, 34, 14)}L${at(84, 34, 30)}L${at(84, 60, 30)}Z"/><path class="door" d="M${at(58, 84, 7)}L${at(70, 84, 7)}L${at(70, 84, 29)}L${at(58, 84, 29)}Z"/>`) +
    grow(3, block(12, 12, 37, 76, 76, 4)) + grow(4, block(16, 16, 41, 44, 68, 26)) +
    grow(5, `<path class="lit" d="M${at(24, 84, 47)}L${at(50, 84, 47)}L${at(50, 84, 60)}L${at(24, 84, 60)}Z"/>`) +
    grow(5, block(12, 12, 67, 52, 76, 4))
  );
}

const STAGES = [finished, pegs, slab, () => columns(26), () => walls(26)];

const picture = (i) =>
  `<svg viewBox="-92 -78 184 188" aria-hidden="true"><g class="ground">${block(0, 0, -7, 100, 100, 7, 'land')}</g>${STAGES[i % STAGES.length]()}</svg>`;

export function featurePlots() {
  return `<ul class="plots">${FEATURES.map((f, i) =>
    f.status === 'available'
      ? `<li class="plot is-open"><a href="${f.route}">${picture(i)}<div><h3>${f.title}</h3><p>Enter your plot, compare plans and see your house in 3D.</p><span class="btn btn-main">Open</span></div></a></li>`
      : `<li class="plot">${picture(i)}<div><h3>${f.title}</h3><p class="soon">Coming soon</p></div></li>`
  ).join('')}</ul>`;
}
