/**
 * Construction cost estimate for Indian independent houses.
 *
 * Works bottom-up: measured areas x quantity per sq ft x market rate, plus labour by trade, so
 * material + labour + contractor margin always equals the total. Rates are 2026 retail averages
 * (GST included on materials) and are meant for planning, not for a contract. They are set so that the
 * per sq ft result lands inside what builders quote (`quote`, published 2026 ranges per built-up sq ft).
 */

import { houseShell } from './houseShell.js';

export const RATE_YEAR = 2026;

/** Finish levels: `structure` and `labour` scale the rates, `finish` scales tiles, fittings, doors, paint. */
export const QUALITY_LEVELS = Object.freeze({
  basic: { label: 'Basic', structure: 0.96, finish: 0.66, labour: 0.9 },
  standard: { label: 'Standard', structure: 1, finish: 1, labour: 1 },
  premium: { label: 'Premium', structure: 1.05, finish: 1.85, labour: 1.2 },
});

/** Material and labour price level against the national average. */
const LOCATIONS = [
  { name: 'Mumbai', re: /\b(mumbai|navi mumbai|thane)\b/i, material: 1.2, labour: 1.6, quote: [2500, 4500] },
  { name: 'Delhi NCR', re: /\b(delhi|ncr|noida|gurgaon|gurugram|ghaziabad|faridabad)\b/i, material: 1.1, labour: 1.28, quote: [2000, 3500] },
  { name: 'Bengaluru', re: /\b(bangalore|bengaluru)\b/i, material: 1.08, labour: 1.22, quote: [1800, 3200] },
  { name: 'Chennai', re: /\bchennai\b/i, material: 1.04, labour: 1.12, quote: [1700, 2800] },
  { name: 'Pune', re: /\bpune\b/i, material: 1.06, labour: 1.16, quote: [1800, 3200] },
  { name: 'Kerala', re: /\b(kerala|kochi|cochin|trivandrum|thiruvananthapuram|kozhikode|thrissur)\b/i, material: 1.07, labour: 1.25 },
  { name: 'Hyderabad', re: /\b(hyderabad|secunderabad)\b/i, material: 1.0, labour: 1.05, quote: [1600, 2700] },
  { name: 'Kolkata', re: /\bkolkata\b/i, material: 0.98, labour: 0.92, quote: [1500, 2500] },
  { name: 'Ahmedabad', re: /\bahmedabad\b/i, material: 0.96, labour: 0.88, quote: [1400, 2200] },
  { name: 'Vijayawada / Visakhapatnam', re: /\b(vijayawada|vizag|visakhapatnam|guntur|amaravati|tirupati|nellore|warangal|rajahmundry|kakinada|kurnool)\b/i, material: 0.98, labour: 0.95 },
  { name: 'a tier-2 city', re: /\b(jaipur|lucknow|indore|bhopal|nagpur|coimbatore|madurai|mysore|mysuru|surat|vadodara|patna|ranchi|raipur|bhubaneswar|chandigarh|ludhiana|kanpur|nashik|tier[\s-]?2)\b/i, material: 0.98, labour: 0.92 },
  { name: 'a small town or village', re: /\b(village|rural|small town|tier[\s-]?3)\b/i, material: 0.96, labour: 0.82 },
];
const NATIONAL = { name: 'India average', material: 1, labour: 1, quote: [2000, 2800] };

const RATES = {
  cementBag: 395, steelKg: 62, sandCft: 57, aggregateCft: 51, brick: 10,
  tileSqFt: 65, paintLitre: 250, mainDoor: 26000, door: 9500, window: 6500,
};

const round = (n) => Math.round(n);
const sum = (list, f) => list.reduce((s, x) => s + f(x), 0);

/** "₹18,40,000" */
export function rupees(n) {
  return `₹${Math.round(n).toLocaleString('en-IN')}`;
}

/** "₹18.4 lakh" / "₹1.12 crore" */
export function lakhs(n) {
  if (n >= 1e7) return `₹${(n / 1e7).toFixed(2)} crore`;
  if (n >= 1e5) return `₹${(n / 1e5).toFixed(n >= 1e6 ? 1 : 2)} lakh`;
  return rupees(n >= 1e4 ? Math.round(n / 100) * 100 : n);
}

const qtyText = (n) => Math.round(n).toLocaleString('en-IN');

/** Area covered by any of the rectangles, each grown by `pad` on all sides. */
function unionArea(rects, pad) {
  const g = rects.map((r) => ({ x0: r.x - pad, x1: r.x + r.w + pad, y0: r.y - pad, y1: r.y + r.h + pad }));
  const xs = [...new Set(g.flatMap((r) => [r.x0, r.x1]))].sort((a, b) => a - b);
  let area = 0;
  for (let i = 0; i + 1 < xs.length; i++) {
    const mid = (xs[i] + xs[i + 1]) / 2;
    const spans = g.filter((r) => r.x0 < mid && r.x1 > mid).map((r) => [r.y0, r.y1]).sort((a, b) => a[0] - b[0]);
    let end = -Infinity;
    for (const [a, b] of spans) {
      if (b <= end) continue;
      area += (b - Math.max(a, end)) * (xs[i + 1] - xs[i]);
      end = b;
    }
  }
  return area;
}

/** What the estimate needs from a drawn plan. Enclosed areas include the outer walls. */
export function measurePlan(candidate) {
  const g = candidate.plotGeom;
  const wall = g.extWallThickness || 0.75;
  const shell = houseShell(candidate);
  const passageSqFt = sum(shell.passage?.decks || [], (r) => r.w * r.h);
  const floors = candidate.floors.map((fl) => {
    const enclosed = fl.rooms.filter((r) => r.type !== 'open_terrace');
    const terraces = fl.rooms.filter((r) => r.type === 'open_terrace' && !r.isFrontSlabTerrace);
    return {
      floor: fl.floorIndex,
      enclosedSqFt: round(unionArea(enclosed, wall)),
      openTerraceSqFt: round(sum(terraces, (r) => r.w * r.h) + (fl.floorIndex ? passageSqFt : 0)),
    };
  });
  const corner = candidate.rearCornerBath;
  if (corner) floors[0].enclosedSqFt += round(corner.areaSqFt || 0);
  const realDoors = candidate.floors.flatMap((f) => f.connectivity?.doors || []).filter((d) => d.kind !== 'open_arch');
  const stair = shell.hasStairs ? candidate.externalStair?.rect : null;
  return {
    floors,
    frontSlabSqFt: round(sum(g.frontCeilingSlab?.outerRects || [], (r) => r.w * r.h)),
    stairSqFt: stair ? round(stair.w * stair.h) : 0,
    doors: realDoors.length + (corner ? 1 : 0),
    windows: sum(candidate.floors, (f) => (f.windows || []).length),
    baths: sum(candidate.floors, (f) => f.rooms.filter((r) => /bath/.test(r.type) && !r.isExtension).length) + (corner ? 1 : 0),
    compoundRunFt: round(2 * (g.plotRect.w + g.plotRect.h) - 14),
  };
}

/** Typical counts when the user only gives a built-up area. */
export function measureFromArea(areaSqFt, floorCount = 1) {
  const n = Math.max(1, Math.min(4, floorCount));
  return {
    floors: Array.from({ length: n }, (_, i) => ({ floor: i, enclosedSqFt: round(areaSqFt / n), openTerraceSqFt: 0 })),
    frontSlabSqFt: round((areaSqFt / n) * 0.12),
    stairSqFt: 90,
    doors: Math.max(4, round(areaSqFt / 170)),
    windows: Math.max(4, round(areaSqFt / 130)),
    baths: Math.max(1, round(areaSqFt / 520)),
    compoundRunFt: 0,
  };
}

export function findLocation(text) {
  return LOCATIONS.find((l) => l.re.test(text || '')) || NATIONAL;
}

/**
 * @param {object} m  from measurePlan / measureFromArea
 * @returns {object}  items, trades, stages and floors, each adding up to `total`
 */
export function estimateCost(m, { quality = 'standard', location = NATIONAL } = {}) {
  const q = QUALITY_LEVELS[quality] || QUALITY_LEVELS.standard;
  const mat = location.material * q.structure;
  const fin = location.material * q.finish;
  const lab = location.labour * q.labour;
  const n = m.floors.length;

  const enclosed = sum(m.floors, (f) => f.enclosedSqFt);
  const terrace = sum(m.floors, (f) => f.openTerraceSqFt);
  // Slabs without rooms cost less than rooms: front slab and stairs count half, open terraces a quarter.
  const frontSlab = m.frontSlabSqFt * n;
  const stairs = m.stairSqFt * n;
  const costArea = enclosed + 0.5 * (frontSlab + stairs) + 0.25 * terrace;

  const bags = costArea * 0.45;
  const steel = costArea * [3.6, 4.0, 4.4, 4.7][n - 1];
  const sand = costArea * 1.8;
  const agg = costArea * 1.35;
  const bricks = enclosed * 6 + (frontSlab + terrace) * 1.2;
  const tiles = enclosed * 1.05 + m.baths * 130 + (terrace + frontSlab) * 1.0;
  const paint = enclosed * 0.2 + (terrace + frontSlab) * 0.04;
  const inner = Math.max(0, m.doors - 1);

  const items = [];
  const add = (key, name, stage, material, labour, qty = null, unit = '', rate = null) => {
    items.push({ key, name, stage, qty: qty === null ? null : round(qty), unit, rate, material: round(material), labour: round(labour) });
  };
  const byRate = (key, name, stage, qty, unit, rate, labour = 0) => add(key, name, stage, qty * rate, labour, qty, unit, rate);
  const r2 = (v) => Math.round(v * 2) / 2;

  byRate('cement', 'Cement (50 kg bags)', 'civil', bags, 'bags', round(RATES.cementBag * mat));
  byRate('steel', 'TMT steel Fe500D', 'civil', steel, 'kg', r2(RATES.steelKg * mat), steel * 9.5 * lab);
  byRate('sand', 'Sand / M-sand', 'civil', sand, 'cft', r2(RATES.sandCft * mat));
  byRate('aggregate', '20/40 mm jelly (aggregate)', 'civil', agg, 'cft', r2(RATES.aggregateCft * mat));
  byRate('bricks', 'Red bricks', 'walls', bricks, 'nos', r2(RATES.brick * mat));
  add('shuttering', 'Shuttering, binding wire, water', 'civil', costArea * 40 * mat, costArea * 80 * lab);
  add('masonry', 'Digging, concreting, brickwork, plaster', 'civil', 0, costArea * 225 * lab);
  byRate('waterproofing', 'Waterproofing (roof, terraces, baths)', 'finish', m.floors[n - 1].enclosedSqFt + frontSlab / n + terrace + m.baths * 60, 'sq ft', r2(26 * mat), (m.floors[n - 1].enclosedSqFt + terrace) * 9 * lab);
  byRate('tiles', 'Floor and wall tiles, granite', 'flooring', tiles, 'sq ft', r2(RATES.tileSqFt * fin), tiles * 28 * lab);
  add('doors', 'Doors and windows with grills', 'openings', (RATES.mainDoor + inner * RATES.door + m.windows * RATES.window) * fin, (m.doors * 1100 + m.windows * 600) * lab, m.doors + m.windows, 'nos');
  add('electrical', 'Electrical wiring, switches, DB', 'electrical', enclosed * 78 * fin, enclosed * 42 * lab);
  add('plumbing', 'Plumbing, bath fittings, septic tank, sump', 'plumbing', (m.baths * 27000 + 10000 * n) * fin + 62000 * mat, (m.baths * 9000 + 22000) * lab);
  add('kitchen', 'Kitchen platform and sink', 'finish', 26000 * fin, 8000 * lab);
  byRate('paint', 'Putty, primer and paint', 'paint', paint, 'litres', round(RATES.paintLitre * fin), enclosed * 36 * lab);
  if (stairs || frontSlab) add('railing', 'Stair and terrace railings', 'finish', (18000 * n) * fin, 5000 * n * lab);
  if (m.compoundRunFt) add('compound', 'Compound wall and gate', 'external', m.compoundRunFt * 720 * mat + 40000 * fin, m.compoundRunFt * 430 * lab, m.compoundRunFt, 'running ft');

  const material = sum(items, (i) => i.material);
  const labour = sum(items, (i) => i.labour);
  const margin = round((material + labour) * 0.12);
  const total = material + labour + margin;

  const L = Object.fromEntries(items.map((i) => [i.key, i.labour]));
  const trades = [
    ['Masons and helpers (digging, concrete, brickwork, plaster)', L.masonry + L.waterproofing + L.kitchen],
    ['Shuttering carpenters', L.shuttering],
    ['Bar benders', L.steel],
    ['Tile layers', L.tiles],
    ['Painters', L.paint],
    ['Electricians', L.electrical],
    ['Plumbers', L.plumbing],
    ['Door, window and railing fitters', L.doors + (L.railing || 0)],
    ['Compound wall team', L.compound || 0],
  ].filter(([, v]) => v > 0).map(([name, cost]) => ({ name, cost }));

  // Stages carry their share of the contractor margin, so they also add up to the total.
  const up = total / (material + labour);
  const st = (k) => sum(items.filter((i) => i.stage === k), (i) => i.material + i.labour) * up;
  const civil = st('civil');
  const stages = [
    ['Foundation and plinth', civil * 0.27],
    ['Columns, beams, slabs and stairs', civil * 0.45],
    ['Brick walls', civil * 0.13 + st('walls')],
    ['Plastering', civil * 0.15],
    ['Flooring and tiles', st('flooring')],
    ['Doors and windows', st('openings')],
    ['Electrical', st('electrical')],
    ['Plumbing and sanitary', st('plumbing')],
    ['Painting', st('paint')],
    ['Waterproofing, kitchen, railings', st('finish')],
    ['Compound wall and gate', st('external')],
  ].filter(([, v]) => v > 0).map(([name, cost]) => ({ name, cost: round(cost) }));

  const weight = (f) => (f.enclosedSqFt + 0.25 * f.openTerraceSqFt + 0.5 * (m.frontSlabSqFt + m.stairSqFt)) * (f.floor === 0 ? 1.18 : 1);
  const wSum = sum(m.floors, weight);
  const compound = items.find((i) => i.key === 'compound');
  const compoundCost = compound ? (compound.material + compound.labour) * up : 0;
  const floors = m.floors.map((f) => ({
    floor: f.floor,
    builtUpSqFt: f.enclosedSqFt,
    cost: round((total - compoundCost) * weight(f) / wSum),
  }));

  const professional = round(total * 0.04);
  const approvals = round(total * 0.02);
  const contingency = round(total * 0.05);
  return {
    quality, qualityLabel: q.label, location: location.name, rateYear: RATE_YEAR,
    builtUpSqFt: enclosed, openTerraceSqFt: terrace, frontSlabSqFt: frontSlab, stairSqFt: stairs, costAreaSqFt: round(costArea),
    items, material, labour, margin, total,
    low: round(total * 0.92), high: round(total * 1.1),
    // Builders quote the house per built-up sq ft and charge the compound wall separately.
    houseCost: round(total - compoundCost), perSqFt: round((total - compoundCost) / enclosed), quote: location.quote || null,
    // Contractors usually quote on all slab area, without the compound wall.
    perSlabSqFt: round((total - compoundCost) / (enclosed + frontSlab + stairs)),
    trades, stages, floors, compoundCost: round(compoundCost),
    extras: { professional, approvals, contingency }, budget: total + professional + approvals + contingency,
    months: ['5 to 7', '8 to 10', '11 to 14', '14 to 18'][n - 1],
    labourDays: { mason: round(labour * 0.5 / (890 * lab)), helper: round(labour * 0.35 / (600 * lab)), other: round(labour * 0.15 / (890 * lab)) },
  };
}

const FLOOR_NAMES = ['Ground floor', 'First floor', 'Second floor', 'Third floor'];
const NOT_INCLUDED = 'Not included: land, modular kitchen and wardrobes, loose furniture, lift, borewell and the 18% GST a registered contractor adds.';

function basisLine(e) {
  return `Rates: ${e.rateYear} ${e.location === 'India average' ? 'India average (tell me your city for local rates)' : `${e.location} level`}, ${e.qualityLabel.toLowerCase()} finish.${e.quote ? ` Builders ${e.location === 'India average' ? 'usually quote' : `in ${e.location} quote`} ${rupees(e.quote[0])} to ${rupees(e.quote[1])} per sq ft${e.location === 'India average' ? ' for standard work' : ' from basic to premium'}, so use this to check quotes.` : ''} Expect about 10% either way; get 2 or 3 local quotes before signing.`;
}

const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map((_, i) => (i ? '---:' : '---')).join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

function materialRows(e) {
  return e.items.filter((i) => i.material > 0).map((i) => [i.name, i.qty ? `${qtyText(i.qty)} ${i.unit}` : 'Lump sum', i.rate ? `₹${i.rate}` : '-', lakhs(i.material)]);
}

/** Ready-made answers, built only from the calculated figures. */
export function costReply(topic, m, opts, subject) {
  const e = estimateCost(m, opts);
  const area = `${qtyText(e.builtUpSqFt)} sq ft built-up`;
  const item = e.items.find((i) => i.key === topic);

  if (topic === 'material') {
    return [
      `**Material cost for ${subject}: about ${lakhs(e.material)}** (${area}, ${rupees(e.material / e.builtUpSqFt)} per sq ft).`, '',
      table(['Material', 'Quantity', 'Rate', 'Cost'], materialRows(e)), '',
      'Quantities include normal wastage. Buy cement in lots you can use within 6 to 8 weeks, and book steel for the whole structure at once if prices are rising.', '',
      basisLine(e),
    ].join('\n');
  }
  if (topic === 'labour') {
    const d = e.labourDays;
    return [
      `**Labour cost for ${subject}: about ${lakhs(e.labour)}** (${area}, ${rupees(e.labour / e.builtUpSqFt)} per sq ft, ${Math.round((e.labour / e.total) * 100)}% of the total).`, '',
      table(['Work', 'Labour cost'], e.trades.map((t) => [t.name, lakhs(t.cost)])), '',
      `That is roughly ${qtyText(d.mason)} mason days, ${qtyText(d.helper)} helper days and ${qtyText(d.other)} days of other skilled work, over ${e.months} months.`, '',
      'Typical daily wages: mason ₹800 to ₹1,000, helper ₹550 to ₹650, bar bender, carpenter or tile layer ₹850 to ₹950, electrician or plumber ₹800 to ₹900.', '',
      'Pay labour by finished stage, not by date, and hold back 5% until the snag list is closed.', '',
      basisLine(e),
    ].join('\n');
  }
  if (topic === 'stages') {
    return [
      `**Stage-wise cost for ${subject}: ${lakhs(e.total)} in total** (${area}).`, '',
      table(['Stage', 'Cost', 'Share'], e.stages.map((s) => [s.name, lakhs(s.cost), `${Math.round((s.cost / e.total) * 100)}%`])), '',
      `Work takes about ${e.months} months. Most of the money goes out in the slab stage, so keep that share ready before you start.`, '',
      basisLine(e),
    ].join('\n');
  }
  if (topic === 'floors') {
    const rows = e.floors.map((f) => [FLOOR_NAMES[f.floor], `${qtyText(f.builtUpSqFt)} sq ft`, lakhs(f.cost)]);
    if (e.compoundCost) rows.push(['Compound wall and gate', '-', lakhs(e.compoundCost)]);
    return [
      `**Floor-wise cost for ${subject}: ${lakhs(e.total)} in total.**`, '',
      table(['Floor', 'Built-up', 'Cost'], rows), '',
      'The ground floor costs more per sq ft because it carries the foundation. If you build upper floors later, still make the foundation and columns for the full height now.', '',
      basisLine(e),
    ].join('\n');
  }
  if (item) {
    const extra = item.labour ? ` plus about ${lakhs(item.labour)} labour, so **${lakhs(item.material + item.labour)}** in all` : '';
    const tonnes = topic === 'steel' ? ` (${(item.qty / 1000).toFixed(1)} tonnes)` : '';
    return [
      item.qty
        ? `**${item.name} for ${subject}: about ${qtyText(item.qty)} ${item.unit}${tonnes}.**`
        : `**${item.name} for ${subject}.**`, '',
      `- Material: ${item.rate ? `${qtyText(item.qty)} ${item.unit} at ₹${item.rate} = ` : ''}**${lakhs(item.material)}**${extra}.`,
      `- Share of the whole house: ${Math.round(((item.material + item.labour) / e.total) * 100)}% of ${lakhs(e.total)}.`,
      `- Based on ${area}${e.frontSlabSqFt ? `, ${qtyText(e.frontSlabSqFt)} sq ft of front slabs and the outside stairs` : ''}.`,
      '', 'The structural engineer\'s drawing decides the final quantity; order about 3 to 5% extra for wastage.', '', basisLine(e),
    ].join('\n');
  }

  const levels = ['basic', 'standard', 'premium'].map((k) => estimateCost(m, { ...opts, quality: k }));
  const x = e.extras;
  return [
    `**Estimated cost to build ${subject}: about ${lakhs(e.total)}** (${lakhs(e.low)} to ${lakhs(e.high)}).`, '',
    `- House: ${area} × ${rupees(e.perSqFt)} per sq ft = **${lakhs(e.houseCost)}**, material and labour included.`,
    ...(e.compoundCost ? [`- Compound wall and gate: **${lakhs(e.compoundCost)}**. Builders charge this separately.`] : []), '',
    '**Where the money goes**',
    table(['Part', 'Cost', 'Share'], [
      ['Materials', lakhs(e.material), `${Math.round((e.material / e.total) * 100)}%`],
      ['Labour', lakhs(e.labour), `${Math.round((e.labour / e.total) * 100)}%`],
      ['Contractor margin and site expenses', lakhs(e.margin), `${Math.round((e.margin / e.total) * 100)}%`],
    ]), '',
    '**Main materials**',
    table(['Material', 'Quantity', 'Cost'], materialRows(e).filter((r) => r[1] !== 'Lump sum').slice(0, 5).map((r) => [r[0], r[1], r[3]])), '',
    '**By finish level**',
    table(['Finish', 'Per sq ft', 'Total'], levels.map((l) => [l.qualityLabel, rupees(l.perSqFt), lakhs(l.total)])), '',
    `**Keep aside as well:** architect and engineer ${lakhs(x.professional)}, approvals ${lakhs(x.approvals)}, contingency ${lakhs(x.contingency)}. Full budget: **${lakhs(e.budget)}**. Building time: ${e.months} months.`, '',
    NOT_INCLUDED, '', basisLine(e), '',
    'You can also ask for the material list, labour split, stage-wise or floor-wise cost.',
  ].join('\n');
}

const COST_WORD_RE = /\b(cost|costs|costing|price|prices|budget|estimat\w*|expens\w*|rate|rates|lakhs?|crores?|rupees?|rs|boq|how long|kharcha|kharch)\b|₹/i;
/** Needs the figures for reasoning, though the ready-made answers do not fit. */
const MONEY_RE = /\b(loan|emi|afford\w*|spend\w*|money|savings?|cheap\w*|expensive)\b/i;
const QUANTITY_RE = /\b(how much|how many|quantity|quantities|required|needed|need|kitna|kitne)\b/i;
const MATERIAL_RE = /\b(cement|steel|tmt|sand|aggregate|jelly|bricks?|tiles|paint|labou?r|materials?|masons?)\b/i;
const HOUSE_COST_RE = /\b(construct\w*|build\w*|house|home|labou?r|material\w*|cement|steel|sand|bricks?|tiles?|paint\w*|plumb\w*|electric\w*|slab|foundation|floor\w*|compound|contractor|mason|sq\.?\s*ft|sqft|per sq|budget|estimat\w*|bags?|tonnes?|tons?|kharcha|total|stages?)\b/i;

const TOPICS = [
  ['cement', /\bcement\b/i], ['steel', /\b(steel|tmt|iron rods?|rebars?|saria)\b/i], ['sand', /\b(sand|m-?sand)\b/i],
  ['aggregate', /\b(aggregate|jelly|gravel|gitti|metal chips)\b/i], ['bricks', /\bbricks?\b/i],
  ['tiles', /\b(tiles?|flooring|granite|marble)\b/i], ['paint', /\b(paint\w*|putty)\b/i], ['electrical', /\b(electric\w*|wiring)\b/i],
  ['plumbing', /\b(plumb\w*|sanitary|septic|sump)\b/i], ['doors', /\b(doors?|windows?)\b/i], ['compound', /\bcompound\b/i],
  ['waterproofing', /\bwater\s?proof\w*/i], ['railing', /\brailings?\b/i],
];
const MULTI_RE = [['labour', /\b(labou?r|mason|workers?|mistri|wages?)\b/i], ['material', /\bmaterials?\b|\bboq\b/i], ['stages', /\b(stages?|phase|step[\s-]?wise|payment schedule)\b/i], ['floors', /\b(floor[\s-]?wise|each floor|per floor|every floor)\b/i]];

/** Questions that need reasoning or outside facts, not just the figures. */
const NEEDS_AI_RE = /\b(why|how (?:can|do|to|should|long)|reduce|save|saving|cheaper|loan|emi|versus|vs|compare|better|best|which|should|difference|instead|if i|what if|remove|without|brand|explain|only|room|kitchen|bed\s?room|bath\w*|hall|per day|today|own|already|increase|bigger|add)\b/i;

export function isCostQuestion(message) {
  const text = message || '';
  return (COST_WORD_RE.test(text) && HOUSE_COST_RE.test(text)) || (QUANTITY_RE.test(text) && MATERIAL_RE.test(text));
}

/** Built-up area typed by the user, for example "1500 sq ft" or "120 sq m". */
function typedArea(message) {
  const hit = String(message).match(/(\d[\d,]*(?:\.\d+)?)\s*(sq\.?\s*(?:ft|feet|foot)|sqft|sft|square\s*feet|sq\.?\s*m(?:etres?|eters?|tr)?\b|sqm|sq\.?\s*(?:yards?|yds?)|gajj?)/i);
  if (!hit) return null;
  const n = Number(hit[1].replace(/,/g, ''));
  const perUnit = /ya?r?ds?|gaj/i.test(hit[2]) ? 9 : /ft|feet|foot|sft/i.test(hit[2]) ? 1 : 10.764;
  const sqFt = n * perUnit;
  return sqFt >= 200 && sqFt <= 20000 ? sqFt : null;
}

function qualityFrom(text) {
  if (/\b(premium|luxury|luxurious|high[\s-]?end|rich)\b/i.test(text)) return 'premium';
  if (/\b(basic|low[\s-]?(?:cost|budget)|economy|cheap|simple finish)\b/i.test(text)) return 'basic';
  return 'standard';
}

/** Everything needed to answer a cost question, or null when it is not one (or there is nothing to measure). */
export function costRequest({ message, history = [], planContext }) {
  const recent = history.filter((h) => h.role === 'user').slice(-3).map((h) => h.content).join(' ');
  const followUp = message.length < 60 && isCostQuestion(recent)
    && (findLocation(message) !== NATIONAL || /\b(premium|basic|standard|luxury|labou?r|materials?|stage|floor)\b/i.test(message));
  const known = isCostQuestion(message) || followUp;
  if (!known && !COST_WORD_RE.test(message) && !MONEY_RE.test(message)) return null;

  const area = typedArea(message);
  const ownFloors = message.match(/\bg\s*\+\s*([1-3])\b/i);
  const plan = planContext?.hasPlan && planContext.measure?.floors?.length ? planContext.measure : null;
  if (!area && !plan) return null;
  const m = area ? measureFromArea(area, ownFloors ? Number(ownFloors[1]) + 1 : 1) : plan;
  const i = planContext?.input;
  const subject = area
    ? `a ${qtyText(area)} sq ft house${ownFloors ? ` (G+${ownFloors[1]})` : ''}`
    : `your ${i.plotWidth}×${i.plotLength} ${i.unit} ${i.facing}-facing ${i.floors} ${i.bhk} BHK house`;

  const here = findLocation(message);
  const opts = {
    quality: qualityFrom(/\b(premium|basic|standard|luxury|economy)\b/i.test(message) ? message : `${message} ${recent}`),
    location: here !== NATIONAL ? here : findLocation(recent),
  };
  const single = TOPICS.filter(([, re]) => re.test(message));
  const groups = MULTI_RE.filter(([, re]) => re.test(message));
  let topic = 'total';
  if (single.length === 1 && !groups.length) topic = single[0][0];
  else if (groups.length === 1 && !single.length) topic = groups[0][0];
  if (topic !== 'total' && !estimateCost(m, opts).items.some((x) => x.key === topic) && !['material', 'labour', 'stages', 'floors'].includes(topic)) topic = 'total';

  const direct = known && message.length <= 110 && !NEEDS_AI_RE.test(message) && single.length + groups.length <= 1;
  return { topic, measure: m, options: opts, subject, direct };
}

/** Doors, windows and baths left when only the first `count` floors are built. */
function scaleCounts(m, count) {
  const share = sum(m.floors.slice(0, count), (f) => f.enclosedSqFt) / sum(m.floors, (f) => f.enclosedSqFt);
  return { doors: round(m.doors * share), windows: round(m.windows * share), baths: Math.max(1, round(m.baths * share)) };
}

/** Cost if the upper floors are left for later. */
function fewerFloors(m, options) {
  return m.floors.slice(1).map((_, i) => {
    const o = estimateCost({ ...m, floors: m.floors.slice(0, i + 1), ...scaleCounts(m, i + 1) }, options);
    return `${i === 0 ? 'Ground floor only' : `G+${i}`}: ${o.builtUpSqFt} sq ft, ${lakhs(o.total)}`;
  });
}

/** Short summary sent with every other question about a drawn plan, so the totals never disagree. */
export function costSummary(planContext) {
  const m = planContext?.hasPlan && planContext.measure;
  if (!m?.floors?.length) return null;
  const e = estimateCost(m);
  return { standardFinishTotal: lakhs(e.total), housePerSqFtBuiltUp: e.perSqFt, compoundWallAndGate: lakhs(e.compoundCost), material: lakhs(e.material), labour: lakhs(e.labour), months: e.months,
    quantities: e.items.filter((i) => i.rate).map((i) => `${i.name}: ${i.qty} ${i.unit}`), ifFewerFloorsBuilt: fewerFloors(m) };
}

/** Same figures as compact data for the language model. */
export function costFacts(req) {
  const e = estimateCost(req.measure, req.options);
  const other = Object.keys(QUALITY_LEVELS).filter((k) => k !== e.quality).map((k) => {
    const o = estimateCost(req.measure, { ...req.options, quality: k });
    return { finish: o.qualityLabel, total: lakhs(o.total), perSqFt: o.perSqFt };
  });
  const fewer = fewerFloors(req.measure, req.options);
  return {
    for: req.subject, finish: e.qualityLabel, priceLevel: `${e.rateYear} ${e.location}`,
    builtUpSqFt: e.builtUpSqFt, openTerraceSqFt: e.openTerraceSqFt, frontSlabSqFt: e.frontSlabSqFt,
    total: lakhs(e.total), range: `${lakhs(e.low)} to ${lakhs(e.high)}`, houseOnly: lakhs(e.houseCost), housePerSqFtBuiltUp: e.perSqFt, compoundWallAndGate: lakhs(e.compoundCost), ...(e.quote ? { buildersQuotePerSqFt: `Rs ${e.quote[0]}-${e.quote[1]}` } : {}),
    material: lakhs(e.material), labour: lakhs(e.labour), contractorMargin: lakhs(e.margin),
    items: e.items.map((i) => ({ item: i.name, ...(i.qty ? { qty: `${i.qty} ${i.unit}` } : {}), ...(i.rate ? { rate: i.rate } : {}), material: lakhs(i.material), ...(i.labour ? { labour: lakhs(i.labour) } : {}) })),
    labourByTrade: e.trades.map((t) => `${t.name}: ${lakhs(t.cost)}`),
    stages: e.stages.map((s) => `${s.name}: ${lakhs(s.cost)}`),
    floors: e.floors.map((f) => `${FLOOR_NAMES[f.floor]}: ${f.builtUpSqFt} sq ft, ${lakhs(f.cost)}`),
    extras: { architectEngineer: lakhs(e.extras.professional), approvals: lakhs(e.extras.approvals), contingency: lakhs(e.extras.contingency), fullBudget: lakhs(e.budget) },
    otherFinishes: other, ...(fewer.length ? { ifFewerFloorsBuilt: fewer } : {}), months: e.months, notIncluded: NOT_INCLUDED,
  };
}
