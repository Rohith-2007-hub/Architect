/** What each step asks. A step only shows what matters for the house that was chosen. */

import { getAllowedBhks } from '../../engine/config/floorBhkConfig.js';
import { PLOT_LIMITS } from '../../engine/config/widthProfiles.js';
import { SIZED, SIZE_LIMITS } from '../../engine/planner/rooms.js';
import { lakhs } from '../../engine/costEstimator.js';
import { esc } from '../kit.js';
import { error, grid, group, number, pick, select, text, toggle, toggles } from './fields.js';
import { floorCount, setbacksOf } from './state.js';

const FLOOR = ['Ground floor', 'First floor', 'Second floor'];
const FACING = [['north', 'North'], ['east', 'East'], ['south', 'South'], ['west', 'West']];
const KITCHEN = [['closed', 'Closed'], ['open', 'Open'], ['modular', 'Modular']];
const STATES = ['Andhra Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Odisha', 'Punjab', 'Rajasthan', 'Tamil Nadu', 'Telangana', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal'];

const wall = (x, y, w, h, cls = 'w') => `<rect class="${cls}" x="${x}" y="${y}" width="${w}" height="${h}"/>`;
const HOUSES = {
  individual: `<path class="roof" d="M22 46 70 16l48 30z"/>${wall(30, 46, 80, 50)}${wall(62, 66, 18, 30, 'd')}${wall(39, 58, 15, 15, 'g')}${wall(88, 58, 15, 15, 'g')}`,
  rental: `${wall(28, 14, 84, 82)}${[14, 41, 68].map((y) => wall(26, y, 88, 3, 'roof') + wall(36, y + 10, 13, 12, 'g') + wall(91, y + 10, 13, 12, 'g') + wall(64, y + 8, 12, 19, 'd')).join('')}`,
  duplex: `${wall(24, 54, 92, 42)}${wall(24, 50, 92, 4, 'roof')}${wall(44, 18, 72, 32)}${wall(40, 14, 80, 4, 'roof')}${wall(34, 66, 16, 30, 'd')}${wall(64, 66, 40, 15, 'g')}${wall(56, 27, 16, 13, 'g')}${wall(86, 27, 16, 13, 'g')}<path class="step" d="M24 50h20"/>`,
};
const KINDS = [
  ['individual', 'Individual house', 'One family, one to three floors, 2 to 9 bedrooms.'],
  ['rental', 'Rental house', 'Separate homes to rent out. Set up every floor on its own.'],
  ['duplex', 'Duplex house', 'One home on two floors, joined by stairs inside.'],
];

const house = {
  id: 'category', short: 'House', title: 'What kind of house do you want to build?',
  html: (s) => `<fieldset class="ph-kinds"><legend class="sr">House category</legend>${KINDS.map(([id, name, about]) => `
    <label class="ph-kind"><input type="radio" name="category" data-k="category" value="${id}"${s.category === id ? ' checked' : ''}><svg viewBox="0 0 140 104" aria-hidden="true"><path class="earth" d="M4 96h132v5H4z"/>${HOUSES[id]}</svg><b>${name}</b><span>${about}</span></label>`).join('')}</fieldset>${error('category')}`,
};

const plot = {
  id: 'plot', short: 'Plot', title: 'Tell us about your plot',
  html(s) {
    const own = { ...s, setbacks: setbacksOf(s) };
    const isStudio = s.category === 'individual';
    const [w, l] = isStudio ? [[PLOT_LIMITS.minWidth, PLOT_LIMITS.maxWidth], [PLOT_LIMITS.minLength, PLOT_LIMITS.maxLength]] : [[15, 100], [15, 100]];
    const say = ([a, b]) => `${a} to ${b} feet.`;
    return group('Size', grid(
      number(s, 'plotWidth', { label: 'Road side (width)', min: w[0], max: w[1], hint: say(w) }),
      number(s, 'plotLength', { label: 'Front to back (length)', min: l[0], max: l[1], hint: say(l) })
    ) + '<p class="ph-area" data-area></p>')
    + group('Road', pick(s, 'facing', { label: 'Which side is the road on?', options: FACING, hint: 'The front of your house faces this side.' })
      + grid(number(s, 'roadWidth', { label: 'Road width (optional)', min: 5, max: 200, step: 1 })))
    + group('Floors', s.category === 'duplex' ? '<p>A duplex has two floors: ground and first.</p>'
      : pick(s, 'floors', { label: 'How many floors?', options: [['G', '1 floor'], ['G+1', '2 floors (G+1)'], ['G+2', '3 floors (G+2)']] }))
    + group('Place and budget', grid(
      text(s, 'city', { label: 'City or town', blank: 'For local building costs' }),
      text(s, 'state', { label: 'State', list: STATES }),
      number(s, 'budget', { label: 'Budget (optional)', unit: 'rupees', min: 100000, max: 1000000000, step: 50000, blank: 'Such as 4000000' })
    ) + '<p class="ph-area" data-budget></p>')
    + (isStudio ? '' : `<details class="ph-more"${s.setbacks ? ' open' : ''}><summary>Open space around the house</summary><p class="muted">These are typical values for a plot of this size. Your local office may ask for more.</p>${grid(
      ...[['front', 'Front (road)'], ['rear', 'Back'], ['left', 'Left, seen from the road'], ['right', 'Right, seen from the road']].map(([k, label]) => number(own, `setbacks.${k}`, { label, min: 0, max: 40, field: `setback-${k}` })))}</details>`);
  },
};

/** The same choices as in the design studio. */
function individualStep(s) {
  return group('Bedrooms', pick(s, 'individual.bhk', { label: 'Bedrooms in the whole house (BHK)', isNumber: true, options: getAllowedBhks(s.floors).map((b) => [b, `${b}`]) }))
    + group('Parking', pick(s, 'individual.parking', { label: 'What will you park?', options: [['single_car', 'One car'], ['bike', 'Bikes only']] }))
    + group('Extra rooms', toggles(toggle(s, 'individual.pooja', { label: 'Pooja room' }), toggle(s, 'individual.drawing', { label: 'Drawing room', hint: 'To receive guests, apart from the hall.' })),
      'The hall, dining, kitchen and bathrooms are always included. On upper floors an open terrace runs along the front.');
}

function familyStep(s, k) {
  const own = s[k];
  const n = floorCount(s);
  const floors = FLOOR.slice(0, n).map((name, f) => [f, name]);
  const beds = [2, 3, 4, 5, 6];
  return group('Bedrooms', pick(s, `${k}.bedrooms`, { label: 'How many bedrooms?', isNumber: true, options: beds.map((b) => [b, `${b}`]) })
    + (n > 1 ? grid(select(s, `${k}.masterFloor`, { label: 'Master bedroom on', options: [['any', 'Wherever it fits best'], ...floors] }))
      + toggles(`<label class="ph-toggle"><input type="checkbox" role="switch" data-split="${k}"${own.split ? ' checked' : ''}><span><b>Choose the bedrooms on each floor</b><small>Otherwise we spread them for you.</small></span></label>`)
      + (own.split ? grid(...floors.map(([f, name]) => select(s, `${k}.split.${f}`, { label: name, field: f ? `split-${f}` : 'split', isNumber: true, options: [0, 1, 2, 3, 4, 5].map((b) => [b, b === 1 ? '1 bedroom' : `${b} bedrooms`]) }))) : '') : '')
    + toggles(toggle(s, `${k}.guest`, { label: 'One is a guest bedroom', hint: 'On the ground floor.' })))
  + group('Bathrooms', pick(s, `${k}.attached`, { label: 'Bedrooms with their own bathroom', options: [['master', 'Master only'], ['all', 'All of them'], ['none', 'None']] })
    + grid(select(s, `${k}.bathrooms`, { label: 'Bathrooms in all', options: [['', 'As many as needed'], ...[1, 2, 3, 4, 5, 6, 7, 8].map((b) => [b, `${b}`])] })))
  + group('Kitchen and dining', pick(s, `${k}.kitchen`, { label: 'Kitchen', options: KITCHEN })
    + (n > 1 ? grid(select(s, `${k}.kitchenFloor`, { label: 'Kitchen on', isNumber: true, options: floors })) : '')
    + toggles(toggle(s, `${k}.dining`, { label: 'Dining area' }), toggle(s, `${k}.utility`, { label: 'Utility area', hint: 'For washing, next to the kitchen.' }), toggle(s, `${k}.store`, { label: 'Store room' })))
  + group('Other rooms', toggles(toggle(s, `${k}.pooja`, { label: 'Pooja room' }), toggle(s, `${k}.study`, { label: 'Study room' }), toggle(s, `${k}.drawing`, { label: 'Drawing room', hint: 'To receive guests, apart from the hall.' }),
    ...(n > 1 ? [toggle(s, `${k}.balcony`, { label: 'Balcony', hint: 'Along the whole front of the upper floor.' })] : [])));
}

function rentalStep(s) {
  const { floors } = s.rental;
  return group('Homes on each floor', floors.map(({ homes }, f) => `
    <div class="ph-floor"><h4>${FLOOR[f]}</h4>${error(`floor-${f}`)}
      ${homes.map((h, i) => `<div class="ph-home"><span class="ph-home-name">Home ${i + 1}</span>
        ${select(s, `rental.floors.${f}.homes.${i}.use`, { label: 'For', field: `use-${f}-${i}`, options: [['rent', 'Rent'], ['owner', 'Owner']] })}
        ${select(s, `rental.floors.${f}.homes.${i}.bhk`, { label: 'Size', field: `bhk-${f}-${i}`, isNumber: true, options: [[1, '1 BHK'], [2, '2 BHK'], [3, '3 BHK']] })}
        ${homes.length > 1 ? `<button class="link-btn" type="button" data-drop="${f}.${i}">Remove<span class="sr"> home ${i + 1} on the ${FLOOR[f].toLowerCase()}</span></button>` : ''}</div>`).join('')}
      ${homes.length < 4 ? `<button class="btn btn-quiet btn-small" type="button" data-add="${f}">Add a home<span class="sr"> on the ${FLOOR[f].toLowerCase()}</span></button>` : ''}</div>`).join(''),
  'Every home gets its own hall, kitchen, bathroom and entrance. Everybody uses the same stairs, outside the homes.')
  + group('In each home', pick(s, 'rental.kitchen', { label: 'Kitchen', options: KITCHEN })
    + toggles(toggle(s, 'rental.laundry', { label: 'Laundry area' }), ...(floors.length > 1 ? [toggle(s, 'rental.balcony', { label: 'Balcony', hint: 'Along the whole front of every upper floor.' })] : []), toggle(s, 'rental.pooja', { label: 'Pooja room for the owner' })))
  + group('Services and tenants', toggles(toggle(s, 'rental.meters', { label: 'Separate electricity meters' }), toggle(s, 'rental.water', { label: 'Separate water connections' }))
    + grid(select(s, 'rental.tenants', { label: 'Who will live there?', options: [['any', 'Anyone'], ['families', 'Families'], ['professionals', 'Working professionals'], ['students', 'Students']] })), 'These are listed for your architect. They do not change the drawing.');
}

const rooms = {
  id: 'house', short: 'Rooms', title: 'What should be in it?',
  html: (s) => (s.category === 'rental' ? rentalStep(s) : s.category === 'duplex' ? familyStep(s, 'duplex') : individualStep(s)),
};

const SIZE_FOR = {
  dining: (s) => s.category === 'rental' ? s.rental.floors.some((f) => f.homes.some((h) => h.use === 'owner' && h.bhk > 1)) : s[s.category].dining,
  pooja: (s) => s[s.category].pooja,
  study: (s) => s[s.category].study === true,
  balcony: (s) => s[s.category].balcony && floorCount(s) > 1,
  parking: (s) => s.car,
  master: (s) => s.category !== 'rental' || s.rental.floors.some((f) => f.homes.some((h) => h.bhk > 1)),
  bedroom: (s) => s.category === 'rental' || s[s.category].bedrooms > 1,
};
export const sizeKeys = (s) => Object.keys(SIZED).filter((k) => !SIZE_FOR[k] || SIZE_FOR[k](s));

const sizes = {
  id: 'rooms', short: 'Sizes', title: 'Do you need certain room sizes?',
  html: (s) => group('', `<p>Leave a room empty and we choose a good size for it. A size you enter is the least you get: the room may come out larger or turned.</p>
    <div class="ph-sizes">${sizeKeys(s).map((k) => `<fieldset><legend>${esc(SIZED[k].name)}</legend>${['w', 'h'].map((side, i) => number(s, `sizes.${k}.${side}`, { label: i ? 'by' : 'Size', min: SIZE_LIMITS[k][0], max: SIZE_LIMITS[k][1], field: `size-${k}-${side}`, blank: 'Any' })).join('')}</fieldset>`).join('')}</div>`),
};

const wishes = {
  id: 'wishes', short: 'Wishes', title: 'What matters most to you?',
  html: (s) => group('Vastu', pick(s, 'vastu', { label: 'How closely should we follow Vastu?', options: [['strict', 'As closely as possible'], ['prefer', 'Where it fits'], ['none', 'Not needed']] }))
    + group('Space', pick(s, 'focus', { label: 'Give extra space to', options: [['balanced', 'All rooms evenly'], ['hall', 'The hall'], ['bedrooms', 'The bedrooms']] })
      + toggles(toggle(s, 'light', { label: 'More daylight and air', hint: 'Prefer plans with windows on two sides of a room.' })))
    + group('Outside', toggles(
      toggle(s, 'car', { label: 'Car parking', hint: 'One car, inside your gate.' }), toggle(s, 'bike', { label: 'Two-wheeler parking' }),
      toggle(s, 'garden', { label: 'Garden at the back', hint: 'Keeps at least 8 feet open.' }), toggle(s, 'terrace', { label: 'Stairs to the roof terrace' }),
      toggle(s, 'expansion', { label: 'Another floor later', hint: 'Keeps stairs going up.' }))),
};

const yes = (list) => list.filter(([on]) => on).map(([, name]) => name).join(', ') || 'None';
const SIDE_NAMES = { north: 'North', east: 'East', south: 'South', west: 'West' };
/** What was chosen, as [step number, heading, [name, value][]]. */
export function summary(s) {
  const steps = stepsFor(s);
  return s.category ? rowsOf(s).map(([id, ...rest]) => [steps.findIndex((x) => x.id === id), ...rest]).filter(([i]) => i >= 0) : [];
}
function rowsOf(s) {
  const own = s[s.category];
  const b = setbacksOf(s);
  const isRental = s.category === 'rental';
  return [
    ['category', 'House', [['Category', KINDS.find(([id]) => id === s.category)?.[1] || 'Not chosen'], ['Floors', { G: '1', 'G+1': '2 (G+1)', 'G+2': '3 (G+2)' }[s.floors]]]],
    ['plot', 'Plot', [['Size', `${s.plotWidth} × ${s.plotLength} ft, ${Math.round(s.plotWidth * s.plotLength).toLocaleString('en-IN')} sq ft`], ['Road', `${SIDE_NAMES[s.facing]}${s.roadWidth ? `, ${s.roadWidth} ft wide` : ''}`], ...(s.category === 'individual' ? [] : [['Open space', `Front ${b.front}, back ${b.rear}, left ${b.left}, right ${b.right} ft`]]),
      ...(s.city || s.state ? [['Place', [s.city, s.state].filter(Boolean).join(', ')]] : []), ...(s.budget ? [['Budget', lakhs(Number(s.budget))]] : [])]],
    ['house', 'Rooms', s.category === 'individual' ? [['Bedrooms', `${own.bhk}`], ['Parking', own.parking === 'bike' ? 'Bikes only' : 'One car'], ['Extra rooms', yes([[own.pooja, 'pooja'], [own.drawing, 'drawing room']])]] : isRental ? [...own.floors.map((f, i) => [FLOOR[i], f.homes.map((h) => `${h.bhk} BHK ${h.use === 'owner' ? 'for the owner' : 'to rent'}`).join(', ')]), ['Extras', yes([[own.laundry, 'laundry'], [own.balcony && floorCount(s) > 1, 'balcony'], [own.pooja, 'pooja room']])]]
      : [['Bedrooms', own.split ? `${own.bedrooms}: ${own.split.map((v, i) => `${v} on the ${FLOOR[i].toLowerCase()}`).join(', ')}` : `${own.bedrooms}`], ['Own bathroom', { all: 'Every bedroom', master: 'Master bedroom', none: 'None' }[own.attached]], ['Kitchen', KITCHEN.find(([id]) => id === own.kitchen)[1]],
        ['Other rooms', yes([[own.dining, 'dining'], [own.pooja, 'pooja'], [own.study, 'study'], [own.guest, 'guest bedroom'], [own.utility, 'utility'], [own.store, 'store'], [own.drawing, 'drawing room'], [own.balcony && floorCount(s) > 1, 'balcony']])]]],
    ['rooms', 'Sizes', s.category !== 'individual' ? sizeKeys(s).filter((k) => s.sizes[k]?.w && s.sizes[k]?.h).map((k) => [SIZED[k].name, `at least ${s.sizes[k].w} × ${s.sizes[k].h} ft`]) : []],
    ['wishes', 'Wishes', [['Vastu', { strict: 'As closely as possible', prefer: 'Where it fits', none: 'Not needed' }[s.vastu]], ['Outside', yes([[s.car, 'car'], [s.bike, 'two-wheelers'], [s.garden, 'garden'], [s.terrace, 'roof terrace'], [s.expansion, 'another floor later']])]]],
  ];
}

const review = {
  id: 'review', short: 'Check', title: 'Is everything right?',
  html: (s) => `<div class="ph-review">${summary(s).map(([step, title, rows]) => `<section><h3>${title}</h3><button class="link-btn" type="button" data-go="${step}">Change<span class="sr"> ${title.toLowerCase()}</span></button><dl>${rows.length ? rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('') : '<div><dt>Room sizes</dt><dd>We choose them</dd></div>'}</dl></section>`).join('')}</div>`,
};

const STEPS = [house, plot, rooms, sizes, wishes, review];
export const stepsFor = (s) => (s.category === 'individual' ? [house, plot, rooms, review] : STEPS);
