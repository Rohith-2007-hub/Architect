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
  RENTAL_PLOT_LIMITS,
  RENTAL_FLOOR_NAMES,
  RENTAL_MAX_UNITS_PER_FLOOR,
  UNIT_TYPE_SPECS,
  buildDefaultRentalFloors,
  getUnitPalette,
} from '../engine/floorPlanEngine.js';
import { getVastuZoneForPoint } from '../engine/directionMapper.js';
import { renderFloorPlanSvg } from '../renderer/svgPlanRenderer.js';
import { Viewer3DModal } from '../viewer3d/viewerUI.js';
import { downloadFloorImagePng, downloadMultiFloorPdf } from './exportUtils.js';
import { initPipelinePanel } from './pipelinePanel.js';

const viewer3d = new Viewer3DModal();

const state = {
  lastResult: null,
  selectedCandidateIdx: 0,
  selectedFloorIdx: 0,
  zoom: 1,
  unit: 'ft',
  rentalFloorConfigs: buildDefaultRentalFloors(2, 2),
};

const els = {
  form: document.getElementById('planForm'),
  unit: document.getElementById('unitSelect'),
  plotWidth: document.getElementById('plotWidth'),
  plotLength: document.getElementById('plotLength'),
  widthHint: document.getElementById('widthHint'),
  lengthHint: document.getElementById('lengthHint'),
  buildingType: document.getElementById('buildingType'),
  individualProgramFields: document.getElementById('individualProgramFields'),
  individualOptionalSection: document.getElementById('individualOptionalSection'),
  rentalConfigSection: document.getElementById('rentalConfigSection'),
  rentalFloors: document.getElementById('rentalFloors'),
  rentalUnitsPerFloor: document.getElementById('rentalUnitsPerFloor'),
  rentalTotalUnits: document.getElementById('rentalTotalUnits'),
  rentalEntranceConfig: document.getElementById('rentalEntranceConfig'),
  rentalStairConfig: document.getElementById('rentalStairConfig'),
  rentalDefaultUnitType: document.getElementById('rentalDefaultUnitType'),
  rentalHasLift: document.getElementById('rentalHasLift'),
  rentalOpenSpace: document.getElementById('rentalOpenSpace'),
  rentalWantBalcony: document.getElementById('rentalWantBalcony'),
  rentalWantUtility: document.getElementById('rentalWantUtility'),
  rentalPreferAttachedBath: document.getElementById('rentalPreferAttachedBath'),
  rentalWantCommonTerrace: document.getElementById('rentalWantCommonTerrace'),
  rentalSeparateMeters: document.getElementById('rentalSeparateMeters'),
  rentalUnitsEditor: document.getElementById('rentalUnitsEditor'),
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
  } else if (floorKey === 'G' && allowed.includes(2)) {
    els.bhk.value = '2';
  } else {
    els.bhk.value = String(allowed[0]);
  }
}

function updateUnitHints(prevUnit, nextUnit) {
  if (prevUnit !== nextUnit) {
    const wFt = toFeet(Number(els.plotWidth.value) || 35, prevUnit);
    const lFt = toFeet(Number(els.plotLength.value) || 55, prevUnit);
    els.plotWidth.value = fromFeet(wFt, nextUnit).toFixed(nextUnit === 'ft' ? 0 : 2);
    els.plotLength.value = fromFeet(lFt, nextUnit).toFixed(nextUnit === 'ft' ? 0 : 2);
  }

  const limits = els.buildingType.value === 'rental' ? RENTAL_PLOT_LIMITS : PLOT_LIMITS;
  const uLabel = nextUnit === 'm' ? 'm' : nextUnit === 'yd' ? 'yd' : 'ft';
  const minW = fromFeet(limits.minWidth, nextUnit).toFixed(nextUnit === 'ft' ? 0 : 1);
  const maxW = fromFeet(limits.maxWidth, nextUnit).toFixed(nextUnit === 'ft' ? 0 : 1);
  const minL = fromFeet(limits.minLength, nextUnit).toFixed(nextUnit === 'ft' ? 0 : 1);
  const maxL = fromFeet(limits.maxLength, nextUnit).toFixed(nextUnit === 'ft' ? 0 : 1);
  els.widthHint.textContent = `(${minW}–${maxW} ${uLabel})`;
  els.lengthHint.textContent = `(${minL}–${maxL} ${uLabel})`;
}

function updateRentalTotalUnitsDisplay() {
  const total = state.rentalFloorConfigs.reduce((sum, fl) => sum + fl.units.length, 0);
  if (els.rentalTotalUnits) els.rentalTotalUnits.value = String(total);
}

function syncRentalFloorCount(newCount) {
  const count = Math.max(1, Math.min(5, Number(newCount) || 2));
  const defUpf = Math.max(1, Math.min(RENTAL_MAX_UNITS_PER_FLOOR, Number(els.rentalUnitsPerFloor.value) || 2));
  const defType = els.rentalDefaultUnitType?.value || '1bhk';
  const next = [];
  for (let i = 0; i < count; i++) {
    if (state.rentalFloorConfigs[i]) {
      next.push(state.rentalFloorConfigs[i]);
    } else {
      next.push({
        floorIndex: i,
        floorName: RENTAL_FLOOR_NAMES[i] || `Floor ${i + 1}`,
        units: Array.from({ length: defUpf }, () => ({ unitType: defType })),
      });
    }
  }
  state.rentalFloorConfigs = next;
  renderRentalUnitsEditor();
}

function applyRentalUnitsPerFloor(newUpf) {
  const upf = Math.max(1, Math.min(RENTAL_MAX_UNITS_PER_FLOOR, Number(newUpf) || 2));
  const defType = els.rentalDefaultUnitType?.value || '1bhk';
  state.rentalFloorConfigs = state.rentalFloorConfigs.map((fl) => {
    const nextUnits = [];
    for (let u = 0; u < upf; u++) {
      nextUnits.push(fl.units[u] || { unitType: fl.units[0]?.unitType || defType });
    }
    return { ...fl, units: nextUnits };
  });
  renderRentalUnitsEditor();
}

function applyRentalDefaultUnitType(newType) {
  const type = UNIT_TYPE_SPECS[newType] ? newType : '1bhk';
  state.rentalFloorConfigs = state.rentalFloorConfigs.map((fl) => ({
    ...fl,
    units: fl.units.map(() => ({ unitType: type })),
  }));
  renderRentalUnitsEditor();
}

function renderRentalUnitsEditor() {
  if (!els.rentalUnitsEditor) return;
  const typeKeys = Object.keys(UNIT_TYPE_SPECS);
  els.rentalUnitsEditor.innerHTML = '';

  state.rentalFloorConfigs.forEach((fl, fIdx) => {
    const card = document.createElement('div');
    card.className = 'rental-floor-card';

    const head = document.createElement('div');
    head.className = 'rental-floor-head';
    const title = document.createElement('strong');
    title.textContent = fl.floorName;
    const countSel = document.createElement('select');
    countSel.setAttribute('aria-label', `${fl.floorName} unit count`);
    for (let n = 1; n <= RENTAL_MAX_UNITS_PER_FLOOR; n++) {
      const opt = document.createElement('option');
      opt.value = String(n);
      opt.textContent = `${n} Unit${n > 1 ? 's' : ''}`;
      if (n === fl.units.length) opt.selected = true;
      countSel.appendChild(opt);
    }
    countSel.addEventListener('change', () => {
      const n = Number(countSel.value);
      const nextUnits = [];
      for (let u = 0; u < n; u++) {
        nextUnits.push(fl.units[u] || { unitType: fl.units[0]?.unitType || '1bhk' });
      }
      state.rentalFloorConfigs[fIdx] = { ...fl, units: nextUnits };
      renderRentalUnitsEditor();
    });
    head.appendChild(title);
    head.appendChild(countSel);
    card.appendChild(head);

    fl.units.forEach((uObj, uIdx) => {
      const pal = getUnitPalette(uIdx);
      const row = document.createElement('div');
      row.className = 'rental-unit-row';

      const dot = document.createElement('span');
      dot.className = 'unit-color-dot';
      dot.style.background = pal.border;

      const lbl = document.createElement('span');
      lbl.textContent = `Unit ${uIdx + 1}`;
      lbl.style.fontWeight = '600';
      lbl.style.fontSize = '11.5px';

      const sel = document.createElement('select');
      sel.setAttribute('aria-label', `${fl.floorName} Unit ${uIdx + 1} type`);
      for (const tk of typeKeys) {
        const opt = document.createElement('option');
        opt.value = tk;
        opt.textContent = UNIT_TYPE_SPECS[tk].label;
        if (tk === uObj.unitType) opt.selected = true;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        state.rentalFloorConfigs[fIdx].units[uIdx] = { unitType: sel.value };
      });

      row.appendChild(dot);
      row.appendChild(lbl);
      row.appendChild(sel);
      card.appendChild(row);
    });

    els.rentalUnitsEditor.appendChild(card);
  });

  updateRentalTotalUnitsDisplay();
}

function updateBuildingTypeUi() {
  const isRental = els.buildingType.value === 'rental';
  if (els.individualProgramFields) els.individualProgramFields.hidden = isRental;
  if (els.individualOptionalSection) els.individualOptionalSection.hidden = isRental;
  if (els.rentalConfigSection) els.rentalConfigSection.hidden = !isRental;
  if (isRental) {
    renderRentalUnitsEditor();
  }
  updateUnitHints(state.unit, els.unit.value);
}

function readRawInput() {
  const facing = document.querySelector('input[name="facing"]:checked')?.value || 'east';
  const buildingType = els.buildingType.value;
  if (buildingType === 'rental') {
    return {
      unit: els.unit.value,
      plotWidth: Number(els.plotWidth.value),
      plotLength: Number(els.plotLength.value),
      facing,
      buildingType: 'rental',
      parking: els.parking.value,
      rentalFloors: Number(els.rentalFloors.value),
      unitsPerFloor: Number(els.rentalUnitsPerFloor.value),
      totalUnits: state.rentalFloorConfigs.reduce((s, fl) => s + fl.units.length, 0),
      stairConfig: els.rentalStairConfig.value,
      entranceConfig: els.rentalEntranceConfig.value,
      hasLift: els.rentalHasLift?.value === 'yes',
      openSpaceMode: els.rentalOpenSpace?.value || 'standard',
      wantBalcony: els.rentalWantBalcony ? els.rentalWantBalcony.checked : true,
      wantUtility: els.rentalWantUtility ? els.rentalWantUtility.checked : true,
      preferAttachedBath: els.rentalPreferAttachedBath ? els.rentalPreferAttachedBath.checked : true,
      wantCommonTerrace: els.rentalWantCommonTerrace ? els.rentalWantCommonTerrace.checked : true,
      separateMeters: els.rentalSeparateMeters ? els.rentalSeparateMeters.checked : true,
      rentalFloorConfigs: state.rentalFloorConfigs.map((fl) => ({
        floorIndex: fl.floorIndex,
        floorName: fl.floorName,
        units: fl.units.map((u) => ({ unitType: u.unitType })),
      })),
    };
  }
  return {
    unit: els.unit.value,
    plotWidth: Number(els.plotWidth.value),
    plotLength: Number(els.plotLength.value),
    facing,
    buildingType,
    floors: els.floors.value,
    bhk: Number(els.bhk.value),
    parking: els.parking.value,
    hasPooja: els.hasPooja.checked,
    hasDrawing: els.hasDrawing.checked,
  };
}

function runGeneration() {
  const res = generateFloorPlans(readRawInput());
  state.lastResult = res;
  state.selectedCandidateIdx = 0;
  state.selectedFloorIdx = 0;
  renderAll();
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
  const isRentalCand = firstCand.buildingType === 'rental';
  els.planPrimaryActions.hidden = false;
  els.btnView3d.disabled = false;
  els.btnView3d.title = 'Open interactive 3D model';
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
      renderAll();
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
  const scheduleRows = isRentalCand && Array.isArray(floor.units)
    ? floor.units.map((u) => {
        const pal = u.palette || getUnitPalette(u.unitIndex);
        const header = `<tr class="unit-group-row"><td colspan="4"><span class="unit-color-dot" style="background:${pal.border};margin-right:6px;"></span>${escHtml(u.unitLabel)} · ${escHtml(u.typeLabel)} (${escHtml(formatArea(u.carpetAreaSqFt, unit))})</td></tr>`;
        const uRows = u.rooms.map((r) => {
          const zone = getVastuZoneForPoint(r.x + r.w / 2, r.y + r.h / 2, geom.innerRect);
          return `<tr>
            <td>${escHtml(r.name)}</td>
            <td><strong>${zone}</strong></td>
            <td>${escHtml(formatDims(r.w, r.h, unit))}</td>
            <td>${escHtml(formatArea(r.w * r.h, unit))}</td>
          </tr>`;
        }).join('');
        return header + uRows;
      }).join('') + floor.rooms.filter((r) => r.isCommon).map((r) => {
        const zone = getVastuZoneForPoint(r.x + r.w / 2, r.y + r.h / 2, geom.innerRect);
        return `<tr>
          <td>${escHtml(r.name)}</td>
          <td><strong>${zone}</strong></td>
          <td>${escHtml(formatDims(r.w, r.h, unit))}</td>
          <td>${escHtml(formatArea(r.w * r.h, unit))}</td>
        </tr>`;
      }).join('') + parkingRow + stairRow
    : floor.rooms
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
    ${isRentalCand ? `<div class="form-note" style="margin:0 0 8px;"><strong>Provisions:</strong> ${cand.input.hasLift ? 'Lift shaft aligned across floors · ' : ''}${cand.input.wantCommonTerrace ? 'Common roof terrace · ' : ''}${cand.input.separateMeters ? 'Separate elec/water meters per unit · ' : ''}Building-code &amp; structural approval required separately.</div>` : ''}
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
  const availW = Math.max(240, vp.clientWidth - 40);
  const availH = Math.max(240, vp.clientHeight - 40);
  return Math.max(0.35, Math.min(1.25, Math.floor(Math.min(availW / natW, availH / natH) * 100) / 100));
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
    const typeSlug = cand.buildingType === 'rental'
      ? `rental-${cand.input.totalUnits}units`
      : `${cand.input.bhk}bhk`;
    const filename = `vastu-plan-${cand.input.facing}-${cand.input.plotWidth}x${cand.input.plotLength}-${floorsSlug}-${typeSlug}.pdf`;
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
  updateBuildingTypeUi();
  if (els.buildingType.value === 'individual') {
    runGeneration();
  } else if (els.buildingType.value === 'rental') {
    runGeneration();
  } else {
    runGeneration();
  }
});

if (els.rentalFloors) {
  els.rentalFloors.addEventListener('change', () => {
    syncRentalFloorCount(els.rentalFloors.value);
  });
}
if (els.rentalUnitsPerFloor) {
  els.rentalUnitsPerFloor.addEventListener('change', () => {
    applyRentalUnitsPerFloor(els.rentalUnitsPerFloor.value);
  });
}
if (els.rentalDefaultUnitType) {
  els.rentalDefaultUnitType.addEventListener('change', () => {
    applyRentalDefaultUnitType(els.rentalDefaultUnitType.value);
  });
}

els.form.addEventListener('submit', (e) => {
  e.preventDefault();
  runGeneration();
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
  state.zoom = Math.max(0.45, Math.round((state.zoom - 0.15) * 100) / 100);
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

// Initialize default dropdowns and auto-generate initial preview!
populateBhkDropdown(els.floors.value);
updateBuildingTypeUi();
runGeneration();

// Initialize optional GenPlan-inspired Python pipeline panel (non-blocking)
initPipelinePanel({
  getActiveCandidate: () => state.lastResult?.candidates?.[state.selectedCandidateIdx] || state.lastResult?.candidates?.[0] || null,
  applyParsedInput: (eng) => {
    if (!eng) return;
    if (eng.unit && els.unit) {
      els.unit.value = eng.unit;
      state.unit = eng.unit;
    }
    if (eng.plotWidth && els.plotWidth) els.plotWidth.value = eng.plotWidth;
    if (eng.plotLength && els.plotLength) els.plotLength.value = eng.plotLength;
    if (eng.facing) {
      const radio = document.querySelector(`input[name="facing"][value="${eng.facing}"]`);
      if (radio) radio.checked = true;
    }
    if (eng.buildingType && els.buildingType) {
      els.buildingType.value = eng.buildingType;
      updateBuildingTypeUi();
    }
    if (eng.floors && els.floors && eng.buildingType === 'individual') {
      els.floors.value = eng.floors;
      populateBhkDropdown(eng.floors, eng.bhk);
    }
    if (eng.parking && els.parking) els.parking.value = eng.parking;
    if (els.hasPooja) els.hasPooja.checked = Boolean(eng.hasPooja);
    if (els.hasDrawing) els.hasDrawing.checked = Boolean(eng.hasDrawing);
    runGeneration();
  },
});
