/**
 * Spatial Layout Solver (Stage G) — Clean Zero-Foyer / Zero-Filler Edition.
 *
 * Key guarantees by construction:
 *   1. ZERO room overlaps & ZERO unexplained interior gaps (exact T = 0.375 ft walls).
 *   2. Individual houses (G, G+1, AND G+2) ALWAYS place the staircase OUTSIDE,
 *      attached flush to the main outer wall (11–13 ft width × 8–10 ft depth).
 *   3. NO separate Entry Foyer room anywhere:
 *        - When separate Drawing Room is disabled -> Main Entrance opens into Living Hall.
 *        - When separate Drawing Room is enabled  -> Main Entrance opens into Drawing Room.
 *   4. NO fake NE Gallery / NE Sit-Out / Pooja Lobby / Veranda / Service Bay / Upper Lobby boxes:
 *      space goes straight into bigger Bedrooms, slightly bigger Bathrooms, big Living Hall,
 *      Dining/Utility, or generous rear backyard (backspace)!
 *   5. True cardinal Vastu placement for ALL 4 facings (never blind rotation!).
 */

import { WALL_CONFIG, PLOT_LIMITS } from './config/widthProfiles.js';
import { PARKING_CONFIG } from './config/floorBhkConfig.js';
import { roundFt, clamp, rectsOverlapArea } from './config/units.js';
import { buildPlotGeometry } from './plotGeometry.js';
import { getRoomWidthRange, applyWidthBias, allocateStripWidths } from './roomWidthManager.js';
import { allocateChainDepths } from './roomDepthSolver.js';
import { buildParkingLayout } from './parkingManager.js';
import { buildExternalStaircase } from './staircaseManager.js';
import { oppositeCardinal, worldToUvRect } from './directionMapper.js';

const T = WALL_CONFIG.internal;   // 0.375 ft
const EXT = WALL_CONFIG.external; // 0.75 ft
let _activeAiPrefs = null;

function biasSpec(s, floorIdx = 0) {
  if (!_activeAiPrefs?.roomSizeBias) return s;
  const biased = applyWidthBias(s, s.type, _activeAiPrefs, s.roomId || null, floorIdx);
  return _activeAiPrefs ? { ...biased, options: { ...s.options, aiPreferences: _activeAiPrefs } } : s;
}

function sliceSpan(start, total, sizes) {
  const out = [];
  let cur = start;
  for (let i = 0; i < sizes.length; i++) {
    const isLast = i === sizes.length - 1;
    const sz = isLast ? roundFt((start + total) - cur, 3) : roundFt(sizes[i], 3);
    out.push({ start: roundFt(cur, 3), size: sz });
    cur += sz + T;
  }
  return out;
}

function solveAxis(totalSpan, specs, isDepthAxis = false, floorIdx = 0) {
  const normalized = specs.map((s) => {
    const b = biasSpec(s, floorIdx);
    return {
      ...b,
      min: roundFt(b.min, 3),
      preferred: roundFt(b.preferred, 3),
      max: roundFt(b.max, 3),
    };
  });
  const res = isDepthAxis
    ? allocateChainDepths(normalized.map((s) => ({ type: s.type || 'custom', depthRange: s, flex: s.flex, options: s.options })), totalSpan, T)
    : allocateStripWidths(normalized, totalSpan, T);
  if (!res.ok) return null;
  const values = isDepthAxis ? res.depths : res.widths;
  if (res.surplus > 0.08) return null;
  return values;
}

function solveAxisFlex(totalSpan, specs, floorIdx = 0) {
  const biasedSpecs = specs.map((s) => biasSpec(s, floorIdx));
  const walls = T * Math.max(0, biasedSpecs.length - 1);
  const avail = totalSpan - walls;
  const sumMin = biasedSpecs.reduce((a, s) => a + s.min, 0);
  if (avail < sumMin - 0.05) return null;
  const sumMax = biasedSpecs.reduce((a, s) => a + s.max, 0);
  if (avail <= sumMax + 0.05) {
    const res = allocateStripWidths(biasedSpecs, totalSpan, T);
    if (res.ok && res.surplus <= 0.05) return res.widths;
  }
  const boosted = biasedSpecs.map((s) => ({ ...s, max: s.noBoost ? s.max : roundFt(s.max * 1.35, 2) }));
  const sumBoost = boosted.reduce((a, s) => a + s.max, 0);
  if (avail > sumBoost + 0.05) return null;
  const res2 = allocateStripWidths(boosted, totalSpan, T);
  return res2.ok && res2.surplus <= 0.05 ? res2.widths : null;
}

function mkRoom(req, x, y, w, h, extra = {}) {
  return {
    id: req.id,
    name: req.name,
    type: req.type,
    floor: req.floor,
    x: roundFt(x, 3),
    y: roundFt(y, 3),
    w: roundFt(w, 3),
    h: roundFt(h, 3),
    areaSqFt: roundFt(w * h, 2),
    isBedroom: Boolean(req.isBedroom),
    bedroomNumber: req.bedroomNumber || null,
    attachedTo: req.attachedTo || null,
    vastuKey: req.vastuKey || null,
    mustExternalWall: Boolean(req.mustExternalWall),
    requiresVentilation: Boolean(req.requiresVentilation),
    widthRange: req.widthRange || null,
    furniture: [],
    ...extra,
  };
}

/** Seamless open wing merged visually & logically into an adjacent parent room (no dummy lobby/gallery!). */
function mkMergedWing(parentId, parentType, parentName, mergeGroup, floorIdx, idx, x, y, w, h) {
  return {
    id: `${parentId}_wing_${idx}`,
    name: parentName,
    type: parentType,
    floor: floorIdx,
    x: roundFt(x, 3),
    y: roundFt(y, 3),
    w: roundFt(w, 3),
    h: roundFt(h, 3),
    areaSqFt: roundFt(w * h, 2),
    isBedroom: false,
    isExtension: true,
    mergeGroup,
    furniture: [],
  };
}

function mkPassage(floorIdx, idx, x, y, w, h, label = 'Passage') {
  return {
    id: `f${floorIdx}_passage_${idx}`,
    name: label,
    type: 'passage',
    floor: floorIdx,
    x: roundFt(x, 3),
    y: roundFt(y, 3),
    w: roundFt(w, 3),
    h: roundFt(h, 3),
    areaSqFt: roundFt(w * h, 2),
    isBedroom: false,
    furniture: [],
  };
}

function mkTerrace(floorIdx, idx, x, y, w, h, label = 'Open Terrace') {
  return {
    id: `f${floorIdx}_terrace_${idx}`,
    name: label,
    type: 'open_terrace',
    floor: floorIdx,
    x: roundFt(x, 3),
    y: roundFt(y, 3),
    w: roundFt(w, 3),
    h: roundFt(h, 3),
    areaSqFt: roundFt(w * h, 2),
    isBedroom: false,
    mergeGroup: 'open_terrace',
    furniture: [],
  };
}

/**
 * Place slightly larger, well-proportioned West-wall baths (Common Bath + Attached Bath
 * touching Master directly!) + compact Passage spine (never tunnel baths > 9 ft!).
 */
function placeWestBathsWithPassage(rooms, r, x, y, w, h, masterIsBelow = true, pIdxRef = { n: 1 }, floorIdx = 0) {
  const wantBed2Bath = _activeAiPrefs?.preferBathBed2 === true && Boolean(r.bathBed2) && floorIdx === 0 && masterIsBelow;
  if (wantBed2Bath && h >= 13.75 && r.bathCommon && r.bathMaster) {
    const thirdH = roundFt((h - 2 * T) / 3, 3);
    const maxBathW3 = Math.min(8.5, roundFt(thirdH * 2.05, 3));
    const maxAvailBathW3 = roundFt(w - 3.0 - T, 3);
    if (thirdH >= 4.25 && maxAvailBathW3 >= 4.25) {
      const bathW3 = roundFt(clamp(Math.min(maxAvailBathW3, 8.25), 4.25, Math.min(maxAvailBathW3, maxBathW3)), 3);
      const passW3 = roundFt(w - bathW3 - T, 3);
      if (passW3 >= 2.95 && Math.max(bathW3, thirdH) / Math.min(bathW3, thirdH) <= 2.15) {
        rooms.push(mkRoom(r.bathBed2, x, y, bathW3, thirdH));
        rooms.push(mkRoom(r.bathCommon, x, roundFt(y + thirdH + T, 3), bathW3, thirdH));
        rooms.push(mkRoom(r.bathMaster, x, roundFt(y + 2 * (thirdH + T), 3), bathW3, roundFt(h - 2 * (thirdH + T), 3)));
        rooms.push(mkPassage(floorIdx, pIdxRef.n++, roundFt(x + bathW3 + T, 3), y, passW3, h));
        return true;
      }
    }
  }

  const halfH = roundFt((h - T) / 2, 3);
  if (halfH < 4.25 || halfH > 9.0) return false;
  // Generous comfortable bathroom width up to 8.5 ft (capped <= 2.05× height)
  const maxBathW = Math.min(8.5, roundFt(halfH * 2.05, 3));
  const minPassW = 3.0;
  const maxAvailBathW = roundFt(w - minPassW - T, 3);
  if (maxAvailBathW < 4.25) return false;
  const bathW = roundFt(clamp(Math.min(maxAvailBathW, 8.25), 4.25, Math.min(maxAvailBathW, maxBathW)), 3);
  const passW = roundFt(w - bathW - T, 3);
  if (passW < 2.95) return false;
  if (Math.max(bathW, halfH) / Math.min(bathW, halfH) > 2.15) return false;

  const topBath = wantBed2Bath ? r.bathBed2 : r.bathCommon;
  if (masterIsBelow) {
    rooms.push(mkRoom(topBath, x, y, bathW, halfH));
    rooms.push(mkRoom(r.bathMaster, x, roundFt(y + halfH + T, 3), bathW, roundFt(h - halfH - T, 3)));
  } else {
    rooms.push(mkRoom(r.bathMaster, x, y, bathW, halfH));
    rooms.push(mkRoom(r.bathCommon, x, roundFt(y + halfH + T, 3), bathW, roundFt(h - halfH - T, 3)));
  }
  rooms.push(mkPassage(floorIdx, pIdxRef.n++, roundFt(x + bathW + T, 3), y, passW, h));
  return true;
}

/**
 * Carve Pooja strictly in the NE corner vertex inside (cellX, cellY, cellW, cellH),
 * capped to §8 width profile (4–6/7/8 ft × 4–5.5 ft). Remaining area merges SEAMLESSLY
 * into Living Hall (zero fake "NE Gallery", "NE Sit-Out", or "Pooja Lobby" rooms!).
 */
function placeNePoojaWithLiving(rooms, poojaReq, livingReq, cellX, cellY, cellW, cellH, plotWidth, wIdxRef, mergeParent = 'living') {
  const pRng = getRoomWidthRange('pooja', plotWidth);
  const pW = roundFt(clamp(pRng.preferred, 4.0, Math.min(pRng.max, cellW)), 3);
  const pH = roundFt(clamp(5.0, 4.0, Math.min(5.5, cellH)), 3);

  const remW = roundFt(cellW - pW - T, 3);
  const remH = roundFt(cellH - pH - T, 3);

  const pType = mergeParent === 'dining' ? 'dining' : 'living';
  const pName = mergeParent === 'dining' ? 'Dining Area' : livingReq.name;
  const pId = mergeParent === 'dining' ? 'f0_dining' : livingReq.id;
  const mg = mergeParent === 'dining' ? 'dining' : 'living';

  if (remW < 2.0 && remH < 3.0) {
    rooms.push(mkRoom(poojaReq, cellX, cellY, cellW, cellH));
    return true;
  }
  if (remH >= 3.0 && remW < 2.0) {
    rooms.push(mkRoom(poojaReq, cellX, cellY, cellW, pH));
    rooms.push(mkMergedWing(pId, pType, pName, mg, 0, wIdxRef.n++, cellX, roundFt(cellY + pH + T, 3), cellW, remH));
    return true;
  }
  if (remW >= 2.0 && remH < 3.0) {
    rooms.push(mkMergedWing(pId, pType, pName, mg, 0, wIdxRef.n++, cellX, cellY, remW, cellH));
    rooms.push(mkRoom(poojaReq, roundFt(cellX + remW + T, 3), cellY, pW, cellH));
    return true;
  }
  // Both remW >= 2 and remH >= 3: absorb L-shaped remainder seamlessly into Living Hall (or Dining)!
  rooms.push(mkMergedWing(pId, pType, pName, mg, 0, wIdxRef.n++, cellX, cellY, remW, pH));
  rooms.push(mkRoom(poojaReq, roundFt(cellX + remW + T, 3), cellY, pW, pH));
  rooms.push(mkMergedWing(pId, pType, pName, mg, 0, wIdxRef.n++, cellX, roundFt(cellY + pH + T, 3), cellW, remH));
  return true;
}

/**
 * Build an exterior Corner Backyard Washroom flush inside a non-NE rear compound corner
 * for Option 1 (3–5 ft rear) and Option 3 (<= 9 ft rear). NEVER floats in middle of a gap!
 */
function buildRearCornerBath(geom, presetId) {
  if (_activeAiPrefs?.disableRearBath) return null;
  const rear = geom.setbacks.rear;
  if (rear < 3.0 || presetId === 'spacious') return null;

  const { plotW, plotH, facing } = geom;
  const wallPad = 0.5; // flush inside compound walls
  const isWide = rear >= 6.0;
  const spanAlongRear = isWide ? 5.5 : 4.5;
  const depthFromRear = isWide ? roundFt(Math.min(4.75, rear - 1.0), 2) : roundFt(Math.max(2.75, rear - 0.5), 2);
  if (depthFromRear < 2.75) return null;

  // Pick a rear corner that is NEVER NE (Pooja):
  //   west-facing (rear = East)  -> SE corner (behind Kitchen!)
  //   east-facing (rear = West)  -> SW corner
  //   north-facing (rear = South)-> SW corner
  //   south-facing (rear = North)-> NW corner
  let rect;
  let doorSide;
  let cornerLabel;
  if (facing === 'west') {
    rect = { x: roundFt(plotW - wallPad - depthFromRear, 3), y: roundFt(plotH - wallPad - spanAlongRear, 3), w: depthFromRear, h: spanAlongRear };
    doorSide = 'north'; // opens along rear yard toward Back Door!
    cornerLabel = 'SE';
  } else if (facing === 'east') {
    rect = { x: wallPad, y: roundFt(plotH - wallPad - spanAlongRear, 3), w: depthFromRear, h: spanAlongRear };
    doorSide = 'north';
    cornerLabel = 'SW';
  } else if (facing === 'north') {
    rect = { x: wallPad, y: roundFt(plotH - wallPad - depthFromRear, 3), w: spanAlongRear, h: depthFromRear };
    doorSide = 'east';
    cornerLabel = 'SW';
  } else {
    rect = { x: wallPad, y: wallPad, w: spanAlongRear, h: depthFromRear };
    doorSide = 'east';
    cornerLabel = 'NW';
  }

  return {
    id: 'rear_corner_bath',
    name: 'Backyard Corner Bath',
    corner: cornerLabel,
    doorSide,
    rect,
    widthFt: roundFt(spanAlongRear, 2),
    depthFt: roundFt(depthFromRear, 2),
    areaSqFt: roundFt(spanAlongRear * depthFromRear, 1),
  };
}

/**
 * Build candidate plot envelopes paired with valid attached external staircases (11–13 × 8–10 ft).
 *
 * Enforces ALL civil-engineering rules:
 *   - Wide Vastu side setback: >= 3.5 ft on North (East/West), East (left on North, right on South),
 *     expanding up to 6.0 ft on Option 3 ('wide_yard') based on plot width!
 *   - Stair-to-compound gap <= 5.0 ft ALWAYS on front staircases (snug 0.5–1.5 ft on bike,
 *     4.5–5.0 ft on single/two-car using 10 ft stair depth!).
 *   - 3 distinct rear yard presets (rear ALWAYS <= 9.0 ft):
 *       'balanced'  (Option 1): 3.5–4.5 ft rear + Back Door + Rear Corner Bath
 *       'spacious'  (Option 2): 2.0 ft rear (no back door, max interior space)
 *       'wide_yard' (Option 3): 7.0–9.0 ft rear + 3.5–6.0 ft wide side + Back Door + Rear Corner Bath
 */
function buildEnvelopeStairCandidates(input) {
  const { plotWidth, plotLength, facing, parking, bedroomDistribution, hasDrawing } = input;
  const pSpec = PARKING_CONFIG[parking];
  const minSide = PLOT_LIMITS.minSideSetback; // 2.0 ft on South/West side
  const isNS = facing === 'north' || facing === 'south';
  const isEW = !isNS;

  // Stair depth rule:
  //   - Plots with plotLength < 60 ft: strictly <= 7.5 ft depth (creating L-shape front wing on Option 1 & 2!)
  //     Try 11.0 ft width first on tight plots so L-wing doesn't squeeze SE Kitchen below 8.0 ft!
  //   - Plots with plotLength >= 60 ft: 9.0–10.0 ft depth.
  const stairDims = plotLength < 60
    ? [{ w: 11.0, d: 7.5 }, { w: 12.0, d: 7.5 }, { w: 13.0, d: 7.5 }]
    : (isNS
        ? [{ w: 13.0, d: 10.0 }, { w: 12.0, d: 10.0 }, { w: 11.0, d: 10.0 }, { w: 12.0, d: 9.5 }]
        : [{ w: 13.0, d: 10.0 }, { w: 12.0, d: 10.0 }, { w: 11.0, d: 10.0 }, { w: 12.0, d: 9.0 }]);

  const frontBaseMin = Math.max(pSpec.bayMinDepth, 4.5);
  const numGroundBeds = bedroomDistribution[0];
  const bigProgram = hasDrawing || numGroundBeds === 3;
  const minInnerWNeeded = facing === 'west' ? 22.0 : 26.5;

  // Wide side setback target (North for E/W, East = sideU1 for N/S!)
  const wideOnU0 = isEW; // getCardinalSides: E/W sideU0='north'; N/S sideU1='east'
  const wideSideOpt3 = plotWidth >= 50 ? 6.0 : plotWidth >= 43 ? 5.0 : plotWidth >= 36 ? 4.5 : 3.5;

  const rearPresets = [
    { id: 'balanced',  rearTarget: 4.0, widePref: 3.5,          allowFallbackWide: true },
    { id: 'spacious',  rearTarget: 2.0, widePref: 3.5,          allowFallbackWide: true },
    { id: 'wide_yard', rearTarget: 9.0, widePref: wideSideOpt3, allowFallbackWide: true },
  ];

  // For East/West-facing plots, place external staircase on the SOUTH end ONLY
  // (RIGHT side for West-facing, LEFT side for East-facing — climbing toward South!).
  // For North/South-facing plots, Option 3 L-shape places stair on 'start' (West) so East stays wide & open for parking.
  const frontEnds = isEW ? ['end'] : ['start', 'end'];

  const configs = [];
  const seen = new Set();

  for (const sDim of stairDims) {
    // Allow front bay depth up to parking bay needs; per-preset loop enforces:
    //   - Option 1 (Balanced) & Option 2 (Spacious): gap strictly >= 2.0 ft (target 2.0 ft via L-wing!)
    //   - Option 3 (Open Yard): gap strictly 4.0–6.0 ft (scaled by plotLength!)
    const baseFronts = [
      roundFt(Math.max(frontBaseMin, sDim.d + 2.0), 2),
      roundFt(Math.max(frontBaseMin, Math.min(Math.max(frontBaseMin, pSpec.bayPrefDepth), sDim.d + 6.0)), 2),
      roundFt(Math.max(frontBaseMin, sDim.d + (plotLength >= 62 ? 5.5 : 4.5)), 2),
      roundFt(Math.max(frontBaseMin, sDim.d + 4.0), 2),
    ];
    const frontTargets = new Set(baseFronts);

    for (const front of frontTargets) {
    for (const preset of rearPresets) {
      const gapTargetMin = preset.id === 'wide_yard' ? 4.0 : 2.0;
      const gapTargetMax = preset.id === 'wide_yard' ? 6.0 : 2.0;
      if (front - sDim.d < gapTargetMin - 0.02) continue;
      // Scale rear gracefully on shorter plots while never exceeding 9.0 ft!
      const maxAllowRear = Math.min(9.0, roundFt(plotLength - front - 2 * EXT - (bigProgram ? 28.0 : 26.0), 2));
      const rearTargets = [];
      if (preset.id === 'spacious') {
        rearTargets.push(2.0);
      } else if (preset.id === 'balanced') {
        if (maxAllowRear >= 4.0) rearTargets.push(4.0);
        else if (maxAllowRear >= 3.0) rearTargets.push(roundFt(maxAllowRear, 2));
      } else {
        if (maxAllowRear >= 9.0) {
          rearTargets.push(9.0);
        } else if (maxAllowRear >= 6.0) {
          rearTargets.push(roundFt(maxAllowRear, 2));
          if (maxAllowRear >= 7.0) rearTargets.push(6.0);
        }
      }

      for (const rear of rearTargets) {
        const innerD = roundFt(plotLength - front - rear - 2 * EXT, 2);
        if (innerD < 19.0) continue;

        // Compute side setbacks: wideSide on North/East (>= 3.5 ft up to 6 ft when fits), 2 ft opposite.
        // Try wide side first; allow narrower fallback only when plot width strictly needs it.
        const sideOpts = [];
        for (const wSideRaw of [preset.widePref, 3.5, 2.5, 2.0]) {
          const wSide = roundFt(Math.max(2.0, wSideRaw), 2);
          if (wSide > preset.widePref + 0.01) continue;
          const availInnerW = plotWidth - wSide - minSide - 2 * EXT;
          if (availInnerW < 18.0) continue;
          if (sideOpts.some((s) => Math.abs(s.wSide - wSide) < 0.1)) continue;
          sideOpts.push({ wSide, opp: minSide });
        }
        if (sideOpts.length === 0) {
          sideOpts.push({ wSide: minSide, opp: minSide });
        }

        for (const so of sideOpts) {
          const sideU0 = wideOnU0 ? so.wSide : so.opp;
          const sideU1 = wideOnU0 ? so.opp : so.wSide;

          // Enforce front stair-to-compound gap rule:
          //   - Option 1 ('balanced') & Option 2 ('spacious'): gap strictly 2.0 ft (step house forward into L-shape!)
          //   - Option 3 ('wide_yard'): gap strictly 4.0–6.0 ft (never drops below 4.0 ft!)
          const rawGap = roundFt(front - sDim.d, 2);
          // Step forward an L-shape front wing whenever rawGap exceeds gapTargetMax (2 ft Opt 1&2, 6 ft Opt 3)
          // across ALL 4 facings (including East SE Kitchen shifted flush to wing outer wall, depth <= 7.5 ft!).
          const wingCandidates = [];
          if (rawGap > gapTargetMax + 0.02 && sDim.w >= 11.0) {
            const stepFt = roundFt(rawGap - gapTargetMax, 2);
            // Allow L-shape wing on West-facing (Master Bed!) AND North/South-facing to widen past stair width
            // when plot width allows, so bedrooms get >= 10.5–13.5 ft clear width instead of 9.5 ft!
            const minParkW = parking === 'two_car' ? 17.5 : parking === 'single_car' ? 10.0 : 6.0;
            const maxWingDu = roundFt(Math.max(sDim.w, plotWidth - sideU0 - sideU1 - minParkW - 3.5), 2);
            const targetWingDu = facing === 'west'
              ? clamp(14.5, sDim.w, maxWingDu)
              : (isEW ? sDim.w : clamp(13.0, sDim.w, maxWingDu));
            const wingDu = roundFt(targetWingDu, 2);
            const wingU = isEW
              ? roundFt(plotWidth - sideU1 - wingDu, 3)
              : sideU0;
            if (wingU >= sideU0 - 1e-4 && wingU + wingDu <= plotWidth - sideU1 + 1e-4) {
              wingCandidates.push({ u: wingU, du: wingDu, stepFt });
            } else {
              wingCandidates.push(null);
            }
          } else {
            wingCandidates.push(null);
            if (preset.id === 'wide_yard' && parking !== 'bike' && facing !== 'east' && sDim.w >= 11.0) {
              const maxStep = Math.min(4.0, roundFt(front - sDim.d - 4.0, 2));
              if (maxStep >= 1.5) {
                const stepFt = roundFt(clamp(front - sDim.d - 4.5, 1.5, maxStep), 2);
                const minParkW = parking === 'two_car' ? 17.5 : 10.0;
                const maxWingDu = facing === 'east'
                  ? sDim.w
                  : roundFt(Math.max(sDim.w, plotWidth - sideU0 - sideU1 - minParkW - 3.5), 2);
                const wingDu = roundFt(
                  facing === 'west'
                    ? clamp(14.5, sDim.w, maxWingDu)
                    : (facing === 'east' ? sDim.w : clamp(13.0, sDim.w, maxWingDu)),
                  2
                );
                const wingU = facing === 'west'
                  ? roundFt(plotWidth - sideU1 - wingDu, 3)
                  : sideU0;
                if (wingU >= sideU0 - 1e-4 && wingU + wingDu <= plotWidth - sideU1 + 1e-4) {
                  wingCandidates.unshift({ u: wingU, du: wingDu, stepFt });
                }
              }
            }
          }

          for (const wingSpec of wingCandidates) {
            const geom = buildPlotGeometry(input, { front, rear, sideU0, sideU1 }, null, wingSpec);
            if (!geom.envelopeValid) continue;

            const attachSide = facing;
            const outer = geom.outerRect;
            const wallStart = (attachSide === 'north' || attachSide === 'south') ? outer.x : outer.y;
            const wallLen = (attachSide === 'north' || attachSide === 'south') ? outer.w : outer.h;
            if (wallLen < sDim.w + 3.6) continue;

            // When L-wing is active, lock stair to the wing side ('end' for E/W, 'start' for N/S).
            const endsToTry = geom.frontWingRect ? [isEW ? 'end' : 'start'] : frontEnds;

            for (const end of endsToTry) {
              const pos = end === 'start' ? wallStart : roundFt(wallStart + wallLen - sDim.w, 3);
              const extStair = buildExternalStaircase(geom, attachSide, pos, sDim.w, sDim.d, 'front');
              const stairUv = worldToUvRect(extStair.rect, plotWidth, plotLength, facing);
              const parkRes = buildParkingLayout(geom, parking, 'auto', null, stairUv);
              if (!parkRes.ok) continue;
              if (geom.frontWingRect && rectsOverlapArea(parkRes.layout.bayRect, geom.frontWingRect) > 0.02) continue;

              const key = `F|${preset.id}|${wingSpec ? `L${wingSpec.stepFt}x${wingSpec.du}` : 'R'}|${sideU0}|${sideU1}|${front}|${rear}|${sDim.w}x${sDim.d}|${end}`;
              if (seen.has(key)) continue;
              seen.add(key);
              const rearCornerBath = buildRearCornerBath(geom, preset.id);
              configs.push({ geom, extStair, parking: parkRes.layout, stairPos: 'front', presetId: preset.id, rearCornerBath });
            }
          }
        }
      }
    }
    }
  }

  // Rear fallback when narrow front + wide two-car parking cannot fit front stair (keep rear <= 9.0 ft!)
  if (configs.length < 2) {
    const rearStairDims = [{ w: 12.0, d: 8.5 }, { w: 11.0, d: 8.0 }];
    for (const sDim of rearStairDims) {
      const fMin = Math.max(frontBaseMin, 4.5);
      const rMin = sDim.d + 0.25;
      if (rMin > 9.0) continue;
      const maxInnerD = plotLength - fMin - rMin - 2 * EXT;
      if (maxInnerD < 25.0) continue;

      const rear = roundFt(Math.min(9.0, Math.max(rMin, 8.5)), 2);
      const spareD = plotLength - 2 * EXT - rear;
      const front = roundFt(Math.max(fMin, Math.min(pSpec.bayPrefDepth, spareD - 25.0)), 2);
      if (plotLength - front - rear - 2 * EXT < 25.0) continue;

      const totalSide = plotWidth - (Math.min(plotWidth - 4.0, Math.max(30.5, plotWidth - 4.0)));
      const sideU0 = roundFt(Math.max(minSide, wideOnU0 ? 3.5 : totalSide / 2), 2);
      const sideU1 = roundFt(Math.max(minSide, plotWidth - (plotWidth - sideU0 - minSide) - sideU0), 2);
      const geom = buildPlotGeometry(input, { front, rear, sideU0, sideU1: Math.max(minSide, sideU1) });
      if (!geom.envelopeValid) continue;

      const attachSide = oppositeCardinal(facing);
      const outer = geom.outerRect;
      const wallStart = (attachSide === 'north' || attachSide === 'south') ? outer.x : outer.y;
      const wallLen = (attachSide === 'north' || attachSide === 'south') ? outer.w : outer.h;
      if (wallLen < sDim.w) continue;

      const parkRes = buildParkingLayout(geom, parking, 'u0');
      if (!parkRes.ok) continue;

      for (const end of ['start', 'end']) {
        const pos = end === 'start' ? wallStart : roundFt(wallStart + wallLen - sDim.w, 3);
        const extStair = buildExternalStaircase(geom, attachSide, pos, sDim.w, sDim.d, 'rear');
        const key = `R|${sideU0}|${front}|${rear}|${sDim.w}x${sDim.d}|${end}`;
        if (seen.has(key)) continue;
        seen.add(key);
        configs.push({ geom, extStair, parking: parkRes.layout, stairPos: 'rear', presetId: 'spacious', rearCornerBath: null });
      }
    }
  }

  return configs;
}

function pickGroundReqs(floorReq) {
  const byType = (t) => floorReq.rooms.filter((r) => r.type === t);
  return {
    living: byType('living')[0],
    drawing: byType('drawing')[0] || null,
    dining: byType('dining')[0],
    kitchen: byType('kitchen')[0],
    pooja: byType('pooja')[0] || null,
    utility: byType('utility')[0] || null,
    master: byType('master_bedroom')[0],
    bed2: byType('other_bedroom')[0] || null,
    bed3: byType('other_bedroom')[1] || null,
    bathMaster: byType('attached_bath').find((x) => x.id === 'f0_bath_master') || byType('attached_bath')[0],
    bathBed2: byType('attached_bath').find((x) => x.id === 'f0_bath_bed2') || null,
    bathCommon: byType('common_bath')[0],
  };
}

/**
 * Helper: Front reception cell with ZERO foyer!
 * - If Drawing is disabled -> BIG Living Hall.
 * - If Drawing is enabled  -> Drawing Room IS the front entrance room (compact & right-sized).
 */
function frontReceptionRoom(r) {
  return r.drawing || r.living;
}

function bedWidthMinForPlot(plotWidth, baseMin) {
  return (plotWidth >= 40 && plotWidth <= 50) ? Math.max(baseMin, 13.5) : baseMin;
}

/* ============================================================================
 * 1. NORTH-FACING BUILDERS (Road = North y0)
 * ============================================================================ */

function computeNsEastColSplit(y0, H, r0Size, r1Start, cRWidth) {
  const kitH = 7.25;
  const kitY = roundFt(y0 + H - kitH, 3);
  const maxDinH = Math.min(13.5, roundFt(cRWidth * 1.95, 3));
  const rawDinH = roundFt(kitY - T - r1Start, 3);
  if (rawDinH < 7.0) return null;
  let dinH = rawDinH;
  let dinY = r1Start;
  let neH = r0Size;
  if (rawDinH > maxDinH) {
    dinH = maxDinH;
    dinY = roundFt(kitY - T - dinH, 3);
    neH = roundFt(dinY - T - y0, 3);
    if (neH < r0Size - 0.05) return null;
  }
  return { neH, dinY, dinH, kitY, kitH };
}

function buildNorth2Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner = null) {
  if (r.bed3) return null;
  if (hasDrawing && H < 31.0) return null;
  if (H < 27.5 || W < 18.5) return null;

  const hasWing = Boolean(wingInner && Math.abs(wingInner.x - x0) <= 0.1 && Math.abs((wingInner.y + wingInner.h) - y0) <= 0.1);
  const stepFt = hasWing ? roundFt(y0 - wingInner.y, 3) : 0;

  const bed2W = getRoomWidthRange('other_bedroom', plotWidth);
  const livW = getRoomWidthRange('living', plotWidth);
  const mastW = getRoomWidthRange('master_bedroom', plotWidth);
  const kitW = getRoomWidthRange('kitchen', plotWidth);
  const dinW = getRoomWidthRange('dining', plotWidth);
  const poojaW = getRoomWidthRange('pooja', plotWidth);
  const isWide40to50 = plotWidth >= 40 && plotWidth <= 50;

  // On 40–50 ft frontage plots, give bedrooms >= 13.5 ft width (strictly capped <= 15.0 ft!)
  // and let East Dining + Kitchen + Utility absorb the excess width cleanly.
  const targetBed2Min = isWide40to50 && W >= 24.5 ? Math.min(13.5, W - 10.0 - T) : bed2W.min;
  const targetMastMin = isWide40to50 && W >= 24.5 ? Math.min(13.5, W - 10.0 - T) : mastW.min;
  const targetBedPref = isWide40to50 ? Math.min(14.5, Math.max(14.0, targetMastMin + 0.5)) : Math.min(14.5, Math.max(mastW.preferred, bed2W.preferred));
  const targetBedMax = 15.0;

  let topColW;
  let botColW;
  if (hasDrawing) {
    // Keep East column cleanly matched (9.0 ft on 30 ft plot so Drawing fills N front width without sliver!)
    const prefEast = roundFt(W * 0.42, 2);
    const drawEastW = prefEast < 9.0 + 1.5 + T
      ? 9.0
      : clamp(prefEast, 9.0 + 1.5 + T, Math.min(13.5, W - 10.0 - T));
    const westBedW = roundFt(W - drawEastW - T, 3);
    if (westBedW < 10.0 || westBedW > 15.0 || drawEastW < 8.75) return null;
    const lockedWestW = hasWing ? wingInner.w : westBedW;
    const lockedEastW = roundFt(W - lockedWestW - T, 3);
    if (lockedWestW < 9.5 || lockedWestW > 15.0 || lockedEastW < 8.75) return null;
    topColW = [lockedWestW, lockedEastW];
    botColW = [lockedWestW, lockedEastW];
  } else {
    topColW = hasWing
      ? (W - wingInner.w - T >= Math.min(livW.min, 9.5) ? [Math.min(15.0, wingInner.w), roundFt(W - Math.min(15.0, wingInner.w) - T, 3)] : null)
      : solveAxisFlex(W, [
          { type: 'other_bedroom', min: targetBed2Min, preferred: isWide40to50 ? targetBedPref : bed2W.preferred, max: targetBedMax, noBoost: true },
          { type: 'living', ...livW, min: isWide40to50 ? 10.0 : livW.min, max: isWide40to50 ? Math.max(livW.max, 24.0) : Math.max(livW.max, 18.0) },
        ]);
    botColW = solveAxisFlex(W, [
      { type: 'master_bedroom', min: targetMastMin, preferred: isWide40to50 ? targetBedPref : mastW.preferred, max: targetBedMax, noBoost: true },
      { type: 'kitchen', min: Math.max(kitW.min, dinW.min), preferred: Math.max(kitW.preferred, dinW.preferred), max: isWide40to50 ? Math.max(kitW.max, 24.0) : Math.max(kitW.max, 18.0) },
    ]);
  }
  if (!topColW || !botColW) return null;

  let [wNW, wNE] = topColW;
  let [wSW, wSE] = botColW;
  const rooms = [];
  let pIdx = 1;
  const wIdxRef = { n: 1 };

  // Rebalance vertical N-S split so Master >= 10.1 ft AND Bed 2 <= 14.95 ft!
  // On deep plots (H > 40.5, e.g. 40×60), insert a clean middle Living/Passage bridge so neither bedroom exceeds 15 ft!
  const cbHPref = H >= 40.0 ? 5.25 : 4.75;
  const abHPref = H >= 40.0 ? 5.25 : 4.75;
  const maxB2Cap = Math.max(10.0, roundFt(14.9 - stepFt, 3));
  const minDinByRatioBase = wSE > 15.0 ? Math.ceil((7.5 + T + wSE / 2.2) * 4) / 4 : 15.25;
  const minBotH = Math.max(hasDrawing ? Math.max(15.25, abHPref + 10.0 + T) : 15.25, minDinByRatioBase);
  const maxBotAllowed = Math.max(minBotH, Math.min(abHPref + 14.8 + T, Math.max(16.5, wSE > 18.0 ? Math.ceil((7.5 + T + wSE / 2.2) * 4) / 4 : 16.5)));
  const rawMaxTopNoMid = roundFt(maxB2Cap + cbHPref + T, 3);
  const needMidBridge = H - rawMaxTopNoMid - T - maxBotAllowed >= 2.25;

  let topH;
  let botY;
  let botH;
  let midBridgeH = 0;
  let midBridgeY = 0;
  let cbH = cbHPref;
  let abH = abHPref;
  let b2H;
  let mastH;

  if (needMidBridge) {
    // Lock wNW === wSW so the middle Living Hall wing joins cleanly with zero corner mismatch
    const lockedW = clamp(Math.min(wNW, wSW), Math.min(targetMastMin, 13.5), 14.875);
    wNW = lockedW;
    wSW = lockedW;
    wNE = roundFt(W - wNW - T, 3);
    wSE = wNE;
    b2H = Math.min(14.5, maxB2Cap);
    mastH = 14.5;
    const minDiningH = Math.max(6.8, wSE > 18.0 ? roundFt(wSE / 2.25, 2) : 7.0);
    const desiredBotH = Math.max(roundFt(abH + T + mastH, 3), roundFt(7.5 + T + minDiningH, 3));
    botH = clamp(desiredBotH, roundFt(abH + T + 12.5, 3), roundFt(abH + T + 14.9, 3));
    mastH = roundFt(botH - abH - T, 3);
    topH = roundFt(b2H + cbH + T, 3);
    midBridgeY = roundFt(y0 + topH + T, 3);
    midBridgeH = roundFt(H - topH - botH - 2 * T, 3);
    botY = roundFt(midBridgeY + midBridgeH + T, 3);
    if (midBridgeH < 2.25) return null;
  } else {
    const botHCalc = roundFt(clamp(Math.max(minBotH, H - rawMaxTopNoMid - T), minBotH, Math.min(abHPref + 14.9 + T, H - 13.2 - T)), 3);
    botH = botHCalc;
    topH = roundFt(H - botH - T, 3);
    botY = roundFt(y0 + topH + T, 3);
    cbH = roundFt(clamp(cbHPref, 4.25, Math.min(6.0, topH - 8.75 - T)), 3);
    b2H = roundFt(topH - cbH - T, 3);
    abH = roundFt(clamp(abHPref, 4.25, Math.min(6.0, botH - 10.0 - T)), 3);
    mastH = roundFt(botH - abH - T, 3);
  }

  const eastTopX = roundFt(x0 + wNW + T, 3);
  const eastBotX = roundFt(x0 + wSW + T, 3);
  if (topH < 13.0 || botH < 14.2) return null;

  const cbW = roundFt(clamp(wNW - 3.25 - T, 4.25, 8.5), 3);
  const realCbPassW = roundFt(wNW - cbW - T, 3);
  if (b2H < 8.6 || b2H + stepFt > 15.05 || cbW < 4.25 || realCbPassW < 2.95) return null;

  const abW = roundFt(clamp(wSW - 3.25 - T, 4.25, 8.5), 3);
  const realAbPassW = roundFt(wSW - abW - T, 3);
  if (mastH < 8.8 || mastH > 15.05 || abW < 4.25 || realAbPassW < 2.95) return null;

  rooms.push(mkRoom(r.bed2, x0, hasWing ? wingInner.y : y0, wNW, roundFt(b2H + stepFt, 3)));
  const n2BathTop = (_activeAiPrefs?.preferBathBed2 === true && r.bathBed2) ? r.bathBed2 : r.bathCommon;
  rooms.push(mkRoom(n2BathTop, x0, roundFt(y0 + b2H + T, 3), cbW, cbH));
  rooms.push(mkPassage(0, pIdx++, roundFt(x0 + cbW + T, 3), roundFt(y0 + b2H + T, 3), realCbPassW, cbH));

  if (needMidBridge) {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, x0, midBridgeY, wNW, midBridgeH));
  }

  rooms.push(mkRoom(r.bathMaster, x0, botY, abW, abH));
  rooms.push(mkPassage(0, pIdx++, roundFt(x0 + abW + T, 3), botY, realAbPassW, abH));
  rooms.push(mkRoom(r.master, x0, roundFt(botY + abH + T, 3), wSW, mastH));

  // East Top: NO FOYER! Drawing (when enabled) cleanly on North entrance + Living Hall + NE Pooja!
  const eastLivSpanH = needMidBridge ? roundFt(topH + T + midBridgeH, 3) : topH;
  if (hasDrawing) {
    let drawW = Math.min(wNE, 9.0);
    const drawH = 7.5;
    let remRightW = roundFt(wNE - drawW - T, 3);
    if (remRightW > 0.05 && remRightW < 1.5 && wNE - 1.5 - T >= 7.5) {
      drawW = roundFt(wNE - 1.5 - T, 3);
      remRightW = roundFt(wNE - drawW - T, 3);
    }
    if (drawW > 9.0 || drawW < 7.5) return null;
    if (remRightW >= 1.5) {
      rooms.push(mkRoom(r.drawing, eastTopX, y0, drawW, drawH));
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(eastTopX + drawW + T, 3), y0, remRightW, drawH));
    } else if (Math.abs(wNE - drawW) < 0.05) {
      rooms.push(mkRoom(r.drawing, eastTopX, y0, wNE, drawH));
    } else {
      return null;
    }
    const belowY = roundFt(y0 + drawH + T, 3);
    const belowH = roundFt(eastLivSpanH - drawH - T, 3);
    if (hasPooja) {
      const pH = 4.0;
      const pW = roundFt(clamp(poojaW.preferred, 4.0, Math.min(poojaW.max, wNE - 3.6 - T)), 3);
      const livSideW = roundFt(wNE - pW - T, 3);
      const mainLivH = roundFt(belowH - pH - T, 3);
      if (livSideW < 3.5 || mainLivH < 6.0) return null;
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, eastTopX, belowY, livSideW, pH));
      rooms.push(mkRoom(r.pooja, roundFt(eastTopX + livSideW + T, 3), belowY, pW, pH));
      rooms.push(mkRoom(r.living, eastTopX, roundFt(belowY + pH + T, 3), wNE, mainLivH, { mergeGroup: 'living' }));
    } else {
      if (belowH < 7.5) return null;
      rooms.push(mkRoom(r.living, eastTopX, belowY, wNE, belowH, { mergeGroup: 'living' }));
    }
  } else if (hasPooja) {
    const pH = roundFt(clamp(4.5, 4.0, Math.min(5.25, eastLivSpanH - 8.5 - T)), 3);
    const pW = roundFt(clamp(poojaW.preferred, poojaW.min, Math.min(poojaW.max, wNE - 4.0 - T)), 3);
    const livTopW = roundFt(wNE - pW - T, 3);
    const livBotH = roundFt(eastLivSpanH - pH - T, 3);
    if (livTopW < 3.8 || pW < 4.0 || livBotH < 8.25) return null;
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, eastTopX, y0, livTopW, pH));
    rooms.push(mkRoom(r.pooja, roundFt(eastTopX + livTopW + T, 3), y0, pW, pH));
    rooms.push(mkRoom(r.living, eastTopX, roundFt(y0 + pH + T, 3), wNE, livBotH, { mergeGroup: 'living' }));
  } else {
    rooms.push(mkRoom(r.living, eastTopX, y0, wNE, eastLivSpanH, { mergeGroup: 'living' }));
  }

  // East Bottom: Dining + Kitchen (SE corner, length strictly <= 7.5 ft, Dining kept <= Bedroom 2 & <= 2.3:1!)
  const b2AreaN = wNW * b2H;
  const minDinByB2N = b2AreaN;
  const maxDinByB2 = roundFt((minDinByB2N - 4) / wSE, 3);
  const kitMaxNow = botH < 14.75 ? 7.25 : 7.5;
  const kitH = wSE > 15.0
    ? roundFt(clamp(Math.min(kitMaxNow, botH - 6.8 - T), 6.8, 7.5), 3)
    : roundFt(clamp(botH - Math.min(7.5, Math.max(6.8, maxDinByB2)) - T, 6.75, 7.5), 3);
  const dinH = roundFt(botH - kitH - T, 3);
  if (kitH < 6.5 || dinH < 6.5) return null;
  rooms.push(mkRoom(r.dining, eastBotX, botY, wSE, dinH));
  if (wSE > 18.0 && r.utility) {
    const utilW = roundFt(clamp(wSE - 13.0 - T, 4.5, 8.0), 3);
    const kitWActual = roundFt(wSE - utilW - T, 3);
    rooms.push(mkRoom(r.utility, eastBotX, roundFt(botY + dinH + T, 3), utilW, kitH));
    rooms.push(mkRoom(r.kitchen, roundFt(eastBotX + utilW + T, 3), roundFt(botY + dinH + T, 3), kitWActual, kitH));
  } else {
    rooms.push(mkRoom(r.kitchen, eastBotX, roundFt(botY + dinH + T, 3), wSE, kitH));
  }

  return {
    rooms,
    strategyId: 'N_2COL_COMPACT',
    strategyLabel: hasDrawing
      ? 'Compact 2-Column North Vastu (Drawing Entry)'
      : 'Compact 2-Column North Vastu (Open Living Entry)',
    preferredEntryRoomIds: [hasDrawing ? r.drawing.id : r.living.id],
  };
}

function buildNorth3Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, altVariant = false, wingInner = null) {
  // ZERO foyer, ZERO NE Gallery, ZERO Sit-Out, ZERO Service Bay!
  if (W < 26.5 || H < 28.0) return null;

  const mastW = getRoomWidthRange('master_bedroom', plotWidth);
  const bed2W = getRoomWidthRange('other_bedroom', plotWidth);
  const kitW = getRoomWidthRange('kitchen', plotWidth);
  const dinW = getRoomWidthRange('dining', plotWidth);
  const livW = getRoomWidthRange('living', plotWidth);
  const drawW = getRoomWidthRange('drawing', plotWidth);

  const hasWing = Boolean(wingInner && Math.abs(wingInner.x - x0) <= 0.1 && Math.abs((wingInner.y + wingInner.h) - y0) <= 0.1);
  const stepFt = hasWing ? roundFt(y0 - wingInner.y, 3) : 0;

  // On 40–50 ft 2BHK plots without Drawing, skip 3-column Utility filler so N_2COL_COMPACT gives
  // >= 13.5–16.5 ft bedrooms and ZERO giant Utility box! (Wider >50 ft plots cap Utility <= 68 sq ft below.)
  if (!r.bed3 && !hasDrawing && plotWidth >= 40 && plotWidth <= 50 && W >= 24.5) return null;

  const isWide40to50 = plotWidth >= 40 && plotWidth <= 50;
  const minBedCol = isWide40to50 && W >= 32.0 ? bedWidthMinForPlot(plotWidth, Math.max(mastW.min, bed2W.min)) : Math.max(mastW.min, bed2W.min);
  const livColMin = isWide40to50 && W >= 32.0
    ? Math.min(livW.min, 9.75)
    : (hasDrawing ? Math.max(7.5, drawW.min, r.bed3 ? bed2W.min : 0) : Math.max(livW.min, r.bed3 ? bed2W.min : 0));

  let colWidths = null;
  if (hasWing) {
    const rest = solveAxisFlex(roundFt(W - wingInner.w - T, 3), [
      { type: 'living', min: Math.max(livColMin, r.bed3 ? bed2W.min : 0), preferred: Math.max(livW.preferred, hasDrawing ? drawW.preferred : 0), max: r.bed3 ? 14.9 : Math.max(livW.max, drawW.max), noBoost: Boolean(r.bed3) },
      { type: 'kitchen', min: Math.max(kitW.min, dinW.min), preferred: Math.max(kitW.preferred, dinW.preferred), max: Math.max(kitW.max, dinW.max, r.bed3 ? 17.5 : 0) },
    ]);
    if (rest) colWidths = [wingInner.w, rest[0], rest[1]];
  } else {
    colWidths = solveAxisFlex(W, [
      { type: 'master_bedroom', min: minBedCol, preferred: isWide40to50 ? Math.max(minBedCol, 14.0) : Math.max(mastW.preferred, bed2W.preferred) + 0.5, max: 15.0, noBoost: true },
      { type: 'living', min: Math.max(livColMin, r.bed3 ? 9.5 : 0), preferred: isWide40to50 ? 11.0 : Math.max(livW.preferred, hasDrawing ? drawW.preferred : 0), max: isWide40to50 ? 13.5 : Math.max(livW.max, drawW.max) },
      { type: 'kitchen', min: Math.max(kitW.min, dinW.min), preferred: Math.max(kitW.preferred, dinW.preferred), max: Math.max(kitW.max, dinW.max) },
    ]);
  }
  if (!colWidths) return null;
  const [cL, cC, cR] = sliceSpan(x0, W, colWidths);

  const r0Max = hasWing ? Math.max(10.0, roundFt(15.0 - stepFt, 2)) : 14.5;
  const rHeights = solveAxisFlex(H, [
    { type: 'living', min: 9.75, preferred: Math.min(11.25, r0Max), max: r0Max, noBoost: true },
    { type: 'dining', min: 9.0, preferred: 10.25, max: 13.5 },
    { type: 'master_bedroom', min: 10.0, preferred: 13.0, max: 15.0, noBoost: true },
  ]);
  if (!rHeights) return null;
  const [r0, r1, r2] = sliceSpan(y0, H, rHeights);

  const eastSplit = computeNsEastColSplit(y0, H, r0.size, r1.start, cR.size);
  if (!eastSplit) return null;

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  // WEST: Bigger Bed 2 (NW — stepped forward on Option 3 L-shape!) | Bigger Baths + Pass (W) | Bigger Master (SW)
  rooms.push(mkRoom(r.bed2, cL.start, hasWing ? wingInner.y : r0.start, cL.size, roundFt(r0.size + stepFt, 3)));
  if (!placeWestBathsWithPassage(rooms, r, cL.start, r1.start, cL.size, r1.size, true, pIdxRef)) return null;
  rooms.push(mkRoom(r.master, cL.start, r2.start, cL.size, r2.size));

  // CENTER: Front = BIG Living Hall (or Drawing Room if selected — NO separate foyer!)
  const frontRec = frontReceptionRoom(r);
  rooms.push(mkRoom(frontRec, cC.start, r0.start, cC.size, r0.size, hasDrawing ? {} : { mergeGroup: 'living' }));

  if (hasDrawing) {
    rooms.push(mkRoom(r.living, cC.start, r1.start, cC.size, r1.size, { mergeGroup: 'living' }));
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r1.start, cC.size, r1.size));
  }

  // CENTER SOUTH: Bed 3 (if 3BHK) OR compact Utility (<= 6 ft deep) + Living extension on 2BHK (never a 295 sq ft Utility!)
  if (r.bed3) {
    rooms.push(mkRoom(r.bed3, cC.start, r2.start, cC.size, r2.size));
  } else if (!r.utility || _activeAiPrefs?.disableUtility) {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r2.start, cC.size, r2.size));
  } else if (r2.size > 6.75 + T && cC.size * r2.size >= 75) {
    const utilH = roundFt(clamp(5.25, 4.25, Math.min(6.0, 68 / cC.size)), 3);
    const livExtH = roundFt(r2.size - utilH - T, 3);
    if (livExtH >= 2.0) {
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r2.start, cC.size, livExtH));
      rooms.push(mkRoom(r.utility, cC.start, roundFt(r2.start + livExtH + T, 3), cC.size, utilH));
    } else {
      rooms.push(mkRoom(r.utility, cC.start, r2.start, cC.size, r2.size));
    }
  } else {
    rooms.push(mkRoom(r.utility, cC.start, r2.start, cC.size, r2.size));
  }

  // EAST: NE=Pooja (tucked cleanly into Living!) | E=Dining | SE=Kitchen (depth strictly <= 7.5 ft!)
  if (hasPooja) {
    placeNePoojaWithLiving(rooms, r.pooja, r.living, cR.start, y0, cR.size, eastSplit.neH, plotWidth, wIdxRef, 'living');
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cR.start, y0, cR.size, eastSplit.neH));
  }
  rooms.push(mkRoom(r.dining, cR.start, eastSplit.dinY, cR.size, eastSplit.dinH));
  rooms.push(mkRoom(r.kitchen, cR.start, eastSplit.kitY, cR.size, eastSplit.kitH));

  return {
    rooms,
    strategyId: altVariant ? 'N_3COL_ALT' : 'N_3COL_VASTU',
    strategyLabel: hasDrawing
      ? '3-Column North Vastu (Drawing Entry)'
      : '3-Column North Vastu (Open Living Hall)',
    preferredEntryRoomIds: [frontRec.id],
  };
}

function buildNorth4Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner = null) {
  // Spacious 4-col North-facing: ALL major rooms bright, ZERO foyer, ZERO galleries/sit-outs!
  if (W < 34.5 || H < 28.0) return null;

  const hasWing = Boolean(wingInner && Math.abs(wingInner.x - x0) <= 0.1 && Math.abs((wingInner.y + wingInner.h) - y0) <= 0.1);
  const stepFt = hasWing ? roundFt(y0 - wingInner.y, 3) : 0;

  let colWidths = null;
  if (hasWing) {
    const rest = solveAxisFlex(roundFt(W - wingInner.w - T, 3), [
      { type: 'living', min: 10.0, preferred: 12.0, max: 14.5 },
      { type: 'drawing', min: 9.0, preferred: 11.0, max: 13.5 },
      { type: 'kitchen', min: 8.5, preferred: 10.5, max: 13.0 },
    ]);
    if (rest) colWidths = [wingInner.w, rest[0], rest[1], rest[2]];
  } else {
    colWidths = solveAxisFlex(W, [
      { type: 'master_bedroom', min: 10.5, preferred: 12.5, max: 14.9, noBoost: true },
      { type: 'living', min: 10.0, preferred: 12.0, max: 14.5 },
      { type: 'drawing', min: 9.0, preferred: 11.0, max: 13.5 },
      { type: 'kitchen', min: 8.5, preferred: 10.5, max: 13.0 },
    ]);
  }
  if (!colWidths) return null;
  const [c0, c1, c2, c3] = sliceSpan(x0, W, colWidths);

  const r0Max = hasWing ? Math.max(10.0, roundFt(14.9 - stepFt, 2)) : 14.9;
  const rHeights = solveAxisFlex(H, [
    { type: 'living', min: 10.0, preferred: Math.min(11.5, r0Max), max: r0Max, noBoost: true },
    { type: 'dining', min: 9.0, preferred: 10.5, max: 17.25 },
    { type: 'master_bedroom', min: 10.0, preferred: 13.5, max: 14.9, noBoost: true },
  ]);
  if (!rHeights) return null;
  const [r0, r1, r2] = sliceSpan(y0, H, rHeights);

  const eastSplit = computeNsEastColSplit(y0, H, r0.size, r1.start, c3.size);
  if (!eastSplit) return null;

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  // Col 0 (West): Bigger Bed 2 (stepped forward on Option 3 L-shape!) | Bigger Baths + Pass | Bigger Master
  rooms.push(mkRoom(r.bed2, c0.start, hasWing ? wingInner.y : r0.start, c0.size, roundFt(r0.size + stepFt, 3)));
  if (!placeWestBathsWithPassage(rooms, r, c0.start, r1.start, c0.size, r1.size, true, pIdxRef)) return null;
  rooms.push(mkRoom(r.master, c0.start, r2.start, c0.size, r2.size));

  // Col 1 (CW): BIG Living Hall (North door if no Drawing!) | Living extension | Bed 3 or Utility
  rooms.push(mkRoom(r.living, c1.start, r0.start, c1.size, r0.size, { mergeGroup: 'living' }));
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, c1.start, r1.start, c1.size, r1.size));
  if (r.bed3) rooms.push(mkRoom(r.bed3, c1.start, r2.start, c1.size, r2.size));
  else rooms.push(mkMergedWing(r.master.id, 'master_bedroom', r.master.name, 'master', 0, wIdxRef.n++, c1.start, r2.start, c1.size, r2.size));

  // Col 2 (CE): Drawing (front road window & entry when enabled!) or Living wing | Dining wing | Utility
  if (hasDrawing) rooms.push(mkRoom(r.drawing, c2.start, r0.start, c2.size, r0.size));
  else rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, c2.start, r0.start, c2.size, r0.size));
  rooms.push(mkMergedWing(r.dining.id, 'dining', r.dining.name, 'dining', 0, wIdxRef.n++, c2.start, r1.start, c2.size, r1.size));
  if (r.utility && !_activeAiPrefs?.disableUtility) {
    rooms.push(mkRoom(r.utility, c2.start, r2.start, c2.size, r2.size));
  } else {
    rooms.push(mkMergedWing(r.dining.id, 'dining', r.dining.name, 'dining', 0, wIdxRef.n++, c2.start, r2.start, c2.size, r2.size));
  }

  // Col 3 (East): Pooja NE (merged with Living!) | Dining | Kitchen SE (depth strictly <= 7.5 ft!)
  if (hasPooja) {
    placeNePoojaWithLiving(rooms, r.pooja, r.living, c3.start, y0, c3.size, eastSplit.neH, plotWidth, wIdxRef, 'living');
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, c3.start, y0, c3.size, eastSplit.neH));
  }
  rooms.push(mkRoom(r.dining, c3.start, eastSplit.dinY, c3.size, eastSplit.dinH, { mergeGroup: 'dining' }));
  rooms.push(mkRoom(r.kitchen, c3.start, eastSplit.kitY, c3.size, eastSplit.kitH));

  return {
    rooms,
    strategyId: 'N_4COL_GRAND',
    strategyLabel: hasDrawing
      ? '4-Column North Grand (Drawing Entry)'
      : '4-Column North Grand (Open Living Hall)',
    preferredEntryRoomIds: [hasDrawing ? r.drawing.id : r.living.id],
  };
}

/* ============================================================================
 * 2. SOUTH-FACING BUILDERS (Road = South y0+H)
 * ============================================================================ */

function buildSouth2Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner = null) {
  if (r.bed3 || hasDrawing) return null;
  if (W < 22.0 || H < 27.5) return null;

  const hasWing = Boolean(wingInner && Math.abs(wingInner.x - x0) <= 0.1 && Math.abs(wingInner.y - (y0 + H)) <= 0.1);
  const stepFt = hasWing ? roundFt(wingInner.h, 3) : 0;

  const mastW = getRoomWidthRange('master_bedroom', plotWidth);
  const kitW = getRoomWidthRange('kitchen', plotWidth);
  const poojaW = getRoomWidthRange('pooja', plotWidth);

  const entryStripW = roundFt(clamp(4.0, 3.6, W - (hasWing ? wingInner.w : mastW.min) - kitW.min - 2 * T), 3);
  const swW = hasWing
    ? wingInner.w
    : roundFt(clamp(mastW.preferred, mastW.min, W - entryStripW - kitW.min - 2 * T), 3);
  const seW = roundFt(W - swW - entryStripW - 2 * T, 3);
  if (swW < (hasWing ? 8.5 : mastW.min) || seW < kitW.min || entryStripW < 3.55) return null;

  const rHeights = solveAxis(H, [
    { type: 'other_bedroom', min: 9.25, preferred: 10.75, max: 13.5 },
    { type: 'dining', min: 9.0, preferred: 10.0, max: 11.5 },
    { type: 'master_bedroom', min: 9.5, preferred: 10.75, max: hasWing ? Math.max(9.75, roundFt(14.9 - stepFt, 2)) : 14.5 },
  ], true);
  if (!rHeights) return null;
  const [r0, r1, r2] = sliceSpan(y0, H, rHeights);

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  // North Row: Bed2 (NW) | BIG Living Hall | Pooja (NE, seamless into Living!)
  const b2w = roundFt(Math.min(swW, Math.max(9.0, swW - 1.0)), 3);
  rooms.push(mkRoom(r.bed2, x0, r0.start, b2w, r0.size));
  if (hasPooja) {
    const pW = roundFt(clamp(poojaW.min, 4.0, Math.min(poojaW.max, seW)), 3);
    const lW = roundFt(W - b2w - pW - 2 * T, 3);
    if (lW < 8.5) return null;
    rooms.push(mkRoom(r.living, roundFt(x0 + b2w + T, 3), r0.start, lW, r0.size, { mergeGroup: 'living' }));
    placeNePoojaWithLiving(rooms, r.pooja, r.living, roundFt(x0 + b2w + T + lW + T, 3), r0.start, pW, r0.size, plotWidth, wIdxRef, 'living');
  } else {
    rooms.push(mkRoom(r.living, roundFt(x0 + b2w + T, 3), r0.start, roundFt(W - b2w - T, 3), r0.size, { mergeGroup: 'living' }));
  }

  // Middle Row: Compact West Baths + Pass | Open Living leg (4.25'+) opening directly East to Dining (NO solid blocking wall!)
  if (!placeWestBathsWithPassage(rooms, r, x0, r1.start, swW, r1.size, true, pIdxRef)) return null;
  const seX = roundFt(x0 + swW + T + entryStripW + T, 3);
  const kitH = 7.25;
  const kitY = roundFt(r2.start + r2.size - kitH, 3);
  const dinWingH = roundFt(r2.size - kitH - T, 3);

  // South Row: Master (SW — stepped forward on L-shape!) | Living entry leg (only 7.25' beside Kitchen!) | Kitchen (SE, depth <= 7.5 ft!)
  rooms.push(mkRoom(r.master, x0, r2.start, swW, roundFt(r2.size + stepFt, 3)));
  rooms.push(mkRoom(r.kitchen, seX, kitY, seW, kitH));
  if (dinWingH >= 0.9) {
    // Open Living Hall steps straight past Kitchen (7.25') into wide combined Living + Dining bay!
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(x0 + swW + T, 3), kitY, entryStripW, kitH));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(x0 + swW + T, 3), r2.start, entryStripW, dinWingH));
    rooms.push(mkMergedWing(r.dining.id, 'dining', r.dining.name, 'dining', 0, wIdxRef.n++, seX, r2.start, seW, dinWingH));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(x0 + swW + T, 3), r1.start, entryStripW, r1.size));
    rooms.push(mkRoom(r.dining, seX, r1.start, seW, r1.size, { mergeGroup: 'dining' }));
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(x0 + swW + T, 3), r2.start, entryStripW, r2.size));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(x0 + swW + T, 3), r1.start, entryStripW, r1.size));
    rooms.push(mkRoom(r.dining, seX, r1.start, seW, r1.size, { mergeGroup: 'dining' }));
  }

  return {
    rooms,
    strategyId: 'S_2COL_COMPACT',
    strategyLabel: 'Compact South Vastu (Direct Living Entry)',
    preferredEntryRoomIds: [r.living.id],
  };
}

/**
 * South-Facing Reference Template (East-Side Main Entry — dynamic across all 2BHK South plots):
 *   West column (N->S): Bedroom 2 (NW) -> Stacked Common Bath + Attached Bath (W) w/ vertical Passage -> Master Bed (SW).
 *   East column (N->S): Large open Living Hall (N/NE + NE Pooja) -> East-side Main Entry -> Open Dining (E) -> Kitchen (SE, <= 7.5 ft).
 *   Front (S): External Staircase (SW) + Parking Bay (SE) with East setback walkway straight to the East Entry door.
 */
function buildSouthRefEastEntry(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner = null) {
  if (r.bed3) return null;
  if (hasDrawing && (H < 33.5 || W < 22.0)) return null;
  if (W < 20.5 || H < 27.5) return null;

  const mastW = getRoomWidthRange('master_bedroom', plotWidth);
  const bed2W = getRoomWidthRange('other_bedroom', plotWidth);
  const kitW = getRoomWidthRange('kitchen', plotWidth);
  const livW = getRoomWidthRange('living', plotWidth);
  const poojaW = getRoomWidthRange('pooja', plotWidth);

  const hasWing = Boolean(wingInner && Math.abs(wingInner.x - x0) <= 0.1 && Math.abs(wingInner.y - (y0 + H)) <= 0.1);
  const stepFt = hasWing ? roundFt(wingInner.h, 3) : 0;

  let cLW;
  let cRW;
  if (hasDrawing) {
    cLW = hasWing ? wingInner.w : roundFt(clamp(Math.min(13.5, W * 0.46), 10.0, W - 11.5 - T), 3);
    cRW = roundFt(W - cLW - T, 3);
    if (cLW < 9.5 || cLW > 15.0 || cRW < 11.25) return null;
  } else if (hasWing) {
    cLW = wingInner.w;
    cRW = roundFt(W - cLW - T, 3);
    if (cLW < 9.5 || cRW < kitW.min) return null;
  } else {
    const isWide40to50Ref = plotWidth >= 40 && plotWidth <= 50;
    const minL = Math.max(isWide40to50Ref ? 13.5 : 10.0, Math.min(mastW.min, bed2W.min));
    const maxL = Math.min(15.0, W - Math.max(kitW.min, 9.25) - T);
    if (maxL < minL) return null;
    cLW = roundFt(clamp(Math.min(Math.max(mastW.preferred, isWide40to50Ref ? 14.0 : 13.0), W * 0.45), minL, maxL), 3);
    cRW = roundFt(W - cLW - T, 3);
  }
  if (cRW < Math.max(kitW.min, 9.0)) return null;

  const r2Max = hasWing ? Math.max(10.0, roundFt(14.9 - stepFt, 2)) : 14.5;
  const rHeights = solveAxisFlex(H, [
    { type: 'other_bedroom', min: 9.25, preferred: 11.25, max: 14.5, noBoost: true },
    { type: 'common_bath',   min: 9.0, preferred: 10.25, max: 12.25 },
    { type: 'master_bedroom', min: 9.5, preferred: Math.min(11.5, r2Max), max: r2Max, noBoost: true },
  ]);
  if (!rHeights) return null;
  const [r0, r1, r2] = sliceSpan(y0, H, rHeights);

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  // === WEST COLUMN (N -> S): Bedroom 2 (NW) | Stacked Baths (W) + vertical Passage | Master Bed (SW) ===
  rooms.push(mkRoom(r.bed2, x0, r0.start, cLW, r0.size));
  if (!placeWestBathsWithPassage(rooms, r, x0, r1.start, cLW, r1.size, true, pIdxRef)) return null;
  rooms.push(mkRoom(r.master, x0, r2.start, cLW, roundFt(r2.size + stepFt, 3)));

  // === EAST COLUMN (N -> S): Living Hall (+ NE Pooja) -> [Drawing w/ Living lane] -> Dining (E) -> Kitchen (SE, <= 7.5 ft) ===
  const eX = roundFt(x0 + cLW + T, 3);
  const kitH = roundFt(clamp(cRW > 15.5 ? 7.5 : 7.0, 6.5, Math.min(7.5, r2.size)), 3);
  const kitY = roundFt((y0 + H) - kitH, 3);
  const pH = hasPooja ? roundFt(clamp(4.25, 4.0, Math.min(5.0, r0.size - 4.0 - T)), 3) : 0;
  const livMainY = hasPooja ? roundFt(y0 + pH + T, 3) : y0;
  const availLivDinH = roundFt(kitY - T - livMainY, 3);
  const b2AreaRef = cLW * r0.size;

  if (hasDrawing) {
    // Separate Drawing on East Entry side with open Living corridor beside it linking Living -> Dining -> Kitchen!
    const drawH = 8.0;
    const drawW = roundFt(clamp(cRW - 3.25 - T, 7.5, 9.0), 3);
    const laneW = roundFt(cRW - drawW - T, 3);
    const dinFloor = Math.max(6.25, roundFt(cRW / 2.25, 3));
    const maxDinByB2Ref = Math.max(dinFloor, roundFt((b2AreaRef - 4) / cRW, 3));
    const remLivDin = roundFt(availLivDinH - drawH - T, 3);
    const dinH = roundFt(clamp(Math.min(remLivDin * 0.46, maxDinByB2Ref), dinFloor, Math.min(9.5, remLivDin - 6.0 - T)), 3);
    const livMainH = roundFt(remLivDin - dinH - T, 3);
    if (laneW < 3.0 || dinH < 6.0 || livMainH < 6.0) return null;

    if (hasPooja) {
      const pW = roundFt(clamp(poojaW.preferred, poojaW.min, Math.min(poojaW.max, cRW - 4.0 - T)), 3);
      const livTopW = roundFt(cRW - pW - T, 3);
      if (livTopW < 3.8 || pW < 4.0) return null;
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, eX, y0, livTopW, pH));
      rooms.push(mkRoom(r.pooja, roundFt(eX + livTopW + T, 3), y0, pW, pH));
    }
    rooms.push(mkRoom(r.living, eX, livMainY, cRW, livMainH, { mergeGroup: 'living' }));
    const drawY = roundFt(livMainY + livMainH + T, 3);
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, eX, drawY, laneW, drawH));
    rooms.push(mkRoom(r.drawing, roundFt(eX + laneW + T, 3), drawY, drawW, drawH));
    rooms.push(mkRoom(r.dining, eX, roundFt(drawY + drawH + T, 3), cRW, dinH, { mergeGroup: 'dining' }));
  } else {
    const maxDinByB2Ref = Math.max(6.5, roundFt((b2AreaRef - 4) / cRW, 3));
    const minDinByRatio = roundFt(cRW / 2.25, 3);
    const dinFloor = Math.max(6.25, minDinByRatio);
    const dinMax = Math.min(11.0, availLivDinH - 7.5 - T);
    if (dinMax < dinFloor - 0.1) return null;
    const dinH = roundFt(clamp(Math.min(availLivDinH * 0.44, Math.max(dinFloor, maxDinByB2Ref)), dinFloor, dinMax), 3);
    const livMainH = roundFt(availLivDinH - dinH - T, 3);
    if (dinH < 6.25 || livMainH < 7.25) return null;

    if (hasPooja) {
      const pW = roundFt(clamp(poojaW.preferred, poojaW.min, Math.min(poojaW.max, cRW - 4.0 - T)), 3);
      const livTopW = roundFt(cRW - pW - T, 3);
      if (livTopW < 3.8 || pW < 4.0) return null;
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, eX, y0, livTopW, pH));
      rooms.push(mkRoom(r.pooja, roundFt(eX + livTopW + T, 3), y0, pW, pH));
    }
    rooms.push(mkRoom(r.living, eX, livMainY, cRW, livMainH, { mergeGroup: 'living' }));
    rooms.push(mkRoom(r.dining, eX, roundFt(livMainY + livMainH + T, 3), cRW, dinH, { mergeGroup: 'dining' }));
  }
  if (cRW > 17.5 && r.utility) {
    const utilW = roundFt(clamp(cRW - 13.0 - T, 4.5, 8.0), 3);
    const kitWActual = roundFt(cRW - utilW - T, 3);
    rooms.push(mkRoom(r.utility, eX, kitY, utilW, kitH));
    rooms.push(mkRoom(r.kitchen, roundFt(eX + utilW + T, 3), kitY, kitWActual, kitH));
  } else {
    rooms.push(mkRoom(r.kitchen, eX, kitY, cRW, kitH));
  }

  return {
    rooms,
    strategyId: 'S_REF_EAST_ENTRY',
    strategyLabel: hasDrawing
      ? 'South Classic Reference (East-Side Drawing Entry)'
      : 'South Classic Reference (East-Side Living Entry)',
    preferredEntryRoomIds: [hasDrawing ? r.drawing.id : r.living.id],
    preferredEntrySide: 'east',
  };
}

function buildSouth3Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, altVariant = false, wingInner = null) {
  if (W < 26.5 || H < 28.0) return null;

  const mastW = getRoomWidthRange('master_bedroom', plotWidth);
  const bed2W = getRoomWidthRange('other_bedroom', plotWidth);
  const kitW = getRoomWidthRange('kitchen', plotWidth);
  const dinW = getRoomWidthRange('dining', plotWidth);
  const livW = getRoomWidthRange('living', plotWidth);
  const drawW = getRoomWidthRange('drawing', plotWidth);

  const hasWing = Boolean(wingInner && Math.abs(wingInner.x - x0) <= 0.1 && Math.abs(wingInner.y - (y0 + H)) <= 0.1);
  const stepFt = hasWing ? roundFt(wingInner.h, 3) : 0;

  const isWide40to50 = plotWidth >= 40 && plotWidth <= 50;
  const minBedColS = isWide40to50 && W >= 32.0 ? bedWidthMinForPlot(plotWidth, Math.max(mastW.min, bed2W.min)) : Math.max(mastW.min, bed2W.min);
  const livColMinS = isWide40to50 && W >= 32.0
    ? Math.min(livW.min, 9.75)
    : (hasDrawing ? Math.max(7.5, drawW.min, r.bed3 ? bed2W.min : 0) : Math.max(livW.min, r.bed3 ? bed2W.min : 0));

  let colWidths = null;
  if (hasWing) {
    const rest = solveAxisFlex(roundFt(W - wingInner.w - T, 3), [
      { type: 'living', min: Math.max(livColMinS, r.bed3 ? bed2W.min : 0), preferred: Math.max(livW.preferred, hasDrawing ? drawW.preferred : 0), max: r.bed3 ? 14.9 : Math.max(livW.max, drawW.max), noBoost: Boolean(r.bed3) },
      { type: 'kitchen', min: Math.max(kitW.min, dinW.min), preferred: Math.max(kitW.preferred, dinW.preferred), max: Math.max(kitW.max, dinW.max, r.bed3 ? 17.5 : 0) },
    ]);
    if (rest) colWidths = [wingInner.w, rest[0], rest[1]];
  } else {
    colWidths = solveAxisFlex(W, [
      { type: 'master_bedroom', min: minBedColS, preferred: isWide40to50 ? Math.max(minBedColS, 14.0) : Math.max(mastW.preferred, bed2W.preferred) + 0.5, max: 15.0, noBoost: true },
      { type: 'living', min: Math.max(livColMinS, r.bed3 ? 9.5 : 0), preferred: isWide40to50 ? 11.0 : Math.max(livW.preferred, hasDrawing ? drawW.preferred : 0), max: isWide40to50 ? 13.5 : Math.max(livW.max, drawW.max) },
      { type: 'kitchen', min: Math.max(kitW.min, dinW.min), preferred: Math.max(kitW.preferred, dinW.preferred), max: Math.max(kitW.max, dinW.max) },
    ]);
  }
  if (!colWidths) return null;
  const [cL, cC, cR] = sliceSpan(x0, W, colWidths);

  const r2Max = hasWing ? Math.max(10.0, roundFt(14.9 - stepFt, 2)) : 14.9;
  const rHeights = solveAxisFlex(H, [
    { type: 'other_bedroom', min: r.bed3 ? 12.25 : 9.5, preferred: r.bed3 ? 13.5 : 12.5, max: 14.9, noBoost: true },
    { type: 'dining', min: 9.0, preferred: 10.25, max: 14.5 },
    { type: 'master_bedroom', min: 10.0, preferred: Math.min(13.0, r2Max), max: r2Max, noBoost: true },
  ]);
  if (!rHeights) return null;
  const [r0, r1, r2] = sliceSpan(y0, H, rHeights);

  const eastSplit = computeNsEastColSplit(y0, H, r0.size, r1.start, cR.size);
  if (!eastSplit) return null;

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  // WEST: Bigger Bed 2 | Bigger Baths + Pass | Bigger Master (stepped forward on Option 3 L-shape!)
  rooms.push(mkRoom(r.bed2, cL.start, r0.start, cL.size, r0.size));
  if (!placeWestBathsWithPassage(rooms, r, cL.start, r1.start, cL.size, r1.size, true, pIdxRef)) return null;
  rooms.push(mkRoom(r.master, cL.start, r2.start, cL.size, roundFt(r2.size + stepFt, 3)));

  // CENTER: Front South = BIG Living Hall (or Drawing Room when enabled — NO foyer!)
  const frontRec = frontReceptionRoom(r);
  rooms.push(mkRoom(frontRec, cC.start, r2.start, cC.size, r2.size, hasDrawing ? {} : { mergeGroup: 'living' }));

  if (r.bed3) {
    const pStripH = 3.25;
    const b3H = roundFt(r0.size - pStripH - T, 3);
    if (b3H < 8.0) return null;
    rooms.push(mkRoom(r.bed3, cC.start, r0.start, cC.size, b3H));
    rooms.push(mkPassage(0, pIdxRef.n++, cC.start, roundFt(r0.start + b3H + T, 3), cC.size, pStripH, 'Passage'));
    if (hasDrawing) rooms.push(mkRoom(r.living, cC.start, r1.start, cC.size, r1.size, { mergeGroup: 'living' }));
    else rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r1.start, cC.size, r1.size));
  } else {
    if (hasDrawing) {
      rooms.push(mkRoom(r.living, cC.start, r0.start, cC.size, r0.size, { mergeGroup: 'living' }));
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r1.start, cC.size, r1.size));
    } else {
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r0.start, cC.size, r0.size));
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r1.start, cC.size, r1.size));
    }
  }

  // EAST: NE=Pooja (seamless with Living!) | E=Dining | SE=Kitchen (depth strictly <= 7.5 ft!)
  if (hasPooja) {
    placeNePoojaWithLiving(rooms, r.pooja, r.living, cR.start, y0, cR.size, eastSplit.neH, plotWidth, wIdxRef, 'living');
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cR.start, y0, cR.size, eastSplit.neH));
  }
  rooms.push(mkRoom(r.dining, cR.start, eastSplit.dinY, cR.size, eastSplit.dinH));
  rooms.push(mkRoom(r.kitchen, cR.start, eastSplit.kitY, cR.size, eastSplit.kitH));

  return {
    rooms,
    strategyId: altVariant ? 'S_3COL_ALT' : 'S_3COL_VASTU',
    strategyLabel: hasDrawing
      ? '3-Column South Vastu (Drawing Entry)'
      : '3-Column South Vastu (Open Living Hall)',
    preferredEntryRoomIds: [frontRec.id],
  };
}

function buildSouth4Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner = null) {
  if (W < 34.5 || H < 28.0) return null;

  const hasWing = Boolean(wingInner && Math.abs(wingInner.x - x0) <= 0.1 && Math.abs(wingInner.y - (y0 + H)) <= 0.1);
  const stepFt = hasWing ? roundFt(wingInner.h, 3) : 0;

  let colWidths = null;
  if (hasWing) {
    const rest = solveAxisFlex(roundFt(W - wingInner.w - T, 3), [
      { type: 'living', min: 10.0, preferred: 12.0, max: 14.5 },
      { type: 'drawing', min: 9.0, preferred: 11.0, max: 13.5 },
      { type: 'kitchen', min: 8.5, preferred: 10.5, max: 13.0 },
    ]);
    if (rest) colWidths = [wingInner.w, rest[0], rest[1], rest[2]];
  } else {
    colWidths = solveAxisFlex(W, [
      { type: 'master_bedroom', min: 10.5, preferred: 12.5, max: 14.9, noBoost: true },
      { type: 'living', min: 10.0, preferred: 12.0, max: 14.5 },
      { type: 'drawing', min: 9.0, preferred: 11.0, max: 13.5 },
      { type: 'kitchen', min: 8.5, preferred: 10.5, max: 13.0 },
    ]);
  }
  if (!colWidths) return null;
  const [c0, c1, c2, c3] = sliceSpan(x0, W, colWidths);

  const r2Max = hasWing ? Math.max(10.0, roundFt(14.9 - stepFt, 2)) : 14.9;
  const rHeights = solveAxisFlex(H, [
    { type: 'other_bedroom', min: r.bed3 ? 12.25 : 10.0, preferred: r.bed3 ? 13.5 : 12.5, max: 14.9, noBoost: true },
    { type: 'dining', min: 9.0, preferred: 10.5, max: 17.25 },
    { type: 'master_bedroom', min: 10.0, preferred: Math.min(13.5, r2Max), max: r2Max, noBoost: true },
  ]);
  if (!rHeights) return null;
  const [r0, r1, r2] = sliceSpan(y0, H, rHeights);

  const eastSplit = computeNsEastColSplit(y0, H, r0.size, r1.start, c3.size);
  if (!eastSplit) return null;

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  rooms.push(mkRoom(r.bed2, c0.start, r0.start, c0.size, r0.size));
  if (!placeWestBathsWithPassage(rooms, r, c0.start, r1.start, c0.size, r1.size, true, pIdxRef)) return null;
  rooms.push(mkRoom(r.master, c0.start, r2.start, c0.size, roundFt(r2.size + stepFt, 3)));

  if (r.bed3) {
    const pStripH = 3.25;
    const b3H = roundFt(r0.size - pStripH - T, 3);
    if (b3H < 8.0) return null;
    rooms.push(mkRoom(r.bed3, c1.start, r0.start, c1.size, b3H));
    rooms.push(mkPassage(0, pIdxRef.n++, c1.start, roundFt(r0.start + b3H + T, 3), c1.size, pStripH, 'Passage'));
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, c1.start, r0.start, c1.size, r0.size));
  }
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, c1.start, r1.start, c1.size, r1.size));
  if (hasDrawing) {
    rooms.push(mkRoom(r.drawing, c1.start, r2.start, c1.size, r2.size));
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, c1.start, r2.start, c1.size, r2.size));
  }

  rooms.push(mkRoom(r.living, c2.start, r0.start, c2.size, r0.size, { mergeGroup: 'living' }));
  rooms.push(mkMergedWing(r.dining.id, 'dining', r.dining.name, 'dining', 0, wIdxRef.n++, c2.start, r1.start, c2.size, r1.size));
  if (r.utility && !_activeAiPrefs?.disableUtility) {
    rooms.push(mkRoom(r.utility, c2.start, r2.start, c2.size, r2.size));
  } else {
    rooms.push(mkMergedWing(r.dining.id, 'dining', r.dining.name, 'dining', 0, wIdxRef.n++, c2.start, r2.start, c2.size, r2.size));
  }

  if (hasPooja) {
    placeNePoojaWithLiving(rooms, r.pooja, r.living, c3.start, y0, c3.size, eastSplit.neH, plotWidth, wIdxRef, 'living');
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, c3.start, y0, c3.size, eastSplit.neH));
  }
  rooms.push(mkRoom(r.dining, c3.start, eastSplit.dinY, c3.size, eastSplit.dinH, { mergeGroup: 'dining' }));
  rooms.push(mkRoom(r.kitchen, c3.start, eastSplit.kitY, c3.size, eastSplit.kitH));

  return {
    rooms,
    strategyId: 'S_4COL_GRAND',
    strategyLabel: hasDrawing
      ? '4-Column South Grand (Drawing Entry)'
      : '4-Column South Grand (Open Living Hall)',
    preferredEntryRoomIds: [hasDrawing ? r.drawing.id : r.living.id],
  };
}

/* ============================================================================
 * 3. EAST-FACING BUILDERS (Road = East x0+W)
 * ============================================================================ */

function buildEast2Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner = null) {
  if (r.bed3) return null;
  if (hasDrawing && W < 33.5) return null;
  if (W < 27.0 || W > 40.0 || H < 19.0) return null;

  const hasWing = Boolean(wingInner && Math.abs(wingInner.x - (x0 + W)) <= 0.1 && Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1);

  const bed2W = getRoomWidthRange('other_bedroom', plotWidth);
  const livW = getRoomWidthRange('living', plotWidth);
  const mastW = getRoomWidthRange('master_bedroom', plotWidth);
  const kitW = getRoomWidthRange('kitchen', plotWidth);
  const dinW = getRoomWidthRange('dining', plotWidth);
  const poojaW = getRoomWidthRange('pooja', plotWidth);

  const leftSplit = solveAxisFlex(H, [
    { type: 'other_bedroom', ...bed2W, min: Math.max(bed2W.min, 10.0), max: 14.9, noBoost: true },
    { type: 'master_bedroom', ...mastW, min: Math.max(mastW.min, 10.0), max: 14.9, noBoost: true },
  ]);
  const rightSplit = hasWing
    ? (H - wingInner.h - T >= (hasDrawing ? 11.75 : livW.min) ? [roundFt(H - wingInner.h - T, 3), wingInner.h] : null)
    : solveAxisFlex(H, [
        { type: 'living', ...livW, min: hasDrawing ? 11.75 : livW.min },
        { type: 'kitchen', min: Math.max(kitW.min, dinW.min), preferred: Math.max(kitW.preferred, dinW.preferred), max: Math.max(kitW.max, dinW.max) },
      ]);
  if (!leftSplit || !rightSplit) return null;
  const [hNW, hSW] = leftSplit;
  const [hNE, hSE] = rightSplit;

  // Give West bedrooms generous length (capped <= 14.9 ft) while keeping East Drawing/Living balanced!
  const dinShrink = _activeAiPrefs?.roomSizeBias?.f0_dining || _activeAiPrefs?.roomSizeBias?.dining;
  const dinRatioFrac = (dinShrink && (dinShrink.widthDelta < 0 || dinShrink.depthDelta < 0))
    ? 0.64
    : (hasDrawing ? 0.49 : 0.54);
  const seamX = roundFt(x0 + clamp(W * dinRatioFrac, 15.0, Math.min(20.0, W - (hasDrawing ? 16.0 : 12.5) - T)), 3);
  const westSpan = seamX - x0;
  const eastSpan = (x0 + W) - (seamX + T);
  if (westSpan < 13.4 || eastSpan < (hasDrawing ? 15.75 : 12.0)) return null;

  const rooms = [];
  let pIdx = 1;
  const wIdxRef = { n: 1 };

  // West Half: Bigger Bed 2 + Bigger Common Bath | Bigger Master + Bigger Attached Bath
  const bathBias = _activeAiPrefs?.roomSizeBias?.f0_bath_master
    || _activeAiPrefs?.roomSizeBias?.f0_bath_common
    || _activeAiPrefs?.roomSizeBias?.f0_bath_bed2
    || _activeAiPrefs?.roomSizeBias?.attached_bath
    || _activeAiPrefs?.roomSizeBias?.common_bath;
  const bathDelta = Number.isFinite(bathBias?.depthDelta) ? bathBias.depthDelta : (Number.isFinite(bathBias?.widthDelta) ? bathBias.widthDelta : 0);
  const maxSafeBathWD = Math.max(4.25, Math.min(5.75, roundFt(westSpan - 10.0 - T, 3)));
  const bathWD = roundFt(clamp(5.0 + clamp(bathDelta, -0.75, 0.75), 4.25, maxSafeBathWD), 3);
  const b2D = roundFt(westSpan - bathWD - T, 3);
  const cbH = roundFt(clamp(hNW - 3.5 - T, 4.25, 8.25), 3);
  const cbPassH = roundFt(hNW - cbH - T, 3);
  const abH = roundFt(clamp(hSW - 3.5 - T, 4.25, 8.25), 3);
  const abPassH = roundFt(hSW - abH - T, 3);
  if (b2D < 9.5 || b2D > 15.0 || cbPassH < 3.0 || abPassH < 3.0) return null;

  rooms.push(mkRoom(r.bed2, x0, y0, b2D, hNW));
  const e2BathTop = (_activeAiPrefs?.preferBathBed2 === true && r.bathBed2) ? r.bathBed2 : r.bathCommon;
  rooms.push(mkRoom(e2BathTop, roundFt(x0 + b2D + T, 3), y0, bathWD, cbH));
  rooms.push(mkPassage(0, pIdx++, roundFt(x0 + b2D + T, 3), roundFt(y0 + cbH + T, 3), bathWD, cbPassH));

  rooms.push(mkRoom(r.master, x0, roundFt(y0 + hNW + T, 3), b2D, hSW));
  rooms.push(mkPassage(0, pIdx++, roundFt(x0 + b2D + T, 3), roundFt(y0 + hNW + T, 3), bathWD, abPassH));
  rooms.push(mkRoom(r.bathMaster, roundFt(x0 + b2D + T, 3), roundFt(y0 + hNW + T + abPassH + T, 3), bathWD, abH));

  // East Half: NO FOYER! Drawing (when enabled) cleanly on East Front + Living Hall + NE Pooja!
  const ex0 = roundFt(seamX + T, 3);
  if (hasDrawing) {
    const drawW = roundFt(clamp(eastSpan - 7.25 - T, 7.5, 9.0), 3);
    const livD = roundFt(eastSpan - drawW - T, 3);
    if (livD < 7.25 || drawW < 7.5) return null;
    if (hasPooja) {
      const pD = 4.5;
      const pH = roundFt(clamp(4.0, 3.85, Math.min(4.75, hNE - 7.5 - T)), 3);
      const drawH = roundFt(hNE - pH - T, 3);
      const aboveDrawW = roundFt(drawW - pD - T, 3);
      if (drawH < 7.5 || drawH > 9.0 || aboveDrawW < 1.5) return null;
      rooms.push(mkRoom(r.living, ex0, y0, livD, hNE, { mergeGroup: 'living' }));
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(ex0 + livD + T, 3), y0, aboveDrawW, pH));
      rooms.push(mkRoom(r.pooja, roundFt(ex0 + eastSpan - pD, 3), y0, pD, pH));
      rooms.push(mkRoom(r.drawing, roundFt(ex0 + livD + T, 3), roundFt(y0 + pH + T, 3), drawW, drawH));
    } else {
      const drawH = Math.min(9.0, hNE);
      const topStripH = roundFt(hNE - drawH - T, 3);
      rooms.push(mkRoom(r.living, ex0, y0, livD, hNE, { mergeGroup: 'living' }));
      if (topStripH >= 1.5) {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(ex0 + livD + T, 3), y0, drawW, topStripH));
        rooms.push(mkRoom(r.drawing, roundFt(ex0 + livD + T, 3), roundFt(y0 + topStripH + T, 3), drawW, drawH));
      } else {
        rooms.push(mkRoom(r.drawing, roundFt(ex0 + livD + T, 3), y0, drawW, hNE));
      }
    }
  } else if (hasPooja) {
    const pD = roundFt(clamp(4.75, 4.25, 5.5), 3);
    const pH = roundFt(clamp(4.5, 4.0, Math.min(poojaW.max, hNE - 4.0 - T)), 3);
    const livD = roundFt(eastSpan - pD - T, 3);
    const wingH = roundFt(hNE - pH - T, 3);
    if (livD < 8.5 || wingH < 3.85 || pH < 4.0) return null;
    rooms.push(mkRoom(r.living, ex0, y0, livD, hNE, { mergeGroup: 'living' }));
    rooms.push(mkRoom(r.pooja, roundFt(ex0 + livD + T, 3), y0, pD, pH));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(ex0 + livD + T, 3), roundFt(y0 + pH + T, 3), pD, wingH));
  } else {
    rooms.push(mkRoom(r.living, ex0, y0, eastSpan, hNE, { mergeGroup: 'living' }));
  }

  // Kitchen length (E-W plot-depth axis = rect.w) strictly <= 7.5 ft; when East SE L-wing is active,
  // Kitchen sits flush inside the stepped-forward SE wing wall and Dining expands seamlessly behind it!
  const seEndX = hasWing ? roundFt(wingInner.x + wingInner.w, 3) : roundFt(x0 + W, 3);
  const seTotalD = roundFt(seEndX - ex0, 3);
  const kitD = roundFt(clamp(seTotalD - 7.0 - T, 6.75, 7.5), 3);
  const dinAreaSpan = roundFt(seTotalD - kitD - T, 3);
  if (dinAreaSpan < 6.6 || kitD < 6.5) return null;

  const dinShrinkWanted = dinShrink && (dinShrink.widthDelta < 0 || dinShrink.depthDelta < 0);
  if (dinShrinkWanted && !hasDrawing && dinAreaSpan >= 10.25) {
    const compactDinD = roundFt(clamp(7.75, 7.0, dinAreaSpan - 2.2 - T), 3);
    const livExtW = roundFt(dinAreaSpan - compactDinD - T, 3);
    if (livExtW >= 2.2 && compactDinD >= 7.0) {
      const rowY = roundFt(y0 + hNE + T, 3);
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, ex0, rowY, livExtW, hSE));
      rooms.push(mkRoom(r.dining, roundFt(ex0 + livExtW + T, 3), rowY, compactDinD, hSE));
      rooms.push(mkRoom(r.kitchen, roundFt(ex0 + livExtW + T + compactDinD + T, 3), rowY, kitD, hSE));
    } else {
      rooms.push(mkRoom(r.dining, ex0, roundFt(y0 + hNE + T, 3), dinAreaSpan, hSE));
      rooms.push(mkRoom(r.kitchen, roundFt(ex0 + dinAreaSpan + T, 3), roundFt(y0 + hNE + T, 3), kitD, hSE));
    }
  } else {
    rooms.push(mkRoom(r.dining, ex0, roundFt(y0 + hNE + T, 3), dinAreaSpan, hSE));
    rooms.push(mkRoom(r.kitchen, roundFt(ex0 + dinAreaSpan + T, 3), roundFt(y0 + hNE + T, 3), kitD, hSE));
  }

  return {
    rooms,
    strategyId: 'E_2ROW_COMPACT',
    strategyLabel: hasDrawing
      ? 'Compact 2-Row East Vastu (Drawing Entry)'
      : 'Compact 2-Row East Vastu (Open Living Entry)',
    preferredEntryRoomIds: [hasDrawing ? r.drawing.id : r.living.id],
  };
}

function buildEast3Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, altVariant = false, wingInner = null) {
  if (W < 27.5 || H < 29.75) return null;

  const hasWing = Boolean(wingInner && Math.abs(wingInner.x - (x0 + W)) <= 0.1 && Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1);

  const mastW = getRoomWidthRange('master_bedroom', plotWidth);
  const bed2W = getRoomWidthRange('other_bedroom', plotWidth);
  const kitW = getRoomWidthRange('kitchen', plotWidth);
  const dinW = getRoomWidthRange('dining', plotWidth);
  const livW = getRoomWidthRange('living', plotWidth);
  const drawW = getRoomWidthRange('drawing', plotWidth);

  const r0CapE = Math.min(bed2W.max, 14.9);
  const r2CapE = Math.min(mastW.max, 14.9);
  const rowHeights = hasWing
    ? (() => {
        const rest = solveAxisFlex(roundFt(H - wingInner.h - T, 3), [
          { type: 'other_bedroom', min: Math.max(bed2W.min, 9.0), preferred: Math.min(r0CapE, Math.max(bed2W.preferred, 10.5) + 0.5), max: r0CapE, noBoost: true },
          { type: 'living', min: Math.max(livW.min, 10.0), preferred: hasDrawing ? drawW.preferred : Math.max(livW.preferred, 11.0), max: 17.5 },
        ]);
        return rest ? [rest[0], rest[1], wingInner.h] : null;
      })()
    : solveAxisFlex(H, [
        { type: 'other_bedroom', min: Math.max(bed2W.min, 9.0), preferred: Math.min(r0CapE, Math.max(bed2W.preferred, 10.5) + 0.5), max: r0CapE, noBoost: true },
        { type: 'living', min: Math.max(livW.min, 10.0), preferred: hasDrawing ? drawW.preferred : Math.max(livW.preferred, 11.0), max: 17.5 },
        { type: 'master_bedroom', min: Math.max(mastW.min, kitW.min, dinW.min), preferred: Math.min(r2CapE, Math.max(mastW.preferred, kitW.preferred) + 0.5), max: r2CapE, noBoost: true },
      ]);
  if (!rowHeights) return null;
  const [r0, r1, r2] = sliceSpan(y0, H, rowHeights);

  const colWidths = solveAxisFlex(W, [
    { type: 'master_bedroom', min: 10.0, preferred: 14.0, max: 14.9, noBoost: true },
    { type: 'dining', min: 8.5, preferred: 10.5, max: 14.9, noBoost: true },
    { type: 'living', min: 9.5, preferred: 12.0, max: 19.0 },
  ]);
  if (!colWidths) return null;
  const [cL, cC, cR] = sliceSpan(x0, W, colWidths);

  // Kitchen length (E-W depth axis = rect.w) strictly <= 7.5 ft; freed width expands Dining seamlessly!
  const kitD = 7.25;
  const seEndX = hasWing ? roundFt(wingInner.x + wingInner.w, 3) : roundFt(x0 + W, 3);
  const kitX = roundFt(seEndX - kitD, 3);
  const dinWTotal = roundFt(kitX - T - cC.start, 3);
  if (dinWTotal < 7.0) return null;

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  // WEST REAR: Bigger Bed 2 | Bigger Baths + Pass | Bigger Master
  rooms.push(mkRoom(r.bed2, cL.start, r0.start, cL.size, r0.size));
  if (!placeWestBathsWithPassage(rooms, r, cL.start, r1.start, cL.size, r1.size, true, pIdxRef)) return null;
  rooms.push(mkRoom(r.master, cL.start, r2.start, cL.size, r2.size));

  // CENTER: N=Bed3 (capped <= 14.5) or Living wing | C=Living Hall | S=Dining (w/ optional Utility if wide so <= 2.25:1!)
  if (r.bed3) {
    if (cC.size > 14.9 && cC.size - 14.0 - T >= 1.5) {
      const b3W = 14.0;
      const b3Rem = roundFt(cC.size - b3W - T, 3);
      rooms.push(mkRoom(r.bed3, cC.start, r0.start, b3W, r0.size));
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(cC.start + b3W + T, 3), r0.start, b3Rem, r0.size));
    } else {
      rooms.push(mkRoom(r.bed3, cC.start, r0.start, cC.size, r0.size));
    }
    rooms.push(mkRoom(r.living, cC.start, r1.start, cC.size, r1.size, { mergeGroup: 'living' }));
  } else {
    rooms.push(mkRoom(r.living, cC.start, r0.start, cC.size, r0.size, { mergeGroup: 'living' }));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r1.start, cC.size, r1.size));
  }
  const maxDinWByRatio = roundFt(r2.size * 2.18, 3);
  if (dinWTotal > maxDinWByRatio && r.utility && dinWTotal - 4.5 - T >= 7.0) {
    const utilW = roundFt(clamp(dinWTotal - maxDinWByRatio - T, 4.5, 8.0), 3);
    const dinRemW = roundFt(dinWTotal - utilW - T, 3);
    if (dinRemW / r2.size > 2.35 || utilW / r2.size > 2.2) return null;
    rooms.push(mkRoom(r.utility, cC.start, r2.start, utilW, r2.size));
    rooms.push(mkRoom(r.dining, roundFt(cC.start + utilW + T, 3), r2.start, dinRemW, r2.size));
  } else {
    if (dinWTotal / r2.size > 2.35) return null;
    rooms.push(mkRoom(r.dining, cC.start, r2.start, dinWTotal, r2.size));
  }

  // EAST FRONT: NE=Pooja (merged seamlessly into Living!) | E=Living wing OR Drawing Room (NO Foyer!) | SE=Kitchen (<= 7.5 ft!)
  if (hasPooja) {
    placeNePoojaWithLiving(rooms, r.pooja, r.living, cR.start, r0.start, cR.size, r0.size, plotWidth, wIdxRef, 'living');
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cR.start, r0.start, cR.size, r0.size));
  }
  const frontRec = hasDrawing ? r.drawing : null;
  if (frontRec) {
    rooms.push(mkRoom(frontRec, cR.start, r1.start, cR.size, r1.size));
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cR.start, r1.start, cR.size, r1.size));
  }
  rooms.push(mkRoom(r.kitchen, kitX, r2.start, kitD, r2.size));

  return {
    rooms,
    strategyId: altVariant ? 'E_3ROW_ALT' : 'E_3ROW_VASTU',
    strategyLabel: hasDrawing
      ? '3-Row East Vastu (Drawing Entry)'
      : '3-Row East Vastu (Open Living Hall)',
    preferredEntryRoomIds: [hasDrawing ? r.drawing.id : r.living.id],
  };
}

function buildEast4Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing) {
  if (W < 30.0 || H < 34.0) return null;
  const rowH = solveAxisFlex(H, [
    { type: 'other_bedroom', min: 9.5, preferred: 10.75, max: 13.5 },
    { type: 'living', min: 9.5, preferred: 11.25, max: 14.0 },
    { type: 'drawing', min: 9.0, preferred: 10.5, max: 13.0 },
    { type: 'master_bedroom', min: 9.5, preferred: 11.0, max: 13.5 },
  ]);
  if (!rowH) return null;
  const [r0, r1, r2, r3] = sliceSpan(y0, H, rowH);

  const colW = solveAxisFlex(W, [
    { type: 'master_bedroom', min: 10.0, preferred: 14.0, max: 16.0 },
    { type: 'dining', min: 9.0, preferred: 10.5, max: 14.0 },
    { type: 'living', min: 9.5, preferred: 11.5, max: 15.0 },
  ]);
  if (!colW) return null;
  const [cL, cC, cR] = sliceSpan(x0, W, colW);

  const kitD = 7.25;
  const kitX = roundFt((x0 + W) - kitD, 3);
  const dinWTotal = roundFt(kitX - T - cC.start, 3);
  if (dinWTotal < 7.0 || dinWTotal / r3.size > 2.2) return null;

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  rooms.push(mkRoom(r.bed2, cL.start, r0.start, cL.size, r0.size));
  if (r.bed3) rooms.push(mkRoom(r.bed3, cL.start, r1.start, cL.size, r1.size));
  else rooms.push(mkMergedWing(r.bed2.id, 'other_bedroom', r.bed2.name, 'bed2', 0, wIdxRef.n++, cL.start, r1.start, cL.size, r1.size));
  if (!placeWestBathsWithPassage(rooms, r, cL.start, r2.start, cL.size, r2.size, true, pIdxRef)) return null;
  rooms.push(mkRoom(r.master, cL.start, r3.start, cL.size, r3.size));

  rooms.push(mkRoom(r.living, cC.start, r0.start, cC.size, r0.size, { mergeGroup: 'living' }));
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r1.start, cC.size, r1.size));
  rooms.push(mkRoom(r.utility, cC.start, r2.start, cC.size, r2.size));
  rooms.push(mkRoom(r.dining, cC.start, r3.start, dinWTotal, r3.size, { mergeGroup: 'dining' }));

  if (hasPooja) {
    placeNePoojaWithLiving(rooms, r.pooja, r.living, cR.start, r0.start, cR.size, r0.size, plotWidth, wIdxRef, 'living');
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cR.start, r0.start, cR.size, r0.size));
  }
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cR.start, r1.start, cR.size, r1.size));
  if (hasDrawing) rooms.push(mkRoom(r.drawing, cR.start, r2.start, cR.size, r2.size));
  else rooms.push(mkMergedWing(r.dining.id, 'dining', r.dining.name, 'dining', 0, wIdxRef.n++, cR.start, r2.start, cR.size, r2.size));
  rooms.push(mkRoom(r.kitchen, kitX, r3.start, kitD, r3.size));

  return {
    rooms,
    strategyId: 'E_4ROW_GRAND',
    strategyLabel: hasDrawing
      ? '4-Row East Grand (Drawing Entry)'
      : '4-Row East Grand (Open Living Hall)',
    preferredEntryRoomIds: [hasDrawing ? r.drawing.id : r.living.id],
  };
}

/* ============================================================================
 * 4. WEST-FACING BUILDERS (Road = West x0)
 * ============================================================================ */

/**
 * Clean Civil-Engineered West-Facing Spine Layout (W_SPINE_VASTU):
 *   South (RIGHT) side, front (West) → back (East):
 *     Master Bed (SW) → Att. Bath (Master) → Att. Bath (Bed 2) → Bedroom 2 → Kitchen (SE)
 *   North (LEFT) side, front (West) → back (East):
 *     ONE clean open Living Hall (NO Common Bath, NO Utility clutter, NO wall stubs!)
 *     → Dining positioned DIRECTLY IN FRONT of Bedroom 2 (connected straight to Kitchen SE!)
 *     → Pooja tucked cleanly in NE corner (East+North windows, reachable from Living Hall!)
 *   Note: Exterior Backyard Corner Washroom serves Options 1 & 3 outdoors in non-NE rear corner.
 */
function buildWestSpine(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner = null) {
  const hasWing = Boolean(
    wingInner &&
    Math.abs((wingInner.x + wingInner.w) - x0) <= 0.1 &&
    Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1
  );
  const stepFt = hasWing ? roundFt(x0 - wingInner.x, 3) : 0;
  const sX0 = hasWing ? wingInner.x : x0;
  const sW = roundFt(W + stepFt, 3);

  if (hasDrawing && W < 35.0) return null;
  if (sW < 33.5 || W < 30.0 || H < 20.5) return null;

  // South row width: locked to frontWingInnerRect height on Option 3 L-shape; else up to 14 ft (Master & Bed 2 up to 14×16!)
  const hS = hasWing
    ? roundFt(wingInner.h, 3)
    : roundFt(clamp(H * 0.44, 9.5, 14.0), 3);
  const hN = roundFt(H - hS - T, 3);
  if (hN < 10.5 || hS < 9.5) return null;

  // 5 bays along E–W South chain depth sW (4 internal walls = 1.5 ft):
  //   Master | Att. Bath (M) | Att. Bath (B2) | Bedroom 2 | Kitchen (SE, strictly <= 7.5 ft!)
  const mMin = Math.max(sW >= 36.0 ? 10.0 : (sW >= 35.0 ? 9.5 : 9.0), hasDrawing ? 8.6 + stepFt : 6.0 + stepFt);
  const bathSpineMin = sW >= 35.5 ? 4.35 : 4.22;
  const bayWidths = solveAxisFlex(sW, [
    { type: 'master_bedroom', min: mMin, preferred: 12.75, max: 15.0, noBoost: true },
    { type: 'attached_bath',  min: bathSpineMin, preferred: 4.85, max: 5.5, noBoost: true },
    { type: 'attached_bath',  min: bathSpineMin, preferred: 4.85, max: 5.5, noBoost: true },
    { type: 'other_bedroom',  min: 9.0, preferred: 12.25, max: 15.0, noBoost: true },
    { type: 'kitchen',        min: 6.5, preferred: 7.25, max: 7.5, noBoost: true },
  ]);
  if (!bayWidths) return null;
  const [bM, bBM, bB2, bBed2, bKit] = sliceSpan(sX0, sW, bayWidths);
  if (!r.bathBed2) return null;
  // North Living portion inside innerRect must fit seating cleanly
  const livBaseW = roundFt((bM.start + bM.size) - x0, 3);
  if (livBaseW < 6.0) return null;

  const yS = roundFt(y0 + hN + T, 3);
  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  // === SOUTH (RIGHT) CHAIN: Master (SW) -> Att. Bath M -> Att. Bath B2 -> Bed 2 -> Kitchen (SE, <= 7.5 ft!) ===
  const bathH = roundFt(clamp(hS - 3.25 - T, 4.25, 8.5), 3);
  const passS = roundFt(hS - bathH - T, 3);
  if (bathH < 4.25 || passS < 3.0 || Math.max(bathH, bBM.size) / Math.min(bathH, bBM.size) > 2.15) return null;

  rooms.push(mkRoom(r.master, bM.start, yS, bM.size, hS));
  const passSpanW = roundFt(bBM.size + T + bB2.size, 3);
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bBM.start, yS, passSpanW, passS));
  rooms.push(mkRoom(r.bathMaster, bBM.start, roundFt(yS + passS + T, 3), bBM.size, bathH));
  rooms.push(mkRoom(r.bathBed2, bB2.start, roundFt(yS + passS + T, 3), bB2.size, bathH));
  rooms.push(mkRoom(r.bed2, bBed2.start, yS, bBed2.size, hS));
  rooms.push(mkRoom(r.kitchen, bKit.start, yS, bKit.size, hS));

  // === NORTH (LEFT) PUBLIC ZONE: ZERO Common Bath, ONE clean open hall ===
  const frontRec = hasDrawing ? r.drawing : r.living;
  if (hasDrawing) {
    if (livBaseW < 8.5) return null;
    rooms.push(mkRoom(r.drawing, x0, y0, livBaseW, hN));
    rooms.push(mkRoom(r.living, bBM.start, y0, passSpanW, hN, { mergeGroup: 'living' }));
  } else {
    const livSpanW = roundFt(livBaseW + T + passSpanW, 3);
    rooms.push(mkRoom(r.living, x0, y0, livSpanW, hN, { mergeGroup: 'living' }));
  }

  const pH = hasPooja ? roundFt(clamp(4.75, 4.0, Math.min(5.25, hN - 7.0 - T)), 3) : 0;
  const openEastH = hasPooja ? roundFt(hN - pH - T, 3) : hN;
  if (hasPooja && (openEastH < 6.8 || pH < 4.0)) return null;

  const pRng = hasPooja ? getRoomWidthRange('pooja', plotWidth) : null;
  const placeSpinePooja = () => {
    const maxWithSide = roundFt(bKit.size - 3.0 - T, 3);
    if (maxWithSide >= 4.0) {
      const pW = roundFt(clamp(pRng.preferred, 4.0, Math.min(pRng.max, maxWithSide)), 3);
      const passLeftW = roundFt(bKit.size - pW - T, 3);
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bKit.start, y0, passLeftW, pH));
      rooms.push(mkRoom(r.pooja, roundFt(bKit.start + passLeftW + T, 3), y0, pW, pH));
      return true;
    }
    if (bKit.size <= pRng.max + 0.05) {
      rooms.push(mkRoom(r.pooja, bKit.start, y0, bKit.size, pH));
      return true;
    }
    const pW = r.bed3 && roundFt(bKit.size - 4.0 - T, 3) >= 2.15
      ? 4.0
      : roundFt(clamp(4.5, 4.0, pRng.max), 3);
    const passLeftW = roundFt(bKit.size - pW - T, 3);
    if (passLeftW < 1.2) return false;
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bKit.start, y0, passLeftW, pH));
    rooms.push(mkRoom(r.pooja, roundFt(bKit.start + passLeftW + T, 3), y0, pW, pH));
    return true;
  };

  if (r.bed3) {
    const pStripH = 3.5;
    const rawB3H = roundFt(hN - pStripH - T, 3);
    if (rawB3H < 8.5) return null;
    if (rawB3H > 15.5 + 4.0 + T) {
      const b3H = 15.5;
      const topH = roundFt(rawB3H - b3H - T, 3);
      rooms.push(mkRoom(r.utility, bBed2.start, y0, bBed2.size, topH));
      rooms.push(mkRoom(r.bed3, bBed2.start, roundFt(y0 + topH + T, 3), bBed2.size, b3H));
    } else {
      rooms.push(mkRoom(r.bed3, bBed2.start, y0, bBed2.size, rawB3H));
    }
    rooms.push(mkPassage(0, pIdxRef.n++, bBed2.start, roundFt(y0 + hN - pStripH, 3), bBed2.size, pStripH, 'Passage'));

    if (hasPooja) {
      if (!placeSpinePooja()) return null;
      const dinH3 = Math.min(openEastH, 13.5);
      const midH3 = roundFt(openEastH - dinH3 - T, 3);
      if (midH3 >= 1.2) {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bKit.start, roundFt(y0 + pH + T, 3), bKit.size, midH3));
        rooms.push(mkRoom(r.dining, bKit.start, roundFt(y0 + hN - dinH3, 3), bKit.size, dinH3, { mergeGroup: 'dining' }));
      } else {
        rooms.push(mkRoom(r.dining, bKit.start, roundFt(y0 + pH + T, 3), bKit.size, openEastH, { mergeGroup: 'dining' }));
      }
    } else {
      const dinH3 = Math.min(hN, 13.5);
      const topH3 = roundFt(hN - dinH3 - T, 3);
      if (topH3 >= 1.2) {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bKit.start, y0, bKit.size, topH3));
        rooms.push(mkRoom(r.dining, bKit.start, roundFt(y0 + hN - dinH3, 3), bKit.size, dinH3, { mergeGroup: 'dining' }));
      } else {
        rooms.push(mkRoom(r.dining, bKit.start, y0, bKit.size, hN, { mergeGroup: 'dining' }));
      }
    }
  } else {
    // 2BHK: Keep Dining strictly smaller than Bedroom 2, ONE clean rectangle touching Kitchen SE full width!
    const bed2Area = bBed2.size * hS;
    const maxDinArea = Math.max(60, bed2Area - 10);
    const dinH = roundFt(clamp(Math.min(openEastH, 10.5), 7.25, openEastH), 3);
    const maxDinWByArea = roundFt(maxDinArea / dinH, 3);
    const desiredDinW = clamp(Math.min(13.0, maxDinWByArea), bKit.size, bKit.size + T + bBed2.size);
    const dinLeftW = desiredDinW > bKit.size + T + 1.5
      ? roundFt(clamp(desiredDinW - bKit.size - T, 0, bBed2.size), 3)
      : 0;
    const dinW = dinLeftW > 0 ? roundFt(dinLeftW + T + bKit.size, 3) : bKit.size;
    const dinX = roundFt((bKit.start + bKit.size) - dinW, 3);
    const dinY = roundFt(y0 + hN - dinH, 3);
    const topLivH = roundFt(dinY - T - y0, 3);

    if (hasPooja) {
      // Top Living strip leading East to NE Pooja (ZERO door through Dining/Kitchen!)
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bBed2.start, y0, bBed2.size, pH));
      if (!placeSpinePooja()) return null;

      // Middle band between Pooja/top-strip and Dining (when hN is tall, e.g. 40×65..55×70!)
      const midH = roundFt(dinY - T - (y0 + pH + T), 3);
      if (midH >= 0.9) {
        const spanW = roundFt(bBed2.size + T + bKit.size, 3);
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bBed2.start, roundFt(y0 + pH + T, 3), spanW, midH));
      } else {
        // When openEastH === dinH, keep horizontal alignment crisp
        const useDinY = roundFt(y0 + pH + T, 3);
        const useDinH = roundFt(hN - pH - T, 3);
        const remLeftW = dinLeftW > 0 ? roundFt(bBed2.size - dinLeftW - T, 3) : bBed2.size;
        if (remLeftW >= 1.2) {
          rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bBed2.start, useDinY, remLeftW, useDinH));
          rooms.push(mkRoom(r.dining, roundFt(bBed2.start + remLeftW + T, 3), useDinY, roundFt((bKit.start + bKit.size) - (bBed2.start + remLeftW + T), 3), useDinH));
        } else {
          rooms.push(mkRoom(r.dining, bBed2.start, useDinY, roundFt(bBed2.size + T + bKit.size, 3), useDinH));
        }
        return {
          rooms,
          strategyId: 'W_SPINE_VASTU',
          strategyLabel: hasDrawing
            ? 'West Vastu Spine (Open Hall · Drawing · Dual Att. Baths)'
            : 'West Vastu Spine (Open Hall · Dual Att. Baths)',
          preferredEntryRoomIds: [frontRec.id],
        };
      }

      // Dining row: left open Living wing (if any) + crisp Dining rectangle touching FULL Kitchen SE wall!
      const remLeftW = dinLeftW > 0 ? roundFt(bBed2.size - dinLeftW - T, 3) : bBed2.size;
      if (remLeftW >= 1.2) {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bBed2.start, dinY, remLeftW, dinH));
        rooms.push(mkRoom(r.dining, roundFt(bBed2.start + remLeftW + T, 3), dinY, roundFt((bKit.start + bKit.size) - (bBed2.start + remLeftW + T), 3), dinH));
      } else {
        rooms.push(mkRoom(r.dining, dinX, dinY, dinW, dinH));
      }
    } else {
      if (topLivH >= 2.0) {
        const spanW = roundFt(bBed2.size + T + bKit.size, 3);
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bBed2.start, y0, spanW, topLivH));
        const remLeftW = dinLeftW > 0 ? roundFt(bBed2.size - dinLeftW - T, 3) : bBed2.size;
        if (remLeftW >= 1.2) {
          rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bBed2.start, dinY, remLeftW, dinH));
          rooms.push(mkRoom(r.dining, roundFt(bBed2.start + remLeftW + T, 3), dinY, roundFt((bKit.start + bKit.size) - (bBed2.start + remLeftW + T), 3), dinH));
        } else {
          rooms.push(mkRoom(r.dining, dinX, dinY, dinW, dinH));
        }
      } else {
        const remLeftW = dinLeftW > 0 ? roundFt(bBed2.size - dinLeftW - T, 3) : bBed2.size;
        if (remLeftW >= 1.2) {
          rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bBed2.start, y0, remLeftW, hN));
          rooms.push(mkRoom(r.dining, roundFt(bBed2.start + remLeftW + T, 3), y0, roundFt((bKit.start + bKit.size) - (bBed2.start + remLeftW + T), 3), hN));
        } else {
          rooms.push(mkRoom(r.dining, bBed2.start, y0, roundFt(bBed2.size + T + bKit.size, 3), hN));
        }
      }
    }
  }

  return {
    rooms,
    strategyId: 'W_SPINE_VASTU',
    strategyLabel: hasDrawing
      ? 'West Vastu Spine (Open Hall · Drawing · Dual Att. Baths)'
      : 'West Vastu Spine (Open Hall · Dual Att. Baths)',
    preferredEntryRoomIds: [frontRec.id],
  };
}

function buildWestCompactSpine(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner = null) {
  if (r.bed3 || hasDrawing || !r.bathBed2) return null;

  const hasWing = Boolean(
    wingInner &&
    Math.abs((wingInner.x + wingInner.w) - x0) <= 0.1 &&
    Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1
  );
  const stepFt = hasWing ? roundFt(x0 - wingInner.x, 3) : 0;
  const sX0 = hasWing ? wingInner.x : x0;
  const sW = roundFt(W + stepFt, 3);
  if (sW < 29.0 || W < 25.5 || W >= 36.0 || H < 18.0) return null;

  // Row split: hS locked to frontWingInnerRect height on Option 3/L-shape (now >= 10–12 ft on 32+ ft plots!).
  const hS = hasWing
    ? roundFt(wingInner.h, 3)
    : roundFt(clamp(H * 0.48, 10.0, 12.5), 3);
  const hN = roundFt(H - hS - T, 3);
  if (hS < 9.5 || hN < 8.5) return null;

  // Comfortable real-world bathroom widths & heights (WC + shower + washbasin + door swing!)
  const targetBathW = sW >= 34.0 && W >= 30.0 ? 4.75 : 4.5;
  const minBathH = hS >= 11.0 ? 6.5 : 5.75; // >= 31 sq ft on 35×50, >= 26 sq ft even on tight 30×50!
  const targetBathH = roundFt(clamp(hS - 3.5 - T, minBathH, 7.5), 3);

  // === SOUTH ROW: Master (BIG, >= 10×10!) | Att. Bath (M, full usable size!) | Dining (compact!) | Kitchen (SE, <= 7.5 ft!) ===
  const kitD = roundFt(clamp(sW - 22.0 - 3 * T, 6.5, 7.5), 3);
  const bathSW = roundFt(clamp(targetBathW, 4.25, 5.0), 3);
  const remS = roundFt(sW - kitD - bathSW - 3 * T, 3);
  if (remS < 16.5) return null;
  // Compact Dining (7.25–8.75 ft) so Master Bedroom gets generous space, capped strictly <= 14.5 ft!
  const targetDinW = roundFt(clamp(remS * 0.36, 7.25, 8.75), 3);
  const mastW = roundFt(clamp(remS - targetDinW, 10.0, 14.5), 3);
  const dinColW = roundFt(remS - mastW, 3);
  if (dinColW < 7.25 || mastW < 10.0) return null;

  const pRng = hasPooja ? getRoomWidthRange('pooja', plotWidth) : null;
  const poojaW = hasPooja ? roundFt(clamp(4.25, 4.0, Math.min(4.75, pRng.max)), 3) : 0;

  // Comfortable full-sized attached baths; leave >= 3.50 ft on Master East alcove so Master door always sits beside Att. Bath!
  const abH = roundFt(clamp(Math.max(targetBathH, 25.5 / bathSW), 4.75, Math.min(7.5, hS - 3.5 - T)), 3);
  const mastWingH = roundFt(hS - abH - T, 3);
  if (mastWingH < 3.45 || bathSW * abH < 24.5) return null;

  // === NORTH ROW: Living Hall -> Pooja (attached directly to Bed 2 front wall!) -> Bed 2 -> Att. Bath 2 (OPPOSITE rear/East-South corner!) ===
  // Guaranteed ZERO shared wall between Pooja & Att. Bath 2, ZERO awkward middle gap, ZERO NE overlap when H >= 21.5!
  const b2TotalTarget = roundFt(clamp(W * 0.50, 15.5, 19.75), 3);
  const maxBelowNeH = roundFt(hN - H / 3 - 0.05, 3);
  if (H >= 20.5 && maxBelowNeH < 4.30) return null;
  const bathNW_rear = (hN < 10.5 || maxBelowNeH < 4.75) ? 5.75 : roundFt(clamp(targetBathW + 0.5, 4.75, 5.75), 3);
  const rawBb2H = hN < 10.5
    ? 4.35
    : roundFt(clamp(Math.max(targetBathH, 26.0 / bathNW_rear), 4.35, Math.min(6.25, hN - 4.25 - T)), 3);
  const bb2H_rear = (H >= 20.5 && maxBelowNeH >= 4.25)
    ? roundFt(clamp(rawBb2H, 4.25, maxBelowNeH), 3)
    : rawBb2H;
  if (bb2H_rear < 4.25 || bathNW_rear * bb2H_rear < 24.5) return null;

  const poojaAttachReserve = hasPooja ? (poojaW + T) : 0;
  const maxB2MainByLiv = roundFt(W - poojaAttachReserve - 8.25 - bathNW_rear - 2 * T, 3);
  const minB2Main = Math.max(9.5, roundFt(b2TotalTarget - bathNW_rear - T, 3));
  const b2MainW = roundFt(clamp(b2TotalTarget - bathNW_rear - T, 9.5, Math.min(14.5, maxB2MainByLiv)), 3);
  if (b2MainW < 9.5) return null;

  const b2TotalW = roundFt(b2MainW + T + bathNW_rear, 3);
  const b2StartX = roundFt(x0 + W - b2TotalW, 3);
  const poojaX = hasPooja ? roundFt(b2StartX - T - poojaW, 3) : null;
  const livW = roundFt((hasPooja ? poojaX - T : b2StartX) - x0, 3);
  if (livW < 7.5 || minB2Main < 9.0) return null;
  if (hasPooja && (poojaX + poojaW / 2) < x0 + W * 0.20) return null;

  // Cap Bedroom 2 height strictly <= 15.0 ft (using <= 13.5 ft when hN > 15.0 so Living strip >= 1.5 ft, zero slivers!)
  const b2MainH = hN > 15.0 ? Math.min(13.5, roundFt(hN - 1.5 - T, 3)) : hN;
  const b2ExcessH = roundFt(hN - b2MainH - (hN > 15.0 ? T : 0), 3);
  const useB2Cap = b2ExcessH >= 1.5;
  const finalB2H = useB2Cap ? b2MainH : hN;
  const b2AlcoveH = roundFt(finalB2H - bb2H_rear - T, 3);
  if (b2AlcoveH < 3.5) return null;
  const b2MainArea = b2MainW * finalB2H + bathNW_rear * b2AlcoveH;

  // Keep Dining compact & strictly smaller than Bed 2 (never stealing from Master Bed!)
  const yS = roundFt(y0 + hN + T, 3);
  const sX1 = roundFt(sX0 + mastW + T, 3);
  const sX2 = roundFt(sX1 + bathSW + T, 3);
  const sX3 = roundFt(sX2 + dinColW + T, 3);
  const dinH = roundFt(clamp(Math.min(hS, (b2MainArea - 8) / dinColW), 5.8, Math.min(hS, 10.0)), 3);
  const dinTopStripH = roundFt(hS - dinH - T, 3);
  const placeDinStrip = dinTopStripH >= 2.75;
  const finalDinH = placeDinStrip ? dinH : hS;
  if (b2MainArea < dinColW * finalDinH - 0.5) return null;

  const rooms = [];
  const wIdxRef = { n: 1 };

  // === NORTH ROW ===
  rooms.push(mkRoom(r.living, x0, y0, livW, hN, { mergeGroup: 'living' }));

  if (hasPooja) {
    const pH = roundFt(clamp(4.6, 4.0, Math.min(5.0, hN - 3.25 - T)), 3);
    const livUnderPoojaH = roundFt(hN - pH - T, 3);
    if (livUnderPoojaH < 3.0) return null;
    rooms.push(mkRoom(r.pooja, poojaX, y0, poojaW, pH));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, poojaX, roundFt(y0 + pH + T, 3), poojaW, livUnderPoojaH));
  }

  // Bedroom 2 (sharing front wall with Pooja) + Att. Bath 2 tucked on OPPOSITE (East-South rear) wall above Kitchen!
  const b2BathX = roundFt(b2StartX + b2MainW + T, 3);
  const b2BathY = roundFt(y0 + b2AlcoveH + T, 3);
  rooms.push(mkRoom(r.bed2, b2StartX, y0, b2MainW, finalB2H, { mergeGroup: 'bed_2' }));
  rooms.push(mkMergedWing(r.bed2.id, 'other_bedroom', r.bed2.name, 'bed_2', 0, wIdxRef.n++, b2BathX, y0, bathNW_rear, b2AlcoveH));
  rooms.push(mkRoom(r.bathBed2, b2BathX, b2BathY, bathNW_rear, bb2H_rear));
  if (useB2Cap) {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, b2StartX, roundFt(y0 + finalB2H + T, 3), b2TotalW, b2ExcessH));
  }

  // === SOUTH ROW ===
  rooms.push(mkRoom(r.master, sX0, yS, mastW, hS));
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, sX1, yS, bathSW, mastWingH));
  rooms.push(mkRoom(r.bathMaster, sX1, roundFt(yS + mastWingH + T, 3), bathSW, abH));

  if (placeDinStrip) {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, sX2, yS, dinColW, dinTopStripH));
    rooms.push(mkRoom(r.dining, sX2, roundFt(yS + dinTopStripH + T, 3), dinColW, finalDinH));
  } else {
    rooms.push(mkRoom(r.dining, sX2, yS, dinColW, hS));
  }

  rooms.push(mkRoom(r.kitchen, sX3, yS, kitD, hS));

  return {
    rooms,
    strategyId: 'W_COMPACT_SPINE',
    strategyLabel: 'West Compact Spine (Open Hall · Dual Att. Baths)',
    preferredEntryRoomIds: [r.living.id],
  };
}

function buildWest2Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing) {
  if (r.bed3 || hasDrawing) return null;
  if (W < 25.5 || W > 40.0 || H < 18.0 || H >= 32.0) return null;

  // Compact fallback with Kitchen STRICTLY <= 7.5 ft and Bed 2 >= Dining whenever feasible!
  const hN = hasPooja && H >= 21.5
    ? roundFt(clamp(H * 0.54, 12.0, 13.0), 3)
    : roundFt(clamp(H * 0.50, 9.0, 14.0), 3);
  const hS = roundFt(H - hN - T, 3);
  if (hS < 8.75) return null;

  const cE = roundFt(clamp(W - 19.5 - 3 * T, 6.5, 7.25), 3);
  const cBath = roundFt(clamp(W * 0.15, 4.0, 5.25), 3);
  const remW = roundFt(W - cE - cBath - 3 * T, 3);
  if (remW < 15.5) return null;
  const cW = roundFt(clamp(remW * 0.52, 8.25, 12.5), 3);
  const cM = roundFt(remW - cW, 3);
  if (cM < 8.5 || cW < 8.25) return null;

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };
  const x0c = x0;
  const x1c = roundFt(x0c + cW + T, 3);
  const x2c = roundFt(x1c + cBath + T, 3);
  const x3c = roundFt(x2c + cM + T, 3);

  rooms.push(mkRoom(r.living, x0c, y0, cW, hN));
  rooms.push(mkRoom(r.master, x0c, roundFt(y0 + hN + T, 3), cW, hS));

  const cbH = roundFt(clamp(hN - 3.25 - T, 4.0, 8.25), 3);
  const pH1 = roundFt(hN - cbH - T, 3);
  const abH = roundFt(clamp(hS - 3.25 - T, 4.0, 8.25), 3);
  const pH2 = roundFt(hS - abH - T, 3);
  if (pH1 < 3.0 || pH2 < 3.0) return null;

  rooms.push(mkRoom(r.bathCommon, x1c, y0, cBath, cbH));
  rooms.push(mkPassage(0, pIdxRef.n++, x1c, roundFt(y0 + cbH + T, 3), cBath, pH1));
  rooms.push(mkPassage(0, pIdxRef.n++, x1c, roundFt(y0 + hN + T, 3), cBath, pH2));
  rooms.push(mkRoom(r.bathMaster, x1c, roundFt(y0 + hN + T + pH2 + T, 3), cBath, abH));

  if (hasPooja && hN >= 12.0) {
    const pStripH = 3.0;
    const b2H = roundFt(hN - pStripH - T, 3);
    if (b2H < 8.3) return null;
    rooms.push(mkRoom(r.bed2, x2c, y0, cM, b2H));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, x2c, roundFt(y0 + b2H + T, 3), cM, pStripH));

    const pRng = getRoomWidthRange('pooja', plotWidth);
    const maxWithSide = roundFt(cE - 3.0 - T, 3);
    const pW = maxWithSide >= 4.0
      ? roundFt(clamp(pRng.preferred, 4.0, Math.min(pRng.max, maxWithSide)), 3)
      : roundFt(Math.min(cE, pRng.max), 3);
    const pH = roundFt(clamp(4.75, 4.0, Math.min(5.25, b2H)), 3);
    const remE = roundFt(cE - pW - T, 3);
    const remH = roundFt(hN - pH - T, 3);
    if (remE >= 3.0) {
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, x3c, y0, remE, pH));
      rooms.push(mkRoom(r.pooja, roundFt(x3c + remE + T, 3), y0, pW, pH));
    } else {
      rooms.push(mkRoom(r.pooja, x3c, y0, cE, pH));
    }
    if (remH >= 3.0) {
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, x3c, roundFt(y0 + pH + T, 3), cE, remH));
    }
  } else {
    rooms.push(mkRoom(r.bed2, x2c, y0, cM, hN));
    if (hasPooja) {
      const pRng = getRoomWidthRange('pooja', plotWidth);
      const pH = roundFt(clamp(4.75, 4.0, Math.min(5.25, hN - 3.0 - T)), 3);
      const remH = roundFt(hN - pH - T, 3);
      rooms.push(mkRoom(r.pooja, x3c, y0, cE, pH));
      if (remH >= 3.0) {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, x3c, roundFt(y0 + pH + T, 3), cE, remH));
      }
    } else {
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, x3c, y0, cE, hN));
    }
  }
  // Keep Dining <= Bed 2 on compact fallback by giving excess top strip seamlessly to Living Hall!
  const realB2H = hasPooja && hN >= 12.0 ? roundFt(hN - 3.0 - T, 3) : hN;
  const b2AreaEst = cM * realB2H;
  const dinMaxH = Math.min(hS, roundFt((b2AreaEst - 6) / cM, 3));
  const dinTopStripH = roundFt(hS - dinMaxH - T, 3);
  if (dinMaxH >= 5.8 && dinTopStripH >= 1.5) {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, x2c, roundFt(y0 + hN + T, 3), cM, dinTopStripH));
    rooms.push(mkRoom(r.dining, x2c, roundFt(y0 + hN + T + dinTopStripH + T, 3), cM, dinMaxH, { mergeGroup: 'dining' }));
  } else {
    rooms.push(mkRoom(r.dining, x2c, roundFt(y0 + hN + T, 3), cM, hS, { mergeGroup: 'dining' }));
  }
  rooms.push(mkRoom(r.kitchen, x3c, roundFt(y0 + hN + T, 3), cE, hS));

  return {
    rooms,
    strategyId: 'W_2ROW_COMPACT',
    strategyLabel: 'Compact 4-Bay West Vastu (Direct Living Entry)',
    preferredEntryRoomIds: [r.living.id],
  };
}

function buildWest3Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, altVariant = false, wingInner = null) {
  if (W < 27.5 || H < 29.5) return null;

  const hasWing = Boolean(
    wingInner &&
    Math.abs((wingInner.x + wingInner.w) - x0) <= 0.1 &&
    Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1
  );
  const stepFt = hasWing ? roundFt(x0 - wingInner.x, 3) : 0;

  const mastW = getRoomWidthRange('master_bedroom', plotWidth);
  const bed2W = getRoomWidthRange('other_bedroom', plotWidth);
  const livW = getRoomWidthRange('living', plotWidth);
  const drawW = getRoomWidthRange('drawing', plotWidth);

  const r0Min = r.bed3 ? 12.25 : Math.max(bed2W.min, 9.0);
  const r0Pref = r.bed3 ? 13.0 : Math.max(bed2W.preferred, 10.5) + 0.5;
  const r0CapW = 14.9;
  const r2CapW = 14.9;
  let rowHeights = null;
  if (hasWing) {
    const rest = solveAxisFlex(roundFt(H - wingInner.h - T, 3), [
      { type: 'other_bedroom', min: r0Min, preferred: Math.min(r0Pref, r0CapW), max: r0CapW, noBoost: true },
      { type: 'living', min: Math.max(livW.min, 9.75), preferred: hasDrawing ? drawW.preferred : Math.max(livW.preferred, 11.0), max: 17.5 },
    ]);
    if (rest) rowHeights = [rest[0], rest[1], wingInner.h];
  } else {
    rowHeights = solveAxisFlex(H, [
      { type: 'other_bedroom', min: r0Min, preferred: Math.min(r0Pref, r0CapW), max: r0CapW, noBoost: true },
      { type: 'living', min: Math.max(livW.min, 9.75), preferred: hasDrawing ? drawW.preferred : Math.max(livW.preferred, 11.0), max: 17.5 },
      { type: 'master_bedroom', min: Math.max(mastW.min, 9.5), preferred: Math.min(Math.max(mastW.preferred, 11.5), r2CapW), max: r2CapW, noBoost: true },
    ]);
  }
  if (!rowHeights) return null;
  const [r0, r1, r2] = sliceSpan(y0, H, rowHeights);

  // East rear column cR locked strictly to 6.75–7.5 ft so Kitchen depth <= 7.5 ft with ZERO waste strip!
  const cLMax = hasWing ? Math.max(10.0, roundFt(14.9 - stepFt, 2)) : 14.9;
  const colWidths = solveAxisFlex(W, [
    { type: 'master_bedroom', min: 9.5, preferred: Math.min(13.5, cLMax), max: cLMax, noBoost: true },
    { type: 'dining', min: 8.5, preferred: 11.5, max: 20.0 },
    { type: 'kitchen', min: 6.75, preferred: 7.25, max: 7.5, noBoost: true },
  ]);
  if (!colWidths) return null;
  const [cL, cC, cR] = sliceSpan(x0, W, colWidths);

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  // WEST FRONT: NW=Bed2 | W=BIG Living Hall wing OR Drawing Room (NO Foyer!) | SW=Master (stepped forward on Option 3!)
  rooms.push(mkRoom(r.bed2, cL.start, r0.start, cL.size, r0.size));
  const frontRec = hasDrawing ? r.drawing : null;
  if (frontRec) {
    rooms.push(mkRoom(frontRec, cL.start, r1.start, cL.size, r1.size));
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cL.start, r1.start, cL.size, r1.size));
  }
  rooms.push(mkRoom(r.master, hasWing ? wingInner.x : cL.start, r2.start, roundFt(cL.size + stepFt, 3), r2.size));

  // CENTER: N=Bed3 (capped <= 14.5)+Passage OR Living wing | C=Living Hall | S=Bigger Baths (<= 8 ft each) + Pass
  if (r.bed3) {
    const pStripH = 3.25;
    const b3H = roundFt(r0.size - pStripH - T, 3);
    if (b3H < 8.0) return null;
    if (cC.size > 14.9 && cC.size - 14.0 - T >= 1.5) {
      const b3W = 14.0;
      const b3Rem = roundFt(cC.size - b3W - T, 3);
      rooms.push(mkRoom(r.bed3, cC.start, r0.start, b3W, b3H));
      rooms.push(mkPassage(0, pIdxRef.n++, cC.start, roundFt(r0.start + b3H + T, 3), b3W, pStripH, 'Passage'));
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(cC.start + b3W + T, 3), r0.start, b3Rem, r0.size));
    } else {
      rooms.push(mkRoom(r.bed3, cC.start, r0.start, cC.size, b3H));
      rooms.push(mkPassage(0, pIdxRef.n++, cC.start, roundFt(r0.start + b3H + T, 3), cC.size, pStripH, 'Passage'));
    }
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r0.start, cC.size, r0.size));
  }
  rooms.push(mkRoom(r.living, cC.start, r1.start, cC.size, r1.size, { mergeGroup: 'living' }));

  const bH = roundFt(clamp(r2.size - 3.25 - T, 4.25, 8.25), 3);
  const passS = roundFt(r2.size - bH - T, 3);
  const maxEachBath = Math.min(8.0, roundFt(bH * 2.05, 3));
  const rawHw = roundFt((cC.size - T) / 2, 3);
  if (passS < 3.0 || rawHw < 4.25) return null;
  if (rawHw > maxEachBath && cC.size - 2 * maxEachBath - 2 * T >= 3.5 && r.utility) {
    const bw = maxEachBath;
    const utilW = roundFt(cC.size - 2 * bw - 2 * T, 3);
    const ux = roundFt(cC.start + 2 * bw + 2 * T, 3);
    rooms.push(mkPassage(0, pIdxRef.n++, cC.start, r2.start, roundFt(2 * bw + T, 3), passS));
    rooms.push(mkRoom(r.bathMaster, cC.start, roundFt(r2.start + passS + T, 3), bw, bH));
    rooms.push(mkRoom(r.bathCommon, roundFt(cC.start + bw + T, 3), roundFt(r2.start + passS + T, 3), bw, bH));
    rooms.push(mkRoom(r.utility, ux, r2.start, utilW, r2.size));
  } else {
    if (rawHw > maxEachBath) return null;
    rooms.push(mkPassage(0, pIdxRef.n++, cC.start, r2.start, cC.size, passS));
    rooms.push(mkRoom(r.bathMaster, cC.start, roundFt(r2.start + passS + T, 3), rawHw, bH));
    rooms.push(mkRoom(r.bathCommon, roundFt(cC.start + rawHw + T, 3), roundFt(r2.start + passS + T, 3), roundFt(cC.size - rawHw - T, 3), bH));
  }

  // EAST REAR: NE=Pooja (seamless into Living!) | E=Dining (FULL wall to Kitchen SE!) | SE=Kitchen (<= 7.5 ft!)
  if (hasPooja) {
    placeNePoojaWithLiving(rooms, r.pooja, r.living, cR.start, r0.start, cR.size, r0.size, plotWidth, wIdxRef, 'living');
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cR.start, r0.start, cR.size, r0.size));
  }
  rooms.push(mkRoom(r.dining, cR.start, r1.start, cR.size, r1.size));
  rooms.push(mkRoom(r.kitchen, cR.start, r2.start, cR.size, r2.size));

  return {
    rooms,
    strategyId: altVariant ? 'W_3ROW_ALT' : 'W_3ROW_VASTU',
    strategyLabel: hasDrawing
      ? '3-Row West Vastu (Drawing Entry)'
      : '3-Row West Vastu (Open Living Hall)',
    preferredEntryRoomIds: [hasDrawing ? r.drawing.id : r.living.id],
  };
}

function buildWest4Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner = null) {
  if (W < 30.0 || H < 34.0) return null;

  const hasWing = Boolean(
    wingInner &&
    Math.abs((wingInner.x + wingInner.w) - x0) <= 0.1 &&
    Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1
  );
  const stepFt = hasWing ? roundFt(x0 - wingInner.x, 3) : 0;

  let rowH = null;
  if (hasWing) {
    const rest = solveAxisFlex(roundFt(H - wingInner.h - T, 3), [
      { type: 'other_bedroom', min: 9.5, preferred: 10.75, max: 13.5 },
      { type: 'living', min: 9.5, preferred: 11.25, max: 14.0 },
      { type: 'drawing', min: 9.0, preferred: 10.5, max: 13.0 },
    ]);
    if (rest) rowH = [rest[0], rest[1], rest[2], wingInner.h];
  } else {
    rowH = solveAxisFlex(H, [
      { type: 'other_bedroom', min: 9.5, preferred: 10.75, max: 13.5 },
      { type: 'living', min: 9.5, preferred: 11.25, max: 14.0 },
      { type: 'drawing', min: 9.0, preferred: 10.5, max: 13.0 },
      { type: 'master_bedroom', min: 9.5, preferred: 11.0, max: 13.5 },
    ]);
  }
  if (!rowH) return null;
  const [r0, r1, r2, r3] = sliceSpan(y0, H, rowH);

  const cLMax = hasWing ? Math.max(10.0, roundFt(16.0 - stepFt, 2)) : 16.5;
  const colW = solveAxisFlex(W, [
    { type: 'master_bedroom', min: 9.5, preferred: Math.min(13.5, cLMax), max: cLMax },
    { type: 'dining', min: 9.0, preferred: 11.5, max: 18.0 },
    { type: 'kitchen', min: 6.75, preferred: 7.25, max: 7.5, noBoost: true },
  ]);
  if (!colW) return null;
  const [cL, cC, cR] = sliceSpan(x0, W, colW);

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  rooms.push(mkRoom(r.bed2, cL.start, r0.start, cL.size, r0.size));
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cL.start, r1.start, cL.size, r1.size));
  if (hasDrawing) rooms.push(mkRoom(r.drawing, cL.start, r2.start, cL.size, r2.size));
  else rooms.push(mkMergedWing(r.master.id, 'master_bedroom', r.master.name, 'master', 0, wIdxRef.n++, cL.start, r2.start, cL.size, r2.size));
  rooms.push(mkRoom(r.master, hasWing ? wingInner.x : cL.start, r3.start, roundFt(cL.size + stepFt, 3), r3.size, { mergeGroup: 'master' }));

  if (r.bed3) {
    const pStripH = 3.25;
    const b3H = roundFt(r0.size - pStripH - T, 3);
    if (b3H < 8.0) return null;
    rooms.push(mkRoom(r.bed3, cC.start, r0.start, cC.size, b3H));
    rooms.push(mkPassage(0, pIdxRef.n++, cC.start, roundFt(r0.start + b3H + T, 3), cC.size, pStripH, 'Passage'));
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r0.start, cC.size, r0.size));
  }
  rooms.push(mkRoom(r.living, cC.start, r1.start, cC.size, r1.size, { mergeGroup: 'living' }));
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r2.start, cC.size, r2.size));

  const bH = roundFt(clamp(r3.size - 3.25 - T, 4.0, 8.25), 3);
  const passS = roundFt(r3.size - bH - T, 3);
  const hw = roundFt((cC.size - T) / 2, 3);
  if (passS < 3.0 || hw < 4.0) return null;
  rooms.push(mkPassage(0, pIdxRef.n++, cC.start, r3.start, cC.size, passS));
  rooms.push(mkRoom(r.bathMaster, cC.start, roundFt(r3.start + passS + T, 3), hw, bH));
  rooms.push(mkRoom(r.bathCommon, roundFt(cC.start + hw + T, 3), roundFt(r3.start + passS + T, 3), roundFt(cC.size - hw - T, 3), bH));

  if (hasPooja) {
    placeNePoojaWithLiving(rooms, r.pooja, r.living, cR.start, r0.start, cR.size, r0.size, plotWidth, wIdxRef, 'living');
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cR.start, r0.start, cR.size, r0.size));
  }
  rooms.push(mkMergedWing(r.dining.id, 'dining', r.dining.name, 'dining', 0, wIdxRef.n++, cR.start, r1.start, cR.size, r1.size));
  rooms.push(mkRoom(r.dining, cR.start, r2.start, cR.size, r2.size, { mergeGroup: 'dining' }));
  rooms.push(mkRoom(r.kitchen, cR.start, r3.start, cR.size, r3.size));

  return {
    rooms,
    strategyId: 'W_4ROW_GRAND',
    strategyLabel: hasDrawing
      ? '4-Row West Grand (Drawing Entry)'
      : '4-Row West Grand (Open Living Hall)',
    preferredEntryRoomIds: [hasDrawing ? r.drawing.id : r.living.id],
  };
}

/**
 * Universal hard cap: Drawing room MUST NEVER exceed 9' × 9' across ALL 4 facings,
 * ALL plot sizes, and ALL strategies! Every reclaimed foot seamlessly expands an
 * aligned adjacent Living Hall (exact wall slide) OR adjacent Master Bedroom (closing
 * any Drawing–Master gap up to 15 ft max) before carving clean >= 1.5 ft Living wings.
 */
function enforceMaxDrawingSize(built, facing, innerRect) {
  if (!built || !Array.isArray(built.rooms)) return built;
  const draw = built.rooms.find((rm) => rm.type === 'drawing' && !rm.isExtension);
  if (!draw) return built;
  const MAX_D = 9.0;
  if (draw.w <= MAX_D + 1e-4 && draw.h <= MAX_D + 1e-4) return built;

  const liv = built.rooms.find((rm) => rm.type === 'living' && !rm.isExtension)
    || built.rooms.find((rm) => rm.type === 'living');
  if (!liv) return built;

  if (!liv.mergeGroup) liv.mergeGroup = 'living';
  let nextWing = built.rooms.length + 50;

  const addLivWing = (wx, wy, ww, wh) => {
    if (ww < 1.5 || wh < 1.5) return false;
    built.rooms.push(mkMergedWing(liv.id, 'living', liv.name, 'living', 0, nextWing++, wx, wy, ww, wh));
    return true;
  };

  // Helper: find an exact full-edge neighbor (preferred: living) to slide a shared wall cleanly with zero sliver!
  const findExactNeighbor = (edgeSide, targetType = 'living') => {
    return built.rooms.find((rm) => {
      if (rm === draw || rm.type !== targetType) return false;
      if (edgeSide === 'east') {
        return Math.abs(rm.x - (draw.x + draw.w + T)) < 0.08 && Math.abs(rm.y - draw.y) < 0.08 && Math.abs(rm.h - draw.h) < 0.08;
      }
      if (edgeSide === 'west') {
        return Math.abs((rm.x + rm.w + T) - draw.x) < 0.08 && Math.abs(rm.y - draw.y) < 0.08 && Math.abs(rm.h - draw.h) < 0.08;
      }
      if (edgeSide === 'south') {
        return Math.abs(rm.y - (draw.y + draw.h + T)) < 0.08 && Math.abs(rm.x - draw.x) < 0.08 && Math.abs(rm.w - draw.w) < 0.08;
      }
      return Math.abs((rm.y + rm.h + T) - draw.y) < 0.08 && Math.abs(rm.x - draw.x) < 0.08 && Math.abs(rm.w - draw.w) < 0.08;
    });
  };

  const slideExactNeighbor = (edgeSide, exactNbr, excess) => {
    if (edgeSide === 'east') {
      draw.w = roundFt(draw.w - excess, 3);
      exactNbr.x = roundFt(exactNbr.x - excess, 3);
      exactNbr.w = roundFt(exactNbr.w + excess, 3);
    } else if (edgeSide === 'west') {
      draw.x = roundFt(draw.x + excess, 3);
      draw.w = roundFt(draw.w - excess, 3);
      exactNbr.w = roundFt(exactNbr.w + excess, 3);
    } else if (edgeSide === 'south') {
      draw.h = roundFt(draw.h - excess, 3);
      exactNbr.y = roundFt(exactNbr.y - excess, 3);
      exactNbr.h = roundFt(exactNbr.h + excess, 3);
    } else {
      draw.y = roundFt(draw.y + excess, 3);
      draw.h = roundFt(draw.h - excess, 3);
      exactNbr.h = roundFt(exactNbr.h + excess, 3);
    }
    exactNbr.areaSqFt = roundFt(exactNbr.w * exactNbr.h, 2);
    draw.areaSqFt = roundFt(draw.w * draw.h, 2);
  };

  const pickTrimSide = (axis) => {
    if (axis === 'x') {
      if (facing === 'west') return 'east';
      if (facing === 'east') return 'west';
      const touchE = built.rooms.some((rm) => rm.type === 'living' && Math.abs(rm.x - (draw.x + draw.w + T)) < 0.12 && Math.min(rm.y + rm.h, draw.y + draw.h) - Math.max(rm.y, draw.y) > 2);
      const touchW = built.rooms.some((rm) => rm.type === 'living' && Math.abs((rm.x + rm.w + T) - draw.x) < 0.12 && Math.min(rm.y + rm.h, draw.y + draw.h) - Math.max(rm.y, draw.y) > 2);
      if (touchE && !touchW) return 'east';
      if (touchW && !touchE) return 'west';
      return Math.abs(draw.x - innerRect.x) < Math.abs((innerRect.x + innerRect.w) - (draw.x + draw.w)) ? 'east' : 'west';
    }
    if (facing === 'north') return 'south';
    if (facing === 'south') return 'north';
    const touchS = built.rooms.some((rm) => rm.type === 'living' && Math.abs(rm.y - (draw.y + draw.h + T)) < 0.12 && Math.min(rm.x + rm.w, draw.x + draw.w) - Math.max(rm.x, draw.x) > 2);
    const touchN = built.rooms.some((rm) => rm.type === 'living' && Math.abs((rm.y + rm.h + T) - draw.y) < 0.12 && Math.min(rm.x + rm.w, draw.x + draw.w) - Math.max(rm.x, draw.x) > 2);
    if (touchS && !touchN) return 'south';
    if (touchN && !touchS) return 'north';
    // In 3-row E/W layouts where Drawing sits in the middle row touching Master on south & Living on north/east:
    const adjMasterS = built.rooms.find((rm) => rm.type === 'master_bedroom' && !rm.isExtension && Math.abs(rm.y - (draw.y + draw.h + T)) < 0.08 && Math.min(rm.x + rm.w, draw.x + draw.w) - Math.max(rm.x, draw.x) > 2);
    const adjLivN = built.rooms.find((rm) => rm.type === 'living' && Math.abs((rm.y + rm.h + T) - draw.y) < 0.08 && Math.min(rm.x + rm.w, draw.x + draw.w) - Math.max(rm.x, draw.x) > 2);
    if (adjMasterS && adjMasterS.h >= 13.5 && !adjLivN) return 'north';
    return Math.abs(draw.y - innerRect.y) < Math.abs((innerRect.y + innerRect.h) - (draw.y + draw.h)) ? 'south' : 'north';
  };

  // Helper: can adjacent Master Bedroom absorb vertical space directly below/above Drawing with zero dead pocket?
  const tryAbsorbIntoMasterY = (trimSide, curLen) => {
    if (trimSide !== 'south' && trimSide !== 'north') return false;
    const excess = roundFt(curLen - MAX_D, 3);
    if (excess <= 0.05) return false;
    const mb = built.rooms.find((rm) => {
      if (rm.type !== 'master_bedroom' || rm.isExtension) return false;
      const alignEdge = trimSide === 'south'
        ? Math.abs(rm.y - (draw.y + draw.h + T)) < 0.08
        : Math.abs((rm.y + rm.h + T) - draw.y) < 0.08;
      if (!alignEdge) return false;
      return draw.x >= rm.x - 0.08 && (draw.x + draw.w) <= (rm.x + rm.w + 0.08);
    });
    if (!mb) return false;

    const maxAddH = roundFt(Math.max(0, 15.0 - mb.h), 3);
    if (maxAddH < excess - 0.05) return false;
    const exactMatchX = Math.abs(mb.x - draw.x) < 0.08 && Math.abs(mb.w - draw.w) < 0.08;
    const sameRowMatch = Math.abs(mb.w - draw.w) < 0.08;
    if (!exactMatchX && (draw.w < 7.5 || !mb)) {
      return false;
    }

    // Verify Master still keeps >= 3.0 ft wall contact with Living Hall (either along mb east/west wall or above)
    const hasSideLivContact = built.rooms.some((rm) => rm.type === 'living'
      && (Math.abs(rm.x - (mb.x + mb.w + T)) < 0.12 || Math.abs((rm.x + rm.w + T) - mb.x) < 0.12)
      && (Math.min(rm.y + rm.h, mb.y + mb.h) - Math.max(rm.y, mb.y)) >= 2.8);
    if (!hasSideLivContact) return false;

    if (exactMatchX || (sameRowMatch && Math.abs(mb.x - draw.x) < 0.08)) {
      slideExactNeighbor(trimSide, mb, excess);
      return true;
    }
    // Master is slightly wider than Drawing (e.g. 10 ft Master below 9 ft Drawing): merge a clean sub-wing flush with Drawing!
    if (excess >= 1.5 && draw.w >= 7.5) {
      if (!mb.mergeGroup) mb.mergeGroup = 'master';
      const wx = draw.x;
      const wy = trimSide === 'south' ? roundFt(mb.y - excess, 3) : roundFt(mb.y + mb.h + T, 3);
      if (trimSide === 'south') {
        draw.h = MAX_D;
      } else {
        draw.y = roundFt(draw.y + excess, 3);
        draw.h = MAX_D;
      }
      draw.areaSqFt = roundFt(draw.w * draw.h, 2);
      built.rooms.push(mkMergedWing(mb.id, 'master_bedroom', mb.name, 'master', 0, nextWing++, wx, wy, draw.w, excess));
      return true;
    }
    return false;
  };

  // Decide which side stays anchored and trim excess cleanly
  const trimAxis = (axis) => {
    const isX = axis === 'x';
    const curLen = isX ? draw.w : draw.h;
    if (curLen <= MAX_D + 1e-4) return;
    const excess = roundFt(curLen - MAX_D, 3);
    const trimSide = pickTrimSide(axis);

    // Case 1: exact full-edge Living neighbor -> simply slide shared wall directly (zero sliver, zero extra wing!)
    const exactNbr = findExactNeighbor(trimSide, 'living');
    if (exactNbr) {
      slideExactNeighbor(trimSide, exactNbr, excess);
      return;
    }

    // Case 1B: for vertical trimming bordering Master Bedroom -> expand Master Bed instead of creating a dead gap!
    if (!isX && tryAbsorbIntoMasterY(trimSide, curLen)) {
      return;
    }

    // Case 1C: check if shifting along opposite side aligns with exact Living neighbor (e.g. Center-row Drawing)
    if (!isX) {
      const oppSide = trimSide === 'south' ? 'north' : 'south';
      const oppLiv = findExactNeighbor(oppSide, 'living');
      if (oppLiv) {
        slideExactNeighbor(oppSide, oppLiv, excess);
        return;
      }
    } else {
      const oppSide = trimSide === 'east' ? 'west' : 'east';
      const oppLiv = findExactNeighbor(oppSide, 'living');
      if (oppLiv && facing !== 'west' && facing !== 'east') {
        slideExactNeighbor(oppSide, oppLiv, excess);
        return;
      }
    }

    // Case 2: Carve a clean merged Living Hall strip (strictly >= 1.5 ft so ZERO slivers ever!)
    let targetLen = MAX_D;
    let stripLen = roundFt(curLen - targetLen - T, 3);
    if (stripLen < 1.5 && curLen - 1.5 - T >= 7.0) {
      targetLen = roundFt(curLen - 1.5 - T, 3);
      stripLen = roundFt(curLen - targetLen - T, 3);
    }
    if (stripLen < 1.5) return;

    if (trimSide === 'east') {
      const sx = roundFt(draw.x + targetLen + T, 3);
      draw.w = targetLen;
      addLivWing(sx, draw.y, stripLen, draw.h);
    } else if (trimSide === 'west') {
      const sx = draw.x;
      draw.x = roundFt(draw.x + stripLen + T, 3);
      draw.w = targetLen;
      addLivWing(sx, draw.y, stripLen, draw.h);
    } else if (trimSide === 'south') {
      const sy = roundFt(draw.y + targetLen + T, 3);
      draw.h = targetLen;
      addLivWing(draw.x, sy, draw.w, stripLen);
    } else {
      const sy = draw.y;
      draw.y = roundFt(draw.y + stripLen + T, 3);
      draw.h = targetLen;
      addLivWing(draw.x, sy, draw.w, stripLen);
    }
    draw.areaSqFt = roundFt(draw.w * draw.h, 2);
  };

  // Order matters: trim the axis that has an exact full-edge Living neighbor FIRST so the second
  // axis (if any) produces one clean L-shaped extension (or expands Master) with zero sliver!
  const xEdgePref = pickTrimSide('x');
  const yEdgePref = pickTrimSide('y');
  const xExact = findExactNeighbor(xEdgePref, 'living');
  const yExact = findExactNeighbor(yEdgePref, 'living');
  if (yExact && !xExact) {
    trimAxis('y');
    trimAxis('x');
  } else {
    trimAxis('x');
    trimAxis('y');
  }
  return built;
}

function buildGroundByStrategy(strategyId, req, geom, input) {
  const { facing, plotWidth, hasPooja, hasDrawing } = input;
  const r = pickGroundReqs(req);
  const { x: x0, y: y0, w: W, h: H } = geom.innerRect;
  const wingInner = geom.frontWingInnerRect || null;

  let built = null;
  if (facing === 'north') {
    if (strategyId === 'N_4COL_GRAND') built = buildNorth4Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
    else if (strategyId === 'N_3COL_VASTU') built = buildNorth3Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, false, wingInner);
    else if (strategyId === 'N_3COL_ALT') built = buildNorth3Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, true, wingInner);
    else if (strategyId === 'N_2COL_COMPACT') built = buildNorth2Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
  } else if (facing === 'south') {
    if (strategyId === 'S_REF_EAST_ENTRY') built = buildSouthRefEastEntry(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
    else if (strategyId === 'S_4COL_GRAND') built = buildSouth4Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
    else if (strategyId === 'S_3COL_VASTU') built = buildSouth3Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, false, wingInner);
    else if (strategyId === 'S_3COL_ALT') built = buildSouth3Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, true, wingInner);
    else if (strategyId === 'S_2COL_COMPACT') built = buildSouth2Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
  } else if (facing === 'east') {
    if (!wingInner && strategyId === 'E_4ROW_GRAND') built = buildEast4Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing);
    else if (strategyId === 'E_3ROW_VASTU') built = buildEast3Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, false, wingInner);
    else if (strategyId === 'E_3ROW_ALT') built = buildEast3Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, true, wingInner);
    else if (strategyId === 'E_2ROW_COMPACT') built = buildEast2Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
  } else if (facing === 'west') {
    if (strategyId === 'W_SPINE_VASTU') built = buildWestSpine(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
    else if (strategyId === 'W_COMPACT_SPINE') built = buildWestCompactSpine(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
    else if (strategyId === 'W_4ROW_GRAND') built = buildWest4Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
    else if (strategyId === 'W_3ROW_VASTU') built = buildWest3Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, false, wingInner);
    else if (strategyId === 'W_3ROW_ALT') built = buildWest3Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, true, wingInner);
    else if (!wingInner && strategyId === 'W_2ROW_COMPACT') built = buildWest2Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing);
  }
  return enforceMaxDrawingSize(built, facing, geom.innerRect);
}

/**
 * Vastu-Compliant Upper Floor Builder (First Floor & Second Floor — G+1 & G+2).
 *
 * Strictly enforces across ALL 4 facings and ALL BHK counts (1–3 beds per upper floor):
 *   - Primary upper bedroom (beds[0]) -> SW (L_2)
 *   - Second upper bedroom (beds[1])  -> NW (L_0)
 *   - Third upper bedroom (beds[2])   -> S (C_2) or SE (R_2) (never NE!)
 *   - Family Lounge                   -> N / C (C_0 + C_1, optionally W L_1 on West-facing — NEVER SW or SE!)
 *   - Attached & Common Baths         -> W (L_1) or S (C_2) — ZERO NE overlap on ALL floors!
 *   - Open Terrace                    -> Unified contiguous sky deck (mergeGroup: 'open_terrace')
 *   - Staircase Entry                 -> ALWAYS lands on flat upperLandingRect -> Open Terrace / Entry Balcony
 *                                        or Family Lounge (NEVER opens onto raw steps or into a bedroom!).
 */
export function buildUpperFloorPlan(floorReq, groundPlan, geom, externalStair) {
  const fIdx = floorReq.floorIndex;
  const { x: x0, y: y0, w: W, h: H } = geom.innerRect;
  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };
  let tIdx = 1;

  const loungeReq = floorReq.rooms.find((rm) => rm.type === 'family_lounge');
  const beds = floorReq.rooms.filter((rm) => rm.isBedroom);
  const attBath = floorReq.rooms.find((rm) => rm.type === 'attached_bath' && (!beds[0] || rm.attachedTo === beds[0].id));
  const attBath2 = beds[1]
    ? floorReq.rooms.find((rm) => rm.type === 'attached_bath' && rm.attachedTo === beds[1].id)
    : null;
  const comBath = floorReq.rooms.find((rm) => rm.type === 'common_bath');
  const side = externalStair.attachSide;
  const wingInner = geom.frontWingInnerRect || null;
  const stairEdge = externalStair.sharedEdge;
  const overlap1D = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

  // Compact upper-floor fallback (W < 28, H >= 27, rectangular only):
  // Keep beds[0] SW, beds[1] NW, Family Lounge strictly in N/E, Open Terrace in SE.
  if (!wingInner && W < 28.0 && H >= 27.0) {
    const topH = roundFt(clamp(H * 0.48, 12.75, 16.5), 3);
    const botH = roundFt(H - topH - T, 3);
    const topY = y0;
    const botY = roundFt(y0 + topH + T, 3);
    const wL = roundFt(clamp(W * 0.52, 11.5, 14.5), 3);
    const wR = roundFt(W - wL - T, 3);
    const xR = roundFt(x0 + wL + T, 3);
    if (botH < 12.5 || wR < 9.0) return null;

    if (beds.length === 1) {
      // North: Family Lounge (N/NE); South: beds[0] (SW) + Att. Bath (W) + Open Terrace (SE)
      rooms.push(mkRoom(loungeReq, x0, topY, W, topH, { mergeGroup: 'lounge' }));
      const abW = 4.75;
      const bW = roundFt(wL - abW - T, 3);
      if (bW < 8.5) {
        rooms.push(mkRoom(attBath, x0, botY, abW, Math.min(botH, 8.25)));
        if (botH > 8.25 + 3.0 + T) {
          rooms.push(mkTerrace(fIdx, tIdx++, x0, roundFt(botY + 8.25 + T, 3), abW, roundFt(botH - 8.25 - T, 3)));
        }
        rooms.push(mkRoom(beds[0], roundFt(x0 + abW + T, 3), botY, roundFt(W - abW - T, 3), botH));
      } else {
        rooms.push(mkRoom(attBath, x0, botY, abW, Math.min(botH, 8.25)));
        if (botH > 8.25 + 3.0 + T) {
          rooms.push(mkTerrace(fIdx, tIdx++, x0, roundFt(botY + 8.25 + T, 3), abW, roundFt(botH - 8.25 - T, 3)));
        }
        rooms.push(mkRoom(beds[0], roundFt(x0 + abW + T, 3), botY, bW, botH));
        rooms.push(mkTerrace(fIdx, tIdx++, xR, botY, wR, botH));
      }
      return { floorIndex: fIdx, floorName: floorReq.floorName, rooms };
    }

    // 2–3 beds on compact width: NW=beds[1], SW=beds[0], W mid baths, NE=Family Lounge, SE=Open Terrace/beds[2]
    const bH = roundFt(clamp(4.75, 4.25, Math.min(6.0, topH - 8.5 - T)), 3);
    const stairAtTopLeft = side === 'north' && overlap1D(x0, x0 + wL, stairEdge.start, stairEdge.end) >= 2.6 && overlap1D(xR, xR + wR, stairEdge.start, stairEdge.end) < 2.6;
    const stairAtBotLeft = side === 'south' && overlap1D(x0, x0 + wL, stairEdge.start, stairEdge.end) >= 2.6 && overlap1D(xR, xR + wR, stairEdge.start, stairEdge.end) < 2.6;
    const topStrip = stairAtTopLeft ? 3.0 : 0;
    const botStrip = stairAtBotLeft ? 3.0 : 0;
    const b2H = roundFt(topH - bH - T - (topStrip > 0 ? topStrip + T : 0), 3);
    const bathW = roundFt(clamp(wL - 3.25 - T, 4.0, 8.25), 3);
    if (b2H < 8.4 || bathW < 4.0) return null;
    const passX = roundFt(x0 + bathW + T, 3);
    const passW = roundFt(wL - bathW - T, 3);
    const b2Y = topStrip > 0 ? roundFt(topY + topStrip + T, 3) : topY;
    if (topStrip > 0) {
      rooms.push(mkTerrace(fIdx, tIdx++, x0, topY, wL, topStrip, 'Entry Balcony'));
      rooms[rooms.length - 1].mergeGroup = 'entry_balcony';
    }
    rooms.push(mkRoom(beds[1], x0, b2Y, wL, b2H));
    if (comBath) {
      rooms.push(mkRoom(comBath, x0, roundFt(b2Y + b2H + T, 3), bathW, bH));
      rooms.push(mkPassage(fIdx, pIdxRef.n++, passX, roundFt(b2Y + b2H + T, 3), passW, bH));
    } else {
      rooms.push(mkPassage(fIdx, pIdxRef.n++, x0, roundFt(b2Y + b2H + T, 3), wL, bH));
    }

    const abH = roundFt(clamp(4.75, 4.25, Math.min(6.0, botH - 8.5 - T)), 3);
    const mH = roundFt(botH - abH - T - (botStrip > 0 ? botStrip + T : 0), 3);
    if (mH < 8.4) return null;
    // Align bottom Passage flush with top Passage so BOTH connect directly to Family Lounge (zero ISOLATED_ROOM!)
    rooms.push(mkRoom(attBath, x0, botY, bathW, abH));
    rooms.push(mkPassage(fIdx, pIdxRef.n++, passX, botY, passW, abH));
    rooms.push(mkRoom(beds[0], x0, roundFt(botY + abH + T, 3), wL, mH));
    if (botStrip > 0) {
      rooms.push(mkTerrace(fIdx, tIdx++, x0, roundFt(botY + abH + T + mH + T, 3), wL, botStrip, 'Entry Balcony'));
      rooms[rooms.length - 1].mergeGroup = 'entry_balcony';
    }

    rooms.push(mkRoom(loungeReq, xR, topY, wR, topH, { mergeGroup: 'lounge' }));
    if (beds.length >= 3) rooms.push(mkRoom(beds[2], xR, botY, wR, botH));
    else rooms.push(mkTerrace(fIdx, tIdx++, xR, botY, wR, botH));
    labelTerraceComponents(rooms, stairEdge);
    return { floorIndex: fIdx, floorName: floorReq.floorName, rooms };
  }

  // Narrow East-West 2-row upper-floor branch (e.g. 25×44, 28×48, 30×50, 30×55, 32×50 West/East G+1/G+2!)
  // where H < 27.5 ft but W >= 27.5 ft. Strictly keeps beds[0] SW, beds[1] NW, Family Lounge N/C,
  // zero NE baths, unified East Open Terrace, and flat-landing entry (never straight into a bedroom!).
  if (H < 27.5 && W >= 27.5) {
    const wingOnSouth = Boolean(wingInner && side === 'west' && Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1);
    if (wingInner && !wingOnSouth) return null;

    const hS = wingOnSouth ? roundFt(wingInner.h, 3) : roundFt(clamp(H * 0.48, 9.0, 12.0), 3);
    const hN = roundFt(H - hS - T, 3);
    if (hS < 9.0 || hN < 9.0) return null;
    const yS = roundFt(y0 + hN + T, 3);
    const isWest = side === 'west';
    const eStrip = isWest ? 3.25 : 0;

    if (beds.length === 1) {
      // North row: Family Lounge (N/NW, centroid strictly in N!) + Open Terrace (NE)
      // South row: [Entry Balcony on West] + beds[0] (SW) + Att. Bath (S, 0% NE) + Open Terrace (SE -> unified with NE!)
      const b0W = roundFt(clamp(W * 0.34, 9.0, 13.5), 3);
      const abW = roundFt(clamp(4.75, 4.25, 6.0), 3);
      const southUsed = roundFt((isWest ? eStrip + T : 0) + b0W + T + abW, 3);
      const livW = roundFt(clamp(Math.max(W * 0.68, southUsed), southUsed, W - 4.5 - T), 3);
      const terWN = roundFt(W - livW - T, 3);
      const terWS = roundFt(W - southUsed - T, 3);
      if (terWN < 4.5 || terWS < 4.5) return null;

      const abEnd = roundFt(x0 + southUsed, 3);
      const abH = roundFt(Math.min(hS, 8.25), 3);
      const abTop = roundFt(yS + hS - abH, 3);
      const b0X = isWest ? roundFt(x0 + eStrip + T, 3) : x0;
      const b0Cx = b0X + b0W / 2;
      if (b0Cx >= x0 + W * (2 / 3) - 0.1) return null;
      if ((x0 + livW / 2) <= x0 + W / 3 + 0.05) return null;

      rooms.push(mkRoom(loungeReq, x0, y0, livW, hN, { mergeGroup: 'lounge' }));
      rooms.push(mkTerrace(fIdx, tIdx++, roundFt(x0 + livW + T, 3), y0, terWN, hN, 'Open Terrace'));

      if (isWest) {
        const ebX = wingOnSouth ? wingInner.x : x0;
        const ebW = roundFt((wingOnSouth ? wingInner.w : 0) + eStrip, 3);
        rooms.push(mkTerrace(fIdx, tIdx++, ebX, yS, ebW, hS, 'Entry Balcony'));
        rooms[rooms.length - 1].mergeGroup = 'entry_balcony';
      }
      rooms.push(mkRoom(beds[0], b0X, yS, b0W, hS));
      if (abH < hS - 0.5) {
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, roundFt(b0X + b0W + T, 3), yS, abW, roundFt(hS - abH - T, 3)));
      }
      rooms.push(mkRoom(attBath, roundFt(b0X + b0W + T, 3), abTop, abW, abH));
      rooms.push(mkTerrace(fIdx, tIdx++, roundFt(abEnd + T, 3), yS, terWS, hS, 'Open Terrace'));

      // Optional common bath omitted on ultra-narrow 1-bed upper floor unless explicitly required (it's optional!)
      if (comBath?.required) return null;
      labelTerraceComponents(rooms, stairEdge);
      return { floorIndex: fIdx, floorName: floorReq.floorName, rooms };
    }

    // 2–3 beds on narrow H < 27.5 && W >= 27.5:
    // North row: beds[1] (NW) | Family Lounge (N/C) | Open Terrace (NE)
    // Mid spine (on West-facing with H >= 22.0): seamless 3.0 ft Family Lounge strip linking Entry Balcony -> Lounge & baths!
    // South row: [Entry Balcony W] | beds[0] (SW) | Att. Bath + Com. Bath (S, 0% NE) | [beds[2] SE or Open Terrace SE]
    const useMidHall = isWest && H >= 22.0 && !wingOnSouth;
    const midH = useMidHall ? 3.0 : 0;
    const nH = useMidHall ? roundFt((H - midH - 2 * T) * 0.50, 3) : hN;
    const sH = useMidHall ? roundFt(H - nH - midH - 2 * T, 3) : hS;
    const midY = roundFt(y0 + nH + T, 3);
    const realYS = useMidHall ? roundFt(midY + midH + T, 3) : yS;
    if (nH < 8.6 || sH < 8.5) return null;

    const b1W = roundFt(clamp(W * 0.28, 9.0, 12.0), 3);
    const b0W = roundFt(clamp(W * 0.28, 9.0, 12.0), 3);
    const groupTwoSouthNarrow = isWest && beds.length === 2 && Boolean(attBath && attBath2);
    const bathMinW = (groupTwoSouthNarrow || comBath) ? 8.375 : 4.25;
    const minSouth = (isWest ? eStrip + T : 0) + b0W + T + bathMinW;
    const eastColW = roundFt(W - minSouth - T, 3);
    if (eastColW < ((beds.length >= 3 || groupTwoSouthNarrow) ? 8.75 : 4.5)) return null;

    const b0X = isWest ? roundFt(x0 + eStrip + T, 3) : x0;
    const bathX = roundFt(b0X + b0W + T, 3);
    const bathColW = (groupTwoSouthNarrow || comBath) ? roundFt(clamp(eastColW >= 10.0 ? 9.0 : 8.375, 8.375, 11.0), 3) : 4.75;
    const realEastW = roundFt(W - ((bathX - x0) + bathColW + T), 3);
    if (realEastW < ((beds.length >= 3 || groupTwoSouthNarrow) ? 8.75 : 4.5)) return null;

    const livW = roundFt(W - b1W - T - realEastW - T, 3);
    if (livW < 8.5) return null;

    // Verify NE-free bath zone & SW bedroom zone
    if ((b0X + b0W / 2) >= x0 + W * (2 / 3) - 0.1) return null;
    if (!groupTwoSouthNarrow && (x0 + b1W / 2) >= x0 + W * (2 / 3) - 0.1) return null;

    if (groupTwoSouthNarrow) {
      // Both West upper bedrooms grouped cleanly on South spine (zero split beds, zero Common Bath!)
      rooms.push(mkRoom(loungeReq, x0, y0, roundFt(b1W + T + livW, 3), nH, { mergeGroup: 'lounge' }));
    } else {
      rooms.push(mkRoom(beds[1], x0, y0, b1W, nH));
      rooms.push(mkRoom(loungeReq, roundFt(x0 + b1W + T, 3), y0, livW, nH, { mergeGroup: 'lounge' }));
    }
    rooms.push(mkTerrace(fIdx, tIdx++, roundFt(x0 + b1W + T + livW + T, 3), y0, realEastW, nH, 'Open Terrace'));

    if (useMidHall) {
      // On grouped-South 2-bed plans, run Family Lounge straight across midY so beds[1] (SE)
      // gets an indoor bedroom door (no pinched 3' terrace strip, zero duplicate terrace door, full-depth baths!).
      if (groupTwoSouthNarrow) {
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, x0, midY, W, midH));
      } else {
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, x0, midY, roundFt(W - realEastW - T, 3), midH));
        rooms.push(mkTerrace(fIdx, tIdx++, roundFt(W - realEastW + x0, 3), midY, realEastW, midH, 'Open Terrace'));
      }
    }

    if (isWest) {
      const ebX = wingOnSouth ? wingInner.x : x0;
      const ebW = roundFt((wingOnSouth ? wingInner.w : 0) + eStrip, 3);
      rooms.push(mkTerrace(fIdx, tIdx++, ebX, realYS, ebW, sH, 'Entry Balcony'));
      rooms[rooms.length - 1].mergeGroup = 'entry_balcony';
    }
    rooms.push(mkRoom(beds[0], b0X, realYS, b0W, sH));

    const bH = useMidHall
      ? roundFt(Math.min(sH, 8.25), 3)
      : roundFt(clamp(sH - 3.25 - T, 4.25, 8.25), 3);
    const topStripH = useMidHall ? (sH > bH + 0.5 ? roundFt(sH - bH - T, 3) : 0) : roundFt(sH - bH - T, 3);
    if (!useMidHall && topStripH < 3.0) return null;
    if (topStripH >= 0.9) {
      if (beds.length >= 3 && !useMidHall) {
        rooms.push(mkPassage(fIdx, pIdxRef.n++, bathX, realYS, bathColW, topStripH));
      } else {
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, bathX, realYS, bathColW, topStripH));
      }
    }
    const bathY = topStripH >= 0.9 ? roundFt(realYS + topStripH + T, 3) : realYS;
    const realBathH = topStripH >= 0.9 ? roundFt(sH - topStripH - T, 3) : sH;
    if (groupTwoSouthNarrow) {
      const hw = roundFt((bathColW - T) / 2, 3);
      if (hw < 4.0 || hw * realBathH < 20.0) return null;
      rooms.push(mkRoom(attBath, bathX, bathY, hw, realBathH));
      rooms.push(mkRoom(attBath2, roundFt(bathX + hw + T, 3), bathY, roundFt(bathColW - hw - T, 3), realBathH));
    } else if (comBath) {
      const hw = roundFt((bathColW - T) / 2, 3);
      if (hw < 4.0 || hw * realBathH < 20.0) return null;
      rooms.push(mkRoom(attBath, bathX, bathY, hw, realBathH));
      rooms.push(mkRoom(comBath, roundFt(bathX + hw + T, 3), bathY, roundFt(bathColW - hw - T, 3), realBathH));
    } else {
      rooms.push(mkRoom(attBath, bathX, bathY, bathColW, realBathH));
    }

    const eastX = roundFt(bathX + bathColW + T, 3);
    if (beds.length >= 3) rooms.push(mkRoom(beds[2], eastX, realYS, realEastW, sH));
    else if (groupTwoSouthNarrow) rooms.push(mkRoom(beds[1], eastX, realYS, realEastW, sH));
    else rooms.push(mkTerrace(fIdx, tIdx++, eastX, realYS, realEastW, sH, 'Open Terrace'));

    labelTerraceComponents(rooms, stairEdge);
    for (const rq of floorReq.rooms) {
      if (rq.required && !rooms.some((rm) => rm.id === rq.id)) return null;
    }
    return { floorIndex: fIdx, floorName: floorReq.floorName, rooms };
  }

  if (W < 26.5 || H < 27.5) return null;

  const isNS = side === 'north' || side === 'south';
  const wingOnWestCol = Boolean(wingInner && isNS && Math.abs(wingInner.x - x0) <= 0.1);
  const wingOnSouthRow = Boolean(wingInner && side === 'west' && Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1);
  const wingOnEastRow = Boolean(wingInner && side === 'east' && Math.abs(wingInner.x - (x0 + W)) <= 0.1 && Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1);
  if (wingInner && !wingOnWestCol && !wingOnSouthRow && !wingOnEastRow) return null;

  // Determine whether external stair attaches along L_0 (North-West) or L_2 (South-West / West-South).
  const isWestEntryViaL2 = side === 'west';
  const entryStripFt = 3.25;

  // Estimate column widths — widen L slightly on West-facing so Entry Terrace (3.25 ft) + beds[0] (>= 9 ft) fit comfortably,
  // while keeping EVERY upper-floor bedroom strictly <= 15.0 ft!
  const cLMin = isWestEntryViaL2 ? 12.625 : 10.0;
  const cLPref = isWestEntryViaL2 ? 13.75 : 12.25;
  const cLMax = isWestEntryViaL2 ? 16.5 : 14.9;
  const cRMin = beds.length >= 3 ? 10.0 : 5.75;

  let colWidths = null;
  if (wingOnWestCol) {
    const rest = solveAxisFlex(roundFt(W - wingInner.w - T, 3), [
      { type: 'family_lounge', roomId: loungeReq?.id, min: 9.5, preferred: 12.5, max: 18.0 },
      { type: 'other_bedroom', roomId: beds[1]?.id || beds[0]?.id, min: cRMin, preferred: 11.75, max: 14.9, noBoost: true },
    ], fIdx);
    if (rest) colWidths = [wingInner.w, rest[0], rest[1]];
  } else {
    colWidths = solveAxisFlex(W, [
      { type: 'master_bedroom', roomId: beds[0]?.id, min: cLMin, preferred: cLPref, max: cLMax, noBoost: true },
      { type: 'family_lounge', roomId: loungeReq?.id, min: 9.5, preferred: 12.5, max: 18.0 },
      { type: 'other_bedroom', roomId: beds[1]?.id, min: cRMin, preferred: 11.75, max: 14.9, noBoost: true },
    ], fIdx);
  }
  if (!colWidths) return null;
  const [cL, cC, cR] = sliceSpan(x0, W, colWidths);

  // Determine whether L_0 (North) or L_2 (South) needs a 3.25 ft Entry Terrace strip to route stair landing -> Lounge!
  const stairOvL0 = side === 'north' ? overlap1D(cL.start, cL.start + cL.size, stairEdge.start, stairEdge.end) : 0;
  const stairOvC0 = side === 'north' ? overlap1D(cC.start, cC.start + cC.size, stairEdge.start, stairEdge.end) : 0;
  const stairOvR0 = side === 'north' ? overlap1D(cR.start, cR.start + cR.size, stairEdge.start, stairEdge.end) : 0;
  const stairOvL2 = side === 'south' ? overlap1D(cL.start, cL.start + cL.size, stairEdge.start, stairEdge.end) : 0;
  const stairOvR2 = side === 'south' ? overlap1D(cR.start, cR.start + cR.size, stairEdge.start, stairEdge.end) : 0;

  const needNorthL0Strip = (side === 'north' && (wingOnWestCol || (stairOvL0 >= 3.0 && stairOvC0 < 3.0 && stairOvR0 < 3.0)));
  const needSouthL2Strip = (side === 'south' && (wingOnWestCol || (stairOvL2 >= 3.0 && stairOvR2 < 3.0)));
  const r0Min = needNorthL0Strip && beds.length >= 2 ? 13.75 : 10.0;
  const r2Min = needSouthL2Strip ? 13.75 : 10.0;
  const r0Max = needNorthL0Strip && beds.length >= 2 ? 18.25 : 14.9;
  const r2Max = needSouthL2Strip ? 18.25 : 14.9;
  const r1Min = 9.0;

  let rowHeights = null;
  if (wingOnSouthRow || wingOnEastRow) {
    const rest = solveAxisFlex(roundFt(H - wingInner.h - T, 3), [
      { type: 'other_bedroom', roomId: beds[1]?.id, min: r0Min, preferred: Math.min(13.5, r0Max), max: r0Max, noBoost: true },
      { type: 'dining', roomId: loungeReq?.id, min: r1Min, preferred: 11.5, max: 17.5 },
    ], fIdx);
    if (rest) rowHeights = [rest[0], rest[1], wingInner.h];
  } else {
    rowHeights = solveAxisFlex(H, [
      { type: 'other_bedroom', roomId: beds[1]?.id, min: r0Min, preferred: Math.max(12.5, r0Min + 0.5), max: r0Max, noBoost: true },
      { type: 'dining', roomId: loungeReq?.id, min: r1Min, preferred: 11.5, max: 17.5 },
      { type: 'master_bedroom', roomId: beds[0]?.id, min: r2Min, preferred: Math.max(12.5, r2Min + 0.5), max: r2Max, noBoost: true },
    ], fIdx);
  }
  if (!rowHeights) return null;
  const [r0, r1, r2] = sliceSpan(y0, H, rowHeights);

  // Verify West-facing stair actually hits L_2 or falls cleanly into an open landing
  const cellRects = {
    L_0: { x: cL.start, y: r0.start, w: cL.size, h: r0.size },
    L_1: { x: cL.start, y: r1.start, w: cL.size, h: r1.size },
    L_2: { x: cL.start, y: r2.start, w: cL.size, h: r2.size },
    C_0: { x: cC.start, y: r0.start, w: cC.size, h: r0.size },
    C_1: { x: cC.start, y: r1.start, w: cC.size, h: r1.size },
    C_2: { x: cC.start, y: r2.start, w: cC.size, h: r2.size },
    R_0: { x: cR.start, y: r0.start, w: cR.size, h: r0.size },
    R_1: { x: cR.start, y: r1.start, w: cR.size, h: r1.size },
    R_2: { x: cR.start, y: r2.start, w: cR.size, h: r2.size },
  };

  const used = new Set();
  const put = (key, reqObj, extra = {}) => {
    const cr = cellRects[key];
    rooms.push(mkRoom(reqObj, cr.x, cr.y, cr.w, cr.h, extra));
    used.add(key);
  };

  // === 1. FAMILY LOUNGE: ALWAYS N / C (C_0 main + C_1 merged wing — NEVER SW or SE!) ===
  put('C_0', loungeReq, { mergeGroup: 'lounge' });
  rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, cC.start, r1.start, cC.size, r1.size));
  used.add('C_1');

  // === 2. WEST-FACING: Entry Terrace in SW (wingInner + 3.25 ft), Lounge wing in W (L_1), Baths in S (C_2)! ===
  if (isWestEntryViaL2) {
    const entryX = wingInner ? wingInner.x : cL.start;
    const entryW = roundFt((wingInner ? wingInner.w : 0) + entryStripFt, 3);
    const bed0X = roundFt(cL.start + entryStripFt + T, 3);
    const bed0W = roundFt(cL.size - entryStripFt - T, 3);
    if (bed0W < 8.75) return null;

    // Entry Balcony (flat landing -> L_1 Family Lounge via F1/F2 ENTRY terrace door!)
    rooms.push(mkTerrace(fIdx, tIdx++, entryX, r2.start, entryW, r2.size, 'Entry Balcony'));
    rooms[rooms.length - 1].mergeGroup = 'entry_balcony';
    // Primary Bedroom strictly in SW (beds[0])
    rooms.push(mkRoom(beds[0], bed0X, r2.start, bed0W, r2.size));
    used.add('L_2');

    // L_1 (W): seamless Family Lounge wing linking Entry Terrace -> C_1 Lounge -> beds[1] (NW) & beds[0] (SW)!
    rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, cL.start, r1.start, cL.size, r1.size));
    used.add('L_1');

    // C_2 (S zone, 0% NE):
    //   - On West 2-bed upper floors with attBath2 (or >= 9 ft R_2): keep BOTH bedrooms cleanly on
    //     the SAME South spine (Bedroom 3 SW -> Dual Att. Baths S -> Bedroom 4 SE!), ZERO split
    //     bedrooms, ZERO redundant Common Bath, and full West+North rectangular Family Lounge!
    //   - On 1-bed & 3-bed floors: keep classic N/W/C Lounge + baths in C_2.
    const groupTwoBedsSouth = beds.length === 2 && cellRects.R_2.w >= 9.0 && cellRects.R_2.h >= 9.0 && (attBath2 || !comBath?.required);
    const cr = cellRects.C_2;
    const needPass = beds.length >= 3;
    const minTopForDoor = groupTwoBedsSouth ? 3.25 : 0;
    const bH = groupTwoBedsSouth
      ? roundFt(clamp(cr.h - minTopForDoor - T, 4.25, 8.25), 3)
      : roundFt(clamp(cr.h, 4.25, 8.25), 3);
    const topStripH = needPass
      ? roundFt(cr.h - roundFt(clamp(cr.h - 3.25 - T, 4.25, 8.25), 3) - T, 3)
      : groupTwoBedsSouth
        ? roundFt(cr.h - bH - T, 3)
        : (cr.h > bH + 0.5 ? roundFt(cr.h - bH - T, 3) : 0);
    const realBathH = topStripH > 0 ? roundFt(cr.h - topStripH - T, 3) : cr.h;
    if ((needPass || groupTwoBedsSouth) && (topStripH < 3.0 || realBathH < 4.25)) return null;
    if (topStripH >= 0.9) {
      if (needPass) {
        rooms.push(mkPassage(fIdx, pIdxRef.n++, cr.x, cr.y, cr.w, topStripH));
      } else {
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, cr.x, cr.y, cr.w, topStripH));
      }
    }
    const bathY = topStripH >= 0.9 ? roundFt(cr.y + topStripH + T, 3) : cr.y;
    const placeBathH = topStripH >= 0.9 ? realBathH : Math.min(cr.h, 8.25);

    if (groupTwoBedsSouth && attBath && attBath2) {
      const hw = roundFt((cr.w - T) / 2, 3);
      if (hw < 4.0 || hw * placeBathH < 20.0) return null;
      const abW = Math.min(hw, 8.25);
      const ab2W = Math.min(roundFt(cr.w - hw - T, 3), 8.25);
      if (abW + ab2W + T < cr.w - 0.05) {
        rooms.push(mkRoom(attBath, cr.x, bathY, hw, placeBathH));
        rooms.push(mkRoom(attBath2, roundFt(cr.x + hw + T, 3), bathY, roundFt(cr.w - hw - T, 3), placeBathH));
      } else {
        rooms.push(mkRoom(attBath, cr.x, bathY, abW, placeBathH));
        rooms.push(mkRoom(attBath2, roundFt(cr.x + abW + T, 3), bathY, ab2W, placeBathH));
      }
    } else if (comBath && attBath && (comBath.required || beds.length >= 2)) {
      const hw = roundFt((cr.w - T) / 2, 3);
      const abW = Math.min(hw, 8.25);
      const cbW = Math.min(roundFt(cr.w - hw - T, 3), 8.25);
      if (abW < 4.0 || abW * placeBathH < 20.0 || cbW < 4.0) return null;
      rooms.push(mkRoom(attBath, cr.x, bathY, abW, placeBathH));
      rooms.push(mkRoom(comBath, roundFt(cr.x + abW + T, 3), bathY, cbW, placeBathH));
      const remW = roundFt(cr.w - abW - cbW - 2 * T, 3);
      if (remW >= 1.2) {
        rooms.push(mkTerrace(fIdx, tIdx++, roundFt(cr.x + abW + T + cbW + T, 3), bathY, remW, placeBathH, 'Open Terrace'));
      } else if (abW + cbW + T < cr.w - 0.05) {
        if (hw > 8.5) return null;
        rooms.pop(); rooms.pop();
        rooms.push(mkRoom(attBath, cr.x, bathY, hw, placeBathH));
        rooms.push(mkRoom(comBath, roundFt(cr.x + hw + T, 3), bathY, roundFt(cr.w - hw - T, 3), placeBathH));
      }
    } else if (attBath) {
      const aw = roundFt(Math.min(cr.w, 8.25), 3);
      rooms.push(mkRoom(attBath, cr.x, bathY, aw, placeBathH));
      if (cr.w - aw - T >= 2.0) {
        rooms.push(mkTerrace(fIdx, tIdx++, roundFt(cr.x + aw + T, 3), bathY, roundFt(cr.w - aw - T, 3), placeBathH, 'Open Terrace'));
      }
    }
    used.add('C_2');

    if (groupTwoBedsSouth) {
      // Group Bedroom 4 right next to Bedroom 3 + Dual Att. Baths along the South spine (R_2)!
      // L_0 seamlessly extends Family Lounge along West front & North (clean, zero split bedrooms!).
      const nw = cellRects.L_0;
      rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, nw.x, nw.y, nw.w, nw.h));
      used.add('L_0');
      put('R_2', beds[1]);
    } else if (beds.length >= 2) {
      // Non-grouped fallback: beds[1] -> NW (L_0)
      put('L_0', beds[1]);
    } else {
      // 1-bed upper floors: extend Family Lounge seamlessly into NW
      const nw = cellRects.L_0;
      rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, nw.x, nw.y, nw.w, nw.h));
      used.add('L_0');
    }
    // beds[2] -> SE (R_2, opens West into C_2 Passage — NE & E remain airy unified Open Terrace!)
    if (beds.length >= 3) put('R_2', beds[2]);

    // All remaining cells (R_0 NE, R_1 E, plus R_2 if <= 2 beds & L_0 if 1 bed) -> unified wall-free Open Terrace!
    for (const [k, rct] of Object.entries(cellRects)) {
      if (used.has(k)) continue;
      rooms.push(mkTerrace(fIdx, tIdx++, rct.x, rct.y, rct.w, rct.h, 'Open Terrace'));
      used.add(k);
    }
  } else {
    // === 3. NORTH / SOUTH / EAST-FACING: West Baths (L_1), beds[0] SW (L_2), beds[1] NW (L_0), East Open Terrace ===
    const bathPair = { bathCommon: comBath, bathMaster: attBath };
    if (comBath && attBath) {
      // masterIsBelow = true -> Attached Bath sits at South edge of L_1, directly touching beds[0] (L_2 SW)!
      if (!placeWestBathsWithPassage(rooms, bathPair, cL.start, r1.start, cL.size, r1.size, true, pIdxRef, fIdx)) return null;
      used.add('L_1');
    } else if (attBath) {
      const bh = roundFt(Math.min(8.25, r1.size), 3);
      const bw = roundFt(clamp(cL.size - 3.25 - T, 4.0, 8.25), 3);
      if (bw < 4.0) return null;
      rooms.push(mkRoom(attBath, cL.start, roundFt(r1.start + r1.size - bh, 3), bw, bh));
      rooms.push(mkPassage(fIdx, pIdxRef.n++, roundFt(cL.start + bw + T, 3), r1.start, roundFt(cL.size - bw - T, 3), r1.size));
      if (r1.size - bh - T >= 3.0) {
        rooms.push(mkPassage(fIdx, pIdxRef.n++, cL.start, r1.start, bw, roundFt(r1.size - bh - T, 3)));
      }
      used.add('L_1');
    }

    // L_0 (NW): North Option 3 L-shape OR stair-on-L_0 routes landing via Entry Terrace straight East to C_0 Lounge!
    if (needNorthL0Strip) {
      const entryY = wingInner ? wingInner.y : r0.start;
      const entryH = roundFt((wingInner ? wingInner.h : 0) + entryStripFt, 3);
      if (beds.length >= 2) {
        const b1Y = roundFt(r0.start + entryStripFt + T, 3);
        const b1H = roundFt(r0.size - entryStripFt - T, 3);
        if (b1H < 8.4) return null;
        rooms.push(mkTerrace(fIdx, tIdx++, cL.start, entryY, cL.size, entryH, 'Entry Balcony'));
        rooms[rooms.length - 1].mergeGroup = 'entry_balcony';
        rooms.push(mkRoom(beds[1], cL.start, b1Y, cL.size, b1H));
      } else {
        rooms.push(mkTerrace(fIdx, tIdx++, cL.start, entryY, cL.size, roundFt((wingInner ? wingInner.h : 0) + r0.size, 3), 'Open Terrace'));
      }
      used.add('L_0');
    } else if (beds.length >= 2) {
      put('L_0', beds[1]);
    } else {
      // 1-bed upper floors: extend Family Lounge seamlessly into NW (eliminates detached Balcony!)
      const nw = cellRects.L_0;
      rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, nw.x, nw.y, nw.w, nw.h));
      used.add('L_0');
    }

    // L_2 (SW): Primary bedroom ALWAYS in SW!
    // When South Option 3 L-shape OR stair-on-L_2 hits L_2, carve South 3.25 ft Entry Terrace (merged with wingInner)!
    if (needSouthL2Strip) {
      const b0H = roundFt(r2.size - entryStripFt - T, 3);
      if (b0H < 8.4) return null;
      const entryY = roundFt(r2.start + r2.size - entryStripFt, 3);
      const entryH = roundFt(entryStripFt + (wingInner ? wingInner.h : 0), 3);
      rooms.push(mkRoom(beds[0], cL.start, r2.start, cL.size, b0H));
      rooms.push(mkTerrace(fIdx, tIdx++, cL.start, entryY, cL.size, entryH, 'Open Terrace'));
      used.add('L_2');
    } else {
      put('L_2', beds[0]);
    }

    // beds[2] (3rd bed on floor): S (C_2) normally; or SE (R_2) when South stair lands on SW (needSouthL2Strip)
    // so C_2 keeps a continuous Entry Terrace -> Family Lounge path!
    if (beds.length >= 3) {
      if (needSouthL2Strip) {
        const c2StripY = roundFt(r2.start + r2.size - entryStripFt, 3);
        const c2LoungeH = roundFt(r2.size - entryStripFt - T, 3);
        if (c2LoungeH < 6.0) return null;
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, cC.start, r2.start, cC.size, c2LoungeH));
        rooms.push(mkTerrace(fIdx, tIdx++, cC.start, c2StripY, cC.size, entryStripFt, 'Open Terrace'));
        used.add('C_2');
        put('R_2', beds[2]);
      } else {
        if (cC.size > 14.9 && cC.size - 14.5 - T >= 1.5) {
          rooms.push(mkRoom(beds[2], cC.start, r2.start, 14.5, r2.size));
          rooms.push(mkTerrace(fIdx, tIdx++, roundFt(cC.start + 14.5 + T, 3), r2.start, roundFt(cC.size - 14.5 - T, 3), r2.size, 'Open Terrace'));
          used.add('C_2');
        } else {
          put('C_2', beds[2]);
        }
      }
    }

    // All remaining cells (R_0 NE, R_1 E, R_2 SE, plus C_2 if <= 2 beds, L_0 if 1 bed) -> unified wall-free Open Terrace!
    for (const [k, rct] of Object.entries(cellRects)) {
      if (used.has(k)) continue;
      rooms.push(mkTerrace(fIdx, tIdx++, rct.x, rct.y, rct.w, rct.h, 'Open Terrace'));
      used.add(k);
    }
  }

  if (wingOnEastRow) {
    // Extend East SE Open Terrace seamlessly across the stepped-forward wing above Kitchen
    // (offset by internal wall thickness T so extractFloorWalls detects the open terrace seam!).
    rooms.push(mkTerrace(fIdx, tIdx++, roundFt(wingInner.x + T, 3), wingInner.y, roundFt(wingInner.w - T, 3), wingInner.h, 'Open Terrace'));
  }

  // Classify disconnected open_terrace components so "Open Terrace" appears STRICTLY ONCE
  // (largest contiguous deck), stair-touching detached decks become "Entry Balcony",
  // and any other detached corner deck becomes "Balcony" (no duplicate "Open Terrace" labels!).
  labelTerraceComponents(rooms, stairEdge);

  for (const rq of floorReq.rooms) {
    if (rq.required && !rooms.some((rm) => rm.id === rq.id)) return null;
  }
  return { floorIndex: fIdx, floorName: floorReq.floorName, rooms };
}

function labelTerraceComponents(rooms, stairEdge) {
  const terraces = rooms.filter((r) => r.type === 'open_terrace');
  if (terraces.length <= 1) return;

  const touches = (a, b) => {
    const gapX = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w));
    const gapY = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h));
    const ovX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const ovY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return (gapX <= T + 0.1 && ovY >= 0.4) || (gapY <= T + 0.1 && ovX >= 0.4);
  };

  const touchesStair = (r) => {
    if (!stairEdge) return false;
    if (stairEdge.orientation === 'h') {
      const edgeY = stairEdge.side === 'north' ? r.y : r.y + r.h;
      const dist = Math.abs(edgeY - stairEdge.wallPos);
      const ov = Math.min(r.x + r.w, stairEdge.end) - Math.max(r.x, stairEdge.start);
      return dist <= EXT + 0.25 && ov >= 1.5;
    }
    const edgeX = stairEdge.side === 'west' ? r.x : r.x + r.w;
    const dist = Math.abs(edgeX - stairEdge.wallPos);
    const ov = Math.min(r.y + r.h, stairEdge.end) - Math.max(r.y, stairEdge.start);
    return dist <= EXT + 0.25 && ov >= 1.5;
  };

  const seen = new Set();
  const comps = [];
  for (const t of terraces) {
    if (seen.has(t.id)) continue;
    const comp = [];
    const q = [t];
    seen.add(t.id);
    while (q.length) {
      const cur = q.shift();
      comp.push(cur);
      for (const nxt of terraces) {
        if (!seen.has(nxt.id) && touches(cur, nxt)) {
          seen.add(nxt.id);
          q.push(nxt);
        }
      }
    }
    const area = comp.reduce((s, x) => s + x.w * x.h, 0);
    const hasStair = comp.some(touchesStair);
    comps.push({ comp, area, hasStair });
  }
  if (comps.length <= 1) {
    for (const t of terraces) {
      t.name = 'Open Terrace';
      t.mergeGroup = 'open_terrace';
    }
    return;
  }

  // Largest component stays the single unified "Open Terrace"
  comps.sort((a, b) => b.area - a.area);
  for (const t of comps[0].comp) {
    t.name = 'Open Terrace';
    t.mergeGroup = 'open_terrace';
  }
  let balcIdx = 1;
  let entryIdx = 1;
  for (let i = 1; i < comps.length; i++) {
    const { comp, hasStair } = comps[i];
    if (hasStair) {
      const mg = entryIdx === 1 ? 'entry_balcony' : `entry_balcony_${entryIdx}`;
      entryIdx++;
      for (const t of comp) {
        t.name = 'Entry Balcony';
        t.mergeGroup = mg;
      }
    } else {
      const mg = balcIdx === 1 ? 'balcony' : `balcony_${balcIdx}`;
      balcIdx++;
      for (const t of comp) {
        t.name = 'Balcony';
        t.mergeGroup = mg;
      }
    }
  }
}

export function generateRawCandidates(input, requirements) {
  _activeAiPrefs = input.aiPreferences || null;
  try {
    const strategiesByFacing = {
      north: ['N_4COL_GRAND', 'N_3COL_VASTU', 'N_3COL_ALT', 'N_2COL_COMPACT'],
      south: ['S_REF_EAST_ENTRY', 'S_4COL_GRAND', 'S_3COL_VASTU', 'S_3COL_ALT', 'S_2COL_COMPACT'],
      east:  ['E_4ROW_GRAND', 'E_3ROW_VASTU', 'E_3ROW_ALT', 'E_2ROW_COMPACT'],
      west:  ['W_SPINE_VASTU', 'W_COMPACT_SPINE', 'W_4ROW_GRAND', 'W_3ROW_VASTU', 'W_3ROW_ALT', 'W_2ROW_COMPACT'],
    };

    const strategies = strategiesByFacing[input.facing] || [];
    const envConfigs = buildEnvelopeStairCandidates(input);
    const candidates = [];

    for (const cfg of envConfigs) {
      const { geom, extStair, parking } = cfg;

      for (const sid of strategies) {
        const groundBuilt = buildGroundByStrategy(sid, requirements.floors[0], geom, input);
        if (!groundBuilt) continue;

        const missingReq = requirements.floors[0].rooms.find(
          (rq) => rq.required && !groundBuilt.rooms.some((rm) => rm.id === rq.id)
        );
        if (missingReq) continue;

        const floorPlans = [
          {
            floorIndex: 0,
            floorName: requirements.floors[0].floorName,
            rooms: groundBuilt.rooms,
          },
        ];

        let upperOk = true;
        for (let f = 1; f < requirements.floors.length; f++) {
          const up = buildUpperFloorPlan(requirements.floors[f], floorPlans[0], geom, extStair);
          if (!up) {
            upperOk = false;
            break;
          }
          floorPlans.push(up);
        }
        if (!upperOk) continue;

        candidates.push({
          strategyId: groundBuilt.strategyId,
          strategyLabel: groundBuilt.strategyLabel,
          envelopeMode: geom.frontWingRect ? 'l_shape_front' : 'rectangular',
          presetId: cfg.presetId || 'balanced',
          plotGeom: geom,
          externalStair: extStair,
          rearCornerBath: cfg.rearCornerBath || null,
          parking,
          preferredEntryRoomIds: groundBuilt.preferredEntryRoomIds,
          preferredEntrySide: groundBuilt.preferredEntrySide || null,
          floors: floorPlans,
        });
      }
    }

    return candidates;
  } finally {
    _activeAiPrefs = null;
  }
}
