/** The three screens with questions. The fourth shows the plans. */

import { PLOT } from '../../engine/planner/brief.js';
import { CATEGORIES, FLOOR_TITLES, ROOM_CHOICES, bedroomsOf, outsideOf } from '../../engine/planner/program.js';
import { check, error, group, number, pick } from './fields.js';

const FACING = [['north', 'North'], ['east', 'East'], ['south', 'South'], ['west', 'West']];
const FLOORS = { G: 'Ground floor only', 'G+1': 'Ground + 1', 'G+2': 'Ground + 2' };

const wall = (x, y, w, h, cls = 'w') => `<rect class="${cls}" x="${x}" y="${y}" width="${w}" height="${h}"/>`;
const HOUSES = {
  individual: `<path class="roof" d="M22 46 70 16l48 30z"/>${wall(30, 46, 80, 50)}${wall(62, 66, 18, 30, 'd')}${wall(39, 58, 15, 15, 'g')}${wall(88, 58, 15, 15, 'g')}`,
  rental: `${wall(28, 14, 84, 82)}${[14, 41, 68].map((y) => wall(26, y, 88, 3, 'roof') + wall(36, y + 10, 13, 12, 'g') + wall(91, y + 10, 13, 12, 'g') + wall(64, y + 8, 12, 19, 'd')).join('')}`,
  duplex: `${wall(24, 54, 92, 42)}${wall(24, 50, 92, 4, 'roof')}${wall(44, 18, 72, 32)}${wall(40, 14, 80, 4, 'roof')}${wall(34, 66, 16, 30, 'd')}${wall(64, 66, 40, 15, 'g')}${wall(56, 27, 16, 13, 'g')}${wall(86, 27, 16, 13, 'g')}<path class="step" d="M24 50h20"/>`,
};
const KINDS = [
  ['individual', 'One family, on one to three floors.'],
  ['rental', 'Separate homes to rent out, set up floor by floor.'],
  ['duplex', 'One home on two floors, joined by stairs inside.'],
];

const house = {
  id: 'house', short: 'House', title: 'What kind of house do you want to build?',
  html: (s) => `<fieldset class="ph-kinds"><legend class="sr">Kind of house</legend>${KINDS.map(([id, about]) => `
    <label class="ph-kind"><input type="radio" name="category" data-category value="${id}"${s.category === id ? ' checked' : ''}><svg viewBox="0 0 140 104" aria-hidden="true"><path class="earth" d="M4 96h132v5H4z"/>${HOUSES[id]}</svg><b>${CATEGORIES[id].name}</b><span>${about}</span></label>`).join('')}</fieldset>${error('category')}
    ${group('Your plot', `<div class="ph-grid">${number(s, 'plotWidth', { label: 'Road side (width)', ...PLOT })}${number(s, 'plotLength', { label: 'Front to back (length)', ...PLOT })}</div>
      ${pick({ name: 'facing', label: 'Which side is the road on?', options: FACING, value: s.facing, data: 'data-k="facing"' })}`)}`,
};

const floors = {
  id: 'floors', short: 'Floors', title: 'How many floors, and what is on each?',
  html(s) {
    const { floors: allowed, mostHomes = 1 } = CATEGORIES[s.category];
    const isRental = mostHomes > 1;
    const sizes = isRental ? [1, 2, 3, 4].map((n) => [n, `${n} BHK`]) : [0, 1, 2, 3, 4].map((n) => [n, n ? `${n} bedroom${n > 1 ? 's' : ''}` : 'No bedroom']);
    return (allowed.length > 1 ? group('', pick({ name: 'floors', label: 'Floors', options: allowed.map((f) => [f, FLOORS[f]]), value: s.floors, data: 'data-k="floors"' })) : '')
      + s.levels.map(({ homes }, f) => group(FLOOR_TITLES[f], `${error(`floor-${f}`)}${homes.map((h, i) => `
        <div class="ph-home">${isRental ? `<b>Home ${i + 1}</b>` : ''}${pick({ name: `beds-${f}-${i}`, label: `${FLOOR_TITLES[f]}${isRental ? `, home ${i + 1}` : ''}`, isLabelHidden: true, options: sizes, value: bedroomsOf(h.rooms), data: `data-beds="${f}.${i}"` })}
          ${homes.length > 1 ? `<button class="link-btn" type="button" data-drop="${f}.${i}">Remove<span class="sr"> home ${i + 1}, ${FLOOR_TITLES[f].toLowerCase()}</span></button>` : ''}</div>`).join('')}
        ${homes.length < mostHomes ? `<button class="btn btn-quiet btn-small" type="button" data-add="${f}">Add a home<span class="sr">, ${FLOOR_TITLES[f].toLowerCase()}</span></button>` : ''}`)).join('');
  },
};

const rooms = {
  id: 'rooms', short: 'Rooms', title: 'Which rooms do you want on each floor?',
  html(s) {
    const isRental = s.category === 'rental';
    const labelOf = (c) => (isRental ? { bed1: 'Bedroom 1', bath1: 'Bedroom 1 bathroom' }[c.key] : null) || c.name;
    const outside = (f) => outsideOf(f).map((o) => check({ label: o.name, data: o.isUpper ? `data-balcony="${f}"` : `data-k="${o.key}"`, isOn: o.isUpper ? s.levels[f].balcony : s[o.key] })).join('');
    const inside = (h, f, i) => ROOM_CHOICES.map((c) => check({ label: labelOf(c), data: `data-room="${f}.${i}.${c.key}"`, isOn: c.key === 'hall' || h.rooms.includes(c.key), isFixed: c.key === 'hall' })).join('');
    return s.levels.map(({ homes }, f) => group(FLOOR_TITLES[f], homes.map((h, i) => `
      <fieldset class="ph-rooms"><legend${homes.length > 1 ? '' : ' class="sr"'}>${homes.length > 1 ? `Home ${i + 1}` : `Rooms, ${FLOOR_TITLES[f].toLowerCase()}`}</legend>${error(`rooms-${f}-${i}`)}
        <div class="ph-checks">${inside(h, f, i)}${homes.length > 1 ? '' : outside(f)}</div></fieldset>`).join('')
      // With several homes, what is outside belongs to all of them.
      + (homes.length > 1 ? `<fieldset class="ph-rooms"><legend>For all homes</legend><div class="ph-checks">${outside(f)}</div></fieldset>` : ''))).join('');
  },
};

export const STEPS = [house, floors, rooms];
