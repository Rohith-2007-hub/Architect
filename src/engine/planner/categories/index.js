/**
 * The kinds of house. Each has its own module with:
 * An individual house is drawn by the studio's strategies instead: `isStudio`, with its `plot` limits and no programs.
 *   floors                 the floor counts it can have
 *   clean(raw, tools)      its own answers, checked
 *   programs(brief)        which rooms go on which floor, as one or more choices to try
 *   easier(brief)          smaller wishes to suggest when nothing fits: [{ text, brief }]
 */

import { duplex } from './duplex.js';
import { individual } from './individual.js';
import { rental } from './rental.js';

export const CATEGORIES = Object.freeze({ individual, rental, duplex });
