/** The ready-made plans page: one row for each plot size. */
import { READY_PLANS } from '../../web/readyPlans.js';

const FLOORS = { G: 'one floor', 'G+1': 'two floors', 'G+2': 'three floors' };
const PARKING = { bike: 'bike parking', single_car: 'parking for one car' };

export function readyCards() {
  const rows = new Map();
  for (const p of READY_PLANS) {
    const size = `${p.input.plotWidth} × ${p.input.plotLength} ft`;
    rows.set(size, [...(rows.get(size) || []), p]);
  }
  return [...rows].map(([size, plans]) => {
    const { bhk, floors, parking } = plans[0].input;
    return `<section class="ready"><h2>${size}</h2><p class="lead">${bhk} bedrooms, ${FLOORS[floors]}, ${PARKING[parking]}</p>
      <ul>${plans.map(({ id, input: { facing } }) => {
        const side = facing[0].toUpperCase() + facing.slice(1);
        return `<li><a class="key" href="/studio?ready=${id}"><span class="key-face"><img src="/assets/site/plans/${id}.svg?v=2" width="${plans[0].input.plotWidth * 14}" height="${plans[0].input.plotLength * 14}" alt="Ground floor plan, ${size}, road on the ${facing}" loading="lazy"><h3>${side} facing</h3></span><span class="key-go">Open this plan</span></a></li>`;
      }).join('')}</ul></section>`;
  }).join('\n');
}
