/**
 * The PDF for the builder: the plans first, one floor to a page, then the lists a builder prices and works from.
 * The text is real text, so it stays sharp and can be searched and copied.
 */

import { estimateCost, measurePlan } from '../engine/costEstimator.js';
import { formatArea, formatDims, formatLength } from '../engine/config/units.js';
import { openingSchedule, plotFacts, roomSchedule } from '../engine/schedules.js';
import { renderFloorPlanSvg } from '../renderer/svgPlanRenderer.js';
import { ARCH_CONSTANTS_FT as BUILT } from '../viewer3d/floorPlanDataAdapter.js';
import { A4, buildPdf, pdfText, textWidth, triggerBlobDownload, svgToJpeg } from './exportUtils.js';

const LEFT = 40;
const RIGHT = A4.w - 40;
const TOP = A4.h - 92;
const BOTTOM = 52;
const INK = '0.18 0.16 0.15';
const SOFT = '0.39 0.36 0.34';
const TEAK = '0.48 0.36 0.27';
const RULE = '0.85 0.84 0.83';

const n = (v) => v.toFixed(2);
const text = (x, y, size, s, { bold = false, color = INK } = {}) => `${color} rg BT /${bold ? 'F2' : 'F1'} ${size} Tf ${n(x)} ${n(y)} Td (${pdfText(s)}) Tj ET`;
const line = (y, color = RULE, w = 0.6) => `${color} RG ${w} w ${LEFT} ${n(y)} m ${RIGHT} ${n(y)} l S`;
const thickness = (ft, unit) => (unit === 'm' ? `${Math.round(ft * 30.48)} cm` : `${ft * 12} inches`);
const rupees = (v) => `Rs ${Math.round(v).toLocaleString('en-IN')}`;

function wrap(s, size, width, bold) {
  const lines = [''];
  for (const word of String(s).split(' ')) {
    const longer = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
    if (lines.at(-1) && textWidth(longer, size, bold) > width) lines.push(word);
    else lines[lines.length - 1] = longer;
  }
  return lines;
}

/** Lays lists out from top to bottom and begins a new page whenever one is full. */
function listPages() {
  const pages = [];
  let y = 0;
  const put = (op) => pages.at(-1).ops.push(op);
  const page = (title, subtitle) => {
    pages.push({ title, subtitle, ops: [] });
    y = TOP;
  };
  const room = (height) => {
    if (y - height < BOTTOM) page(pages.at(-1).title, 'Continued');
  };
  return {
    pages,
    page,
    gap(height) { y -= height; },
    heading(s, after = 90) {
      room(after);
      y -= 14;
      put(text(LEFT, y, 12.5, s, { bold: true, color: TEAK }));
      y -= 12;
    },
    para(s, { size = 9.5, color = SOFT, indent = 0 } = {}) {
      for (const l of wrap(s, size, RIGHT - LEFT - indent)) {
        room(14);
        y -= 13;
        put(text(LEFT + indent, y, size, l, { color }));
      }
      y -= 4;
    },
    /** cols: [title, share of the width, isNumber]; rows: arrays of text; bold: which rows stand out */
    table(cols, rows, { isBold = () => false } = {}) {
      const total = cols.reduce((s, c) => s + c[1], 0);
      let x = LEFT;
      const at = cols.map(([, share]) => {
        const w = ((RIGHT - LEFT) * share) / total;
        x += w;
        return [x - w, w];
      });
      const cells = (row, bold, color) => {
        const parts = row.map((c, i) => wrap(c, 9, at[i][1] - 8, bold));
        const height = Math.max(...parts.map((p) => p.length)) * 11.5 + 5;
        return { parts, height, draw: () => parts.forEach((p, i) => p.forEach((s, k) => {
          const dx = cols[i][2] ? at[i][1] - 4 - textWidth(s, 9, bold) : 0;
          put(text(at[i][0] + dx, y - 11 - k * 11.5, 9, s, { bold, color }));
        })) };
      };
      const head = () => {
        const h = cells(cols.map((c) => c[0]), true, SOFT);
        h.draw();
        y -= h.height;
        put(line(y, TEAK, 1));
      };
      head();
      rows.forEach((r, i) => {
        const c = cells(r, isBold(i), INK);
        if (y - c.height < BOTTOM) {
          page(pages.at(-1).title, 'Continued');
          head();
        }
        c.draw();
        y -= c.height;
        put(line(y));
      });
      y -= 10;
    },
  };
}

const FLOORS = { G: 'one floor', 'G+1': 'two floors (G+1)', 'G+2': 'three floors (G+2)' };

const NOTES = [
  'Have a licensed structural engineer design the foundation, columns, beams, slabs and stairs. This document has no structural design.',
  'Get the plan approved by your municipality or panchayat before work starts. Open space, height and floor area rules differ from place to place.',
  'Mark the house on the ground and measure the plot corners again. If the plot is not exactly as drawn, change the plan first.',
  'Room sizes are clear sizes between walls, before plaster. Confirm every size on site before cutting or ordering.',
  'Order doors and windows only after measuring the finished openings.',
  'Decide water, drainage, septic tank, electrical points and rainwater harvesting with your builder. They are not drawn here.',
];

/** The pages after the plans, ready for buildPdf. */
export function builderLists(cand, unit, schedule = openingSchedule(cand)) {
  const doc = listPages();
  const measure = measurePlan(cand);
  const cost = estimateCost(measure);
  const names = cand.floors.map((f) => f.floorName);

  doc.page('Rooms', 'Clear sizes between walls');
  cand.floors.forEach((f, i) => {
    const rows = roomSchedule(cand, f, unit);
    if (!rows.length) return;
    doc.heading(names[i]);
    doc.table([['Room', 4], ['Side', 1.4], ['Size', 3], ['Area', 2, true]], rows.map((r) => [r.name, r.side || '-', r.size, r.area]));
  });
  doc.heading('Plot and house');
  doc.table([['What', 4], ['Measure', 5]], [
    ...plotFacts(cand, unit),
    ...measure.floors.map((f, i) => [`Built-up area, ${names[i].toLowerCase()}`, formatArea(f.enclosedSqFt, unit)]),
    ['Built-up area, whole house', formatArea(cost.builtUpSqFt, unit)],
    ['Outer walls', thickness(cand.plotGeom.extWallThickness || BUILT.extWallThickness, unit)],
    ['Inner walls', thickness(cand.plotGeom.intWallThickness || BUILT.intWallThickness, unit)],
    ['Floor to ceiling', formatLength(BUILT.clearWallHeight, unit)],
  ]);

  doc.page('Doors and windows', 'The marks are the ones on the plans. Width comes first, then height.');
  if (schedule.rows.length) {
    doc.table(
      [['Mark', 1], ['What', 2.4], ['Size', 3], ['Above floor', 1.8], ...names.map((s) => [s.replace(/ Floor$/, ''), 1.2, true]), ['Total', 1.1, true]],
      schedule.rows.map((r) => [r.mark, r.what, formatDims(r.widthFt, r.heightFt, unit), r.sillFt ? formatLength(r.sillFt, unit) : '-', ...r.counts.map(String), String(r.total)])
    );
  } else doc.para('This plan has no doors or windows yet.');
  doc.para('Openings without a mark on the plan are open ways between rooms. They need no door.');
  if (cand.rearCornerBath) doc.para('The bath in the back corner of the plot needs one more bath door.');
  doc.gap(10);
  doc.heading('Before you build', 160);
  NOTES.forEach((s) => doc.para(s, { size: 10, color: INK }));

  doc.page('Materials and cost', `Estimate from this plan, standard finish, average Indian prices of ${cost.rateYear}`);
  doc.para('Use this list to plan your money and to compare quotes. Ask your builder for a written quote before you agree on a price. Prices in your town can be higher or lower.');
  doc.gap(8);
  doc.table(
    [['Item', 4.6], ['Quantity', 2.2, true], ['Rate', 1.4, true], ['Material', 2, true], ['Labour', 2, true]],
    [
      ...cost.items.map((i) => [i.name, i.qty === null ? '-' : `${i.qty.toLocaleString('en-IN')} ${i.unit}`, i.rate ? `Rs ${i.rate}` : '-', i.material ? rupees(i.material) : '-', i.labour ? rupees(i.labour) : '-']),
      ['Total', '', '', rupees(cost.material), rupees(cost.labour)],
    ],
    { isBold: (i) => i === cost.items.length }
  );
  doc.table([['Whole house', 4], ['Amount', 3, true]], [
    ['Material and labour', rupees(cost.material + cost.labour)],
    ['Contractor, 12%', rupees(cost.margin)],
    ['Building cost', rupees(cost.total)],
    ['Likely range', `${rupees(cost.low)} to ${rupees(cost.high)}`],
    ['Building time', `${cost.months} months`],
  ], { isBold: (i) => i === 2 });
  doc.heading('Money needed at each stage', 220);
  doc.table([['Stage', 4], ['Amount', 3, true]], cost.stages.map((s) => [s.name, rupees(s.cost)]));
  return doc.pages;
}

const describe = (cand, unit) => {
  const { facing, floors, bhk } = cand.input;
  return `${formatDims(cand.plotGeom.plotWidth, cand.plotGeom.plotLength, unit)} plot, ${facing} facing, ${FLOORS[floors]}${bhk ? `, ${bhk} BHK` : ''}`;
};

/** What goes on the first pages. A house with one floor gets a second sheet with bare walls and every size. */
export function planSheets(cand, unit, { showFurniture = true, showVastuGrid = false } = {}, schedule = openingSchedule(cand)) {
  const draw = (i, furniture, title, note) => ({
    title, note,
    svg: renderFloorPlanSvg(cand, i, { unit, showFurniture: furniture, showVastuGrid, openingMarks: schedule.marks[i] }),
  });
  const sheets = cand.floors.map((f, i) => draw(i, showFurniture, `${f.floorName} plan`, 'Doors and windows are marked as in the list'));
  if (sheets.length === 1) {
    sheets[0].title = `${cand.floors[0].floorName} plan with furniture`;
    sheets[0].svg = draw(0, true).svg;
    sheets.push(draw(0, false, `${cand.floors[0].floorName} plan for marking out`, 'Walls, doors and windows only'));
  }
  return sheets;
}

export async function downloadBuilderPdf({ candidate, unit, layers, filename }) {
  const schedule = openingSchedule(candidate);
  const about = describe(candidate, unit);
  const pages = [];
  for (const s of planSheets(candidate, unit, layers, schedule)) {
    pages.push({ title: s.title, subtitle: `${about}. ${s.note}.`, image: await svgToJpeg(s.svg) });
  }
  pages.push(...builderLists(candidate, unit, schedule).map((p) => ({ ...p, body: p.ops.join('\n') })));
  const footer = `PlanMyHome. Made on ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}. Not for construction until your engineer has checked it.`;
  triggerBlobDownload(new Blob([buildPdf(pages, footer)], { type: 'application/pdf' }), filename);
}
