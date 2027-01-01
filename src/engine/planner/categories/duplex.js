/** One home on two connected levels: the stairs are always inside. */

import { cleanFamily, easierFamily, familyPrograms } from './family.js';

export const duplex = Object.freeze({
  name: 'Duplex house',
  floors: ['G+1'],
  clean: (raw, tools) => cleanFamily(raw, tools),
  programs: (brief) => familyPrograms(brief, brief.duplex),
  easier: (brief) => easierFamily(brief, 'duplex'),
});
