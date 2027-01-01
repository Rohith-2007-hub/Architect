/** The sheet with the plan on it: choosing, dragging and stretching rooms, doors and windows. */

import { formatDims, formatLength } from '../../engine/config/units.js';
import { toView, toWorld } from '../../engine/custom/frame.js';
import { freeStretch } from '../../engine/custom/doors.js';
import { dragRoom, dragSide, guidesFor, sidesOf, splitSide } from '../../engine/custom/edit.js';
import { FLOOR_NAMES, ROOM_KINDS } from '../../engine/custom/roomKinds.js';
import { boxOf, cleanOutline, isGoodOutline, r3 } from '../../engine/custom/shapes.js';
import { wallRect } from '../../engine/custom/walls.js';
import { PLAN_SHEET, renderFloorPlanSvg } from '../../renderer/svgPlanRenderer.js';

const S = PLAN_SHEET.scale;
const path = (pts) => `M${pts.map((p) => p.join(' ')).join('L')}Z`;
const isCoarse = () => matchMedia('(pointer: coarse)').matches;

/**
 * `get()` returns { design, plot, floor, unit, built, names, selected, shaping, layers }.
 * `on` holds: select(what), change(rooms or openings), addRoom(type, point).
 */
export function initBoard({ host, viewport, label, get, on }) {
  let zoom = 1;
  let fitted = true;
  let busy = null; // what is being dragged
  let top = null; // the see-through layer that is touched

  const px = (n) => n / (S * zoom); // screen pixels as feet
  const reach = () => Math.min(1.25, px(isCoarse() ? 16 : 11));

  function feet(e) {
    const r = top.getBoundingClientRect();
    const k = r.width / top.viewBox.baseVal.width;
    return [((e.clientX - r.left) / k - PLAN_SHEET.padLeft) / S, ((e.clientY - r.top) / k - PLAN_SHEET.padTop) / S];
  }

  const isOver = (e) => {
    const r = viewport.getBoundingClientRect();
    return e.clientX > r.left && e.clientX < r.right && e.clientY > r.top && e.clientY < r.bottom;
  };

  function applyZoom() {
    for (const svg of host.children) {
      const b = svg.viewBox.baseVal;
      svg.style.width = `${Math.round(b.width * zoom)}px`;
      svg.style.height = `${Math.round(b.height * zoom)}px`;
    }
    label.textContent = `${Math.round(zoom * 100)}%`;
  }

  function fit() {
    const b = host.firstElementChild?.viewBox.baseVal;
    if (!b || !viewport.clientWidth) return;
    fitted = true;
    const small = viewport.clientWidth < 600; // here only the plot itself fills the screen
    const { plotWidth, plotLength } = get().plot;
    const [w, h] = small ? [plotWidth * S + 70, plotLength * S + 70] : [b.width, b.height];
    zoom = Math.max(0.12, Math.min(1.25, Math.floor(Math.min((viewport.clientWidth - 20) / w, (viewport.clientHeight - 16) / h) * 100) / 100));
    applyZoom();
    if (small) {
      viewport.scrollLeft = host.offsetLeft - viewport.offsetLeft + (PLAN_SHEET.padLeft + (plotWidth * S) / 2) * zoom - viewport.clientWidth / 2;
      viewport.scrollTop = host.offsetTop - viewport.offsetTop + (PLAN_SHEET.padTop + (plotLength * S) / 2) * zoom - viewport.clientHeight / 2;
    }
    drawTop();
  }

  function zoomBy(step) {
    fitted = false;
    zoom = Math.max(0.12, Math.min(2.6, Math.round((zoom + step) * 100) / 100));
    applyZoom();
    drawTop();
  }

  function draw() {
    const { built, floor, unit, layers } = get();
    host.innerHTML = renderFloorPlanSvg(built.candidate, floor, { unit, showFurniture: layers.furniture, showVastuGrid: layers.vastu });
    const plan = host.firstElementChild;
    plan.classList.add('plan-svg');
    drawPicture(plan.getAttribute('viewBox'));
    host.insertAdjacentHTML('beforeend', `<svg class="touch-svg" viewBox="${plan.getAttribute('viewBox')}" xmlns="http://www.w3.org/2000/svg" role="group" aria-label="Rooms on the ${FLOOR_NAMES[floor].toLowerCase()}"></svg>`);
    top = host.lastElementChild;
    if (fitted) fit();
    else {
      applyZoom();
      drawTop();
    }
  }

  /** The customer's own drawing, laid over the plan at the right size. */
  function drawPicture(viewBox) {
    const { pictures, floor, fade } = get();
    const p = pictures[floor];
    if (!p) return;
    const [x, y, w, h] = [PLAN_SHEET.padLeft + p.x * S, PLAN_SHEET.padTop + p.y * S, p.w * S, p.h * S].map(r3);
    host.insertAdjacentHTML('beforeend', `<svg class="picture-svg" viewBox="${viewBox}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><image x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="none"/></svg>`);
    host.lastElementChild.firstElementChild.setAttribute('href', p.url);
    setFade(fade);
  }
  const setFade = (v) => {
    const el = host.querySelector('.picture-svg');
    if (el) el.style.opacity = v / 100;
  };

  const roomsHere = () => {
    const { design, floor } = get();
    return design.rooms.filter((r) => r.floor === floor || r.type === 'stairs');
  };

  /** Doors and windows of this floor that can be moved, as they appear on the sheet. */
  function openings() {
    const { built, floor, plot } = get();
    const fp = built.candidate.floors[floor];
    const list = [...fp.connectivity.doors.filter((d) => d.key), ...fp.windows.filter((w) => w.key)];
    return list.map((o) => ({ key: o.key, o, box: toView({ x: o.x, y: o.y, w: o.xEnd - o.x, h: o.yEnd - o.y }, plot) }));
  }

  function drawTop() {
    if (!top) return;
    const { design, plot, unit, names, selected, shaping, doubts } = get();
    const unsure = new Set(doubts.flatMap((d) => d.rooms));
    const { plotWidth: W, plotLength: L } = plot;
    const s = design.setbacks;
    const here = roomsHere();
    const live = busy?.room;
    const out = [`<defs><pattern id="oneFoot" width="1" height="1" patternUnits="userSpaceOnUse"><path d="M1 0H0V1" fill="none" stroke="#8d8278" stroke-opacity=".3" stroke-width="${r3(px(1))}"/></pattern></defs>`,
      `<g transform="translate(${PLAN_SHEET.padLeft} ${PLAN_SHEET.padTop}) scale(${S})">`,
      `<path class="grid" fill="url(#oneFoot)" fill-rule="evenodd" d="M0 0H${W}V${L}H0Z${here.map((r) => path(r.pts)).join('')}"/>`,
      `<rect class="open-space" x="${s.left}" y="${s.rear}" width="${Math.max(0, W - s.left - s.right)}" height="${Math.max(0, L - s.rear - s.front)}"/>`];
    for (const r of here) {
      const b = boxOf(r.pts);
      const on = selected?.room === r.id;
      out.push(`<path class="room-shape${on ? ' is-on' : unsure.has(r.id) ? ' is-unsure' : ''}${live && r.id === live.id ? ' is-old' : ''}" data-room="${r.id}" d="${path(r.pts)}" tabindex="0" role="button" aria-pressed="${on}" aria-label="${names.get(r.id)}, ${formatDims(b.w, b.h, unit)}"/>`);
    }
    const chosen = live || here.find((r) => r.id === selected?.room);
    if (live) out.push(`<path class="room-live" d="${path(live.pts)}"/>`);
    for (const g of busy?.lines || []) {
      out.push(g.axis === 'x' ? `<line class="meet" x1="${g.at}" x2="${g.at}" y1="-1" y2="${L + 1}"/>` : `<line class="meet" y1="${g.at}" y2="${g.at}" x1="-1" x2="${W + 1}"/>`);
    }
    const doorsAndWindows = busy ? [] : openings();
    if (chosen) out.push(...handles(chosen, unit, live, shaping, doorsAndWindows));
    // On top of the grips, so that a door or window can be picked up while its room is chosen.
    for (const { key, box } of doorsAndWindows) {
      const p = 0.25;
      const more = Math.max(p, (px(isCoarse() ? 30 : 18) - Math.min(box.w, box.h)) / 2);
      const [mx, my] = box.w >= box.h ? [p, more] : [more, p];
      const area = (cls, a, b) => `<rect class="${cls}" x="${r3(box.x - a)}" y="${r3(box.y - b)}" width="${r3(box.w + 2 * a)}" height="${r3(box.h + 2 * b)}" rx="${r3(px(3))}"/>`;
      out.push(`<g class="opening${selected?.opening === key ? ' is-on' : ''}" data-opening="${key}">${area('grab', mx, my)}${area('frame', p, p)}</g>`);
    }
    if (busy?.kind === 'opening' && busy.moved) {
      for (const w of busy.walls) out.push(w.flat ? `<line class="wall-free" x1="${w.a}" x2="${w.b}" y1="${w.at}" y2="${w.at}"/>` : `<line class="wall-free" y1="${w.a}" y2="${w.b}" x1="${w.at}" x2="${w.at}"/>`);
    }
    if (busy?.mark) out.push(`<line class="opening-live" x1="${busy.mark[0][0]}" y1="${busy.mark[0][1]}" x2="${busy.mark[1][0]}" y2="${busy.mark[1][1]}"/>`);
    out.push('</g>');
    top.innerHTML = out.join('');
  }

  function handles(room, unit, live, shaping, doorsAndWindows) {
    const out = [];
    const sides = sidesOf(room.pts);
    const big = isCoarse() ? 1.45 : 1;
    const fixed = ROOM_KINDS[room.type].fixed;
    if (!live && !fixed) {
      for (const s of sides) {
        const flat = s.axis === 'y';
        const pill = (at, half) => {
          const [l, t] = [px(half ? 15 : 24) * big, px(half ? 15 : 7) * big];
          const [w, h] = flat ? [l, t] : [t, l];
          const [cx, cy] = flat ? [at, s.at] : [s.at, at];
          const grab = px(12) * big;
          const cls = `${half ? 'grip-half' : 'grip'} ${flat ? 'is-flat' : 'is-tall'}`;
          const data = `data-side="${s.i}"${half ? ` data-half="${half}"` : ''}`;
          return `<g class="${cls}" ${data}><rect class="grab" x="${r3(cx - w / 2 - grab / 2)}" y="${r3(cy - h / 2 - grab / 2)}" width="${r3(w + grab)}" height="${r3(h + grab)}"/><rect class="pill" x="${r3(cx - w / 2)}" y="${r3(cy - h / 2)}" width="${r3(w)}" height="${r3(h)}" rx="${r3(Math.min(w, h) / 2)}"/></g>`;
        };
        if (shaping) {
          if (s.b - s.a >= 3) out.push(pill(s.a + (s.b - s.a) * 0.25, 'low'), pill(s.a + (s.b - s.a) * 0.75, 'high'));
        } else if (s.b - s.a > px(isCoarse() ? 84 : 20)) {
          // Beside a door or window in the middle of the wall, not on it.
          const half = px(18) * big;
          const taken = doorsAndWindows.map((o) => o.box).filter((q) => (flat ? Math.abs(q.y + q.h / 2 - s.at) : Math.abs(q.x + q.w / 2 - s.at)) < 1)
            .map((q) => (flat ? [q.x - 0.25 - half, q.x + q.w + 0.25 + half] : [q.y - 0.25 - half, q.y + q.h + 0.25 + half]));
          const mid = (s.a + s.b) / 2;
          out.push(pill(freeStretch(s.a + half, s.b - half, taken, mid, 0, 0)?.start ?? mid));
        }
      }
      if (!shaping) {
        room.pts.forEach(([x, y], i) => {
          const r = px(6.5) * big;
          const before = sides[(i + sides.length - 1) % sides.length], after = sides[i];
          const slope = (before.axis === 'x' ? before.out : after.out) * (before.axis === 'x' ? after.out : before.out) > 0;
          out.push(`<g class="grip grip-corner ${slope ? 'is-down' : 'is-up'}" data-corner="${i}"><circle class="grab" cx="${x}" cy="${y}" r="${r3(r * 2)}"/><circle class="pill" cx="${x}" cy="${y}" r="${r3(r)}"/></g>`);
        });
      }
    }
    // The size of every wall while it changes, and width and depth otherwise.
    const b = boxOf(room.pts);
    if (live) {
      const f = r3(px(13));
      out.push(`<text class="size-live" x="${r3(b.x + b.w / 2)}" y="${r3(b.y - px(12))}" font-size="${f}">${formatLength(b.w, unit)}</text>`,
        `<text class="size-live" x="${r3(b.x - px(12))}" y="${r3(b.y + b.h / 2)}" font-size="${f}" transform="rotate(-90 ${r3(b.x - px(12))} ${r3(b.y + b.h / 2)})">${formatLength(b.h, unit)}</text>`);
    }
    return out;
  }

  // --- Dragging ---
  let frame = 0;
  const repaint = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      drawTop();
    });
  };

  function begin(e, job) {
    busy = { from: feet(e), moved: false, x: e.clientX, y: e.clientY, id: e.pointerId, ...job };
    host.setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  host.addEventListener('pointerdown', (e) => {
    if (busy || e.button || !e.isPrimary) return;
    const { design, plot, selected } = get();
    const el = e.target.closest('[data-side], [data-corner], [data-opening], [data-room]');
    if (!el) {
      if (e.pointerType === 'mouse') on.select(null);
      return;
    }
    const chosen = design.rooms.find((r) => r.id === selected?.room);
    if (el.dataset.side !== undefined || el.dataset.corner !== undefined) {
      const guides = guidesFor(design, chosen, plot);
      const n = chosen.pts.length;
      if (el.dataset.half) {
        const i = Number(el.dataset.side);
        const s = sidesOf(chosen.pts)[i];
        const flat = s.axis === 'y';
        const start = flat ? chosen.pts[i][0] : chosen.pts[i][1];
        const isFirst = (start === s.a) === (el.dataset.half === 'low');
        const cut = splitSide(chosen.pts, i, Math.round((s.a + s.b)) / 2, isFirst);
        return begin(e, { kind: 'side', origin: chosen, pts: cut.pts, sides: [cut.i], guides });
      }
      const sides = el.dataset.corner !== undefined ? [(Number(el.dataset.corner) + n - 1) % n, Number(el.dataset.corner)] : [Number(el.dataset.side)];
      return begin(e, { kind: 'side', origin: chosen, pts: chosen.pts, sides, guides });
    }
    if (el.dataset.opening) {
      // With a finger it is chosen when let go: redrawing now would take away what the finger holds.
      if (e.pointerType === 'mouse') on.select({ opening: el.dataset.opening });
      const item = openings().find((o) => o.key === el.dataset.opening);
      return item && begin(e, { kind: 'opening', item, walls: wallsFor(item) });
    }
    const room = design.rooms.find((r) => r.id === el.dataset.room);
    const known = selected?.room === room.id;
    // On a touch screen the first tap chooses; a chosen room can then be dragged, others scroll the sheet.
    if (e.pointerType !== 'mouse' && !known) {
      busy = { kind: 'tap', room: null, tap: room.id, x: e.clientX, y: e.clientY, id: e.pointerId };
      return undefined;
    }
    if (!known) on.select({ room: room.id });
    return begin(e, { kind: 'room', origin: room, guides: guidesFor(design, room, plot) });
  });

  // While something is being dragged, a finger must not scroll the sheet.
  host.addEventListener('touchstart', (e) => {
    if (busy && busy.kind !== 'tap') e.preventDefault();
  }, { passive: false });

  host.addEventListener('pointermove', (e) => {
    if (!busy || e.pointerId !== busy.id) return;
    if (!busy.moved && Math.hypot(e.clientX - busy.x, e.clientY - busy.y) < (e.pointerType === 'mouse' ? 3 : 7)) return;
    busy.moved = true;
    if (busy.kind === 'tap') return;
    const at = feet(e);
    const [dx, dy] = [at[0] - busy.from[0], at[1] - busy.from[1]];
    if (busy.kind === 'room') {
      const r = dragRoom(busy.origin, dx, dy, busy.guides, e.altKey ? 0 : reach());
      Object.assign(busy, { room: { ...busy.origin, pts: r.pts }, lines: r.lines });
    } else if (busy.kind === 'side') {
      let { pts } = busy;
      const lines = [];
      for (const i of busy.sides) {
        const s = sidesOf(busy.pts)[i];
        const r = dragSide(pts, i, s.at + (s.axis === 'x' ? dx : dy), busy.guides, e.altKey ? 0 : reach());
        if (r) {
          pts = r.pts;
          lines.push(...r.lines);
        }
      }
      if (isGoodOutline(pts, 2)) Object.assign(busy, { room: { ...busy.origin, pts }, lines });
    } else if (busy.kind === 'opening') {
      busy.spot = nearestSpot(busy, at);
      busy.mark = busy.spot?.mark;
    }
    repaint();
  });

  function end(e) {
    if (!busy || e.pointerId !== busy.id) return;
    const job = busy;
    busy = null;
    if (e.type === 'pointercancel') return drawTop();
    if (job.kind === 'tap') return job.moved ? undefined : on.select({ room: job.tap });
    if (!job.moved) return job.kind === 'opening' ? on.select({ opening: job.item.key }) : drawTop();
    if (job.kind === 'opening') return job.spot ? on.moveOpening(job.item, job.spot) : drawTop();
    if (!job.room) return drawTop();
    return on.moveRoom({ ...job.room, pts: cleanOutline(job.room.pts) });
  }
  host.addEventListener('pointerup', end);
  host.addEventListener('pointercancel', end);

  // --- Doors and windows ---
  /** The stretches of wall an opening may slide along, as lines on the sheet. */
  function wallsFor({ key, o }) {
    const { built, floor, plot } = get();
    const fp = built.candidate.floors[floor];
    const part = new Map(fp.rooms.map((r) => [r.id, r]));
    const { internalWalls } = fp.connectivity;
    const outer = fp.connectivity.externalWalls.filter((w) => part.has(w.roomId) && part.get(w.roomId).type !== 'open_terrace');
    let list;
    if (/^(new|win):/.test(key)) list = [...outer, ...internalWalls.filter((w) => w.id === o.wallId)];
    else if (/^main\d?$/.test(key)) list = outer;
    // Any wall can have a door; upstairs an outer one only where there is a balcony to step on.
    else list = [...internalWalls.filter((w) => !w.open), ...outer.filter((w) => !floor || w.terraceRoomId)];
    return list.filter((w) => w.length >= (/^(new|win):/.test(key) ? 1.8 : 2.4)).map((w) => {
      const v = toView(wallRect(w), plot);
      const flat = v.w >= v.h && !(v.w < 0.8 && v.h > 2.3);
      return { w, flat, a: flat ? v.x : v.y, b: flat ? v.x + v.w : v.y + v.h, at: flat ? v.y + v.h / 2 : v.x + v.w / 2 };
    });
  }

  function nearestSpot({ item, walls }, [x, y]) {
    const half = item.o.width / 2;
    let best = null;
    for (const w of walls) {
      const room = Math.min(half + 0.2, (w.b - w.a) / 2);
      const t = Math.max(w.a + room, Math.min(w.b - room, w.flat ? x : y));
      const d = w.flat ? Math.hypot(x - t, y - w.at) : Math.hypot(y - t, x - w.at);
      if (!best || d < best.d) best = { d, wall: w, t };
    }
    if (!best) return null;
    const { wall, t } = best;
    const p = wall.flat ? [r3(t), r3(wall.at)] : [r3(wall.at), r3(t)];
    const mark = wall.flat ? [[t - half, wall.at], [t + half, wall.at]] : [[wall.at, t - half], [wall.at, t + half]];
    const world = toWorld({ x: p[0], y: p[1], w: 0, h: 0 }, get().plot);
    const along = wall.w.orientation === 'h' ? (world.x - wall.w.x0) / (wall.w.x1 - wall.w.x0) : (world.y - wall.w.y0) / (wall.w.y1 - wall.w.y0);
    return { point: p, along: r3(along), mark, wall: wall.w };
  }

  /** While a new room is carried in from the list: where it would land, or null when it is not over the sheet. */
  function preview(e, type) {
    if (!e) {
      busy = null;
      drawTop();
      return null;
    }
    if (!isOver(e)) {
      if (busy) preview(null);
      return null;
    }
    const { design, plot, floor } = get();
    const k = ROOM_KINDS[type];
    const at = feet(e);
    const room = { id: 'new', type, floor: k.groundOnly ? 0 : floor, pts: [[0, 0], [k.w, 0], [k.w, k.h], [0, k.h]] };
    const r = dragRoom(room, at[0] - k.w / 2, at[1] - k.h / 2, guidesFor(design, room, plot), reach());
    busy = { kind: 'new', id: null, room: { ...room, pts: r.pts }, lines: r.lines };
    repaint();
    return busy.room;
  }

  viewport.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 0.1 : -0.1);
  }, { passive: false });
  let again = 0;
  let width = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(again);
    again = requestAnimationFrame(() => {
      const isPhonePanel = width === viewport.clientWidth && width < 600 && viewport.clientHeight > 0;
      width = viewport.clientWidth;
      if (isPhonePanel) showChosen(); // the panel below opened or closed: keep the size, move the sheet
      else if (fitted) fit();
    });
  }).observe(viewport);

  function showChosen() {
    const r = top?.querySelector('.is-on')?.getBoundingClientRect();
    const v = viewport.getBoundingClientRect();
    if (!r) return;
    if (r.top < v.top + 30 || r.bottom > v.bottom - 30) viewport.scrollTop += r.top + r.height / 2 - v.top - v.height / 2;
    if (r.left < v.left + 30 || r.right > v.right - 30) viewport.scrollLeft += r.left + r.width / 2 - v.left - v.width / 2;
  }

  return { draw, drawTop, setFade, fit, zoomBy, preview, scale: () => S * zoom, focusRoom: (id) => top?.querySelector(`[data-room="${id}"]`)?.focus({ preventScroll: true }) };
}
