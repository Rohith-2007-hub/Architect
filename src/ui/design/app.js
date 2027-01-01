/** "Design it yourself": the customer places rooms on an empty plot and the house follows. */

import { estimateCost, lakhs, measurePlan } from '../../engine/costEstimator.js';
import { formatArea, formatLength, fromFeet, toFeet } from '../../engine/config/units.js';
import { getVastuZoneForPoint } from '../../engine/directionMapper.js';
import { cleanDesign, MOST_ROOMS } from '../../engine/custom/design.js';
import { floorCountOf, newRoom, shift, sizeRoom, turnInPlace, turnOpenings } from '../../engine/custom/edit.js';
import { toView, toWorld } from '../../engine/custom/frame.js';
import { designFromReading, markedArea, toPlot } from '../../engine/custom/fromReading.js';
import { buildCustomPlan, roomNames, windowSpot } from '../../engine/custom/plan.js';
import { FLOOR_KEYS, FLOOR_NAMES, ROOM_KINDS, isBedroom, isHouse, suggestedSetbacks } from '../../engine/custom/roomKinds.js';
import { boxOf, isGoodOutline, outlineArea, r3 } from '../../engine/custom/shapes.js';
import { tidyDesign } from '../../engine/custom/tidy.js';
import { ROOM_FILLS } from '../../renderer/svgPlanRenderer.js';
import { ask, esc, toast } from '../../web/kit.js';
import { downloadBuilderPdf } from '../builderPdf.js';
import { initPlotBoard, readPlotFeet, toUnitInput } from '../plotBoard.js';
import { initProjectSession } from '../projectSession.js';
import { aboutPlan, sharePlan } from '../sharePlan.js';
import { initBoard } from './board.js';

/** Hand-drawn houses can stand on smaller and larger plots than the automatic planner knows. */
const PLOTS = { minWidth: 15, maxWidth: 100, minLength: 15, maxLength: 100 };

const $ = (id) => document.getElementById(id);
const space = document.querySelector('.design-space');
const form = $('plotForm');
const els = { plotWidth: $('plotWidth'), plotLength: $('plotLength'), widthHint: $('widthHint'), lengthHint: $('lengthHint'), unit: $('unitSelect') };
const SIDE_WORDS = { front: 'Front (road)', rear: 'Back', left: 'Left', right: 'Right' };
const ZONES = { NE: 'north-east', N: 'north', NW: 'north-west', W: 'west', C: 'centre', E: 'east', SW: 'south-west', S: 'south', SE: 'south-east' };
const UNIT = { ft: 'feet', m: 'metres', yd: 'yards' };
const TAP = { ft: 0.5, m: 0.1, yd: 0.25 }; // how much one tap on + or − adds
const SAVE_AFTER = 5000;

const st = {
  design: { v: 1, setbacks: { front: 5, rear: 3, left: 2, right: 2 }, rooms: [], openings: {} },
  plot: { plotWidth: 30, plotLength: 50, facing: 'east' },
  floors: 'G',
  unit: 'ft',
  floor: 0,
  selected: null,
  shaping: false,
  layers: { furniture: true, vastu: false },
  built: null,
  names: new Map(),
  pictures: {}, // the customer's own drawing for each floor: { url, x, y, w, h } in feet
  fade: 60,
  doubts: [], // what to compare with the drawing
  isReview: false,
};
const past = [];
const future = [];
let told = new Set();
let hasOwnSetbacks = false;

const board = initBoard({
  host: $('board'), viewport: $('boardViewport'), label: $('zoomLabel'), get: () => st,
  on: { select, moveRoom: (room) => change((d) => replaceRoom(d, room)), moveOpening },
});
const project = initProjectSession({ getView: () => ({ option: 0, floor: st.floor }), restore: open });
const plotBoard = initPlotBoard({ svg: $('plotBoard'), els, areaOut: $('plotArea'), limits: PLOTS });

/** One message at a time, so that the plan stays in view. */
function say(text, more) {
  document.querySelectorAll('.toasts .toast').forEach((t) => t.remove());
  toast(text, more);
}

// --- Changing the design ---
const snapshot = () => JSON.stringify({ design: st.design, plot: st.plot, floors: st.floors, pictures: st.pictures, doubts: st.doubts, isReview: st.isReview });
const replaceRoom = (d, room) => ({ ...d, rooms: d.rooms.map((r) => (r.id === room.id ? room : r)) });
const roomOf = (id) => st.design.rooms.find((r) => r.id === id);

/** One step the customer can undo. */
function change(edit, { quiet = false } = {}) {
  past.push(snapshot());
  if (past.length > 100) past.shift();
  future.length = 0;
  st.design = edit(st.design);
  refresh({ quiet });
  keep();
}

function travel(from, to) {
  if (!from.length) return;
  to.push(snapshot());
  Object.assign(st, JSON.parse(from.pop()));
  if (st.selected?.room && !roomOf(st.selected.room)) st.selected = null;
  st.floor = Math.min(st.floor, floorCountOf(st.floors) - 1);
  fillForm();
  refresh({ quiet: true });
  keep();
}

const engineInput = () => ({ ...st.plot, floors: st.floors, unit: st.unit, buildingType: 'individual', bhk: bedrooms() || null });
const bedrooms = () => st.design.rooms.filter((r) => isBedroom(r.type) && r.floor < floorCountOf(st.floors)).length;
const inUnit = (ft) => (st.unit === 'ft' ? r3(ft) : r3(fromFeet(ft, st.unit)));
const shown = (ft) => (st.unit === 'ft' ? r3(ft) : Math.round(fromFeet(ft, st.unit) * 100) / 100);

function savedPlan() {
  const input = { ...engineInput(), plotWidth: inUnit(st.plot.plotWidth), plotLength: inUnit(st.plot.plotLength), design: st.design, ...(st.brief ? { brief: st.brief } : {}) };
  return { input, result: { ok: true, feasible: true, candidates: [st.built.candidate] } };
}

function keep() {
  if (st.design.rooms.length || new URLSearchParams(location.search).has('project')) project.planDrawn(savedPlan(), SAVE_AFTER);
}

function refresh({ quiet = false } = {}) {
  st.names = roomNames(st.design.rooms.filter((r) => r.floor < floorCountOf(st.floors)));
  st.built = buildCustomPlan(st.design, engineInput());
  board.draw();
  drawFloorTabs();
  drawDetails();
  drawShelf();
  drawPictureTool();
  $('btnUndo').disabled = !past.length;
  $('btnRedo').disabled = !future.length;
  const empty = !st.design.rooms.length;
  for (const id of ['btnTidy', 'btnView3d', 'btnDownload', 'btnShare']) $(id).disabled = empty;
  warn(quiet);
}

/** A small message for each new thing to look at, one at a time. */
function warn(quiet) {
  const list = st.built.problems;
  const fresh = list.filter((p) => !p.quiet && !p.calm && !told.has(p.id));
  told = new Set(list.map((p) => p.id));
  if (quiet || !fresh.length) return;
  const p = fresh.sort((a, b) => b.stops3d - a.stops3d || (a.kind === 'vastu') - (b.kind === 'vastu'))[0];
  const more = fresh.length - 1;
  say(more ? `${p.text} And ${more} more to check.` : p.text, p.rooms.length ? { action: 'Show', onAction: () => showProblem(p) } : {});
}

function showProblem(p) {
  st.floor = p.floor;
  select(p.rooms.length ? { room: p.rooms[0] } : null);
  board.draw();
  drawFloorTabs();
  drawPictureTool();
}

function select(what) {
  const same = JSON.stringify(what) === JSON.stringify(st.selected);
  if (!same) st.shaping = false;
  st.selected = what;
  space.classList.toggle('has-choice', Boolean(what));
  if (what) openDetails(false);
  drawDetails();
  board.drawTop();
}

// --- The list of rooms ---
function drawShelf() {
  const ground = st.floor === 0;
  const has = (type) => st.design.rooms.some((r) => r.type === type);
  $('shelf').innerHTML = Object.entries(ROOM_KINDS).map(([type, k]) => {
    if (type === 'open_terrace' && st.floors === 'G') return '';
    const why = k.single && has(type) ? 'Placed' : k.upperOnly && ground ? 'Upper floors' : k.outdoor && !ground ? 'Ground floor' : '';
    const size = `${formatShort(k.w)} × ${formatShort(k.h)}${st.unit === 'ft' ? '' : ` ${st.unit}`}`;
    // Each room is drawn to the same scale, so the list itself shows how big they are.
    return `<button type="button" class="shelf-room" data-type="${type}"${why ? ' disabled' : ''}>
      <span class="shelf-shape"><i style="width:${k.w * 2.6}px;height:${k.h * 2.6}px;background:${ROOM_FILLS[type] || '#e6e2dd'}"></i></span>
      <span>${esc(k.name)}<small>${why || size}</small></span></button>`;
  }).join('');
}
const formatShort = (ft) => (st.unit === 'ft' ? `${Math.floor(ft)}'${ft % 1 ? `${Math.round((ft % 1) * 12)}"` : ''}` : `${fromFeet(ft, st.unit).toFixed(1)}`);

function addRoom(type, at = null) {
  if (st.design.rooms.length >= MOST_ROOMS) return say('That is the most rooms one plan can hold.', { bad: true });
  const { room, fits } = newRoom(st.design, type, st.floor, st.plot, at);
  st.selected = { room: room.id };
  st.shaping = false;
  space.classList.add('has-choice');
  change((d) => ({ ...d, rooms: [...d.rooms, room] }), { quiet: !fits });
  if (!fits) say('There is no free space this big, so it is on top of the others. Make some rooms smaller, or move it.');
  return undefined;
}

let carry = null;
let justCarried = false;
$('shelf').addEventListener('pointerdown', (e) => {
  const b = e.target.closest('.shelf-room:not(:disabled)');
  if (!b || e.button || !e.isPrimary) return;
  carry = { type: b.dataset.type, x: e.clientX, y: e.clientY, ghost: null, id: e.pointerId, room: null };
});
window.addEventListener('pointermove', (e) => {
  if (!carry || e.pointerId !== carry.id) return;
  if (!carry.ghost) {
    if (Math.hypot(e.clientX - carry.x, e.clientY - carry.y) < 7) return;
    const k = ROOM_KINDS[carry.type];
    carry.ghost = Object.assign(document.createElement('div'), { className: 'ghost-room', textContent: k.name });
    carry.ghost.style.cssText = `width:${k.w * board.scale()}px;height:${k.h * board.scale()}px`;
    document.body.append(carry.ghost);
    document.body.classList.add('is-carrying');
  }
  carry.room = board.preview(e, carry.type);
  carry.ghost.hidden = Boolean(carry.room);
  carry.ghost.style.transform = `translate(${e.clientX}px, ${e.clientY}px) translate(-50%, -50%)`;
});
function letGo(e) {
  if (!carry || e.pointerId !== carry.id) return;
  const { type, ghost, room } = carry;
  carry = null;
  if (!ghost) return;
  ghost.remove();
  document.body.classList.remove('is-carrying');
  board.preview(null);
  justCarried = true; // a click may still follow
  setTimeout(() => { justCarried = false; }, 0);
  if (e.type === 'pointerup' && room) {
    const b = boxOf(room.pts);
    addRoom(type, [b.x + b.w / 2, b.y + b.h / 2]);
  }
}
window.addEventListener('pointerup', letGo);
window.addEventListener('pointercancel', letGo);
$('shelf').addEventListener('click', (e) => {
  const b = e.target.closest('.shelf-room');
  if (b && !justCarried) addRoom(b.dataset.type);
});

// --- Floors ---
function drawFloorTabs() {
  const n = floorCountOf(st.floors);
  $('floorTabs').innerHTML = n < 2 ? '' : FLOOR_NAMES.slice(0, n).map((name, i) => `<button type="button" data-floor="${i}" aria-pressed="${i === st.floor}">${name.replace(' Floor', '')}</button>`).join('');
}
$('floorTabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-floor]');
  if (!b) return;
  st.floor = Number(b.dataset.floor);
  st.selected = null;
  space.classList.remove('has-choice');
  board.draw();
  drawFloorTabs();
  drawShelf();
  drawDetails();
  drawPictureTool();
  project.viewChanged();
});

// --- Details on the right ---
const button = (act, text, cls = 'btn-quiet') => `<button type="button" class="btn ${cls}" data-act="${act}">${text}</button>`;
const problemList = (list) => `<ul class="to-check">${list.map((p) => `<li class="${p.stops3d ? 'is-first' : ''}">${p.rooms.length ? `<button type="button" data-problem="${esc(p.id)}">${esc(p.text)}</button>` : `<span>${esc(p.text)}</span>`}</li>`).join('')}</ul>`;
const stepper = (name, text, ft) => `<label class="stepper"><span>${text}</span><span class="stepper-row"><button type="button" data-step="${name}:-1" aria-label="${text} smaller">−</button><input type="number" inputmode="decimal" step="any" name="${name}" value="${shown(ft)}" /><button type="button" data-step="${name}:1" aria-label="${text} bigger">+</button></span></label>`;

function drawDetails() {
  const { selected, built, unit, names } = st;
  const room = selected?.room && roomOf(selected.room);
  const about = room ? built.problems.filter((p) => p.rooms.includes(room.id)) : built.problems.filter((p) => !p.quiet);
  const doubtful = st.doubts.filter((d) => (room ? d.rooms.includes(room.id) : d.floor < floorCountOf(st.floors) && d.rooms.every(roomOf)));
  let html;
  if (room) {
    const k = ROOM_KINDS[room.type];
    const b = boxOf(room.pts);
    const w = toWorld(b, st.plot);
    const inner = built.candidate.plotGeom.innerRect;
    const zone = isHouse(room.type) ? ZONES[getVastuZoneForPoint(w.x + w.w / 2, w.y + w.h / 2, inner)] : '';
    const up = !k.groundOnly && room.floor + 1 < floorCountOf(st.floors);
    html = `<h2>${esc(names.get(room.id) || k.name)}</h2>
      <p class="muted">${formatArea(outlineArea(room.pts), unit)}${zone ? `, ${zone === 'centre' ? 'in the centre' : `${zone} side`} of the house` : ''}</p>
      ${k.fixed ? '<p class="muted">Stairs keep their size, so that every step stays comfortable.</p>' : `<div class="stepper-pair">${stepper('w', `Width (${UNIT[unit]})`, b.w)}${stepper('h', `Depth (${UNIT[unit]})`, b.h)}</div>`}
      ${kindPicker(room)}
      ${st.shaping ? '<p class="shape-help">Pull a square on any wall: only that half of the wall moves. Do it again for more corners.</p>' : ''}
      <div class="act-grid">
        ${k.fixed || k.outdoor ? '' : button('shape', st.shaping ? 'Shape is ready' : 'Change shape', st.shaping ? 'btn-main' : 'btn-quiet')}
        ${button('turn', 'Turn')}${k.single ? '' : button('copy', 'Copy')}${isHouse(room.type) && room.type !== 'open_terrace' ? button('window', 'Add window') + button('door', 'Add door') : ''}${up && !k.single ? button('up', 'Copy upstairs') : ''}${button('remove', 'Remove', 'btn-quiet is-remove')}
      </div>
      ${about.length || doubtful.length ? `<h3>To check</h3>${doubtList(doubtful)}${problemList(about)}` : ''}`;
  } else if (selected?.opening) {
    const said = st.design.openings[`${st.floor}:${selected.opening}`];
    const isPlaced = /^(new|door):/.test(selected.opening);
    const isWindow = /^(new|win):/.test(selected.opening);
    const isMain = /^main\d?$/.test(selected.opening);
    html = `<h2>${isWindow ? 'Window' : isMain ? 'Main door' : 'Door'}</h2>
      <p class="muted">Drag it to any ${isWindow || isMain ? 'outer wall' : 'wall'}. The walls it can go on light up.</p>
      ${said?.w ? `<div class="stepper-pair">${stepper('opening', `Width (${UNIT[unit]})`, said.w)}</div>` : ''}
      <div class="act-grid">${isPlaced ? (cameFrom(selected.opening) ? button('auto', 'Put back') : '') : said && !said.own && (said.fx ?? said.t) !== undefined ? button('auto', 'Put back') : ''}${isMain ? '' : button('hide', 'Remove', 'btn-quiet is-remove')}</div>`;
  } else {
    const gone = Object.entries(st.design.openings).filter(isGone).length;
    html = `${st.isReview ? `<div class="review"><h2>Built from your drawing</h2><p>${st.pictures[st.floor] ? 'Slide “My drawing” to compare. ' : ''}Correct anything that is wrong and open 3D again.</p>${button('right', 'Open in 3D', 'btn-main')}</div>` : ''}${tally()}
      <h3>To check</h3>${doubtList(doubtful)}${about.length || doubtful.length ? problemList(about) : `<p class="muted">${st.design.rooms.length ? 'Nothing. Your plan looks good.' : 'Place your first room and it will be checked here.'}</p>`}
      ${gone ? `<p class="muted gone">${gone} ${gone > 1 ? 'doors or windows' : 'door or window'} removed. <button type="button" class="text-btn" data-act="unhide">Bring back</button></p>` : ''}
      <h3>Open space around the house</h3>
      <div class="gap-grid">${Object.entries(SIDE_WORDS).map(([side, text]) => `<label class="size-field"><span>${text}</span><input type="number" inputmode="decimal" step="any" min="0" name="gap-${side}" value="${shown(st.design.setbacks[side])}" /></label>`).join('')}</div>
      <p class="muted">Shown as a dashed line, in ${UNIT[unit]}. Your local office decides the exact rule.</p>`;
  }
  $('detailBody').innerHTML = html;
}

function tally() {
  if (!st.built.candidate.floors.some((f) => f.rooms.length)) return `<div class="tally"><b>${formatArea(st.plot.plotWidth * st.plot.plotLength, st.unit)}</b><span>empty plot</span></div>`;
  const m = measurePlan(st.built.candidate);
  const cost = estimateCost(m);
  const free = Math.max(0, st.plot.plotWidth * st.plot.plotLength - (st.built.candidate.plotGeom.outerAreaSqFt || 0));
  return `<div class="tally"><b>${lakhs(cost.total)}</b><span>rough building cost, standard quality</span></div>
    <dl class="facts"><div><dt>Built-up area</dt><dd>${formatArea(cost.builtUpSqFt, st.unit)}</dd></div><div><dt>Open ground</dt><dd>${formatArea(free, st.unit)}</dd></div><div><dt>Bedrooms</dt><dd>${bedrooms()}</dd></div></dl>`;
}

/** What was read from the drawing and should be compared with it; each line can be settled. */
const doubtList = (list) => (list.length ? `<ul class="to-check">${list.map((d) => `<li class="is-read">${d.rooms.length ? `<button type="button" data-doubt="${esc(d.id)}">${esc(d.text)}</button>` : `<span>${esc(d.text)}</span>`}<button type="button" class="settle" data-settle="${esc(d.id)}" aria-label="Settled: ${esc(d.text)}">OK</button></li>`).join('')}</ul>` : '');

function kindPicker(room) {
  if (ROOM_KINDS[room.type].fixed) return '';
  const has = (type) => st.design.rooms.some((r) => r.type === type);
  const list = Object.entries(ROOM_KINDS).filter(([type, k]) => type === room.type || (!k.fixed && !(k.single && has(type)) && !(k.upperOnly && !room.floor) && !(k.groundOnly && room.floor)));
  return `<label class="size-field kind-field"><span>Kind of room</span><select name="kind">${list.map(([type, k]) => `<option value="${type}"${type === room.type ? ' selected' : ''}>${esc(k.name)}</option>`).join('')}</select></label>`;
}

function drawPictureTool() {
  $('pictureTool').hidden = !st.pictures[st.floor];
  $('pictureFade').value = st.fade;
}
$('pictureFade').addEventListener('input', (e) => {
  st.fade = Number(e.target.value);
  board.setFade(st.fade);
});

function resize(name, ft) {
  const room = roomOf(st.selected?.room);
  if (!room) return;
  const b = boxOf(room.pts);
  const size = { w: b.w, h: b.h, [name]: r3(Math.max(2, Math.min(name === 'w' ? st.plot.plotWidth : st.plot.plotLength, ft))) };
  let pts = Number.isFinite(ft) ? sizeRoom(room.pts, size.w, size.h) : null;
  // A room at the right or front edge of the house grows the other way.
  const gap = isHouse(room.type) ? st.design.setbacks : { right: 0, front: 0 };
  const over = (end, limit, grown) => (grown > 0 && end > limit - 0.74 + 0.01 ? -grown : 0);
  if (pts) pts = shift(pts, over(b.x + size.w, st.plot.plotWidth - gap.right, size.w - b.w), over(b.y + size.h, st.plot.plotLength - gap.front, size.h - b.h));
  if (pts && isGoodOutline(pts, 2)) change((d) => replaceRoom(d, { ...room, pts }));
  else drawDetails();
}

function resizeOpening(ft) {
  const key = `${st.floor}:${st.selected.opening}`;
  if (!Number.isFinite(ft)) return drawDetails();
  const least = /^\d:new:/.test(key) ? 1.5 : 2;
  return change((d) => ({ ...d, openings: { ...d.openings, [key]: { ...d.openings[key], w: r3(Math.max(least, Math.min(10, ft))) } } }));
}

/** The next free name for a door or window at a chosen place. */
function nextKey(kind) {
  let n = 1;
  while (st.design.openings[`${st.floor}:${kind}:${n}`]) n++;
  return `${kind}:${n}`;
}

function addOpening(room, kind) {
  const isDoor = kind === 'door';
  const spot = st.design.openings[`${st.floor}:${kind}:999`] ? null : windowSpot(st.built.candidate.floors[st.floor], room.id, { isDoor });
  if (!spot) return say(isDoor ? 'This room has no free wall for one more door.' : 'This room has no free outer wall for one more window.');
  const p = toView({ x: spot.x, y: spot.y, w: 0, h: 0 }, st.plot);
  const b = boxOf(room.pts);
  const key = nextKey(kind);
  st.selected = { opening: key };
  return change((d) => ({ ...d, openings: { ...d.openings, [`${st.floor}:${key}`]: { room: room.id, fx: r3((p.x - b.x) / b.w), fy: r3((p.y - b.y) / b.h), w: isDoor ? Math.min(3, spot.length) : Math.max(1.5, Math.min(4, spot.length)) } } }));
}

/** The door or window that this one was before it was taken to another wall. */
const cameFrom = (key) => Object.entries(st.design.openings).find(([k, o]) => o.moved === key && k.startsWith(`${st.floor}:`))?.[0];
/** Taken off the plan, and not only moved to another wall. */
const isGone = ([k, o]) => o.off && !k.endsWith(':auto') && !st.design.openings[`${k[0]}:${o.moved}`];

/** The openings without `drop`, and with those in `back` as they were before they were taken away. */
function restored(openings, back, drop) {
  const out = { ...openings };
  if (out[drop]?.wall) out[drop] = { wall: true }; // the wall between two rooms of a drawing stays
  else delete out[drop];
  for (const k of back) {
    const { off, moved, ...rest } = out[k];
    delete out[k];
    if (Object.keys(rest).length) out[k] = rest;
  }
  return out;
}

const actions = {
  shape() {
    st.shaping = !st.shaping;
    drawDetails();
    board.drawTop();
  },
  turn(room) {
    const next = turnInPlace(st.design, room, st.plot);
    const openings = turnOpenings(st.design.openings, room.id);
    if (JSON.stringify([boxOf(next.pts), next.pts.length, openings]) === JSON.stringify([boxOf(room.pts), 4, st.design.openings])) return say('This room is as wide as it is deep, so it looks the same after a turn.');
    return change((d) => ({ ...replaceRoom(d, next), openings }));
  },
  copy: (room) => addCopy(room, room.floor),
  up: (room) => addCopy(room, room.floor + 1),
  remove(room) {
    st.selected = null;
    space.classList.remove('has-choice');
    change((d) => ({ ...d, rooms: d.rooms.filter((r) => r.id !== room.id), openings: Object.fromEntries(Object.entries(d.openings).filter(([k, o]) => o.room !== room.id && !k.split(/[:|]/).includes(room.id))) }));
  },
  window: (room) => addOpening(room, 'new'),
  door: (room) => addOpening(room, 'door'),
  right() {
    st.doubts = [];
    st.isReview = false;
    refresh({ quiet: true });
    $('btnView3d').click();
  },
  auto() {
    const from = cameFrom(st.selected.opening);
    setOpenings((all, key) => restored(all, from ? [from] : [], key));
  },
  hide: () => setOpenings((all, key) => (/:(new|door):/.test(key) ? restored(all, [], key) : { ...all, [key]: { ...all[key], off: true } })),
  unhide: () => change((d) => ({ ...d, openings: restored(d.openings, Object.entries(d.openings).filter(isGone).map(([k]) => k)) })),
};

function addCopy(room, floor) {
  if (st.design.rooms.length >= MOST_ROOMS) return say('That is the most rooms one plan can hold.', { bad: true });
  let n = 1;
  while (roomOf(`r${n}`)) n++;
  const b = boxOf(room.pts);
  const side = b.x + b.w * 2 + 0.375 < st.plot.plotWidth ? b.w + 0.375 : b.x - b.w - 0.375 > 0 ? -b.w - 0.375 : 2;
  const twin = { ...room, id: `r${n}`, floor, pts: floor === room.floor ? shift(room.pts, side, 0) : room.pts };
  st.floor = floor;
  st.selected = { room: twin.id };
  return change((d) => ({ ...d, rooms: [...d.rooms, twin] }));
}

function setOpenings(edit) {
  const key = `${st.floor}:${st.selected.opening}`;
  st.selected = null;
  space.classList.remove('has-choice');
  change((d) => ({ ...d, openings: edit(d.openings, key) }));
}

/** A moved door or window is remembered by its place in a room, so that it follows when the room moves. */
function moveOpening({ key, o }, { point, along, wall }) {
  const at = (k) => `${st.floor}:${k}`;
  const old = st.design.openings[at(key)] || {};
  const drawn = st.built.candidate.floors[st.floor].rooms;
  const sides = [wall.roomA, wall.roomB, wall.roomId, wall.terraceRoomId].map((id) => id && drawn.find((r) => r.id === id)?.room).filter((id) => id && roomOf(id));
  if (!sides.length) return board.drawTop();
  const room = roomOf(sides.find((id) => key.split(/[:|]/).includes(id) || id === old.room) || sides[0]);
  const b = boxOf(room.pts);
  const place = { room: room.id, fx: r3((point[0] - b.x) / b.w), fy: r3((point[1] - b.y) / b.h) };
  const openings = { ...st.design.openings };
  let now = key;
  if (key.startsWith('win:') && wall.id === o.wallId) openings[at(key)] = { t: along };
  else if (/^(new|door):|^main$/.test(key) || (!key.startsWith('win:') && isOnItsWall(key, sides))) {
    const { t, ...rest } = old;
    openings[at(key)] = { ...rest, ...place };
  } else {
    // On another wall it is a door or window of its own, in place of the one that was there.
    now = nextKey(key.startsWith('win:') ? 'new' : 'door');
    openings[at(now)] = { ...place, w: r3(Math.max(1.5, o.width)), ...(o.kind === 'open_arch' ? { open: true } : {}) };
    openings[at(key)] = { ...old, off: true, moved: now };
  }
  const trial = buildCustomPlan({ ...st.design, openings }, engineInput(), { furnish: false }).candidate.floors[st.floor];
  if (trial.lost.some((l) => l.key === now)) {
    board.drawTop();
    return say('There is no room for it on that wall. Another door or window may be in the way.');
  }
  st.selected = { opening: now };
  return change((d) => ({ ...d, openings }));
}
/** Between the same two rooms as before, or still leading to the same balcony. */
const isOnItsWall = (key, sides) => (key.startsWith('deck:') ? sides.includes(key.slice(5)) : [...sides].sort().join('|') === key);

const detail = $('details');
detail.addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act) return actions[act](roomOf(st.selected?.room));
  const step = e.target.closest('button[data-step]')?.dataset.step.split(':');
  if (step) {
    const now = step[0] === 'opening' ? st.design.openings[`${st.floor}:${st.selected.opening}`].w : boxOf(roomOf(st.selected.room).pts)[step[0]];
    const [tap, up] = [TAP[st.unit], Number(step[1])];
    const set = step[0] === 'opening' ? resizeOpening : (ft) => resize(step[0], ft);
    if (st.unit === 'ft') return set(now + up * tap);
    // In metres and yards the next round number, so sizes stay easy to read.
    const n = fromFeet(now, st.unit) / tap;
    return set(toFeet((up > 0 ? Math.floor(n + 0.02) + 1 : Math.ceil(n - 0.02) - 1) * tap, st.unit));
  }
  const { doubt, settle } = e.target.dataset;
  if (settle) {
    st.doubts = st.doubts.filter((d) => d.id !== settle);
    drawDetails();
    return board.drawTop();
  }
  if (doubt) return showProblem(st.doubts.find((d) => d.id === doubt));
  const p = e.target.closest('[data-problem]') && st.built.problems.find((q) => q.id === e.target.dataset.problem);
  return p && showProblem(p);
});
detail.addEventListener('change', (e) => {
  const { name, value } = e.target;
  const ft = value === '' ? NaN : toFeet(Number(value), st.unit);
  if (name === 'w' || name === 'h') return resize(name, ft);
  if (name === 'opening') return resizeOpening(ft);
  if (name === 'kind') {
    const { name: old, ...room } = roomOf(st.selected.room); // the name from a drawing belongs to the old kind
    return change((d) => replaceRoom(d, { ...room, type: value }));
  }
  const side = name.startsWith('gap-') && name.slice(4);
  if (!side) return undefined;
  if (!(ft >= 0 && ft <= Math.min(st.plot.plotWidth, st.plot.plotLength) / 2)) return drawDetails();
  hasOwnSetbacks = true;
  return change((d) => ({ ...d, setbacks: { ...d.setbacks, [side]: r3(ft) } }));
});

function openDetails(on) {
  detail.classList.toggle('is-open', on);
  $('btnDetails').setAttribute('aria-expanded', String(on));
}
$('btnDetails').addEventListener('click', () => {
  if (st.selected) select(null);
  openDetails(!detail.classList.contains('is-open'));
});

// --- The plot ---
const picked = (name) => form.querySelector(`input[name="${name}"]:checked`).value;
function fillForm() {
  els.unit.value = st.unit;
  els.plotWidth.value = toUnitInput(st.plot.plotWidth, st.unit, PLOTS);
  els.plotLength.value = toUnitInput(st.plot.plotLength, st.unit, PLOTS);
  for (const [name, value] of [['facing', st.plot.facing], ['floors', st.floors]]) form.querySelector(`input[name="${name}"][value="${value}"]`).checked = true;
  plotBoard.render();
}

/** Show the plot as it is typed. Rooms keep their distance from the road. */
function readForm() {
  const size = readPlotFeet(els, PLOTS);
  if (!size.widthOk || !size.lengthOk) return false;
  const next = { plotWidth: r3(size.w), plotLength: r3(size.l), facing: picked('facing') };
  const down = next.plotLength - st.plot.plotLength;
  if (!hasOwnSetbacks) {
    const s = suggestedSetbacks(next.plotWidth, next.plotLength);
    st.design = { ...st.design, setbacks: { front: s.front, rear: s.rear, left: s.sideU0, right: s.sideU1 } };
  }
  if (Math.abs(down) > 0.01) st.design = { ...st.design, rooms: st.design.rooms.map((r) => ({ ...r, pts: shift(r.pts, 0, down) })) };
  if (Math.abs(down) > 0.01) st.pictures = Object.fromEntries(Object.entries(st.pictures).map(([f, p]) => [f, { ...p, y: p.y + down }]));
  Object.assign(st, { plot: next, floors: picked('floors') });
  st.floor = Math.min(st.floor, floorCountOf(st.floors) - 1);
  refresh({ quiet: true });
  return true;
}
let before = null;
els.unit.addEventListener('change', () => {
  for (const f of [els.plotWidth, els.plotLength]) f.value = toUnitInput(toFeet(Number(f.value), st.unit), els.unit.value, PLOTS);
  st.unit = els.unit.value;
  plotBoard.render();
  refresh({ quiet: true });
});
form.addEventListener('input', () => {
  plotBoard.render();
  readForm();
});
form.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!readForm()) return form.querySelector('[aria-invalid="true"]')?.focus();
  if (before && before !== snapshot()) {
    past.push(before);
    future.length = 0;
    keep();
  }
  return goTo('rooms');
});
$('btnPlot').addEventListener('click', () => {
  $('btnStart').textContent = 'Back to my rooms';
  goTo('plot');
});
function goTo(step) {
  space.dataset.step = step;
  before = step === 'plot' ? snapshot() : null;
  fillForm();
  refresh({ quiet: true });
  board.fit();
}

// --- Buttons and keys ---
$('btnUndo').addEventListener('click', () => travel(past, future));
$('btnRedo').addEventListener('click', () => travel(future, past));
$('btnZoomIn').addEventListener('click', () => board.zoomBy(0.15));
$('btnZoomOut').addEventListener('click', () => board.zoomBy(-0.15));
$('btnZoomReset').addEventListener('click', () => board.fit());
for (const [id, layer] of [['chkFurniture', 'furniture'], ['chkVastuGrid', 'vastu']]) {
  $(id).addEventListener('change', (e) => {
    st.layers[layer] = e.target.checked;
    board.draw();
  });
}

function tidy() {
  const next = tidyDesign(st.design, st.plot);
  if (JSON.stringify(next.rooms) === JSON.stringify(st.design.rooms)) return say('Your plan is already tidy.');
  change(() => next, { quiet: true });
  const left = st.built.problems.filter((p) => p.stops3d).length;
  return say(left ? 'Lined up. Some rooms still do not fit, see “To check”.' : 'Rooms are lined up and thin gaps are closed.', { action: 'Undo', onAction: () => travel(past, future) });
}
$('btnTidy').addEventListener('click', tidy);

document.addEventListener('keydown', (e) => {
  if (space.dataset.step !== 'rooms' || document.querySelector('dialog[open], .v3d-open') || e.target.closest('input, select, textarea')) return;
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && (key === 'z' || key === 'y')) {
    e.preventDefault();
    if (key === 'y' || e.shiftKey) travel(future, past);
    else travel(past, future);
    return;
  }
  if (key === 'escape') return void select(null);
  if ((key === 'enter' || key === ' ') && e.target.dataset?.room) {
    e.preventDefault();
    return void select({ room: e.target.dataset.room });
  }
  const room = roomOf(st.selected?.room);
  if (!room || e.ctrlKey || e.metaKey) return;
  const step = { arrowleft: [-0.5, 0], arrowright: [0.5, 0], arrowup: [0, -0.5], arrowdown: [0, 0.5] }[key];
  if (step) change((d) => replaceRoom(d, { ...room, pts: shift(room.pts, ...step) }));
  else if (key === 'delete' || key === 'backspace') actions.remove(room);
  else if (key === 'r') actions.turn(room);
  else return;
  e.preventDefault();
  board.focusRoom(room.id);
});

// --- 3D and download ---
let viewer = null;
const loadViewer = async () => {
  viewer ||= import('../../viewer3d/viewerUI.js').then(({ Viewer3DModal }) => new Viewer3DModal()).catch((err) => {
    viewer = null;
    throw err;
  });
  return viewer;
};

$('btnView3d').addEventListener('click', async (e) => {
  if (!st.built.canBuild) {
    const first = st.built.problems.find((p) => p.stops3d);
    const canTidy = st.built.problems.some((p) => /^(over|hidden|plot):/.test(p.id));
    const yes = await ask({ title: 'One thing before 3D', text: first.text, confirm: canTidy ? 'Tidy my plan' : 'Show me' });
    if (yes && canTidy) tidy();
    else if (yes) showProblem(first);
    if (!st.built.canBuild) return;
  }
  const btn = e.currentTarget || $('btnView3d');
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  try {
    const { candidate } = st.built;
    const [view, projectId] = await Promise.all([loadViewer(), project.projectForModel(savedPlan()).catch(() => null)]);
    view.projectId = projectId;
    view.open(candidate, st.unit);
  } catch {
    say('The 3D view could not be loaded. Check your connection and try again.', { bad: true });
  }
  btn.removeAttribute('aria-busy');
  btn.disabled = false;
});

$('btnDownload').addEventListener('click', async () => {
  const { candidate } = st.built;
  const text = $('btnDownload').querySelector('span');
  $('btnDownload').disabled = true;
  text.textContent = 'Preparing…';
  try {
    await downloadBuilderPdf({ candidate, unit: st.unit, layers: { showFurniture: st.layers.furniture, showVastuGrid: st.layers.vastu }, filename: `my-house-plan-${st.plot.plotWidth}x${st.plot.plotLength}.pdf` });
  } catch {
    say('The download did not work. Please try again.', { bad: true });
  }
  $('btnDownload').disabled = false;
  text.textContent = 'Download PDF';
});
$('btnShare').addEventListener('click', () => {
  const { input } = savedPlan();
  sharePlan({ about: aboutPlan(input, { plotWidthFt: st.plot.plotWidth, plotLengthFt: st.plot.plotLength, unit: st.unit }), getPlan: () => ({ input, option: 0 }) });
});
document.addEventListener('visibilitychange', () => document.hidden && project.save());

// --- A plan the customer already has ---
async function upload() {
  const { openUpload } = await import('./upload/index.js');
  const got = await openUpload({ plot: st.plot, unit: st.unit, limits: PLOTS });
  if (!got) return;
  if (got.isRead) return showRead(got);
  const { plot, marked, gaps, pages } = got;
  const samePlot = ['plotWidth', 'plotLength', 'facing'].every((k) => st.plot[k] === plot[k]);
  past.push(before || snapshot()); // the whole upload is one step to undo
  future.length = 0;
  before = null;

  const area = markedArea(plot, marked, gaps);
  const pictures = samePlot ? { ...st.pictures } : {};
  for (const p of pages) {
    const put = toPlot(p.mark, area);
    const [[x, y], [x1, y1]] = [put([0, 0]), put([1, 1])];
    pictures[p.floor] = { url: p.url, x: r3(x), y: r3(y), w: r3(x1 - x), h: r3(y1 - y) };
  }
  const top = Math.max(...pages.map((p) => p.floor));
  let { design } = st;
  const floors = FLOOR_KEYS[Math.max(top, samePlot && design.rooms.length ? floorCountOf(st.floors) - 1 : 0)];
  if (!samePlot) {
    const s = suggestedSetbacks(plot.plotWidth, plot.plotLength);
    const down = plot.plotLength - st.plot.plotLength;
    design = { ...design, rooms: design.rooms.map((r) => ({ ...r, pts: shift(r.pts, 0, down) })), setbacks: marked === 'house' ? gaps : { front: s.front, rear: s.rear, left: s.sideU0, right: s.sideU1 } };
    hasOwnSetbacks ||= marked === 'house';
  }
  Object.assign(st, { design, plot, floors, pictures, isReview: false, fade: 70, selected: null, floor: Math.min(...pages.map((p) => p.floor)) });
  goTo('rooms');
  keep();
  say('Your drawing is under the plan. Place rooms over it, then pull their edges into place.');
}

/** A plan that was read replaces the design as it is drawn, and opens in 3D at once. */
function showRead({ plot, pages, notes }) {
  const { design, doubts, floors } = designFromReading({ pages, plot, notes });
  past.push(before || snapshot()); // the whole upload is one step to undo
  future.length = 0;
  before = null;
  const pictures = Object.fromEntries(pages.map((p) => [p.floor, { url: p.url, ...Object.fromEntries(Object.entries(p.picture).map(([k, v]) => [k, r3(v)])) }]));
  hasOwnSetbacks = true;
  Object.assign(st, { design, plot, floors, pictures, doubts, isReview: true, fade: 40, selected: null, floor: 0 });
  goTo('rooms');
  keep();
  $('btnView3d').click();
}
for (const b of document.querySelectorAll('[data-upload]')) {
  b.addEventListener('click', () => {
    b.disabled = true;
    upload().catch(() => say('The upload could not be opened. Check your connection and try again.', { bad: true })).finally(() => { b.disabled = false; });
  });
}

// --- Opening a saved design ---
function open(plan) {
  const { input } = plan;
  const plot = { plotWidth: r3(toFeet(input.plotWidth, input.unit)), plotLength: r3(toFeet(input.plotLength, input.unit)), facing: input.facing };
  const design = cleanDesign(input.design, plot.plotWidth, plot.plotLength);
  if (!design) return say('This design could not be read.', { bad: true });
  Object.assign(st, { design, plot, floors: input.floors, unit: input.unit, floor: Math.min(plan.floor || 0, floorCountOf(input.floors) - 1), selected: null, pictures: {}, doubts: [], isReview: false, brief: input.brief });
  hasOwnSetbacks = true;
  past.length = 0;
  future.length = 0;
  return goTo('rooms');
}

fillForm();
readForm();
const saved = await project.start();
const query = new URLSearchParams(location.search);
if (saved) open(saved);
else if (query.has('upload')) {
  // "Upload My Plan" on the other pages leads here.
  history.replaceState(null, '', location.pathname);
  document.querySelector('.plot-form [data-upload]').click();
} else $('plotWidth').focus({ preventScroll: true });
