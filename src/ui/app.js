/**
 * Studio UI Controller — strictly separated from generation engine & SVG renderer.
 */

import {
  generateFloorPlans,
  getAllowedBhks,
  toFeet,
  fromFeet,
  formatDims,
  formatArea,
  formatLength,
  PLOT_LIMITS,
} from '../engine/floorPlanEngine.js';
import { getVastuZoneForPoint } from '../engine/directionMapper.js';
import { renderFloorPlanSvg } from '../renderer/svgPlanRenderer.js';
import { Viewer3DModal } from '../viewer3d/viewerUI.js';
import { downloadFloorImagePng, downloadMultiFloorPdf } from './exportUtils.js';
import { initAiAssistant } from './aiAssistant.js';

const viewer3d = new Viewer3DModal();

const state = {
  lastResult: null,
  selectedCandidateIdx: 0,
  selectedFloorIdx: 0,
  zoom: 1,
  unit: 'ft',
  planVersion: 0,
  activeAiPreferences: null,
  aiUndoStack: [],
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
};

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
  els.plotWidth.value = fromFeet(wFt, nextUnit).toFixed(nextUnit === 'ft' ? 0 : 2);
  els.plotLength.value = fromFeet(lFt, nextUnit).toFixed(nextUnit === 'ft' ? 0 : 2);

  const uLabel = nextUnit === 'm' ? 'm' : nextUnit === 'yd' ? 'yd' : 'ft';
  const minW = fromFeet(PLOT_LIMITS.minWidth, nextUnit).toFixed(nextUnit === 'ft' ? 0 : 1);
  const maxW = fromFeet(PLOT_LIMITS.maxWidth, nextUnit).toFixed(nextUnit === 'ft' ? 0 : 1);
  const minL = fromFeet(PLOT_LIMITS.minLength, nextUnit).toFixed(nextUnit === 'ft' ? 0 : 1);
  const maxL = fromFeet(PLOT_LIMITS.maxLength, nextUnit).toFixed(nextUnit === 'ft' ? 0 : 1);
  els.widthHint.textContent = `(${minW}–${maxW} ${uLabel})`;
  els.lengthHint.textContent = `(${minL}–${maxL} ${uLabel})`;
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
  const envRect = cand.plotGeom?.outerRect;
  const plinthSqFt = envRect ? Math.round(envRect.w * envRect.h) : null;
  const roomAreaSum = cand.floors.reduce(
    (sum, fl) => sum + fl.rooms.filter((r) => !r.isExtension && r.type !== 'open_terrace').reduce((rs, r) => rs + r.w * r.h, 0),
    0
  );
  const builtUpSqFt = Math.round(
    plinthSqFt
      ? Math.max(roomAreaSum * 1.15, plinthSqFt * (cand.floors.length === 1 ? 1.0 : cand.floors.length * 0.72))
      : roomAreaSum * 1.15
  );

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

function runGeneration({ clearAiPrefs = false } = {}) {
  if (clearAiPrefs) state.activeAiPreferences = null;
  const res = generateFloorPlans(readRawInput());
  state.lastResult = res;
  state.selectedCandidateIdx = 0;
  state.selectedFloorIdx = 0;
  state.planVersion += 1;
  renderAll();
  aiAssistant?.notifyContextUpdated(state.planVersion);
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
    if (viewer3d.isOpen) viewer3d.close();
    const isUnimpl = res.validationErrors.some((e) => e.code.includes('NOT_IMPLEMENTED'));
    els.canvasContainer.innerHTML = `
      <div class="callout ${isUnimpl ? 'callout-warn' : 'callout-err'}">
        <strong>${isUnimpl ? 'Building Type Pending Implementation' : 'Invalid Input Parameters'}</strong>
        <ul>${res.validationErrors.map((e) => `<li>${escHtml(e.message)}</li>`).join('')}</ul>
      </div>`;
    els.inspector.innerHTML = `<span class="badge ${isUnimpl ? 'badge-warn' : 'badge-err'}">${isUnimpl ? 'Not Implemented' : 'Input Error'}</span>
      <p class="form-note">Adjust inputs on the left and regenerate.</p>`;
    return;
  }

  // Honest infeasibility handling (§22)
  if (!res.feasible || res.candidates.length === 0) {
    els.planPrimaryActions.hidden = true;
    els.btnView3d.disabled = true;
    els.btnDownloadImage.hidden = true;
    els.btnDownloadPdf.hidden = true;
    if (viewer3d.isOpen) viewer3d.close();
    const inf = res.infeasibility;
    els.canvasContainer.innerHTML = `
      <div class="callout callout-err">
        <strong>Layout Infeasible Under Current Constraints</strong>
        <p>${escHtml(inf.summary)}</p>
        <p><strong>Identified Conflicts:</strong></p>
        <ul>${inf.conflicts.map((c) => `<li>${escHtml(c)}</li>`).join('')}</ul>
        <p><strong>Suggested Practical Relaxations:</strong></p>
        <ul>${inf.suggestions.map((s) => `<li>${escHtml(s)}</li>`).join('')}</ul>
      </div>`;
    els.inspector.innerHTML = `
      <span class="badge badge-err">No Valid Plan Produced</span>
      <div class="section-title">Diagnostics</div>
      <div class="kv-grid">
        <div class="kv-card"><small>Usable Width</small><strong>${inf.diagnostics.maxInnerWidthFt} ft</strong></div>
        <div class="kv-card"><small>Usable Depth</small><strong>${inf.diagnostics.maxInnerDepthWithParkingFt} ft</strong></div>
        <div class="kv-card"><small>Usable Area</small><strong>${inf.diagnostics.usableGroundAreaSqFt} sq ft</strong></div>
        <div class="kv-card"><small>Est. Minimum</small><strong>${inf.diagnostics.estimatedMinGroundAreaSqFt} sq ft</strong></div>
      </div>
      <p class="form-note">The engine refuses to display an invalid or cramped plan that breaks hard rules.</p>`;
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
    b.textContent = c.optionTag
      ? `Option ${idx + 1} · ${c.optionTag} (${c.scores.overall})`
      : `Option ${idx + 1} (${c.scores.overall})`;
    b.addEventListener('click', () => {
      state.selectedCandidateIdx = idx;
      state.selectedFloorIdx = Math.min(state.selectedFloorIdx, c.floors.length - 1);
      state.planVersion += 1;
      renderAll();
      aiAssistant?.notifyContextUpdated(state.planVersion);
    });
    els.candidateTabs.appendChild(b);
  });

  // Floor tabs
  cand.floors.forEach((fp, idx) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `tab-btn${idx === state.selectedFloorIdx ? ' active' : ''}`;
    b.textContent = fp.floorName;
    b.addEventListener('click', () => {
      state.selectedFloorIdx = idx;
      renderAll();
    });
    els.floorTabs.appendChild(b);
  });

  // Render SVG
  const svg = renderFloorPlanSvg(cand, state.selectedFloorIdx, {
    unit,
    showFurniture: els.chkFurniture.checked,
    showDimensions: els.chkDimensions.checked,
    showVastuGrid: els.chkVastuGrid.checked,
  });
  els.canvasContainer.innerHTML = svg;
  fitToViewport();

  // Render inspector
  const sc = cand.scores;
  const geom = cand.plotGeom;
  const rows = [
    ['Vastu Rules', sc.vastu],
    ['Connectivity', sc.connectivity],
    ['Furniture Fit', sc.furnitureFit],
    ['Space Use', sc.spaceUtilization],
    ['Ventilation', sc.ventilation],
    ['Privacy', sc.privacy],
    ['Multi-Floor', sc.multiFloorAlignment],
    ['Width Profile', sc.preferredDimensions],
  ];

  const parkingRow = floor.floorIndex === 0 && cand.parking
    ? `<tr>
        <td>${escHtml(cand.parking.label)}</td>
        <td><strong>FRONT</strong></td>
        <td>${escHtml(formatDims(cand.parking.bayUv.du, cand.parking.bayUv.dv, unit))}</td>
        <td>${escHtml(formatArea(cand.parking.bayUv.du * cand.parking.bayUv.dv, unit))}</td>
      </tr>`
    : '';
  const rearBathRow = floor.floorIndex === 0 && cand.rearCornerBath
    ? `<tr>
        <td>${escHtml(cand.rearCornerBath.name)}</td>
        <td><strong>${escHtml(cand.rearCornerBath.corner)}</strong></td>
        <td>${escHtml(formatDims(cand.rearCornerBath.widthFt, cand.rearCornerBath.depthFt, unit))}</td>
        <td>${escHtml(formatArea(cand.rearCornerBath.areaSqFt, unit))}</td>
      </tr>`
    : '';
  const stairGapFt = getStairToCompoundGapFt(cand.externalStair, geom);
  const stairRow = cand.externalStair
    ? `<tr>
        <td>Ext. Staircase (${escHtml(cand.externalStair.positionLabel)}${Number.isFinite(stairGapFt) ? ` · Gap ${escHtml(formatLength(stairGapFt, unit))}` : ''})</td>
        <td><strong>${escHtml(cand.externalStair.attachSide.toUpperCase())}</strong></td>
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
      const dimsTxt = list.length === 1 ? formatDims(list[0].w, list[0].h, unit) : 'Open Deck';
      return `<tr>
        <td>${escHtml(label)}</td>
        <td><strong>—</strong></td>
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
      const dimsTxt = isMerged ? 'L/Open shape' : formatDims(r.w, r.h, unit);
      return `<tr>
        <td>${escHtml(r.name)}</td>
        <td><strong>${zone}</strong></td>
        <td>${escHtml(dimsTxt)}</td>
        <td>${escHtml(formatArea(areaVal, unit))}</td>
      </tr>`;
    })
    .join('') + terraceRow + parkingRow + rearBathRow + stairRow;

  const devs = cand.deviations || [];
  els.inspector.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
      <span class="badge badge-ok">✓ All Hard Rules Passed</span>
      <small style="color:#64748b">${res.totalValid} valid / ${res.totalEvaluated} tested</small>
    </div>
    <div class="score-hero">
      <div>
        <div style="font-size:11px;font-weight:700;color:#1e3a8a;text-transform:uppercase">Overall Score</div>
        <div style="font-size:11px;color:#334155;margin-top:2px;">${escHtml(sc.explanation)}</div>
      </div>
      <strong>${sc.overall}</strong>
    </div>
    <div class="score-list">
      ${rows.map(([k, v]) => `<div class="score-row"><span>${k}</span><div class="bar"><span style="width:${v}%"></span></div><strong>${v}</strong></div>`).join('')}
    </div>
    <div class="section-title">Envelope &amp; Setbacks</div>
    <div class="kv-grid">
      <div class="kv-card"><small>Plot Size</small><strong>${formatDims(geom.plotWidth, geom.plotLength, unit)}</strong></div>
      ${(() => {
        const bldgDu = geom.frontWingUv
          ? Math.max(geom.outerUv.u + geom.outerUv.du, geom.frontWingUv.u + geom.frontWingUv.du) - Math.min(geom.outerUv.u, geom.frontWingUv.u)
          : geom.outerUv.du;
        const bldgDv = geom.frontWingUv
          ? Math.max(geom.outerUv.v + geom.outerUv.dv, geom.frontWingUv.v + geom.frontWingUv.dv) - Math.min(geom.outerUv.v, geom.frontWingUv.v)
          : (geom.frontWingRect ? geom.outerUv.dv + (geom.frontStepFt || 0) : geom.outerUv.dv);
        return `<div class="kv-card"><small>Built Plinth</small><strong>${formatDims(bldgDu, bldgDv, unit)}${geom.frontWingRect ? ' (L)' : ''}</strong></div>`;
      })()}
      <div class="kv-card"><small>Front / Rear</small><strong>${formatLength(geom.setbacks.front, unit)} / ${formatLength(geom.setbacks.rear, unit)}</strong></div>
      ${(() => {
        // Match viewer-facing left / right order shown on the SVG canvas!
        const lrMap = {
          south: { l: 'west', r: 'east' },
          north: { l: 'east', r: 'west' },
          east:  { l: 'south', r: 'north' },
          west:  { l: 'north', r: 'south' },
        };
        const { l, r } = lrMap[geom.facing] || lrMap.south;
        const c = geom.setbacks.cardinal;
        return `<div class="kv-card"><small>Left (${l[0].toUpperCase()}) / Right (${r[0].toUpperCase()})</small><strong>${formatLength(c[l], unit)} / ${formatLength(c[r], unit)}</strong></div>`;
      })()}
      ${Number.isFinite(stairGapFt) ? `<div class="kv-card"><small>Stair–Wall Gap</small><strong>${formatLength(stairGapFt, unit)}${cand.externalStair.positionLabel === 'rear' ? ' (Rear)' : ''}</strong></div>` : ''}
      ${geom.frontCeilingSlab ? `<div class="kv-card"><small>Portico Ceiling Slab</small><strong>${formatLength(geom.frontCeilingSlab.slabFrontOffsetFt ?? 1.0, unit)} from compound</strong></div>` : ''}
      <div class="kv-card"><small>Plinth Shape</small><strong>${geom.frontWingRect ? `L-Shape (+${formatLength(geom.frontStepFt || (geom.frontWingUv?.dv ?? 0), unit)})` : 'Rectangular'}</strong></div>
    </div>
    <div class="section-title">${escHtml(floor.floorName)} Schedule</div>
    <table class="schedule-table">
      <thead><tr><th>Room</th><th>Zone</th><th>Clear Dims</th><th>Area</th></tr></thead>
      <tbody>${scheduleRows}</tbody>
    </table>
    ${devs.length > 0 ? `<div class="section-title">Soft-Rule Deviations (${devs.length})</div>
      <ul class="deviation-list">${devs.slice(0, 8).map((d) => `<li>${escHtml(d.message)}</li>`).join('')}</ul>` : ''}
  `;
}

function computeFitZoom() {
  const svgEl = els.canvasContainer.querySelector('svg');
  const vp = document.getElementById('canvasViewport');
  if (!svgEl || !vp) return 1;
  const vb = svgEl.viewBox?.baseVal;
  const natW = vb && vb.width > 0 ? vb.width : Number(svgEl.getAttribute('width')) || 800;
  const natH = vb && vb.height > 0 ? vb.height : Number(svgEl.getAttribute('height')) || 600;
  const pad = window.innerWidth <= 640 ? 18 : 40;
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
  if (labelSpan) labelSpan.textContent = 'Preparing Image...';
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
  if (labelSpan) labelSpan.textContent = 'Preparing PDF...';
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
  if (state.lastResult?.feasible) renderAll();
});

els.floors.addEventListener('change', () => {
  populateBhkDropdown(els.floors.value, els.bhk.value);
});

els.buildingType.addEventListener('change', () => {
  if (els.buildingType.value !== 'individual') {
    runGeneration({ clearAiPrefs: true });
  }
});

els.form.addEventListener('submit', (e) => {
  e.preventDefault();
  runGeneration({ clearAiPrefs: true });
  if (window.innerWidth <= 800) {
    document.querySelector('.stage')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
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
window.addEventListener('resize', () => {
  if (state.lastResult?.feasible) fitToViewport();
});
els.btnDownloadImage.addEventListener('click', downloadImage);
els.btnDownloadPdf.addEventListener('click', downloadPdf);
els.btnView3d.addEventListener('click', () => {
  const cand = state.lastResult?.candidates?.[state.selectedCandidateIdx] || state.lastResult?.candidates?.[0];
  if (cand && state.lastResult?.feasible) {
    viewer3d.open(cand, els.unit.value);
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
  state.selectedCandidateIdx = 0;
  state.selectedFloorIdx = 0;
  state.planVersion += 1;
  renderAll();
  if (viewer3d.isOpen) {
    const cand = result.candidates[0];
    if (cand) viewer3d.open(cand, els.unit.value);
  }
}

function undoLastAiPlan() {
  const prev = state.aiUndoStack.pop();
  if (!prev) return false;
  state.activeAiPreferences = prev.aiPreferences || null;
  syncFormFromInput(prev.rawInput);
  state.lastResult = prev.result;
  state.selectedCandidateIdx = prev.selectedCandidateIdx ?? 0;
  state.selectedFloorIdx = prev.selectedFloorIdx ?? 0;
  state.planVersion += 1;
  renderAll();
  if (viewer3d.isOpen) {
    const cand = prev.result?.candidates?.[state.selectedCandidateIdx];
    if (cand) viewer3d.open(cand, els.unit.value);
  }
  return true;
}

const aiAssistant = initAiAssistant({
  getPlanContext: buildCompactPlanContext,
  getCurrentInput: readRawInput,
  applyUpdatedPlan: applyUpdatedPlanFromAi,
  canUndo: () => state.aiUndoStack.length > 0,
  undoLastPlan: undoLastAiPlan,
});

// Initialize default dropdowns and auto-generate initial preview!
populateBhkDropdown(els.floors.value);
runGeneration({ clearAiPrefs: true });
