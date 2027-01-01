/** The plot as it is being described: its shape, the road and the space left to build on. */

import { esc } from '../kit.js';
import { setbacksOf } from './state.js';

export function plotSketch(s) {
  const [w, l] = [Number(s.plotWidth), Number(s.plotLength)];
  if (!(w >= 15 && w <= 100 && l >= 15 && l <= 100)) return '<p class="muted">Enter a plot from 15 to 100 feet on each side.</p>';
  const k = 190 / Math.max(w, l);
  const b = setbacksOf(s);
  const [x, y] = [(240 - w * k) / 2, 16];
  const [iw, il] = [w - b.left - b.right, l - b.front - b.rear];
  const word = s.facing[0].toUpperCase() + s.facing.slice(1);
  const isStudio = s.category === 'individual';
  const hasCar = isStudio ? s.individual.parking === 'single_car' : s.car;
  const r = (cls, rx, ry, rw, rh) => `<rect class="${cls}" x="${(x + rx * k).toFixed(1)}" y="${(y + ry * k).toFixed(1)}" width="${(rw * k).toFixed(1)}" height="${(rh * k).toFixed(1)}"/>`;
  return `<svg viewBox="0 0 240 ${(l * k + 62).toFixed(0)}" role="img" aria-label="Plot of ${w} by ${l} feet with the road on the ${esc(s.facing)} side">
    ${r('sk-plot', 0, 0, w, l)}${!isStudio && iw > 0 && il > 0 ? r('sk-build', Number(b.left), Number(b.rear), iw, il) : ''}${hasCar && w > 20 ? r('sk-car', w - 9, l - 16, 8.5, 15.5) : ''}
    <text x="120" y="11" text-anchor="middle">${w} ft</text><text transform="translate(${(x - 6).toFixed(1)} ${(y + (l * k) / 2).toFixed(1)}) rotate(-90)" text-anchor="middle">${l} ft</text>
    <rect class="sk-road" x="8" y="${(y + l * k + 8).toFixed(1)}" width="224" height="24" rx="4"/><text class="sk-name" x="120" y="${(y + l * k + 24.5).toFixed(1)}" text-anchor="middle">Road, ${word}</text></svg>
    <p><b>${Math.round(w * l).toLocaleString('en-IN')} sq ft</b> plot${isStudio ? '' : `<br>${Math.max(0, Math.round(iw * il)).toLocaleString('en-IN')} sq ft to build on, each floor`}</p>`;
}
