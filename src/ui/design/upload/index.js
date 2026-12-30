/**
 * "Upload my plan": the customer chooses a file and nothing else. The plan is read, placed and built;
 * only a plot size that the drawing does not show is asked for. Who wants to place the rooms over the
 * picture by hand, or has to, turns and crops each page and sets the size.
 */

import { placeReading } from '../../../engine/custom/placeReading.js';
import { FLOOR_NAMES, suggestedSetbacks } from '../../../engine/custom/roomKinds.js';
import { fromFeet, toFeet } from '../../../engine/config/units.js';

import { FileProblem, MOST_PAGES, openFiles } from './readFile.js';
import { cut, frameOn, inset, looksEmpty, toJpeg, trimmed, turned } from './prepare.js';
import { readerState, readPage } from './reading.js';

const SIDES = ['north', 'east', 'south', 'west'];
const UNIT = { ft: 'feet', m: 'metres', yd: 'yards' };
const GAPS = { front: 'Front (road)', rear: 'Back', left: 'Left', right: 'Right' };
const upper = (s) => s[0].toUpperCase() + s.slice(1);

/**
 * `limits` holds the smallest and largest plot. Resolves to null when closed, else to
 * { isRead: true, plot, notes, pages: [{ floor, url, picture, rooms, doors, windows, notes, skipped }] } or, by hand,
 * { isRead: false, plot, marked, gaps, pages: [{ floor, mark, url }] }.
 */
export function openUpload({ plot, unit, limits }) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'upload';
    d.setAttribute('aria-labelledby', 'uploadTitle');
    d.innerHTML = `<div class="upload-page"></div>
      <form class="upload-side" novalidate><button type="button" class="upload-close" aria-label="Close" data-do="close">×</button><div class="upload-body"></div>
      <p class="upload-error" role="alert" hidden></p><div class="upload-actions"></div></form>`;
    document.body.append(d);
    const [stage, body, error, actions] = ['.upload-page', '.upload-body', '.upload-error', '.upload-actions'].map((q) => d.querySelector(q));

    let pages = []; // { source, use, floor, quarters, lean, crop, ready, mark, touched, url, ... }
    let facing = plot.facing;
    let size = { w: plot.plotWidth, l: plot.plotLength };
    let marked = 'plot';
    let gaps = null;
    let at = 0; // which of the used pages is on screen
    let step = 'choose';
    let reader = null;
    let isByHand = false;
    let result = null;
    let work = null; // stops the readings that are under way
    let trouble = '';
    let asked = null; // the plot size, when the drawing does not show it
    const notes = [];
    const ready = readerState().then((r) => {
      reader = r;
      isByHand ||= !r.isOn;
      if (step === 'choose' && !d.dataset.busy) drawChoose();
    });

    const used = () => pages.filter((p) => p.use).sort((a, b) => a.floor - b.floor);
    const shown = (ft) => Math.round((unit === 'ft' ? ft : fromFeet(ft, unit)) * 100) / 100;
    const inFeet = (v) => (v === '' ? NaN : toFeet(Number(v), unit));
    const fail = (text) => {
      error.textContent = text;
      error.hidden = !text;
    };
    const buttons = (list) => {
      actions.innerHTML = list.filter(Boolean).map(([act, text, main]) => `<button type="button" class="btn ${main ? 'btn-main' : 'btn-quiet'}" data-do="${act}">${text}</button>`).join('');
    };
    const title = (text) => `<h2 id="uploadTitle">${text}</h2>`;
    const which = (list) => (list.length > 1 ? `, page ${at + 1} of ${list.length}` : '');
    function go(next) {
      step = next;
      d.dataset.step = next;
      fail('');
      ({ choose: drawChoose, wait: drawWait, size: drawSize, trouble: drawTrouble, pages: drawPages, prepare: drawPrepare, scale: drawScale })[next]();
      body.scrollTop = 0;
    }

    // --- 1. The file ---
    function drawChoose() {
      stage.innerHTML = `<label class="drop"><input type="file" accept=".pdf,image/*" multiple /><b>Choose your plan</b><span>or drop it here</span></label>`;
      const about = `<p>Use a PDF, or a photo or picture of the plan (JPG or PNG), up to 20 MB and ${MOST_PAGES} pages. A clear picture from straight above works best.</p>`;
      body.innerHTML = isByHand
        ? `${title('Place the rooms over your plan')}${reader?.isOn === false ? '<p>Reading plans is switched off just now, so you place the rooms yourself.</p>' : ''}<p>Your drawing is laid under an empty plot, and you put each room on top of it. The file stays on this device.</p>${about}`
        : `${title('Your plan in 3D')}<p>Choose your floor plan. We read the rooms, doors and windows and build the house the way it is drawn.</p>${about}
          <p class="upload-note">The picture is sent to Google to be read, or to Groq when Google is busy. Google may use it to improve its products, and people there may see it, so cover names and phone numbers first. We do not keep it.${reader ? ` You have ${reader.left} of ${reader.perDay} readings left today; each page uses one.` : ''}</p>`;
      buttons(reader?.isOn === false ? [] : [isByHand ? ['readit', 'Read my plan for me'] : ['byhand', 'I will place the rooms myself']]);
    }
    async function take(files) {
      if (!files.length || d.dataset.busy) return;
      d.dataset.busy = 'opening';
      fail('');
      stage.querySelector('.drop b').textContent = 'Opening your file…';
      try {
        const sources = await openFiles(files);
        pages = sources.map((source, i) => ({ source, use: i < 3, floor: Math.min(i, 2), quarters: 0, lean: 0, crop: inset(0.02), mark: inset(0.06), touched: false }));
        if (pages.length === 1) pages[0].floor = 0;
        at = 0;
        if (isByHand) go(pages.length > 1 ? 'pages' : 'prepare');
        else go('wait');
      } catch (err) {
        go('choose');
        fail(err instanceof FileProblem ? err.message : 'This file could not be opened. Try a JPG or PNG picture of the plan.');
      }
      delete d.dataset.busy;
    }

    // --- 2. Reading ---
    function drawWait() {
      stage.innerHTML = '<div class="wait-page"></div>';
      stage.firstElementChild.append(cut(pages[0].source));
      body.innerHTML = `${title('Reading your plan')}<p class="reading-state" role="status">Preparing your picture…</p><p class="muted">Your house opens in 3D when it is ready. You can correct every room afterwards.</p>`;
      buttons([['choose', 'Stop']]);
      readAll().catch(() => stopWith('Your plan could not be read. Try again in a minute, or place the rooms over your picture yourself.'));
    }
    const stopWith = (text) => {
      trouble = text;
      go('trouble');
    };
    async function readAll() {
      work?.abort();
      const mine = work = new AbortController();
      const { signal } = mine;
      await Promise.all([ready, new Promise((ok) => setTimeout(ok, 30))]); // the page is drawn first
      if (signal.aborted) return;
      for (const p of pages) Object.assign(p, { cut: cut(p.source, trimmed(p.source)), reading: null, message: '' });
      const list = pages.filter((p) => !looksEmpty(p.cut));
      if (!list.length) return stopWith('This page looks empty. Choose another file.');
      const state = await readerState();
      if (signal.aborted) return;
      let floors = 0;
      let { left } = state;
      const isKnown = (p) => p.reading || p.message;
      for (const [i, p] of list.entries()) {
        if (floors >= 3) break;
        if (i && left < 1) break;
        const tell = (text) => {
          const line = d.querySelector('.reading-state');
          if (line && step === 'wait') line.textContent = list.length > 1 ? `Page ${pages.indexOf(p) + 1} of ${pages.length}. ${text}` : text;
        };
        tell('Sending your drawing…');
        stage.querySelector('.wait-page')?.replaceChildren(cut(p.cut));
        Object.assign(p, await readPage(await toJpeg(p.cut), { signal, tell }));
        if (signal.aborted) return;
        left -= 1;
        if (p.reading) floors += Math.max(1, p.reading.floors.length);
      }
      notes.length = 0;
      const missed = floors < 3 ? list.filter((p) => !isKnown(p)).map((p) => pages.indexOf(p) + 1) : [];
      if (missed.length) notes.push(`${missed.length > 1 ? `Pages ${missed.join(', ')} were` : `Page ${missed[0]} was`} not read, because your readings for today are used up.`);
      if (!pages.some((p) => p.reading)) return stopWith(list.find((p) => p.message)?.message || 'No floor plan was found in this file.');
      return place();
    }
    /** Puts the read rooms on the plot, or asks for its size when the drawing does not show it. */
    async function place(plotSize = null) {
      const read = pages.filter((p) => p.reading);
      const got = placeReading({ pages: read.map((p) => ({ reading: p.reading, width: p.cut.width, height: p.cut.height })), facing: plot.facing, limits, asked: plotSize });
      if (got.isEmpty) return stopWith('No rooms were found in this picture. Choose a clearer picture of the floor plan.');
      if (got.ask) {
        asked = got.ask;
        return go('size');
      }
      const sheets = [];
      for (const { crop, page, turns, ...sheet } of got.pages) {
        const picture = await toJpeg(cut(turned(read[page].cut, turns, 0), crop));
        sheets.push({ ...sheet, url: URL.createObjectURL(picture) });
      }
      result = { isRead: true, plot: got.plot, notes: [...notes, ...got.notes], pages: sheets };
      return d.close();
    }

    function drawSize() {
      const read = pages.filter((p) => p.reading);
      stage.innerHTML = '<div class="wait-page"></div>';
      stage.firstElementChild.append(cut(read[0].cut));
      body.innerHTML = `${title('What is the size of your plot?')}<p>${asked.isTooBig ? `Plots from ${shown(limits.minWidth)} to ${shown(limits.maxWidth)} ${UNIT[unit]} on each side can be built here.` : 'Your drawing does not show it.'}</p>
        <div class="size-row">${sizeBox('w', `Road side (${UNIT[unit]})`, asked.w)}<span class="size-times" aria-hidden="true">×</span>${sizeBox('l', 'Front to back', asked.l)}</div>`;
      buttons([['choose', 'Another file'], ['build', 'Build my house in 3D', true]]);
      body.querySelector('input').select();
    }
    const sizeBox = (name, text, v) => `<label class="size-field"><span>${text}</span><input type="number" inputmode="decimal" step="any" name="${name}" value="${Number.isFinite(v) ? shown(v) : ''}" /></label>`;

    function drawTrouble() {
      stage.innerHTML = '<div class="wait-page"></div>';
      stage.firstElementChild.append(cut(pages[0].source));
      body.innerHTML = `${title('This plan could not be read')}<p>${trouble.replace(/[<>&]/g, '')}</p><p class="muted">You can still place the rooms over your picture yourself, and then see the house in 3D.</p>`;
      buttons([['choose', 'Another file'], ['tracing', 'Place the rooms myself', true]]);
    }

    // --- By hand: which pages ---
    function drawPages() {
      stage.innerHTML = `<div class="page-list">${pages.map((p, i) => `<label class="page-card"><span class="page-thumb" data-thumb="${i}"></span>
        <span>Page ${i + 1}</span><select data-page="${i}" aria-label="Page ${i + 1} shows">${FLOOR_NAMES.map((f, n) => `<option value="${n}"${p.use && p.floor === n ? ' selected' : ''}>${f}</option>`).join('')}<option value="no"${p.use ? '' : ' selected'}>Do not use</option></select></label>`).join('')}</div>`;
      for (const [i, p] of pages.entries()) stage.querySelector(`[data-thumb="${i}"]`).append(cut(p.source));
      body.innerHTML = `${title('Which floor is on each page?')}<p>Skip pages that are not floor plans, such as front views and sections. A house here can have up to 3 floors, so leave out any floor above the second.</p>`;
      buttons([['choose', 'Back'], ['prepare', 'Next', true]]);
    }

    // --- By hand: straighten and cut ---
    function drawPrepare() {
      const list = used();
      const p = list[at];
      const isLast = at === list.length - 1;
      p.turned ||= turned(p.source, p.quarters, p.lean);
      frameOn(stage, p.turned, p.crop, (r) => { p.crop = r; });
      body.innerHTML = `${title(`Turn and crop${which(list)}`)}
        <p>Turn the plan so that the <b>road is at the bottom</b>. Then pull the frame around the drawing.</p>
        <div class="turn-row"><button type="button" class="btn btn-quiet" data-do="left">Turn left</button><button type="button" class="btn btn-quiet" data-do="right">Turn right</button></div>
        <label class="lean"><span>Straighten</span><input type="range" name="lean" min="-10" max="10" step="0.25" value="${p.lean}" /></label>
        ${pages.length === 1 ? `<label class="size-field"><span>This page shows</span><select name="floor">${FLOOR_NAMES.map((f, n) => `<option value="${n}"${p.floor === n ? ' selected' : ''}>${f}</option>`).join('')}</select></label>` : `<p class="muted">${FLOOR_NAMES[p.floor]}</p>`}
        ${at === 0 ? `<fieldset class="ask"><legend>Which side is the road?</legend><div class="segments">${SIDES.map((s) => `<label><input type="radio" name="facing" value="${s}"${s === facing ? ' checked' : ''} /><span>${upper(s)}</span></label>`).join('')}</div></fieldset>` : ''}
`;
      buttons([['back', 'Back'], isLast ? ['cutall', 'Next', true] : ['next', 'Next page', true]]);
    }
    function turn(p, by) {
      p.quarters = (p.quarters + by + 4) % 4;
      p.turned = null;
      p.crop = inset(0.02);
      drawPrepare();
    }

    async function finishPrepare() {
      const list = used();
      for (const [i, p] of list.entries()) {
        p.cut = cut(p.turned || turned(p.source, p.quarters, p.lean), p.crop);
        if (looksEmpty(p.cut)) {
          at = i;
          drawPrepare();
          return fail('This page looks empty. Move the frame onto the drawing, or choose another file.');
        }
      }
      d.dataset.busy = 'cutting';
      for (const p of list) {
        p.blob = await toJpeg(p.cut);
        p.mark = inset(0.06);
      }
      delete d.dataset.busy;
      at = 0;
      return go('scale');
    }
    const tooBig = () => `Plots from ${shown(limits.minWidth)} to ${shown(limits.maxWidth)} ${UNIT[unit]} on each side can be used here.`;
    const isAllowed = (w, l) => w >= limits.minWidth - 0.01 && w <= limits.maxWidth + 0.01 && l >= limits.minLength - 0.01 && l <= limits.maxLength + 0.01;

    // --- By hand: the size ---
    function drawScale() {
      const list = used();
      const p = list[at];
      const focus = d.contains(document.activeElement) && document.activeElement.name;
      frameOn(stage, p.cut, p.mark, (r) => {
        p.mark = r;
        checkShape();
      });
      const box = sizeBox;
      gaps ||= (({ front, rear, sideU0, sideU1 }) => ({ front, rear, left: sideU0, right: sideU1 }))(suggestedSetbacks(size.w, size.l));
      body.innerHTML = `${title(`Set the size${which(list)}`)}
        ${at === 0 ? `<fieldset class="ask"><legend>What can you see in the drawing?</legend><div class="segments"><label><input type="radio" name="marked" value="plot"${marked === 'plot' ? ' checked' : ''} /><span>Plot boundary</span></label><label><input type="radio" name="marked" value="house"${marked === 'house' ? ' checked' : ''} /><span>Only the house</span></label></div></fieldset>` : ''}
        <p>Pull the frame exactly onto the <b>${marked === 'plot' ? 'boundary of the plot' : 'outer walls of the house'}</b>. Every room is measured from it.</p>
        ${at === 0 ? `<div class="size-row">${box('w', `Plot, road side (${UNIT[unit]})`, size.w)}<span class="size-times" aria-hidden="true">×</span>${box('l', 'Front to back', size.l)}</div>
        ${marked === 'house' ? `<p class="gap-title">Open space around the house (${UNIT[unit]})</p><div class="gap-grid">${Object.entries(GAPS).map(([k, text]) => box(`gap-${k}`, text, gaps[k])).join('')}</div>` : ''}` : ''}
        <p class="upload-note shape-note" hidden></p>`;
      buttons([['back', 'Back'], at < list.length - 1 ? ['next', 'Next page', true] : ['done', 'Start placing rooms', true]]);
      if (focus) body.querySelector(`[name="${focus}"]${/marked/.test(focus) ? ':checked' : ''}`)?.focus();
      checkShape();
    }
    const areaSize = () => (marked === 'plot' ? [size.w, size.l] : [size.w - gaps.left - gaps.right, size.l - gaps.front - gaps.rear]);
    /** A frame of another shape than the sizes means that one of them is wrong. */
    function checkShape() {
      const note = body.querySelector('.shape-note');
      if (!note) return;
      const p = used()[at];
      const [w, l] = areaSize();
      const [seen, said] = [(p.mark.w * p.cut.width) / (p.mark.h * p.cut.height), w / l];
      note.hidden = !(w > 0 && l > 0) || Math.abs(seen / said - 1) < 0.12;
      if (!note.hidden) note.textContent = `Check this: the frame is ${seen > said ? 'wider' : 'taller'} than ${shown(w)} × ${shown(l)}. Move the frame or correct the sizes, so that rooms are not stretched.`;
    }
    function sizeProblem() {
      if (!isAllowed(size.w, size.l)) return tooBig();
      const [w, l] = areaSize();
      if (marked === 'house' && !(Object.values(gaps).every((g) => g >= 0) && w >= 8 && l >= 8)) return 'The open space leaves too little room for the house. Correct the numbers.';
      return '';
    }

    const go2 = {
      close: () => d.close(),
      choose() {
        work?.abort();
        go('choose');
      },
      byhand() {
        isByHand = true;
        drawChoose();
      },
      readit() {
        isByHand = false;
        drawChoose();
      },
      tracing() {
        isByHand = true;
        at = 0;
        go(pages.length > 1 ? 'pages' : 'prepare');
      },
      build() {
        const [w, l] = ['w', 'l'].map((k) => inFeet(body.querySelector(`[name="${k}"]`).value));
        if (!isAllowed(w, l)) return fail(tooBig());
        d.dataset.busy = 'placing';
        return place({ plotWidth: w, plotLength: l }).catch(() => stopWith('Your plan could not be placed. You can place the rooms over your picture yourself.')).finally(() => { delete d.dataset.busy; });
      },
      prepare() {
        const floors = used().map((p) => p.floor);
        if (!floors.length) return fail('Choose at least one page with a floor plan.');
        if (new Set(floors).size < floors.length) return fail('Two pages have the same floor. Give each page its own floor, or skip one.');
        at = 0;
        return go('prepare');
      },
      next() {
        const wrong = step === 'scale' && at === 0 && sizeProblem();
        if (wrong) return fail(wrong);
        at += 1;
        return go(step);
      },
      back() {
        if (at > 0) {
          at -= 1;
          return go(step);
        }
        if (step === 'scale') {
          at = used().length - 1;
          return go('prepare');
        }
        return go(pages.length > 1 ? 'pages' : 'choose');
      },
      left: () => turn(used()[at], -1),
      right: () => turn(used()[at], 1),
      cutall: () => finishPrepare(),
      done() {
        const wrong = sizeProblem();
        if (wrong) return fail(wrong);
        result = { isRead: false, plot: { plotWidth: size.w, plotLength: size.l, facing }, marked, gaps, pages: used().map((p) => ({ floor: p.floor, mark: p.mark, url: URL.createObjectURL(p.blob) })) };
        return d.close();
      },
    };
    d.addEventListener('click', (e) => {
      const act = e.target.closest('[data-do]')?.dataset.do;
      if (act && !d.dataset.busy) {
        fail('');
        go2[act]();
      }
    });
    d.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!d.dataset.busy) actions.querySelector('.btn-main')?.click();
    });
    d.addEventListener('input', (e) => {
      const { name, value, dataset } = e.target;
      const p = used()[at];
      if (dataset.page !== undefined) Object.assign(pages[dataset.page], value === 'no' ? { use: false } : { use: true, floor: Number(value) });
      else if (name === 'lean') {
        p.lean = Number(value);
        p.turned = turned(p.source, p.quarters, p.lean);
        frameOn(stage, p.turned, p.crop, (r) => { p.crop = r; });
      } else if (name === 'floor') p.floor = Number(value);
      else if (name === 'facing') facing = value;
      else if (name === 'marked') {
        marked = value;
        drawScale();
      } else if (step === 'scale' && (name === 'w' || name === 'l')) {
        size = { ...size, [name]: inFeet(value) };
        checkShape();
      } else if (name?.startsWith('gap-')) {
        gaps = { ...gaps, [name.slice(4)]: inFeet(value) };
        checkShape();
      }
    });
    d.addEventListener('change', (e) => e.target.type === 'file' && take([...e.target.files]));
    for (const type of ['dragover', 'drop']) {
      d.addEventListener(type, (e) => {
        e.preventDefault();
        if (type === 'drop' && step === 'choose') take([...e.dataTransfer.files]);
      });
    }
    d.addEventListener('cancel', (e) => {
      if (step === 'choose') return;
      e.preventDefault(); // Escape goes one step back, so that work is not lost
      if (!d.dataset.busy) (['prepare', 'scale'].includes(step) ? go2.back : go2.choose)();
    });
    d.addEventListener('close', () => {
      work?.abort();
      d.remove();
      resolve(result);
    });
    go('choose');
    d.showModal();
  });
}
