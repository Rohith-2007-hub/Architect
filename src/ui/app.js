/**
 * Studio UI Controller — strictly separated from generation engine & SVG renderer.
 */

import { measurePlan } from '../engine/costEstimator.js';
import {
  getAllowedBhks,
  toFeet,
  formatDims,
  formatArea,
  formatCents,
  formatLength,
} from '../engine/floorPlanEngine.js';
import { getVastuZoneForPoint } from '../engine/directionMapper.js';
import { renderFloorPlanSvg } from '../renderer/svgPlanRenderer.js';
import { downloadFloorImagePng, downloadMultiFloorPdf } from './exportUtils.js';
import { initAiAssistant } from './aiAssistant.js';
import { makePlans } from './planMaker.js';
import { initPlotBoard, readPlotFeet, segmentSelect, toUnitInput } from './plotBoard.js';
import { initProjectSession } from './projectSession.js';
import { toast } from '../web/kit.js';

/** The 3D viewer is fetched when the page is quiet, or at the latest when it is asked for. */
let viewer3d = null;
let viewerComing = null;
function loadViewer() {
  viewerComing ??= import('../viewer3d/viewerUI.js').then(({ Viewer3DModal }) => {
    viewer3d = new Viewer3DModal();
    return viewer3d;
  }).catch((err) => {
    viewerComing = null; // the next click tries again
    throw err;
  });
  return viewerComing;
}

const state = {
  lastResult: null,
  selectedCandidateIdx: 0,
  selectedFloorIdx: 0,
  zoom: 1,
  unit: 'ft',
  planVersion: 0,
  activeAiPreferences: null,
  aiUndoStack: [],
  drawnInput: '',
  drawnFrom: null,
  pickedRoom: null,
};

const els = {
  form: document.getElementById('planForm'),
  unit: document.getElementById('unitSelect'),
  plotWidth: document.getElementById('plotWidth'),
  plotLength: document.getElementById('plotLength'),
  widthHint: document.getElementById('widthHint'),
  lengthHint: document.getElementById('lengthHint'),
  buildingType: document.getElementById('buildingType'),
  floors: document.getElementById('floorsSelect'),
  bhk: document.getElementById('bhkSelect'),
  parking: document.getElementById('parkingSelect'),
  hasPooja: document.getElementById('hasPooja'),
  hasDrawing: document.getElementById('hasDrawing'),
  candidateTabs: document.getElementById('candidateTabs'),
  floorTabs: document.getElementById('floorTabs'),
  canvasContainer: document.getElementById('canvasContainer'),
  inspector: document.getElementById('inspectorContent'),
  planPrimaryActions: document.getElementById('planPrimaryActions'),
  btnDownloadImage: document.getElementById('btnDownloadImage'),
  btnDownloadPdf: document.getElementById('btnDownloadPdf'),
  btnView3d: document.getElementById('btnView3d'),
  chkFurniture: document.getElementById('chkFurniture'),
  chkDimensions: document.getElementById('chkDimensions'),
  chkVastuGrid: document.getElementById('chkVastuGrid'),
  btnZoomIn: document.getElementById('btnZoomIn'),
  btnZoomOut: document.getElementById('btnZoomOut'),
  btnZoomReset: document.getElementById('btnZoomReset'),
  zoomLabel: document.getElementById('zoomLabel'),
  workspace: document.querySelector('.workspace'),
  viewTabs: document.getElementById('viewTabs'),
  staleNote: document.getElementById('staleNote'),
};

const plotBoard = initPlotBoard({
  svg: document.getElementById('plotBoard'),
  els,
  areaOut: document.getElementById('plotArea'),
});

function populateBhkDropdown(floorKey, keepValue = null) {
  const allowed = getAllowedBhks(floorKey);
  els.bhk.innerHTML = '';
  for (const b of allowed) {
    const opt = document.createElement('option');
    opt.value = String(b);
    opt.textContent = `${b} BHK`;
    els.bhk.appendChild(opt);
  }
  if (keepValue && allowed.includes(Number(keepValue))) {
    els.bhk.value = String(keepValue);
  } else {
    els.bhk.value = String(allowed[0]);
  }
}

function updateUnitHints(prevUnit, nextUnit) {
  const wFt = toFeet(Number(els.plotWidth.value) || 35, prevUnit);
  const lFt = toFeet(Number(els.plotLength.value) || 55, prevUnit);
  els.plotWidth.value = toUnitInput(wFt, nextUnit);
  els.plotLength.value = toUnitInput(lFt, nextUnit);
}

function readRawInput() {
  const facing = document.querySelector('input[name="facing"]:checked')?.value || 'east';
  return {
    unit: els.unit.value,
    plotWidth: Number(els.plotWidth.value),
    plotLength: Number(els.plotLength.value),
    facing,
    buildingType: els.buildingType.value,
    floors: els.floors.value,
    bhk: Number(els.bhk.value),
    parking: els.parking.value,
    hasPooja: els.hasPooja.checked,
    hasDrawing: els.hasDrawing.checked,
    ...(state.activeAiPreferences ? { aiPreferences: state.activeAiPreferences } : {}),
  };
}

function syncFormFromInput(inp) {
  if (!inp) return;
  if (inp.unit && ['ft', 'm', 'yd'].includes(inp.unit)) {
    const prevUnit = els.unit.value;
    els.unit.value = inp.unit;
    state.unit = inp.unit;
    if (prevUnit !== inp.unit) updateUnitHints(prevUnit, inp.unit);
  }
  if (Number.isFinite(Number(inp.plotWidth))) els.plotWidth.value = String(inp.plotWidth);
  if (Number.isFinite(Number(inp.plotLength))) els.plotLength.value = String(inp.plotLength);
  if (inp.facing) {
    const radio = document.querySelector(`input[name="facing"][value="${inp.facing}"]`);
    if (radio) radio.checked = true;
  }
  if (inp.buildingType) els.buildingType.value = inp.buildingType;
  if (inp.floors) {
    els.floors.value = inp.floors;
    populateBhkDropdown(inp.floors, inp.bhk);
  }
  if (inp.bhk) els.bhk.value = String(inp.bhk);
  if (inp.parking) els.parking.value = inp.parking;
  if (typeof inp.hasPooja === 'boolean') els.hasPooja.checked = inp.hasPooja;
  if (typeof inp.hasDrawing === 'boolean') els.hasDrawing.checked = inp.hasDrawing;
  refreshControls();
  state.drawnInput = inputKey();
  showStale(false);
}

function buildCompactPlanContext() {
  const res = state.lastResult;
  const raw = readRawInput();
  if (!res || !res.feasible || !res.candidates?.length) {
    const inf = res?.infeasibility;
    return {
      feasible: false,
      planVersion: state.planVersion,
      input: raw,
      infeasibility: inf ? {
        summary: inf.summary,
        conflicts: (inf.conflicts || []).slice(0, 5),
        suggestions: (inf.suggestions || []).slice(0, 5),
      } : null,
      infeasibilitySummary: inf?.summary || res?.validationErrors?.map((e) => e.message).join(' ') || null,
    };
  }
  const cand = res.candidates[state.selectedCandidateIdx] || res.candidates[0];
  const env = cand.plotGeom?.innerRect;
  const lrMap = {
    south: { l: 'west', r: 'east' },
    north: { l: 'east', r: 'west' },
    east:  { l: 'south', r: 'north' },
    west:  { l: 'north', r: 'south' },
  };
  const getSideSetbacks = (c) => {
    const lr = lrMap[c.plotGeom.facing] || lrMap.south;
    const card = c.plotGeom.setbacks.cardinal || {};
    return {
      left: card[lr.l] ?? c.plotGeom.setbacks.sideU0,
      right: card[lr.r] ?? c.plotGeom.setbacks.sideU1,
    };
  };
  const curSides = getSideSetbacks(cand);

  // Sum L-shaped merged room areas cleanly so AI quotes exact total area shown in schedule
  const mergedTotals = new Map();
  const mergedCounts = new Map();
  for (const fl of cand.floors) {
    for (const r of fl.rooms) {
      if (r.mergeGroup) {
        mergedTotals.set(r.mergeGroup, (mergedTotals.get(r.mergeGroup) || 0) + r.w * r.h);
        mergedCounts.set(r.mergeGroup, (mergedCounts.get(r.mergeGroup) || 0) + 1);
      }
    }
  }

  const rooms = [];
  for (const fl of cand.floors) {
    const roomById = new Map();
    for (const rm of fl.rooms) roomById.set(rm.id, rm);
    const winMap = new Map();
    for (const w of fl.windows || []) {
      if (!winMap.has(w.roomId)) winMap.set(w.roomId, []);
      if (!winMap.get(w.roomId).includes(w.side)) winMap.get(w.roomId).push(w.side);
    }
    const doorMap = new Map();
    const adjMap = new Map();
    const pushAdj = (id, otherName) => {
      if (!id || !otherName || otherName === 'Exterior') return;
      if (!adjMap.has(id)) adjMap.set(id, []);
      if (!adjMap.get(id).includes(otherName)) adjMap.get(id).push(otherName);
    };
    const computeDoorWall = (rm, d) => {
      const cx = ((d.x ?? 0) + (d.xEnd ?? d.x ?? 0)) / 2;
      const cy = ((d.y ?? 0) + (d.yEnd ?? d.y ?? 0)) / 2;
      if (d.orientation === 'v') {
        return Math.abs(cx - rm.x) <= Math.abs(cx - (rm.x + rm.w)) ? 'west' : 'east';
      }
      return Math.abs(cy - rm.y) <= Math.abs(cy - (rm.y + rm.h)) ? 'north' : 'south';
    };
    for (const d of fl.connectivity?.doors || []) {
      const rA = d.roomA ? roomById.get(d.roomA) : null;
      const rB = d.roomB ? roomById.get(d.roomB) : null;
      if (rA && rB && rA.mergeGroup && rA.mergeGroup === rB.mergeGroup) continue;
      if (d.kind === 'open_arch') {
        if (rA && rB && rA.type !== 'open_terrace' && rB.type !== 'open_terrace') {
          pushAdj(rA.id, rB.name);
          pushAdj(rB.id, rA.name);
        }
        continue;
      }
      const addFor = (rm, otherRm) => {
        if (!rm || rm.isExtension || rm.type === 'open_terrace') return;
        const targetLabel = otherRm
          ? (otherRm.type === 'open_terrace' ? 'Terrace' : otherRm.name)
          : (d.isTerraceDoor ? 'Terrace' : 'Exterior');
        if (!doorMap.has(rm.id)) doorMap.set(rm.id, []);
        doorMap.get(rm.id).push({
          wall: d.side && !otherRm ? d.side : computeDoorWall(rm, d),
          to: targetLabel,
          widthFt: Math.round((Number(d.width) || 0) * 100) / 100,
          swing: d.swingInto === rm.id ? 'in' : 'out',
          ...(d.isMainEntrance ? { isMain: true } : {}),
          ...(d.isRearDoor ? { isRear: true } : {}),
        });
        if (otherRm && otherRm.type !== 'open_terrace') pushAdj(rm.id, otherRm.name);
      };
      addFor(rA, rB);
      addFor(rB, rA);
    }
    for (const r of fl.rooms) {
      if (r.isExtension || r.type === 'open_terrace') continue;
      const isMerged = Boolean(r.mergeGroup && (mergedCounts.get(r.mergeGroup) || 0) > 1);
      const areaVal = isMerged ? mergedTotals.get(r.mergeGroup) : (r.areaSqFt || r.w * r.h);
      const isEW = cand.plotGeom.facing === 'east' || cand.plotGeom.facing === 'west';
      rooms.push({
        id: r.id,
        name: r.name,
        type: r.type,
        floor: fl.floorIndex,
        ...(Number.isFinite(r.bedroomNumber) ? { bedroomNumber: r.bedroomNumber } : {}),
        zone: env ? getVastuZoneForPoint(r.x + r.w / 2, r.y + r.h / 2, env) : '',
        frontageWidthFt: isEW ? r.h : r.w,
        plotDepthFt: isEW ? r.w : r.h,
        wFt: r.w,
        hFt: r.h,
        areaSqFt: Math.round(areaVal * 100) / 100,
        isMergedShape: isMerged,
        furniture: (r.furniture || []).map((f) => f.kind).filter(Boolean).slice(0, 6),
        windows: winMap.get(r.id) || [],
        doors: (doorMap.get(r.id) || []).slice(0, 6),
        adjacent: (adjMap.get(r.id) || []).slice(0, 8),
      });
    }
  }

  const allOptions = res.candidates.map((c, idx) => {
    const s = getSideSetbacks(c);
    const me = c.floors[0]?.connectivity?.mainEntrance;
    return {
      option: idx + 1,
      optionTag: c.optionTag || `Option ${idx + 1}`,
      strategyId: c.strategyId,
      strategyLabel: c.strategyLabel,
      score: c.scores?.overall,
      rearSetbackFt: c.plotGeom.setbacks.rear,
      sideLeftFt: s.left,
      sideRightFt: s.right,
      stairGapFt: getStairToCompoundGapFt(c.externalStair, c.plotGeom),
      mainEntranceSide: me?.side || c.plotGeom.facing,
      hasBackDoor: Boolean(c.floors[0]?.connectivity?.rearDoor),
      hasCornerBath: Boolean(c.rearCornerBath),
      hasAttachedBathBed2: c.floors[0].rooms.some((r) => r.id === 'f0_bath_bed2'),
    };
  });

  const meCur = cand.floors[0]?.connectivity?.mainEntrance;
  const entryRoom = meCur?.roomA ? cand.floors[0].rooms.find((r) => r.id === meCur.roomA) : null;
  const measure = measurePlan(cand);
  const plinthSqFt = measure.floors[0].enclosedSqFt;
  const builtUpSqFt = measure.floors.reduce((sum, f) => sum + f.enclosedSqFt, 0);

  return {
    feasible: true,
    planVersion: state.planVersion,
    candidateIndex: state.selectedCandidateIdx,
    totalCandidates: res.candidates.length,
    optionTag: cand.optionTag || '',
    strategyId: cand.strategyId,
    strategyLabel: cand.strategyLabel,
    plinthSqFt,
    builtUpSqFt,
    measure,
    input: { ...raw, unit: els.unit.value },
    scores: cand.scores,
    setbacks: {
      front: cand.plotGeom.setbacks.front,
      rear: cand.plotGeom.setbacks.rear,
      left: curSides.left,
      right: curSides.right,
    },
    mainEntrance: meCur ? {
      side: meCur.side,
      opensInto: entryRoom?.name || 'Living Hall',
      isSideEntry: Boolean(meCur.isSideEntry),
    } : null,
    f1Entry: (() => {
      const f1e = cand.floors[1]?.connectivity?.upperHouseEntryDoor;
      if (!f1e) return null;
      const f1Room = f1e.roomA ? cand.floors[1].rooms.find((r) => r.id === f1e.roomA) : null;
      return {
        side: f1e.side || null,
        opensInto: f1Room?.name || 'Family Lounge',
        fromTerrace: Boolean(f1e.isTerraceDoor),
      };
    })(),
    porticoSlab: cand.plotGeom?.frontCeilingSlab ? {
      frontOffsetFt: cand.plotGeom.frontCeilingSlab.slabFrontOffsetFt ?? 1.0,
      columnCount: cand.plotGeom.frontCeilingSlab.columns?.length || 0,
      f1TerraceAreaSqFt: Math.round(
        (cand.floors[1]?.rooms || [])
          .filter((r) => r.isFrontSlabTerrace)
          .reduce((s, r) => s + (r.areaSqFt || r.w * r.h), 0) * 100
      ) / 100 || Math.round(
        (cand.plotGeom.frontCeilingSlab.clearTerraceRects || [])
          .reduce((s, r) => s + r.w * r.h, 0) * 100
      ) / 100,
    } : null,
    parkingInfo: cand.parking ? {
      label: cand.parking.label,
      widthFt: cand.parking.bayUv.du,
      depthFt: cand.parking.bayUv.dv,
      areaSqFt: Math.round(cand.parking.bayUv.du * cand.parking.bayUv.dv),
    } : null,
    rearCornerBath: cand.rearCornerBath ? {
      name: `${cand.rearCornerBath.name} (EXT. BATH)`,
      corner: cand.rearCornerBath.corner,
      widthFt: cand.rearCornerBath.widthFt,
      depthFt: cand.rearCornerBath.depthFt,
      areaSqFt: cand.rearCornerBath.areaSqFt,
    } : null,
    stairInfo: cand.externalStair ? {
      positionLabel: cand.externalStair.positionLabel,
      attachSide: cand.externalStair.attachSide,
      stairWidthFt: cand.externalStair.stairWidthFt,
      stairDepthFt: cand.externalStair.stairDepthFt,
      stairToCompoundGapFt: getStairToCompoundGapFt(cand.externalStair, cand.plotGeom),
      principalAscentDir: cand.externalStair.stairInfo?.principalAscentDir || 'south',
    } : null,
    rooms,
    allOptions,
    deviations: (cand.deviations || []).slice(0, 8).map((d) => d.message),
  };
}

let drawing = 0;
/** Draw plans for the details in the form. False when something newer took their place meanwhile. */
async function runGeneration({ clearAiPrefs = false } = {}) {
  if (clearAiPrefs) state.activeAiPreferences = null;
  const mine = ++drawing;
  const before = state.planVersion;
  const input = readRawInput();
  const key = inputKey();
  showDrawing(true);
  let res;
  try {
    res = await makePlans(input);
  } catch (err) {
    if (mine === drawing) {
      showDrawing(false);
      toast('The plans could not be drawn. Please try again.', { bad: true });
    }
    console.error(err);
    return false;
  }
  if (mine !== drawing) return false;
  showDrawing(false);
  if (state.planVersion !== before) return false;
  state.drawnFrom = input;
  state.drawnInput = key;
  state.lastResult = res;
  state.selectedCandidateIdx = 0;
  state.selectedFloorIdx = 0;
  state.pickedRoom = null;
  state.planVersion += 1;
  showStale(inputKey() !== key);
  renderAll();
  aiAssistant?.notifyContextUpdated(state.planVersion);
  return true;
}

function showDrawing(on) {
  const button = document.getElementById('btnGenerate');
  button.setAttribute('aria-busy', String(on));
  button.disabled = on;
  els.canvasContainer.setAttribute('aria-busy', String(on));
  if (on && !state.lastResult) els.canvasContainer.innerHTML = '<p class="drawing-note" role="status">Drawing your plans…</p>';
}

/** What the drawn plans depend on, for noticing that the form has moved on since. */
function inputKey() {
  const { aiPreferences, ...raw } = readRawInput();
  const { w, l } = readPlotFeet(els);
  return JSON.stringify({ ...raw, unit: '', plotWidth: w.toFixed(1), plotLength: l.toFixed(1) });
}

function showStale(on) {
  els.staleNote.hidden = !on;
}

const isPhone = () => window.matchMedia('(max-width: 800px)').matches;

/** Plans change only when asked for; until then, say that they are for the earlier details. */
function onPlotEdited() {
  plotBoard.render();
  showStale(Boolean(state.lastResult) && inputKey() !== state.drawnInput);
}

function setView(view) {
  els.workspace.dataset.view = view;
  for (const b of els.viewTabs.querySelectorAll('button')) {
    b.setAttribute('aria-pressed', String(b.dataset.view === view));
  }
  if (view === 'plan' && state.lastResult?.feasible) fitToViewport();
  if (isPhone()) window.scrollTo(0, 0);
}

/** Highlight one room in both the drawing and the room list. */
function pickRoom(key) {
  state.pickedRoom = key && key !== state.pickedRoom ? key : null;
  paintPickedRoom();
}

function paintPickedRoom() {
  for (const n of document.querySelectorAll('.room-hit, .room-table tr[data-room]')) {
    n.classList.toggle('is-picked', Boolean(state.pickedRoom) && n.dataset.room === state.pickedRoom);
  }
}

function renderAll() {
  const res = state.lastResult;
  els.candidateTabs.innerHTML = '';
  els.floorTabs.innerHTML = '';

  if (!res) return;

  // Input validation / unimplemented building type
  if (res.validationErrors && res.validationErrors.length > 0) {
    els.planPrimaryActions.hidden = true;
    els.btnView3d.disabled = true;
    els.btnDownloadImage.hidden = true;
    els.btnDownloadPdf.hidden = true;
    if (viewer3d?.isOpen) viewer3d.close();
    const isUnimpl = res.validationErrors.some((e) => e.code.includes('NOT_IMPLEMENTED'));
    els.canvasContainer.innerHTML = `
      <div class="callout ${isUnimpl ? 'callout-warn' : 'callout-err'}">
        <strong>${isUnimpl ? 'This house type is not ready yet' : 'Check the plot details'}</strong>
        <ul>${res.validationErrors.map((e) => `<li>${escHtml(e.message)}</li>`).join('')}</ul>
      </div>`;
    els.inspector.innerHTML = `<h2>No plan yet</h2>
      <p class="muted">Correct the plot details, then draw the plans again.</p>`;
    return;
  }

  // Honest infeasibility handling (§22)
  if (!res.feasible || res.candidates.length === 0) {
    els.planPrimaryActions.hidden = true;
    els.btnView3d.disabled = true;
    els.btnDownloadImage.hidden = true;
    els.btnDownloadPdf.hidden = true;
    if (viewer3d?.isOpen) viewer3d.close();
    const inf = res.infeasibility;
    els.canvasContainer.innerHTML = `
      <div class="callout callout-err">
        <strong>This house does not fit on this plot</strong>
        <p>${escHtml(inf.summary)}</p>
        <p>What gets in the way:</p>
        <ul>${inf.conflicts.map((c) => `<li>${escHtml(c)}</li>`).join('')}</ul>
        <p>What you can change:</p>
        <ul>${inf.suggestions.map((s) => `<li>${escHtml(s)}</li>`).join('')}</ul>
      </div>`;
    els.inspector.innerHTML = `
      <h2>Space on this plot</h2>
      <dl class="facts">
        <div><dt>Usable width</dt><dd>${inf.diagnostics.maxInnerWidthFt} ft</dd></div>
        <div><dt>Usable depth</dt><dd>${inf.diagnostics.maxInnerDepthWithParkingFt} ft</dd></div>
        <div><dt>Usable area</dt><dd>${inf.diagnostics.usableGroundAreaSqFt} sq ft</dd></div>
        <div><dt>Area needed</dt><dd>about ${inf.diagnostics.estimatedMinGroundAreaSqFt} sq ft</dd></div>
      </dl>
      <p class="muted">Cramped plans that break the Vastu or size rules are never shown.</p>`;
    return;
  }

  const firstCand = res.candidates[state.selectedCandidateIdx] || res.candidates[0];
  const isMultiFloor = firstCand.floors.length > 1;
  els.planPrimaryActions.hidden = false;
  els.btnView3d.disabled = false;
  els.btnDownloadImage.hidden = isMultiFloor;
  els.btnDownloadImage.disabled = false;
  els.btnDownloadPdf.hidden = !isMultiFloor;
  els.btnDownloadPdf.disabled = false;
  const cand = firstCand;
  const floor = cand.floors[state.selectedFloorIdx] || cand.floors[0];
  const unit = els.unit.value;

  // Candidate tabs (clearly label Option 1 Balanced / Option 2 Spacious / Option 3 Open Yard!)
  res.candidates.forEach((c, idx) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `tab-btn${idx === state.selectedCandidateIdx ? ' active' : ''}`;
    b.setAttribute('aria-pressed', String(idx === state.selectedCandidateIdx));
    b.innerHTML = `<span>${escHtml(c.optionTag || `Option ${idx + 1}`)}</span><small title="Plan score out of 100">${c.scores.overall}</small>`;
    b.addEventListener('click', () => {
      state.selectedCandidateIdx = idx;
      state.selectedFloorIdx = Math.min(state.selectedFloorIdx, c.floors.length - 1);
      state.planVersion += 1;
      renderAll();
      aiAssistant?.notifyContextUpdated(state.planVersion);
      project.viewChanged();
    });
    els.candidateTabs.appendChild(b);
  });

  // Floor tabs
  cand.floors.forEach((fp, idx) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `tab-btn${idx === state.selectedFloorIdx ? ' active' : ''}`;
    b.setAttribute('aria-pressed', String(idx === state.selectedFloorIdx));
    b.textContent = fp.floorName.replace(/ Floor$/, '');
    b.addEventListener('click', () => {
      state.selectedFloorIdx = idx;
      renderAll();
      project.viewChanged();
    });
    els.floorTabs.appendChild(b);
  });

  // Render SVG
  const svg = renderFloorPlanSvg(cand, state.selectedFloorIdx, {
    unit,
    showFurniture: els.chkFurniture.checked,
    showDimensions: els.chkDimensions.checked,
    showVastuGrid: els.chkVastuGrid.checked,
    interactive: true,
  });
  els.canvasContainer.innerHTML = svg;
  fitToViewport();

  // Render inspector
  const sc = cand.scores;
  const geom = cand.plotGeom;
  const rows = [
    ['Vastu', sc.vastu],
    ['Moving between rooms', sc.connectivity],
    ['Furniture fits', sc.furnitureFit],
    ['Use of space', sc.spaceUtilization],
    ['Light and air', sc.ventilation],
    ['Privacy', sc.privacy],
    ...(isMultiFloor ? [['Floors line up', sc.multiFloorAlignment]] : []),
    ['Room sizes', sc.preferredDimensions],
  ];

  const parkingRow = floor.floorIndex === 0 && cand.parking
    ? `<tr>
        <td>${escHtml(cand.parking.label)}</td>
        <td>Front</td>
        <td>${escHtml(formatDims(cand.parking.bayUv.du, cand.parking.bayUv.dv, unit))}</td>
        <td>${escHtml(formatArea(cand.parking.bayUv.du * cand.parking.bayUv.dv, unit))}</td>
      </tr>`
    : '';
  const rearBathRow = floor.floorIndex === 0 && cand.rearCornerBath
    ? `<tr>
        <td>${escHtml(cand.rearCornerBath.name)}</td>
        <td>${escHtml(cand.rearCornerBath.corner)}</td>
        <td>${escHtml(formatDims(cand.rearCornerBath.widthFt, cand.rearCornerBath.depthFt, unit))}</td>
        <td>${escHtml(formatArea(cand.rearCornerBath.areaSqFt, unit))}</td>
      </tr>`
    : '';
  const stairGapFt = getStairToCompoundGapFt(cand.externalStair, geom);
  const stairRow = cand.externalStair
    ? `<tr>
        <td>Outside stairs</td>
        <td>${escHtml(cand.externalStair.attachSide.charAt(0).toUpperCase() + cand.externalStair.attachSide.slice(1))}</td>
        <td>${escHtml(formatDims(cand.externalStair.stairWidthFt, cand.externalStair.stairDepthFt, unit))}</td>
        <td>${escHtml(formatArea(cand.externalStair.areaSqFt, unit))}</td>
      </tr>`
    : '';
  // Aggregate seamless merged extension wings into their parent room's area,
  // and collapse all Open Terrace bays into ONE clean unified schedule row!
  const mergedTotals = new Map();
  const mergedCounts = new Map();
  for (const r of floor.rooms) {
    if (r.mergeGroup) {
      mergedTotals.set(r.mergeGroup, (mergedTotals.get(r.mergeGroup) || 0) + r.w * r.h);
      mergedCounts.set(r.mergeGroup, (mergedCounts.get(r.mergeGroup) || 0) + 1);
    }
  }
  const terraceGroups = new Map();
  for (const r of floor.rooms) {
    if (r.type !== 'open_terrace') continue;
    const key = r.mergeGroup || (r.name === 'Entry Balcony' ? 'entry_balcony' : r.name === 'Balcony' ? 'balcony' : 'open_terrace');
    if (!terraceGroups.has(key)) terraceGroups.set(key, []);
    terraceGroups.get(key).push(r);
  }
  const terraceRow = Array.from(terraceGroups.entries())
    .map(([key, list]) => {
      const label = list[0]?.name || (key === 'entry_balcony' ? 'Entry Balcony' : key === 'balcony' ? 'Balcony' : 'Open Terrace');
      const totalArea = list.reduce((s, r) => s + r.w * r.h, 0);
      const dimsTxt = list.length === 1 ? formatDims(list[0].w, list[0].h, unit) : 'Open';
      return `<tr data-room="${escHtml(list[0].mergeGroup || list[0].id)}">
        <td>${escHtml(label)}</td>
        <td></td>
        <td>${escHtml(dimsTxt)}</td>
        <td>${escHtml(formatArea(totalArea, unit))}</td>
      </tr>`;
    })
    .join('');
  const scheduleRows = floor.rooms
    .filter((r) => !r.isExtension && !['passage', 'open_terrace'].includes(r.type))
    .map((r) => {
      const zone = getVastuZoneForPoint(r.x + r.w / 2, r.y + r.h / 2, geom.innerRect);
      const isMerged = r.mergeGroup && (mergedCounts.get(r.mergeGroup) || 0) > 1;
      const areaVal = isMerged ? mergedTotals.get(r.mergeGroup) : r.w * r.h;
      const dimsTxt = isMerged ? 'Open shape' : formatDims(r.w, r.h, unit);
      return `<tr data-room="${escHtml(r.mergeGroup || r.id)}">
        <td>${escHtml(r.name)}</td>
        <td>${zone}</td>
        <td>${escHtml(dimsTxt)}</td>
        <td>${escHtml(formatArea(areaVal, unit))}</td>
      </tr>`;
    })
    .join('') + terraceRow + parkingRow + rearBathRow + stairRow;

  const devs = cand.deviations || [];
  const bldgDu = geom.frontWingUv
    ? Math.max(geom.outerUv.u + geom.outerUv.du, geom.frontWingUv.u + geom.frontWingUv.du) - Math.min(geom.outerUv.u, geom.frontWingUv.u)
    : geom.outerUv.du;
  const bldgDv = geom.frontWingUv
    ? Math.max(geom.outerUv.v + geom.outerUv.dv, geom.frontWingUv.v + geom.frontWingUv.dv) - Math.min(geom.outerUv.v, geom.frontWingUv.v)
    : (geom.frontWingRect ? geom.outerUv.dv + (geom.frontStepFt || 0) : geom.outerUv.dv);
  const plotSqFt = geom.plotWidth * geom.plotLength;
  const gap = geom.setbacks.cardinal;
  const facts = [
    ['Plot', formatDims(geom.plotWidth, geom.plotLength, unit)],
    ['Land', `${formatCents(plotSqFt)}, ${formatArea(plotSqFt, unit)}`],
    ['House', `${formatDims(bldgDu, bldgDv, unit)}${geom.frontWingRect ? ', L shape' : ''}`],
    ...['north', 'east', 'south', 'west'].map((d) => [
      `Open space, ${d}${d === geom.facing ? ' (road)' : ''}`, formatLength(gap[d], unit),
    ]),
    ...(Number.isFinite(stairGapFt) ? [['Stairs to compound wall', formatLength(stairGapFt, unit)]] : []),
  ];

  els.inspector.innerHTML = `
    <h2>${escHtml(floor.floorName)} rooms</h2>
    <p class="muted">Tap a room to find it on the plan.</p>
    <table class="room-table">
      <thead><tr><th>Room</th><th>Side</th><th>Size</th><th>Area</th></tr></thead>
      <tbody>${scheduleRows}</tbody>
    </table>

    <h2>Plot and house</h2>
    <dl class="facts">${facts.map(([k, v]) => `<div><dt>${escHtml(k)}</dt><dd>${escHtml(v)}</dd></div>`).join('')}</dl>

    <h2>Plan score <span class="score-total">${sc.overall}<small> of 100</small></span></h2>
    <p class="muted">${escHtml(sc.explanation)}</p>
    <div class="score-list">
      ${rows.map(([k, v]) => `<div class="score-row"><span>${k}</span><div class="bar"><span style="width:${v}%"></span></div><strong>${v}</strong></div>`).join('')}
    </div>
    ${devs.length > 0 ? `<h2>Worth knowing</h2>
      <ul class="deviation-list">${devs.slice(0, 8).map((d) => `<li>${escHtml(d.message)}</li>`).join('')}</ul>` : ''}
  `;
  paintPickedRoom();
}

function computeFitZoom() {
  const svgEl = els.canvasContainer.querySelector('svg');
  const vp = document.getElementById('canvasViewport');
  if (!svgEl || !vp) return 1;
  const vb = svgEl.viewBox?.baseVal;
  const natW = vb && vb.width > 0 ? vb.width : Number(svgEl.getAttribute('width')) || 800;
  const natH = vb && vb.height > 0 ? vb.height : Number(svgEl.getAttribute('height')) || 600;
  const pad = window.innerWidth <= 800 ? 12 : 28;
  const availW = Math.max(200, vp.clientWidth - pad);
  const availH = Math.max(200, vp.clientHeight - pad);
  return Math.max(0.25, Math.min(1.25, Math.floor(Math.min(availW / natW, availH / natH) * 100) / 100));
}

function fitToViewport() {
  state.zoom = computeFitZoom();
  applyZoom();
}

function applyZoom() {
  const svgEl = els.canvasContainer.querySelector('svg');
  if (svgEl) {
    const vb = svgEl.viewBox?.baseVal;
    const natW = vb && vb.width > 0 ? vb.width : Number(svgEl.getAttribute('width')) || 800;
    const natH = vb && vb.height > 0 ? vb.height : Number(svgEl.getAttribute('height')) || 600;
    svgEl.style.width = `${Math.round(natW * state.zoom)}px`;
    svgEl.style.height = `${Math.round(natH * state.zoom)}px`;
    svgEl.style.transform = 'none';
  }
  els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
}

async function downloadImage() {
  const cand = state.lastResult?.candidates?.[state.selectedCandidateIdx];
  if (!cand || cand.floors.length !== 1) return;
  const labelSpan = els.btnDownloadImage.querySelector('span');
  const prevText = labelSpan ? labelSpan.textContent : '';
  els.btnDownloadImage.disabled = true;
  if (labelSpan) labelSpan.textContent = 'Preparing…';
  try {
    const svg = renderFloorPlanSvg(cand, 0, {
      unit: els.unit.value,
      showFurniture: els.chkFurniture.checked,
      showDimensions: els.chkDimensions.checked,
      showVastuGrid: els.chkVastuGrid.checked,
    });
    const filename = `vastu-plan-${cand.input.facing}-${cand.input.plotWidth}x${cand.input.plotLength}-ground-floor.png`;
    await downloadFloorImagePng(svg, filename);
  } catch (err) {
    alert(`Could not download image: ${err.message || err}`);
  } finally {
    els.btnDownloadImage.disabled = false;
    if (labelSpan) labelSpan.textContent = prevText || 'Download Image';
  }
}

async function downloadPdf() {
  const cand = state.lastResult?.candidates?.[state.selectedCandidateIdx];
  if (!cand || cand.floors.length <= 1) return;
  const labelSpan = els.btnDownloadPdf.querySelector('span');
  const prevText = labelSpan ? labelSpan.textContent : '';
  els.btnDownloadPdf.disabled = true;
  if (labelSpan) labelSpan.textContent = 'Preparing…';
  try {
    const unit = els.unit.value;
    const svgs = cand.floors.map((_, idx) =>
      renderFloorPlanSvg(cand, idx, {
        unit,
        showFurniture: els.chkFurniture.checked,
        showDimensions: els.chkDimensions.checked,
        showVastuGrid: els.chkVastuGrid.checked,
      })
    );
    const floorsSlug = cand.input.floors.toLowerCase().replace(/\+/g, '-plus-');
    const filename = `vastu-plan-${cand.input.facing}-${cand.input.plotWidth}x${cand.input.plotLength}-${floorsSlug}-${cand.input.bhk}bhk.pdf`;
    await downloadMultiFloorPdf({ candidate: cand, unit, svgs, filename });
  } catch (err) {
    alert(`Could not download PDF: ${err.message || err}`);
  } finally {
    els.btnDownloadPdf.disabled = false;
    if (labelSpan) labelSpan.textContent = prevText || 'Download PDF';
  }
}

function getStairToCompoundGapFt(ext, geom) {
  if (!ext) return null;
  if (Number.isFinite(ext.stairToCompoundGapFt)) return ext.stairToCompoundGapFt;
  const r = ext.rect;
  if (!r || !geom) return null;
  if (ext.positionLabel === 'rear') {
    if (geom.facing === 'north') return Math.max(0, geom.plotH - (r.y + r.h));
    if (geom.facing === 'south') return Math.max(0, r.y);
    if (geom.facing === 'west') return Math.max(0, geom.plotW - (r.x + r.w));
    return Math.max(0, r.x);
  }
  if (geom.facing === 'north') return Math.max(0, r.y);
  if (geom.facing === 'south') return Math.max(0, geom.plotH - (r.y + r.h));
  if (geom.facing === 'west') return Math.max(0, r.x);
  return Math.max(0, geom.plotW - (r.x + r.w));
}

function escHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Event bindings
els.unit.addEventListener('change', () => {
  const next = els.unit.value;
  updateUnitHints(state.unit, next);
  state.unit = next;
  plotBoard.render();
  if (state.lastResult?.feasible) renderAll();
});

els.floors.addEventListener('change', () => {
  populateBhkDropdown(els.floors.value, els.bhk.value);
  refreshControls();
});

els.buildingType.addEventListener('change', () => {
  if (els.buildingType.value !== 'individual') {
    runGeneration({ clearAiPrefs: true });
  }
});

els.form.addEventListener('submit', (e) => {
  e.preventDefault();
  setView('plan');
  runGeneration({ clearAiPrefs: true }).then((drawn) => {
    if (!drawn) return;
    project.planDrawn(drawnPlan());
    setView('plan');
  });
});
// Registered after the handlers above, so the bedroom list is already up to date here.
els.form.addEventListener('input', onPlotEdited);
els.form.addEventListener('change', (e) => {
  if (e.target !== els.unit) onPlotEdited();
});
document.getElementById('btnRedraw').addEventListener('click', () => els.form.requestSubmit());

els.viewTabs.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) setView(b.dataset.view);
});

els.canvasContainer.addEventListener('click', (e) => {
  const hit = e.target.closest('.room-hit');
  if (hit) pickRoom(hit.dataset.room);
});
els.inspector.addEventListener('click', (e) => {
  const row = e.target.closest('tr[data-room]');
  if (!row) return;
  pickRoom(row.dataset.room);
  if (state.pickedRoom && isPhone()) setView('plan');
});

for (const chk of [els.chkFurniture, els.chkDimensions, els.chkVastuGrid]) {
  chk.addEventListener('change', () => {
    if (state.lastResult?.feasible) renderAll();
  });
}

els.btnZoomIn.addEventListener('click', () => {
  state.zoom = Math.min(2.2, Math.round((state.zoom + 0.15) * 100) / 100);
  applyZoom();
});
els.btnZoomOut.addEventListener('click', () => {
  state.zoom = Math.max(0.25, Math.round((state.zoom - 0.15) * 100) / 100);
  applyZoom();
});
els.btnZoomReset.addEventListener('click', () => {
  fitToViewport();
});
let refit = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(refit); // once per picture, however often the size changes
  refit = requestAnimationFrame(() => {
    if (state.lastResult?.feasible) fitToViewport();
  });
});
els.btnDownloadImage.addEventListener('click', downloadImage);
els.btnDownloadPdf.addEventListener('click', downloadPdf);
els.btnView3d.addEventListener('click', async () => {
  const cand = state.lastResult?.candidates?.[state.selectedCandidateIdx] || state.lastResult?.candidates?.[0];
  if (cand && state.lastResult?.feasible) {
    els.btnView3d.disabled = true;
    els.btnView3d.setAttribute('aria-busy', 'true');
    try {
      await openIn3d(cand);
    } catch {
      toast('The 3D view could not be loaded. Check your connection and try again.', { bad: true });
    }
    els.btnView3d.removeAttribute('aria-busy');
    els.btnView3d.disabled = !state.lastResult?.feasible;
  }
});

function applyUpdatedPlanFromAi(result, updatedInput) {
  if (!result?.feasible || !result?.candidates?.length) return;
  if (state.lastResult?.feasible) {
    state.aiUndoStack.push({
      result: state.lastResult,
      rawInput: readRawInput(),
      selectedCandidateIdx: state.selectedCandidateIdx,
      selectedFloorIdx: state.selectedFloorIdx,
      aiPreferences: state.activeAiPreferences,
    });
    if (state.aiUndoStack.length > 10) state.aiUndoStack.shift();
  }
  state.activeAiPreferences = updatedInput?.aiPreferences || null;
  syncFormFromInput(updatedInput);
  state.lastResult = result;
  state.drawnFrom = readRawInput();
  state.selectedCandidateIdx = 0;
  state.selectedFloorIdx = 0;
  state.planVersion += 1;
  renderAll();
  project.planDrawn(drawnPlan());
  if (viewer3d?.isOpen) {
    const cand = result.candidates[0];
    if (cand) openIn3d(cand);
  }
}

function undoLastAiPlan() {
  const prev = state.aiUndoStack.pop();
  if (!prev) return false;
  state.activeAiPreferences = prev.aiPreferences || null;
  syncFormFromInput(prev.rawInput);
  state.lastResult = prev.result;
  state.drawnFrom = readRawInput();
  state.selectedCandidateIdx = prev.selectedCandidateIdx ?? 0;
  state.selectedFloorIdx = prev.selectedFloorIdx ?? 0;
  state.planVersion += 1;
  renderAll();
  project.planDrawn(drawnPlan());
  if (viewer3d?.isOpen) {
    const cand = prev.result?.candidates?.[state.selectedCandidateIdx];
    if (cand) openIn3d(cand);
  }
  return true;
}

const refreshers = [
  segmentSelect(els.floors, { label: 'How many floors?' }),
  segmentSelect(els.bhk, { label: 'Bedrooms in the whole house', text: (o) => o.value }),
  segmentSelect(els.parking, { label: 'Parking' }),
];
function refreshControls() {
  for (const refresh of refreshers) refresh();
  plotBoard.render();
}

const aiAssistant = initAiAssistant({
  getPlanContext: buildCompactPlanContext,
  getCurrentInput: readRawInput,
  applyUpdatedPlan: applyUpdatedPlanFromAi,
  canUndo: () => state.aiUndoStack.length > 0,
  undoLastPlan: undoLastAiPlan,
});

/** The plan is saved first, so that the house is noted against the right version of the project. */
async function openIn3d(cand) {
  const plan = state.lastResult;
  const wasOpen = Boolean(viewer3d?.isOpen);
  const [viewer, projectId] = await Promise.all([loadViewer(), project.projectForModel(drawnPlan()).catch(() => null)]);
  viewer.projectId = projectId;
  // Not if another plan was drawn, or the 3D view was closed, while it was being saved.
  if (state.lastResult === plan && viewer.isOpen === wasOpen) viewer.open(cand, els.unit.value);
}

const drawnPlan = () => ({ input: state.drawnFrom, result: state.lastResult });

/** Put a saved plan back exactly as it was drawn, without drawing it again. */
function restorePlan(plan) {
  state.activeAiPreferences = plan.input.aiPreferences || null;
  syncFormFromInput(plan.input);
  state.drawnFrom = plan.input;
  state.lastResult = plan.result;
  state.selectedCandidateIdx = Math.min(plan.option || 0, plan.result.candidates.length - 1);
  state.selectedFloorIdx = Math.min(plan.floor || 0, plan.result.candidates[state.selectedCandidateIdx].floors.length - 1);
  state.pickedRoom = null;
  state.aiUndoStack = [];
  state.planVersion += 1;
  renderAll();
  aiAssistant.notifyContextUpdated(state.planVersion);
}

const project = initProjectSession({
  getView: () => ({ option: state.selectedCandidateIdx, floor: state.selectedFloorIdx }),
  restore: restorePlan,
});

populateBhkDropdown(els.floors.value);
refreshControls();
plotBoard.render();
els.workspace.inert = true; // nothing can be drawn over a project that is still opening
const saved = await project.start();
els.workspace.inert = false;
if (saved) {
  restorePlan(saved);
  setView('plan');
} else {
  await runGeneration({ clearAiPrefs: true });
}
(window.requestIdleCallback || ((f) => setTimeout(f, 1200)))(() => loadViewer().catch(() => {}), { timeout: 4000 });
