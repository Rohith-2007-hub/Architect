/**
 * One family, one house, drawn by the strategies of the design studio (see ../studio.js). The choices
 * and the plot sizes are the studio's own, so both pages always draw the same house.
 */

import { getAllowedBhks } from '../../config/floorBhkConfig.js';
import { PLOT_LIMITS } from '../../config/widthProfiles.js';

export const individual = Object.freeze({
  name: 'Individual house',
  floors: ['G', 'G+1', 'G+2'],
  isStudio: true,
  plot: { width: [PLOT_LIMITS.minWidth, PLOT_LIMITS.maxWidth], length: [PLOT_LIMITS.minLength, PLOT_LIMITS.maxLength] },
  clean(raw, { brief, bad, pick }) {
    const allowed = getAllowedBhks(brief.floors);
    const bhk = Number(raw.bhk);
    if (!allowed.includes(bhk)) bad('house', 'bhk', `Choose ${allowed.slice(0, -1).join(', ')} or ${allowed.at(-1)} bedrooms for this many floors.`);
    return { bhk, parking: pick(raw.parking, ['bike', 'single_car'], 'single_car'), pooja: raw.pooja === true, drawing: raw.drawing === true };
  },
});
