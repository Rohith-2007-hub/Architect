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

import { smallPlotLayouts, smallPlotUpper } from './smallPlotLayouts.js';
import { WALL_CONFIG, PLOT_LIMITS } from './config/widthProfiles.js';
import { PARKING_CONFIG } from './config/floorBhkConfig.js';
import { roundFt, clamp, rectsOverlapArea } from './config/units.js';
import { buildPlotGeometry, attachGroundCeilingSlab, computeUpperFloorSetbackMeta, extendUpperFloorRoomsToZeroLot } from './plotGeometry.js';
import { getRoomWidthRange, applyWidthBias, allocateStripWidths, resolveRoomSizeBias } from './roomWidthManager.js';
import { allocateChainDepths } from './roomDepthSolver.js';
import { buildParkingLayout } from './parkingManager.js';
import { buildExternalStaircase } from './staircaseManager.js';
import { oppositeCardinal, worldToUvRect } from './directionMapper.js';

const T = WALL_CONFIG.internal;   // 0.375 ft
const EXT = WALL_CONFIG.external; // 0.75 ft
const MAX_BATH_AREA = 46.5;
const MAX_BATH_SIDE = 7.5;
const MAX_BATH_ASP = 1.70;
let _activeAiPrefs = null;

function maxBathLenFor(shortSide, capArea = MAX_BATH_AREA) {
  if (!(shortSide > 0)) return MAX_BATH_SIDE;
  return Math.min(MAX_BATH_SIDE, roundFt(capArea / shortSide, 3), roundFt(shortSide * MAX_BATH_ASP, 3));
}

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
    ? allocateChainDepths(normalized.map((s) => ({ type: s.type || 'custom', roomId: s.roomId || null, floorIdx, depthRange: s, flex: s.flex, options: s.options })), totalSpan, T)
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
 * Push a horizontal room, splitting off a seamless >= 2.75 ft merged wing when width/height > 2.15:1.
 */
function pushSplitHorizontal(rooms, req, mergeGroup, x, y, w, h, wIdxRef, minMain = 7.5) {
  const maxW = roundFt(h * 2.15, 3);
  if (w > maxW && w - 2.75 - T >= minMain) {
    const mainW = roundFt(Math.min(maxW, w - 2.75 - T), 3);
    const wingW = roundFt(w - mainW - T, 3);
    rooms.push(mkRoom(req, x, y, mainW, h, { mergeGroup }));
    rooms.push(mkMergedWing(req.id, req.type, req.name, mergeGroup, req.floor ?? 0, wIdxRef.n++, roundFt(x + mainW + T, 3), y, wingW, h));
  } else {
    rooms.push(mkRoom(req, x, y, w, h, { mergeGroup }));
  }
}

function getBathBiasDelta(roomObj, floorIdx = 0) {
  if (!roomObj || !_activeAiPrefs?.roomSizeBias) return 0;
  const b = resolveRoomSizeBias(roomObj.type, _activeAiPrefs, roomObj.id, floorIdx);
  if (!b) return 0;
  return Number.isFinite(b.depthDelta) ? b.depthDelta : (Number.isFinite(b.widthDelta) ? b.widthDelta : 0);
}

/**
 * Place comfortable, realistically bounded West-wall baths (Common Bath + Attached Bath
 * touching Master directly!) + compact Passage spine (short side <= 5.75 ft, area <= 46.5 sq ft).
 */
function placeWestBathsWithPassage(rooms, r, x, y, w, h, masterIsBelow = true, pIdxRef = { n: 1 }, floorIdx = 0, extraRoom = null) {
  const wantBed2Bath = _activeAiPrefs?.preferBathBed2 === true && Boolean(r.bathBed2) && floorIdx === 0 && masterIsBelow;
  if (wantBed2Bath && h >= 13.75 && r.bathCommon && r.bathMaster) {
    const thirdH = roundFt((h - 2 * T) / 3, 3);
    const maxBathW3 = Math.min(thirdH > 5.75 ? 5.75 : MAX_BATH_SIDE, maxBathLenFor(thirdH, MAX_BATH_AREA));
    const maxAvailBathW3 = roundFt(w - 3.0 - T, 3);
    if (thirdH >= 4.25 && thirdH <= MAX_BATH_SIDE && maxAvailBathW3 >= 4.25 && maxBathW3 >= 4.25) {
      const bathW3 = roundFt(clamp(Math.min(maxAvailBathW3, 5.75), 4.25, Math.min(maxAvailBathW3, maxBathW3)), 3);
      const passW3 = roundFt(w - bathW3 - T, 3);
      if (passW3 >= 2.95 && Math.max(bathW3, thirdH) / Math.min(bathW3, thirdH) <= 1.72) {
        rooms.push(mkRoom(r.bathBed2, x, y, bathW3, thirdH));
        rooms.push(mkRoom(r.bathCommon, x, roundFt(y + thirdH + T, 3), bathW3, thirdH));
        rooms.push(mkRoom(r.bathMaster, x, roundFt(y + 2 * (thirdH + T), 3), bathW3, roundFt(h - 2 * (thirdH + T), 3)));
        rooms.push(mkPassage(floorIdx, pIdxRef.n++, roundFt(x + bathW3 + T, 3), y, passW3, h));
        return true;
      }
    }
  }

  const topBath = wantBed2Bath ? r.bathBed2 : r.bathCommon;
  const bathBias = getBathBiasDelta(topBath, floorIdx) || getBathBiasDelta(r.bathMaster, floorIdx);

  // If stacked height exceeds 15.25 ft (each bath > 7.43 ft), keep baths <= 7.3 ft and reclaim
  // top strip seamlessly into `extraRoom` (Family Lounge / Living) or Passage!
  let bathZoneY = y;
  let bathZoneH = h;
  const minPassW = 3.0;
  const maxAvailBathWPre = roundFt(w - minPassW - T, 3);
  const maxSafeHalfH = Math.min(MAX_BATH_SIDE, roundFt(Math.max(4.25, Math.min(5.75, maxAvailBathWPre)) * MAX_BATH_ASP, 3));
  const targetSubH = roundFt(Math.min(14.9, 2 * maxSafeHalfH + T), 3);
  if (h > targetSubH + 0.02) {
    const rawExtraH = roundFt(h - targetSubH - T, 3);
    const topExtraH = rawExtraH >= 1.5 ? rawExtraH : 1.5;
    const adjSubH = roundFt(h - topExtraH - T, 3);
    if (adjSubH >= 2 * 4.25 + T) {
      if (extraRoom) {
        const mg = extraRoom.mergeGroup || (extraRoom.type === 'family_lounge' ? 'lounge' : 'living');
        rooms.push(mkMergedWing(extraRoom.id, extraRoom.type, extraRoom.name, mg, floorIdx, 900 + pIdxRef.n++, x, y, w, topExtraH));
      } else {
        rooms.push(mkPassage(floorIdx, pIdxRef.n++, x, y, w, topExtraH));
      }
      bathZoneY = roundFt(y + topExtraH + T, 3);
      bathZoneH = adjSubH;
    }
  }

  const halfH = roundFt((bathZoneH - T) / 2, 3);
  const otherHalfH = roundFt(bathZoneH - halfH - T, 3);
  if (halfH < 4.25 || otherHalfH > MAX_BATH_SIDE + 0.02) return false;
  // Cap bathroom short side <= 5.75 ft, long side <= 7.5 ft, aspect <= 1.70, area <= 46.5 sq ft (48 with positive bias)
  const capArea = bathBias > 0 ? 48.0 : MAX_BATH_AREA;
  const maxByShort = halfH > 5.75 ? 5.75 : MAX_BATH_SIDE;
  const maxBathW = Math.min(maxByShort, maxBathLenFor(halfH, capArea));
  const maxAvailBathW = roundFt(w - minPassW - T, 3);
  if (maxAvailBathW < 4.25 || maxBathW < 4.25) return false;
  const minBathWByAsp = Math.ceil((otherHalfH / MAX_BATH_ASP) * 8) / 8;
  const prefBathW = (halfH > 5.75 ? 5.35 : 7.0) + clamp(bathBias, -0.75, 0.5);
  const minAllowedW = Math.max(4.25, minBathWByAsp);
  const upperBathW = Math.min(maxAvailBathW, maxBathW);
  if (upperBathW < minAllowedW - 0.01) return false;
  const bathW = roundFt(clamp(Math.min(maxAvailBathW, prefBathW), minAllowedW, Math.max(minAllowedW, upperBathW)), 3);
  const remPassW = roundFt(w - bathW - T, 3);
  if (remPassW < 2.95) return false;
  if (Math.max(bathW, otherHalfH) / Math.min(bathW, otherHalfH) > 1.72) return false;

  if (masterIsBelow) {
    rooms.push(mkRoom(topBath, x, bathZoneY, bathW, halfH));
    rooms.push(mkRoom(r.bathMaster, x, roundFt(bathZoneY + halfH + T, 3), bathW, roundFt(bathZoneH - halfH - T, 3)));
  } else {
    rooms.push(mkRoom(r.bathMaster, x, bathZoneY, bathW, halfH));
    rooms.push(mkRoom(topBath, x, roundFt(bathZoneY + halfH + T, 3), bathW, roundFt(bathZoneH - halfH - T, 3)));
  }

  // Reclaim excess passage width (>= 1.5 ft beyond 3.5 ft corridor) seamlessly into adjacent Living / Family Lounge!
  if (extraRoom && remPassW >= 5.375) {
    const passW = 3.5;
    const extraW = roundFt(remPassW - passW - T, 3);
    const passX = roundFt(x + bathW + T, 3);
    const mg = extraRoom.mergeGroup || (extraRoom.type === 'family_lounge' ? 'lounge' : 'living');
    rooms.push(mkPassage(floorIdx, pIdxRef.n++, passX, bathZoneY, passW, bathZoneH));
    rooms.push(mkMergedWing(extraRoom.id, extraRoom.type, extraRoom.name, mg, floorIdx, 950 + pIdxRef.n++, roundFt(passX + passW + T, 3), bathZoneY, extraW, bathZoneH));
  } else {
    rooms.push(mkPassage(floorIdx, pIdxRef.n++, roundFt(x + bathW + T, 3), bathZoneY, remPassW, bathZoneH));
  }
  return true;
}

/**
 * Carve Pooja strictly in the NE corner vertex inside (cellX, cellY, cellW, cellH),
 * capped to §8 width profile (4–6/7/8 ft × 4–5.5 ft). Remaining area merges SEAMLESSLY
 * into Living Hall (zero fake "NE Gallery", "NE Sit-Out", or "Pooja Lobby" rooms!).
 */
function placeNePoojaWithLiving(rooms, poojaReq, livingReq, cellX, cellY, cellW, cellH, plotWidth, wIdxRef, mergeParent = 'living') {
  const pRng = getRoomWidthRange('pooja', plotWidth);
  let pW = roundFt(clamp(pRng.preferred, 4.0, Math.min(pRng.max, cellW)), 3);
  const pH = roundFt(clamp(5.0, 4.0, Math.min(5.5, cellH)), 3);

  let remW = roundFt(cellW - pW - T, 3);
  const remH = roundFt(cellH - pH - T, 3);
  // Avoid < 2.75 ft horizontal Living wings next to Pooja (fails 2.4 ft open_arch!).
  if (remW > 0 && remW < 2.75 && cellW >= 4.0 + 2.75 + T) {
    pW = roundFt(clamp(cellW - 2.75 - T, 4.0, pRng.max), 3);
    remW = roundFt(cellW - pW - T, 3);
  }

  const pType = mergeParent === 'dining' ? 'dining' : 'living';
  const pName = mergeParent === 'dining' ? 'Dining Area' : livingReq.name;
  const pId = mergeParent === 'dining' ? 'f0_dining' : livingReq.id;
  const mg = mergeParent === 'dining' ? 'dining' : 'living';

  if (remW < 2.75 && remH < 3.0) {
    rooms.push(mkRoom(poojaReq, cellX, cellY, cellW, cellH));
    return true;
  }
  if (remH >= 3.0 && remW < 2.75) {
    rooms.push(mkRoom(poojaReq, cellX, cellY, cellW, pH));
    rooms.push(mkMergedWing(pId, pType, pName, mg, 0, wIdxRef.n++, cellX, roundFt(cellY + pH + T, 3), cellW, remH));
    return true;
  }
  if (remW >= 2.75 && remH < 3.0) {
    rooms.push(mkMergedWing(pId, pType, pName, mg, 0, wIdxRef.n++, cellX, cellY, remW, cellH));
    rooms.push(mkRoom(poojaReq, roundFt(cellX + remW + T, 3), cellY, pW, cellH));
    return true;
  }
  // Both remW >= 2.75 and remH >= 3.0: absorb L-shaped remainder seamlessly into Living Hall (or Dining)!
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
 * A bedroom in the stepped-forward front wing is as wide as the wing, so a request to change that
 * bedroom's width needs a wing of that width. Upper floors reach the plot line, one side setback wider.
 */
function requestedWingWidths(isEW, sideFt) {
  const out = new Set();
  for (const [id, b] of Object.entries(_activeAiPrefs?.roomSizeBias || {})) {
    if (!/bed/.test(id)) continue;
    const base = (_activeAiPrefs.baselineRooms || []).find((r) => r.id === id);
    const want = Number.isFinite(b.targetWidthFt) ? b.targetWidthFt
      : base && Number.isFinite(b.widthDelta) ? (isEW ? base.h : base.w) + b.widthDelta : null;
    if (want) out.add(roundFt(want + 2 * EXT - (/^f[12]_/.test(id) ? sideFt : 0), 2));
  }
  return out;
}

/**
 * Build candidate plot envelopes paired with valid attached external staircases (11–13 × 8–10 ft).
 *
 * Enforces ALL civil-engineering rules:
 *   - Wide Vastu side setback: >= 3.5 ft on North (East/West), East (left on North, right on South),
 *     expanding up to 6.0 ft on Option 3 ('wide_yard') based on plot width!
 *   - Stair-to-compound gap <= 5.0 ft ALWAYS on front staircases (snug 0.5–1.5 ft on bike,
 *     4.5–5.0 ft on single-car using 10 ft stair depth!).
 *   - 3 distinct rear yard presets (rear ALWAYS <= 9.0 ft):
 *       'balanced'  (Option 1): 3.5–4.5 ft rear + Back Door + Rear Corner Bath
 *       'spacious'  (Option 2): 2.0 ft rear (no back door, max interior space)
 *       'wide_yard' (Option 3): 7.0–9.0 ft rear + 3.5–6.0 ft wide side + Back Door + Rear Corner Bath
 */
function buildEnvelopeStairCandidates(input) {
  const { plotWidth, plotLength, facing, parking, bedroomDistribution, hasDrawing } = input;
  const floorCount = input.floors === 'G' ? 1 : input.floors === 'G+1' ? 2 : 3;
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

  const isLargePlot = plotWidth >= 42 && plotLength >= 58;
  const rearPresets = [
    { id: 'balanced',  rearTarget: isLargePlot ? 5.0 : 4.0, widePref: isLargePlot ? 4.5 : 3.5, allowFallbackWide: true },
    { id: 'spacious',  rearTarget: 2.0,                     widePref: 3.5,                     allowFallbackWide: true },
    { id: 'wide_yard', rearTarget: 9.0,                     widePref: wideSideOpt3,            allowFallbackWide: true },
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
        if (maxAllowRear >= preset.rearTarget) rearTargets.push(preset.rearTarget);
        else if (maxAllowRear >= 4.0) rearTargets.push(4.0);
        else if (maxAllowRear >= 3.0) rearTargets.push(roundFt(maxAllowRear, 2));
      } else {
        if (maxAllowRear >= 9.0) {
          rearTargets.push(9.0);
        } else if (maxAllowRear >= 6.0) {
          rearTargets.push(roundFt(maxAllowRear, 2));
          if (maxAllowRear >= 7.0) rearTargets.push(6.0);
        }
      }
      if (Number.isFinite(_activeAiPrefs?.rearTargetFt)) {
        const wantRear = roundFt(clamp(_activeAiPrefs.rearTargetFt, 2.0, Math.max(2.0, maxAllowRear)), 2);
        const allowHere =
          (preset.id === 'spacious' && wantRear <= 2.5) ||
          (preset.id === 'balanced' && wantRear > 2.5 && wantRear <= 5.5) ||
          (preset.id === 'wide_yard' && wantRear > 5.5);
        if (allowHere && !rearTargets.some((r) => Math.abs(r - wantRear) < 0.1)) {
          rearTargets.unshift(wantRear);
        }
      }

      for (const rear of rearTargets) {
        const innerD = roundFt(plotLength - front - rear - 2 * EXT, 2);
        if (innerD < 19.0) continue;

        // Compute side setbacks: wideSide on North/East (>= 3.5 ft up to 6 ft when fits), 2 ft opposite.
        // Try wide side first; allow narrower fallback only when plot width strictly needs it.
        const sideOpts = [];
        const customSide = Number.isFinite(_activeAiPrefs?.wideSideTargetFt)
          ? roundFt(clamp(_activeAiPrefs.wideSideTargetFt, 2.0, 6.0), 2)
          : null;
        const sideCands = customSide !== null ? [customSide, preset.widePref, 3.5, 2.5, 2.0] : [preset.widePref, 3.5, 2.5, 2.0];
        for (const wSideRaw of sideCands) {
          const wSide = roundFt(Math.max(2.0, wSideRaw), 2);
          if (wSide > Math.max(preset.widePref, customSide ?? 0) + 0.01) continue;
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
            const stepFt = roundFt(Math.min(rawGap - gapTargetMin, Math.max(preset.id === 'wide_yard' ? 1.5 : 0, rawGap - gapTargetMax)), 2);
            if (stepFt < 1.5) continue;
            // Allow L-shape wing on West-facing (Master Bed!) AND North/South-facing to widen past stair width
            // when plot width allows, so bedrooms get >= 10.5–13.5 ft clear width instead of 9.5 ft!
            const minParkW = parking === 'single_car' ? 10.0 : 6.0;
            const maxWingDu = roundFt(Math.max(sDim.w, plotWidth - sideU0 - sideU1 - minParkW - 3.5), 2);
            // Include 2*EXT (1.5 ft) outer wall allowance so inner bedroom frontage hits >= 13.75–14.25 ft on 40–50 ft plots!
            const prefWingOuter = plotWidth >= 42 ? 15.75 : (plotWidth >= 40 ? 15.25 : (plotWidth >= 36 ? 14.5 : (facing === 'west' ? 14.0 : 13.5)));
            const targetWingDu = clamp(prefWingOuter, sDim.w, maxWingDu);
            const wingDu = roundFt(targetWingDu, 2);
            const wingU = isEW
              ? roundFt(plotWidth - sideU1 - wingDu, 3)
              : sideU0;
            if (wingU >= sideU0 - 1e-4 && wingU + wingDu <= plotWidth - sideU1 + 1e-4) {
              wingCandidates.push({ u: wingU, du: wingDu, stepFt });
              for (const asked of requestedWingWidths(isEW, minSide)) {
                if (asked < sDim.w || asked > maxWingDu || Math.abs(asked - wingDu) < 0.1) continue;
                const askedU = isEW ? roundFt(plotWidth - sideU1 - asked, 3) : sideU0;
                if (askedU >= sideU0 - 1e-4) wingCandidates.push({ u: askedU, du: asked, stepFt });
              }
              if ((isNS || isEW) && wingDu > sDim.w + 0.25 && sDim.w <= 11.5 && (plotWidth <= 41 || isEW || bigProgram || input.floors !== 'G')) {
                const compactU = isEW ? roundFt(plotWidth - sideU1 - sDim.w, 3) : sideU0;
                if (compactU >= sideU0 - 1e-4 && compactU + sDim.w <= plotWidth - sideU1 + 1e-4) {
                  // With three bedrooms the full width leaves the third one narrow, so offer a middle width too.
                  if (bigProgram && isNS && wingDu - sDim.w > 2.5) wingCandidates.push({ u: compactU, du: 14, stepFt });
                  wingCandidates.push({ u: compactU, du: sDim.w, stepFt });
                }
              }
            } else {
              wingCandidates.push(null);
            }
          } else {
            wingCandidates.push(null);
            if (preset.id === 'wide_yard' && parking !== 'bike' && facing !== 'east' && sDim.w >= 11.0) {
              const maxStep = Math.min(4.0, roundFt(front - sDim.d - 4.0, 2));
              if (maxStep >= 1.5) {
                const stepFt = roundFt(clamp(front - sDim.d - 4.5, 1.5, maxStep), 2);
                const minParkW = 10.0;
                const maxWingDu = roundFt(Math.max(sDim.w, plotWidth - sideU0 - sideU1 - minParkW - (facing === 'east' ? 1.5 : 3.5)), 2);
                const prefWingOuterW = plotWidth >= 42 ? 15.75 : (plotWidth >= 40 ? 15.25 : (plotWidth >= 36 ? 14.5 : (facing === 'west' ? 14.0 : 13.5)));
                const wingDu = roundFt(clamp(prefWingOuterW, sDim.w, maxWingDu), 2);
                const wingU = facing === 'west'
                  ? roundFt(plotWidth - sideU1 - wingDu, 3)
                  : sideU0;
                if (wingU >= sideU0 - 1e-4 && wingU + wingDu <= plotWidth - sideU1 + 1e-4) {
                  wingCandidates.unshift({ u: wingU, du: wingDu, stepFt });
                  if ((isNS || isEW) && wingDu > sDim.w + 0.25 && sDim.w <= 11.5 && (plotWidth <= 41 || isEW || bigProgram || input.floors !== 'G')) {
                    const compactU = facing === 'west' ? roundFt(plotWidth - sideU1 - sDim.w, 3) : sideU0;
                    if (compactU >= sideU0 - 1e-4 && compactU + sDim.w <= plotWidth - sideU1 + 1e-4) {
                      wingCandidates.splice(1, 0, { u: compactU, du: sDim.w, stepFt });
                    }
                  }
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
              const extStair = buildExternalStaircase(geom, attachSide, pos, sDim.w, sDim.d, 'front', floorCount);
              const stairUv = worldToUvRect(extStair.rect, plotWidth, plotLength, facing);
              const parkRes = buildParkingLayout(geom, parking, 'auto', null, stairUv);
              if (!parkRes.ok) continue;
              if (geom.frontWingRect && rectsOverlapArea(parkRes.layout.bayRect, geom.frontWingRect) > 0.02) continue;

              const key = `F|${preset.id}|${wingSpec ? `L${wingSpec.stepFt}x${wingSpec.du}` : 'R'}|${sideU0}|${sideU1}|${front}|${rear}|${sDim.w}x${sDim.d}|${end}`;
              if (seen.has(key)) continue;
              seen.add(key);
              const rearCornerBath = buildRearCornerBath(geom, preset.id);
              const cfgGeom = attachGroundCeilingSlab({ ...geom }, parkRes.layout, extStair);
              const meta = computeUpperFloorSetbackMeta(cfgGeom, extStair);
              if (meta) {
                meta._groundInnerRect = cfgGeom.innerRect;
                meta._groundOuterRect = cfgGeom.outerRect;
                meta._groundWingInnerRect = cfgGeom.frontWingInnerRect || null;
                meta._plotW = cfgGeom.plotW;
                meta._plotH = cfgGeom.plotH;
                cfgGeom.upperFloorMeta = meta;
              }
              configs.push({ geom: cfgGeom, extStair, parking: parkRes.layout, stairPos: 'front', presetId: preset.id, rearCornerBath });
            }
          }
        }
      }
    }
    }
  }

  // Rear fallback when narrow front + parking cannot fit front stair (keep rear <= 9.0 ft!)
  if (configs.length < 2) {
    const rearStairDims = plotLength < 60
      ? [{ w: 12.0, d: 7.5 }, { w: 11.0, d: 7.5 }]
      : [{ w: 12.0, d: 8.5 }, { w: 11.0, d: 8.0 }];
    for (const sDim of rearStairDims) {
      const fMin = Math.max(frontBaseMin, 4.5);
      const rMin = sDim.d + 0.25;
      if (rMin > 9.0) continue;
      const maxInnerD = plotLength - fMin - rMin - 2 * EXT;
      if (maxInnerD < 25.0) continue;

      const rear = roundFt(Math.min(9.0, Math.max(rMin, plotLength < 60 ? 7.75 : 8.5)), 2);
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
        const extStair = buildExternalStaircase(geom, attachSide, pos, sDim.w, sDim.d, 'rear', floorCount);
        const key = `R|${sideU0}|${front}|${rear}|${sDim.w}x${sDim.d}|${end}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const cfgGeom = attachGroundCeilingSlab({ ...geom }, parkRes.layout, extStair);
        const meta = computeUpperFloorSetbackMeta(cfgGeom, extStair);
        if (meta) {
          meta._groundInnerRect = cfgGeom.innerRect;
          meta._groundOuterRect = cfgGeom.outerRect;
          meta._groundWingInnerRect = cfgGeom.frontWingInnerRect || null;
          meta._plotW = cfgGeom.plotW;
          meta._plotH = cfgGeom.plotH;
          cfgGeom.upperFloorMeta = meta;
        }
        configs.push({ geom: cfgGeom, extStair, parking: parkRes.layout, stairPos: 'rear', presetId: 'spacious', rearCornerBath: null });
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

/**
 * Push East-column Dining + SE Kitchen cleanly, splitting oversized Kitchen (with unused Utility or Dining wing)
 * and oversized Dining when column width exceeds 2.15 * depth.
 */
function pushSplitNsEastDiningKitchen(rooms, r, x, w, eastSplit, wIdxRef, dinAlwaysMerge = false) {
  const maxKitW = roundFt(eastSplit.kitH * 2.15, 3);
  const splitKit = w > maxKitW && w - 2.75 - T >= 6.5;
  if (dinAlwaysMerge || splitKit || w > eastSplit.dinH * 2.15) {
    pushSplitHorizontal(rooms, r.dining, 'dining', x, eastSplit.dinY, w, eastSplit.dinH, wIdxRef, 7.5);
  } else {
    rooms.push(mkRoom(r.dining, x, eastSplit.dinY, w, eastSplit.dinH));
  }
  if (splitKit) {
    const canUtil = Boolean(r.utility) && !_activeAiPrefs?.disableUtility && !rooms.some((rm) => rm.id === r.utility.id) && w - 4.25 - T >= 6.5;
    const minLeftW = canUtil ? 4.25 : 2.75;
    const leftW = roundFt(clamp(w - Math.min(14.0, maxKitW) - T, minLeftW, Math.max(minLeftW, w - 6.5 - T)), 3);
    const kitW = roundFt(w - leftW - T, 3);
    if (canUtil) {
      rooms.push(mkRoom(r.utility, x, eastSplit.kitY, leftW, eastSplit.kitH));
    } else {
      rooms.push(mkMergedWing(r.dining.id, 'dining', r.dining.name, 'dining', 0, wIdxRef.n++, x, eastSplit.kitY, leftW, eastSplit.kitH));
    }
    rooms.push(mkRoom(r.kitchen, roundFt(x + leftW + T, 3), eastSplit.kitY, kitW, eastSplit.kitH));
  } else {
    rooms.push(mkRoom(r.kitchen, x, eastSplit.kitY, w, eastSplit.kitH));
  }
}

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
  if (H < 26.25 || W < 18.0) return null;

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
          { type: 'living', ...livW, min: isWide40to50 ? 10.0 : livW.min, max: isWide40to50 ? Math.max(livW.max, 18.5) : Math.max(livW.max, 17.5) },
        ]);
    botColW = solveAxisFlex(W, [
      { type: 'master_bedroom', min: targetMastMin, preferred: isWide40to50 ? targetBedPref : mastW.preferred, max: targetBedMax, noBoost: true },
      { type: 'kitchen', min: Math.max(kitW.min, dinW.min), preferred: Math.max(kitW.preferred, dinW.preferred), max: isWide40to50 ? Math.max(kitW.max, 20.0) : Math.max(kitW.max, 18.0) },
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
  const tightH2N = H < 29.0;
  const cbHPref = tightH2N ? 4.25 : (H >= 40.0 ? 5.25 : 4.75);
  const abHPref = tightH2N ? 4.25 : (H >= 40.0 ? 5.25 : 4.75);
  const maxB2Cap = Math.max(10.0, roundFt(14.9 - stepFt, 3));
  const minDinByRatioBase = (wSE > 15.0 && !tightH2N) ? Math.ceil((7.5 + T + wSE / 2.2) * 4) / 4 : (tightH2N ? 13.5 : 15.25);
  const minBotH = Math.max(hasDrawing ? Math.max(15.0, abHPref + 10.0 + T) : (tightH2N ? 13.5 : (H >= 29.0 ? 15.625 : 15.25)), minDinByRatioBase);
  const maxBotAllowed = Math.max(minBotH, Math.min(abHPref + 14.8 + T, Math.max(16.5, (wSE > 18.0 && !tightH2N) ? Math.ceil((7.5 + T + wSE / 2.2) * 4) / 4 : 16.5)));
  const rawMaxTopNoMid = roundFt(maxB2Cap + cbHPref + T, 3);
  const topInMid = roundFt(Math.min(14.5, maxB2Cap) + cbHPref + T, 3);
  const minBotInMid = roundFt(abHPref + T + 12.5, 3);
  const needMidBridge =
    H - rawMaxTopNoMid - T - maxBotAllowed >= 2.25 &&
    H - topInMid - minBotInMid - 2 * T >= 2.25;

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
    // (preserve wingInner.w when hasWing so Bedroom 2 never protrudes outside L-wing envelope).
    const lockedW = hasWing ? wNW : clamp(Math.min(wNW, wSW), Math.min(targetMastMin, 13.5), 14.875);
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
    const minTopRequired = tightH2N ? 12.5 : 13.2;
    const botHCalc = roundFt(clamp(Math.max(minBotH, H - rawMaxTopNoMid - T), minBotH, Math.min(abHPref + 14.9 + T, H - minTopRequired - T)), 3);
    botH = botHCalc;
    topH = roundFt(H - botH - T, 3);
    botY = roundFt(y0 + topH + T, 3);
    cbH = roundFt(clamp(cbHPref, 4.25, Math.min(5.75, topH - (tightH2N ? 8.0 : 8.75) - T)), 3);
    b2H = roundFt(topH - cbH - T, 3);
    abH = roundFt(clamp(abHPref, 4.25, Math.min(5.75, botH - (tightH2N ? 8.6 : 10.0) - T)), 3);
    mastH = roundFt(botH - abH - T, 3);
  }

  const eastTopX = roundFt(x0 + wNW + T, 3);
  const eastBotX = roundFt(x0 + wSW + T, 3);
  if (topH < (tightH2N ? 12.5 : 13.0) || botH < (tightH2N ? 13.3 : 14.2)) return null;

  const n2BathTop = (_activeAiPrefs?.preferBathBed2 === true && r.bathBed2) ? r.bathBed2 : r.bathCommon;
  const n2TopBias = getBathBiasDelta(n2BathTop, 0);
  const n2TopArea = n2TopBias > 0 ? 48.0 : MAX_BATH_AREA;
  const cbMaxByShort = cbH > 5.75 ? 5.75 : MAX_BATH_SIDE;
  const cbMaxCap = Math.min(cbMaxByShort, maxBathLenFor(cbH, n2TopArea));
  const cbMinAreaW = Math.min(cbMaxCap, Math.ceil((24.25 / cbH) * 8) / 8);
  const cbPrefW = clamp((cbH > 5.75 ? 5.35 : 7.0) + n2TopBias, Math.max(4.25, cbMinAreaW), cbMaxCap);
  let cbW = roundFt(clamp(Math.min(wNW - 3.25 - T, cbPrefW), Math.max(4.25, Math.min(cbMinAreaW, wNW - 3.25 - T)), Math.min(wNW - 3.25 - T, cbMaxCap)), 3);
  if (cbW * cbH < 24.0 && roundFt(wNW - 2.95 - T, 3) >= 24.0 / cbH) {
    cbW = roundFt(Math.min(cbMaxCap, Math.min(wNW - 2.95 - T, Math.ceil((24.05 / cbH) * 100) / 100)), 3);
  }
  const realCbPassW = roundFt(wNW - cbW - T, 3);
  if (b2H < (tightH2N ? 8.0 : 8.6) || b2H + stepFt > 15.05 || cbW < 4.25 || realCbPassW < 2.95) return null;

  const n2BotBias = getBathBiasDelta(r.bathMaster, 0);
  const n2BotArea = n2BotBias > 0 ? 48.0 : MAX_BATH_AREA;
  const abMaxByShort = abH > 5.75 ? 5.75 : MAX_BATH_SIDE;
  const abMaxCap = Math.min(abMaxByShort, maxBathLenFor(abH, n2BotArea));
  const abMinAreaW = Math.min(abMaxCap, Math.ceil((24.25 / abH) * 8) / 8);
  const abPrefW = clamp((abH > 5.75 ? 5.35 : 7.0) + n2BotBias, Math.max(4.25, abMinAreaW), abMaxCap);
  const abW = roundFt(clamp(Math.min(wSW - 3.25 - T, abPrefW), Math.max(4.25, Math.min(abMinAreaW, wSW - 3.25 - T)), Math.min(wSW - 3.25 - T, abMaxCap)), 3);
  const realAbPassW = roundFt(wSW - abW - T, 3);
  if (mastH < 8.5 || mastH > 15.05 || abW < 4.25 || realAbPassW < 2.95) return null;

  rooms.push(mkRoom(r.bed2, x0, hasWing ? wingInner.y : y0, wNW, roundFt(b2H + stepFt, 3)));
  rooms.push(mkRoom(n2BathTop, x0, roundFt(y0 + b2H + T, 3), cbW, cbH));
  if (realCbPassW >= 5.375) {
    const pW = 3.5;
    rooms.push(mkPassage(0, pIdx++, roundFt(x0 + cbW + T, 3), roundFt(y0 + b2H + T, 3), pW, cbH));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(x0 + cbW + T + pW + T, 3), roundFt(y0 + b2H + T, 3), roundFt(realCbPassW - pW - T, 3), cbH));
  } else {
    rooms.push(mkPassage(0, pIdx++, roundFt(x0 + cbW + T, 3), roundFt(y0 + b2H + T, 3), realCbPassW, cbH));
  }

  if (needMidBridge) {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, x0, midBridgeY, wNW, midBridgeH));
  }

  rooms.push(mkRoom(r.bathMaster, x0, botY, abW, abH));
  if (realAbPassW >= 5.375) {
    const pW = 3.5;
    rooms.push(mkPassage(0, pIdx++, roundFt(x0 + abW + T, 3), botY, pW, abH));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(x0 + abW + T + pW + T, 3), botY, roundFt(realAbPassW - pW - T, 3), abH));
  } else {
    rooms.push(mkPassage(0, pIdx++, roundFt(x0 + abW + T, 3), botY, realAbPassW, abH));
  }
  rooms.push(mkRoom(r.master, x0, roundFt(botY + abH + T, 3), wSW, mastH));

  // East Top: NO FOYER! Drawing (when enabled) cleanly on North entrance + Living Hall + NE Pooja!
  const eastLivSpanH = needMidBridge ? roundFt(topH + T + midBridgeH, 3) : topH;
  if (hasDrawing) {
    let drawW = Math.min(wNE, 9.0);
    let drawH = eastLivSpanH >= 15.25 ? 7.5 : 7.25;
    let remRightW = roundFt(wNE - drawW - T, 3);
    if (remRightW > 0.05 && remRightW < 1.5 && wNE - 1.5 - T >= 7.5) {
      drawW = roundFt(wNE - 1.5 - T, 3);
      remRightW = roundFt(wNE - drawW - T, 3);
    }
    if (drawW > 9.0 || drawW < 7.5) return null;
    const belowHIfStacked = roundFt(eastLivSpanH - drawH - T, 3);
    if (hasPooja && belowHIfStacked - 4.0 - T < 6.0 && wNE >= 7.5 + 4.0 + T) {
      // Compact front height (e.g. L-shape North single_car): place Drawing (NW-of-east) beside NE Pooja!
      const pWCorner = roundFt(clamp(poojaW.preferred, 4.0, Math.min(poojaW.max, wNE - 7.5 - T)), 3);
      const dWCorner = roundFt(clamp(wNE - pWCorner - T, 7.5, 9.0), 3);
      const remSideW = roundFt(wNE - dWCorner - pWCorner - 2 * T, 3);
      if (dWCorner < 7.5 || belowHIfStacked < 6.8 || (remSideW > 0.02 && remSideW < 1.5)) return null;
      rooms.push(mkRoom(r.drawing, eastTopX, y0, dWCorner, drawH));
      if (remSideW >= 1.5) {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(eastTopX + dWCorner + T, 3), y0, remSideW, drawH));
      }
      const pHCorner = drawH - 4.5 - T >= 1.5 ? 4.5 : drawH;
      const pXCorner = roundFt(eastTopX + wNE - pWCorner, 3);
      rooms.push(mkRoom(r.pooja, pXCorner, y0, pWCorner, pHCorner));
      if (drawH - pHCorner - T >= 1.5) {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, pXCorner, roundFt(y0 + pHCorner + T, 3), pWCorner, roundFt(drawH - pHCorner - T, 3)));
      }
      rooms.push(mkRoom(r.living, eastTopX, roundFt(y0 + drawH + T, 3), wNE, belowHIfStacked, { mergeGroup: 'living' }));
    } else {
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
        pushSplitHorizontal(rooms, r.living, 'living', eastTopX, roundFt(belowY + pH + T, 3), wNE, mainLivH, wIdxRef);
      } else {
        if (belowH < 7.0) return null;
        pushSplitHorizontal(rooms, r.living, 'living', eastTopX, belowY, wNE, belowH, wIdxRef);
      }
    }
  } else if (hasPooja) {
    const pH = roundFt(clamp(4.5, 4.0, Math.min(5.25, eastLivSpanH - (tightH2N ? 7.5 : 8.5) - T)), 3);
    const pW = roundFt(clamp(poojaW.preferred, poojaW.min, Math.min(poojaW.max, wNE - 4.0 - T)), 3);
    const livTopW = roundFt(wNE - pW - T, 3);
    const livBotH = roundFt(eastLivSpanH - pH - T, 3);
    if (livTopW < 3.8 || pW < 4.0 || livBotH < (tightH2N ? 7.5 : 8.25)) return null;
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, eastTopX, y0, livTopW, pH));
    rooms.push(mkRoom(r.pooja, roundFt(eastTopX + livTopW + T, 3), y0, pW, pH));
    pushSplitHorizontal(rooms, r.living, 'living', eastTopX, roundFt(y0 + pH + T, 3), wNE, livBotH, wIdxRef);
  } else {
    pushSplitHorizontal(rooms, r.living, 'living', eastTopX, y0, wNE, eastLivSpanH, wIdxRef);
  }

  // East Bottom: Dining + Kitchen (SE corner, length strictly <= 7.5 ft, Dining kept <= Bedroom 2 & <= 2.3:1!)
  const b2AreaN = wNW * b2H;
  const minDinByB2N = b2AreaN;
  const maxDinByB2 = roundFt((minDinByB2N - 4) / wSE, 3);
  const kitMaxNow = botH < 14.75 ? 7.25 : 7.5;
  const kitH = wSE > 15.0
    ? roundFt(clamp(Math.min(kitMaxNow, botH - 6.5 - T), 6.5, 7.5), 3)
    : roundFt(clamp(botH - Math.min(8.0, Math.max(6.5, maxDinByB2)) - T, 6.5, 7.25), 3);
  const dinH = roundFt(botH - kitH - T, 3);
  if (kitH < 6.5 || dinH < 6.5) return null;
  const maxDinW2N = roundFt(dinH * 2.15, 3);
  const maxKitW2N = roundFt(kitH * 2.15, 3);
  const botLimitW = Math.min(maxDinW2N, maxKitW2N);
  if (wSE > botLimitW && wSE - 2.75 - T >= 6.5 && !hasDrawing && (wSW >= wNW - 0.05 || wNW - wSW <= 0.5)) {
    const useUtil2N = Boolean(r.utility) && wSE - botLimitW - T >= 4.25;
    const minLeftW2N = useUtil2N ? 4.25 : 2.75;
    const leftStripW = roundFt(clamp(wSE - Math.min(13.0, botLimitW) - T, minLeftW2N, Math.max(minLeftW2N, wSE - 6.5 - T)), 3);
    const rightSEW = roundFt(wSE - leftStripW - T, 3);
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, eastBotX, botY, leftStripW, dinH));
    rooms.push(mkRoom(r.dining, roundFt(eastBotX + leftStripW + T, 3), botY, rightSEW, dinH));
    if (useUtil2N) {
      rooms.push(mkRoom(r.utility, eastBotX, roundFt(botY + dinH + T, 3), leftStripW, kitH));
    } else {
      rooms.push(mkMergedWing(r.dining.id, 'dining', r.dining.name, 'dining', 0, wIdxRef.n++, eastBotX, roundFt(botY + dinH + T, 3), leftStripW, kitH));
    }
    rooms.push(mkRoom(r.kitchen, roundFt(eastBotX + leftStripW + T, 3), roundFt(botY + dinH + T, 3), rightSEW, kitH));
  } else {
    rooms.push(mkRoom(r.dining, eastBotX, botY, wSE, dinH));
    if (wSE > maxKitW2N && r.utility && wSE - 4.5 - T >= 6.5) {
      const utilW = roundFt(clamp(wSE - Math.min(13.0, maxKitW2N) - T, 4.5, 8.0), 3);
      const kitWActual = roundFt(wSE - utilW - T, 3);
      rooms.push(mkRoom(r.utility, eastBotX, roundFt(botY + dinH + T, 3), utilW, kitH));
      rooms.push(mkRoom(r.kitchen, roundFt(eastBotX + utilW + T, 3), roundFt(botY + dinH + T, 3), kitWActual, kitH));
    } else if (wSE > maxKitW2N && wSE - maxKitW2N - T >= 1.5) {
      const dinExtraW = roundFt(clamp(wSE - maxKitW2N - T, 1.5, Math.max(1.5, wSE - 6.5 - T)), 3);
      const kitWActual = roundFt(wSE - dinExtraW - T, 3);
      rooms.push(mkMergedWing(r.dining.id, 'dining', r.dining.name, 'dining', 0, wIdxRef.n++, eastBotX, roundFt(botY + dinH + T, 3), dinExtraW, kitH));
      rooms.push(mkRoom(r.kitchen, roundFt(eastBotX + dinExtraW + T, 3), roundFt(botY + dinH + T, 3), kitWActual, kitH));
    } else {
      rooms.push(mkRoom(r.kitchen, eastBotX, roundFt(botY + dinH + T, 3), wSE, kitH));
    }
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
  const compact3N = W < 30.5;
  const minBedCol = isWide40to50 && W >= 32.0
    ? bedWidthMinForPlot(plotWidth, Math.max(mastW.min, bed2W.min))
    : (compact3N ? (W >= 27.5 ? 10.25 : 9.25) : Math.max(mastW.min, bed2W.min, W >= 31.5 ? 11.25 : 0));
  const livColMin = isWide40to50 && W >= 32.0
    ? Math.min(livW.min, 9.75)
    : (hasDrawing
        ? Math.max(7.5, drawW.min, r.bed3 ? 9.0 : 0)
        : Math.max((compact3N || r.bed3 || hasWing) ? (hasWing && !r.bed3 ? 8.25 : 8.75) : livW.min, r.bed3 ? 9.0 : 0));
  const kitColMinN = compact3N ? 7.0 : Math.max(kitW.min, dinW.min);

  let colWidths = null;
  if (hasWing) {
    const rest = solveAxisFlex(roundFt(W - wingInner.w - T, 3), [
      { type: 'living', min: Math.max(livColMin, r.bed3 ? 9.0 : 0), preferred: Math.max(livW.preferred, hasDrawing ? drawW.preferred : 0), max: r.bed3 ? 14.9 : Math.min(14.5, Math.max(livW.max, drawW.max)), noBoost: Boolean(r.bed3) },
      { type: 'kitchen', min: kitColMinN, preferred: Math.max(kitW.preferred, dinW.preferred), max: Math.max(kitW.max, dinW.max, r.bed3 ? 17.5 : 0) },
    ]);
    if (rest) colWidths = [wingInner.w, rest[0], rest[1]];
  } else {
    colWidths = solveAxisFlex(W, [
      { type: 'master_bedroom', min: minBedCol, preferred: isWide40to50 ? Math.max(minBedCol, 14.0) : Math.max(mastW.preferred, bed2W.preferred) + 1.25, max: 15.0, noBoost: true },
      { type: 'living', min: Math.max(livColMin, r.bed3 ? 9.0 : 0), preferred: isWide40to50 ? 11.0 : Math.min(11.5, Math.max(livW.preferred, hasDrawing ? drawW.preferred : 0)), max: isWide40to50 ? 13.5 : (r.bed3 ? 14.9 : 14.0) },
      { type: 'kitchen', min: kitColMinN, preferred: Math.max(kitW.preferred, dinW.preferred), max: Math.max(kitW.max, dinW.max) },
    ]);
  }
  if (!colWidths) return null;
  const [cL, cC, cR] = sliceSpan(x0, W, colWidths);

  const r0Max = hasWing ? Math.max(8.75, roundFt(14.9 - stepFt, 2)) : 14.5;
  const r0Min = hasWing ? Math.max(8.75, roundFt(10.0 - stepFt, 2)) : 9.75;
  const rHeights = solveAxisFlex(H, [
    { type: 'living', min: r0Min, preferred: Math.min(isWide40to50 ? 11.75 : 11.25, r0Max), max: r0Max, noBoost: true },
    { type: 'dining', min: 9.0, preferred: 10.25, max: isWide40to50 ? 12.25 : 13.5 },
    { type: 'master_bedroom', min: 10.0, preferred: isWide40to50 ? 14.0 : 13.0, max: 15.0, noBoost: true },
  ]);
  if (!rHeights) return null;
  const [r0, r1, r2] = sliceSpan(y0, H, rHeights);

  const eastSplit = computeNsEastColSplit(y0, H, r0.size, r1.start, cR.size);
  if (!eastSplit) return null;

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  // WEST: Bigger Bed 2 (NW — stepped forward on Option 3 L-shape!) | Bigger Baths + Pass (W) | Bigger Master (SW)
  if (hasWing && roundFt(r0.size + stepFt, 3) > 14.95) return null;
  rooms.push(mkRoom(r.bed2, cL.start, hasWing ? wingInner.y : r0.start, cL.size, roundFt(r0.size + stepFt, 3)));
  if (!placeWestBathsWithPassage(rooms, r, cL.start, r1.start, cL.size, r1.size, true, pIdxRef, 0, r.living)) return null;
  rooms.push(mkRoom(r.master, cL.start, r2.start, cL.size, r2.size));

  // CENTER: Front = BIG Living Hall (or Drawing Room if selected — NO separate foyer!)
  const frontRec = frontReceptionRoom(r);
  rooms.push(mkRoom(frontRec, cC.start, r0.start, cC.size, r0.size, hasDrawing ? {} : { mergeGroup: 'living' }));

  if (hasDrawing) {
    rooms.push(mkRoom(r.living, cC.start, r1.start, cC.size, r1.size, { mergeGroup: 'living' }));
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r1.start, cC.size, r1.size));
  }

  // CENTER SOUTH: Bed 3 (if 3BHK, capped <= 14.5 ft w/ seamless Living wing!) OR compact Utility (<= 6 ft deep) + Living extension on 2BHK
  if (r.bed3) {
    if (cC.size > 14.9 && cC.size - 14.0 - T >= 1.5) {
      const b3W = roundFt(Math.min(14.5, cC.size - 1.5 - T), 3);
      const b3Rem = roundFt(cC.size - b3W - T, 3);
      rooms.push(mkRoom(r.bed3, cC.start, r2.start, b3W, r2.size));
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(cC.start + b3W + T, 3), r2.start, b3Rem, r2.size));
    } else {
      if (cC.size > 14.9) return null;
      rooms.push(mkRoom(r.bed3, cC.start, r2.start, cC.size, r2.size));
    }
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
  pushSplitNsEastDiningKitchen(rooms, r, cR.start, cR.size, eastSplit, wIdxRef, false);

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

  const r0Max = hasWing ? Math.max(8.5, roundFt(14.9 - stepFt, 2)) : 14.9;
  const r0Min = hasWing ? Math.max(8.5, roundFt(10.0 - stepFt, 2)) : 10.0;
  const rHeights = solveAxisFlex(H, [
    { type: 'living', min: r0Min, preferred: Math.min(11.5, r0Max), max: r0Max, noBoost: true },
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
  if (hasWing && roundFt(r0.size + stepFt, 3) > 14.9) return null;
  rooms.push(mkRoom(r.bed2, c0.start, hasWing ? wingInner.y : r0.start, c0.size, roundFt(r0.size + stepFt, 3)));
  if (!placeWestBathsWithPassage(rooms, r, c0.start, r1.start, c0.size, r1.size, true, pIdxRef, 0, r.living)) return null;
  rooms.push(mkRoom(r.master, c0.start, r2.start, c0.size, r2.size));

  // Col 1 (CW): BIG Living Hall (North door if no Drawing!) | Living extension | Bed 3 or Utility
  rooms.push(mkRoom(r.living, c1.start, r0.start, c1.size, r0.size, { mergeGroup: 'living' }));
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, c1.start, r1.start, c1.size, r1.size));
  if (r.bed3) rooms.push(mkRoom(r.bed3, c1.start, r2.start, c1.size, r2.size));
  else rooms.push(mkMergedWing(r.master.id, 'master_bedroom', r.master.name, 'master', 0, wIdxRef.n++, c1.start, r2.start, c1.size, r2.size));

  // Col 2 (CE): Drawing (front road window & entry when enabled!) or Living wing | Living wing (prevents Dining > Bed 2 bloat!) | Utility
  if (hasDrawing) rooms.push(mkRoom(r.drawing, c2.start, r0.start, c2.size, r0.size));
  else rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, c2.start, r0.start, c2.size, r0.size));
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, c2.start, r1.start, c2.size, r1.size));
  if (r.utility && !_activeAiPrefs?.disableUtility) {
    rooms.push(mkRoom(r.utility, c2.start, r2.start, c2.size, r2.size));
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, c2.start, r2.start, c2.size, r2.size));
  }

  // Col 3 (East): Pooja NE (merged with Living!) | Dining | Kitchen SE (depth strictly <= 7.5 ft!)
  if (hasPooja) {
    placeNePoojaWithLiving(rooms, r.pooja, r.living, c3.start, y0, c3.size, eastSplit.neH, plotWidth, wIdxRef, 'living');
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, c3.start, y0, c3.size, eastSplit.neH));
  }
  pushSplitNsEastDiningKitchen(rooms, r, c3.start, c3.size, eastSplit, wIdxRef, true);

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
  if (W < 22.0 || H < 26.4) return null;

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

  const tightH2S = H < 28.0;
  const r2Max2S = hasWing ? Math.max(8.5, roundFt(14.9 - stepFt, 2)) : 14.5;
  const r2Min2S = hasWing ? Math.max(8.5, roundFt((tightH2S ? 8.5 : 9.5) - stepFt, 2)) : (tightH2S ? 8.5 : 9.5);
  const rHeights = solveAxis(H, [
    { type: 'other_bedroom', min: tightH2S ? 8.25 : 9.25, preferred: 10.75, max: 13.5 },
    { type: 'dining', min: tightH2S ? 8.9 : 9.0, preferred: 10.0, max: 11.5 },
    { type: 'master_bedroom', min: r2Min2S, preferred: Math.min(10.75, r2Max2S), max: r2Max2S },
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
    pushSplitHorizontal(rooms, r.living, 'living', roundFt(x0 + b2w + T, 3), r0.start, lW, r0.size, wIdxRef);
    placeNePoojaWithLiving(rooms, r.pooja, r.living, roundFt(x0 + b2w + T + lW + T, 3), r0.start, pW, r0.size, plotWidth, wIdxRef, 'living');
  } else {
    pushSplitHorizontal(rooms, r.living, 'living', roundFt(x0 + b2w + T, 3), r0.start, roundFt(W - b2w - T, 3), r0.size, wIdxRef);
  }

  // Middle Row: Compact West Baths + Pass | Open Living leg (4.25'+) opening directly East to Dining (NO solid blocking wall!)
  if (!placeWestBathsWithPassage(rooms, r, x0, r1.start, swW, r1.size, true, pIdxRef, 0, r.living)) return null;
  const seX = roundFt(x0 + swW + T + entryStripW + T, 3);
  const kitH = tightH2S ? 6.75 : 7.25;
  const kitY = roundFt(r2.start + r2.size - kitH, 3);
  const dinWingH = roundFt(r2.size - kitH - T, 3);

  // South Row: Master (SW — stepped forward on L-shape!) | Living entry leg (only 7.25' beside Kitchen!) | Kitchen (SE, depth <= 7.5 ft!)
  if (hasWing && roundFt(r2.size + stepFt, 3) > 14.9) return null;
  rooms.push(mkRoom(r.master, x0, r2.start, swW, roundFt(r2.size + stepFt, 3)));
  const maxKitW2S = roundFt(kitH * 2.15, 3);
  const splitKit2S = seW > maxKitW2S && seW - maxKitW2S - T >= 1.5;
  if (splitKit2S) {
    const useUtil2S = Boolean(r.utility) && seW - maxKitW2S - T >= 4.25;
    const minExtra2S = useUtil2S ? 4.25 : 1.5;
    const kitLeftW = roundFt(clamp(seW - Math.min(13.0, maxKitW2S) - T, minExtra2S, Math.max(minExtra2S, seW - 6.5 - T)), 3);
    const kitActualW = roundFt(seW - kitLeftW - T, 3);
    if (useUtil2S) {
      rooms.push(mkRoom(r.utility, seX, kitY, kitLeftW, kitH));
    } else {
      rooms.push(mkMergedWing(r.dining.id, 'dining', r.dining.name, 'dining', 0, wIdxRef.n++, seX, kitY, kitLeftW, kitH));
    }
    rooms.push(mkRoom(r.kitchen, roundFt(seX + kitLeftW + T, 3), kitY, kitActualW, kitH));
  } else {
    rooms.push(mkRoom(r.kitchen, seX, kitY, seW, kitH));
  }
  if (dinWingH >= 0.9) {
    // Open Living Hall steps straight past Kitchen (7.25') into wide combined Living + Dining bay!
    // Keep Dining <= Bed 2 area on wide South 2BHK plots (e.g. 55x40) by giving extra width to Living!
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(x0 + swW + T, 3), kitY, entryStripW, kitH));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(x0 + swW + T, 3), r2.start, entryStripW, dinWingH));
    const b2Area2S = b2w * r0.size;
    if (seW * (r1.size + dinWingH) >= b2Area2S) {
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, seX, r2.start, seW, dinWingH));
    } else {
      rooms.push(mkMergedWing(r.dining.id, 'dining', r.dining.name, 'dining', 0, wIdxRef.n++, seX, r2.start, seW, dinWingH));
    }
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(x0 + swW + T, 3), r1.start, entryStripW, r1.size));
    const maxDinW2S = seW * r1.size > b2Area2S ? roundFt(Math.max(7.5, (b2Area2S - 6) / r1.size), 3) : seW;
    if (seW - maxDinW2S - T >= 2.25) {
      const livLeft2S = roundFt(seW - maxDinW2S - T, 3);
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, seX, r1.start, livLeft2S, r1.size));
      rooms.push(mkRoom(r.dining, roundFt(seX + livLeft2S + T, 3), r1.start, roundFt(seW - livLeft2S - T, 3), r1.size, { mergeGroup: 'dining' }));
    } else {
      pushSplitHorizontal(rooms, r.dining, 'dining', seX, r1.start, seW, r1.size, wIdxRef, 7.5);
    }
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(x0 + swW + T, 3), r2.start, entryStripW, r2.size));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(x0 + swW + T, 3), r1.start, entryStripW, r1.size));
    pushSplitHorizontal(rooms, r.dining, 'dining', seX, r1.start, seW, r1.size, wIdxRef, 7.5);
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
  if (hasDrawing && (H < 31.25 || W < 21.5)) return null;
  if (W < (H >= 28.5 ? 18.0 : 20.5) || H < 26.4) return null;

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
    if (cLW < 9.0 || cRW < kitW.min) return null;
  } else {
    const isWide40to50Ref = plotWidth >= 40 && plotWidth <= 50;
    const minL = Math.max(isWide40to50Ref ? 13.5 : (W < 20.5 ? 9.0 : 10.0), Math.min(mastW.min, bed2W.min));
    const maxL = Math.min(15.0, W - Math.max(kitW.min, W < 20.5 ? 8.5 : 9.25) - T);
    if (maxL < minL) return null;
    cLW = roundFt(clamp(Math.min(Math.max(mastW.preferred, isWide40to50Ref ? 14.0 : 13.0), W * 0.48), minL, maxL), 3);
    cRW = roundFt(W - cLW - T, 3);
  }
  if (cRW < Math.max(kitW.min, W < 20.5 ? 8.5 : 9.0)) return null;

  const tightHRef = H < 28.0;
  const r2Max = hasWing ? Math.max(8.5, roundFt(14.9 - stepFt, 2)) : 14.5;
  const r2Min = hasWing ? Math.max(8.5, roundFt((tightHRef ? 8.5 : 9.5) - stepFt, 2)) : (tightHRef ? 8.5 : 9.5);
  const rHeights = solveAxisFlex(H, [
    { type: 'other_bedroom', min: tightHRef ? 8.25 : 9.25, preferred: 11.25, max: 14.5, noBoost: true },
    { type: 'common_bath',   min: W < 20.5 ? 9.375 : 8.9, preferred: 10.25, max: 12.25, noBoost: true },
    { type: 'master_bedroom', min: r2Min, preferred: Math.min(11.5, r2Max), max: r2Max, noBoost: true },
  ]);
  if (!rHeights) return null;
  const [r0, r1, r2] = sliceSpan(y0, H, rHeights);

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  // === WEST COLUMN (N -> S): Bedroom 2 (NW) | Stacked Baths (W) + vertical Passage | Master Bed (SW) ===
  rooms.push(mkRoom(r.bed2, x0, r0.start, cLW, r0.size));
  if (!placeWestBathsWithPassage(rooms, r, x0, r1.start, cLW, r1.size, true, pIdxRef, 0, r.living)) return null;
  if (hasWing && roundFt(r2.size + stepFt, 3) > 14.9) return null;
  rooms.push(mkRoom(r.master, x0, r2.start, cLW, roundFt(r2.size + stepFt, 3)));

  // === EAST COLUMN (N -> S): Living Hall (+ NE Pooja) -> [Drawing w/ Living lane] -> Dining (E) -> Kitchen (SE, <= 7.5 ft) ===
  const eX = roundFt(x0 + cLW + T, 3);
  const kitH = roundFt(clamp(cRW > 15.5 ? 7.5 : (H < 33.5 ? 6.75 : 7.0), 6.5, Math.min(7.5, r2.size)), 3);
  const kitY = roundFt((y0 + H) - kitH, 3);
  const pH = hasPooja ? roundFt(clamp(H < 33.5 && hasDrawing ? 4.0 : 4.25, 4.0, Math.min(5.0, r0.size - 4.0 - T)), 3) : 0;
  const livMainY = hasPooja ? roundFt(y0 + pH + T, 3) : y0;
  const availLivDinH = roundFt(kitY - T - livMainY, 3);
  const b2AreaRef = cLW * r0.size;

  if (hasDrawing) {
    // Separate Drawing on East Entry side with open Living corridor beside it linking Living -> Dining -> Kitchen!
    const drawH = H < 33.5 ? 7.25 : 8.0;
    const drawW = roundFt(clamp(cRW - 3.25 - T, 7.5, 9.0), 3);
    const laneW = roundFt(cRW - drawW - T, 3);
    const dinFloor = Math.max(H < 33.5 ? 5.9 : 6.25, roundFt(cRW / 2.25, 3));
    const maxDinByB2Ref = Math.max(dinFloor, roundFt((b2AreaRef - 4) / cRW, 3));
    const remLivDin = roundFt(availLivDinH - drawH - T, 3);
    const minLivH = H < 33.5 ? 5.85 : 6.0;
    const dinH = roundFt(clamp(Math.min(remLivDin * 0.46, maxDinByB2Ref), dinFloor, Math.min(9.5, remLivDin - minLivH - T)), 3);
    const livMainH = roundFt(remLivDin - dinH - T, 3);
    if (laneW < 3.0 || dinH < 5.85 || livMainH < 5.85) return null;

    if (hasPooja) {
      const pW = roundFt(clamp(poojaW.preferred, poojaW.min, Math.min(poojaW.max, cRW - 4.0 - T)), 3);
      const livTopW = roundFt(cRW - pW - T, 3);
      if (livTopW < 3.8 || pW < 4.0) return null;
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, eX, y0, livTopW, pH));
      rooms.push(mkRoom(r.pooja, roundFt(eX + livTopW + T, 3), y0, pW, pH));
    }
    pushSplitHorizontal(rooms, r.living, 'living', eX, livMainY, cRW, livMainH, wIdxRef);
    const drawY = roundFt(livMainY + livMainH + T, 3);
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, eX, drawY, laneW, drawH));
    rooms.push(mkRoom(r.drawing, roundFt(eX + laneW + T, 3), drawY, drawW, drawH));
    pushSplitHorizontal(rooms, r.dining, 'dining', eX, roundFt(drawY + drawH + T, 3), cRW, dinH, wIdxRef, 7.5);
  } else {
    const maxDinByB2Ref = Math.max(tightHRef ? 6.0 : 6.5, roundFt((b2AreaRef - 4) / cRW, 3));
    const minDinByRatio = roundFt(cRW / 2.25, 3);
    const dinBaseFloor = (availLivDinH >= 15.625 && maxDinByB2Ref >= 8.0) ? 8.0 : (tightHRef ? 6.0 : 6.25);
    const dinFloor = Math.max(dinBaseFloor, minDinByRatio);
    const dinMax = Math.min(11.0, availLivDinH - (tightHRef ? 6.75 : 7.5) - T);
    if (dinMax < dinFloor - 0.1) return null;
    const dinH = roundFt(clamp(Math.min(availLivDinH * 0.44, Math.max(dinFloor, maxDinByB2Ref)), dinFloor, dinMax), 3);
    const livMainH = roundFt(availLivDinH - dinH - T, 3);
    if (dinH < (tightHRef ? 6.0 : 6.25) || livMainH < (tightHRef ? 6.75 : 7.25)) return null;

    if (hasPooja) {
      const pW = roundFt(clamp(poojaW.preferred, poojaW.min, Math.min(poojaW.max, cRW - 4.0 - T)), 3);
      const livTopW = roundFt(cRW - pW - T, 3);
      if (livTopW < 3.8 || pW < 4.0) return null;
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, eX, y0, livTopW, pH));
      rooms.push(mkRoom(r.pooja, roundFt(eX + livTopW + T, 3), y0, pW, pH));
    }
    pushSplitHorizontal(rooms, r.living, 'living', eX, livMainY, cRW, livMainH, wIdxRef);
    pushSplitHorizontal(rooms, r.dining, 'dining', eX, roundFt(livMainY + livMainH + T, 3), cRW, dinH, wIdxRef, 7.5);
  }
  const maxKitWRef = roundFt(kitH * 2.15, 3);
  if (cRW > maxKitWRef && r.utility && cRW - 4.5 - T >= 6.5) {
    const utilW = roundFt(clamp(cRW - Math.min(13.0, maxKitWRef) - T, 4.5, 8.0), 3);
    const kitWActual = roundFt(cRW - utilW - T, 3);
    rooms.push(mkRoom(r.utility, eX, kitY, utilW, kitH));
    rooms.push(mkRoom(r.kitchen, roundFt(eX + utilW + T, 3), kitY, kitWActual, kitH));
  } else if (cRW > maxKitWRef && cRW - maxKitWRef - T >= 1.5) {
    const dinExtraW = roundFt(clamp(cRW - maxKitWRef - T, 1.5, Math.max(1.5, cRW - 6.5 - T)), 3);
    const kitWActual = roundFt(cRW - dinExtraW - T, 3);
    rooms.push(mkMergedWing(r.dining.id, 'dining', r.dining.name, 'dining', 0, wIdxRef.n++, eX, kitY, dinExtraW, kitH));
    rooms.push(mkRoom(r.kitchen, roundFt(eX + dinExtraW + T, 3), kitY, kitWActual, kitH));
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
  const compact3S = W < 30.5;
  const minBedColS = isWide40to50 && W >= 32.0
    ? bedWidthMinForPlot(plotWidth, Math.max(mastW.min, bed2W.min))
    : (compact3S ? (W >= 27.5 ? 10.25 : 9.25) : Math.max(mastW.min, bed2W.min, W >= 31.5 ? 11.25 : 0));
  const livColMinS = isWide40to50 && W >= 32.0
    ? Math.min(livW.min, 9.75)
    : (hasDrawing
        ? Math.max(7.5, drawW.min, r.bed3 ? 9.0 : 0)
        : Math.max((compact3S || r.bed3 || hasWing) ? (hasWing && !r.bed3 ? 8.25 : 8.75) : livW.min, r.bed3 ? 9.0 : 0));
  const kitColMinS = compact3S ? 7.0 : Math.max(kitW.min, dinW.min);

  let colWidths = null;
  if (hasWing) {
    const rest = solveAxisFlex(roundFt(W - wingInner.w - T, 3), [
      { type: 'living', min: Math.max(livColMinS, r.bed3 ? 9.0 : 0), preferred: Math.max(livW.preferred, hasDrawing ? drawW.preferred : 0), max: r.bed3 ? 14.9 : Math.min(14.5, Math.max(livW.max, drawW.max)), noBoost: Boolean(r.bed3) },
      { type: 'kitchen', min: kitColMinS, preferred: Math.max(kitW.preferred, dinW.preferred), max: Math.max(kitW.max, dinW.max, r.bed3 ? 17.5 : 0) },
    ]);
    if (rest) colWidths = [wingInner.w, rest[0], rest[1]];
  } else {
    colWidths = solveAxisFlex(W, [
      { type: 'master_bedroom', min: minBedColS, preferred: isWide40to50 ? Math.max(minBedColS, 14.0) : Math.max(mastW.preferred, bed2W.preferred) + 1.25, max: 15.0, noBoost: true },
      { type: 'living', min: Math.max(livColMinS, r.bed3 ? 9.0 : 0), preferred: isWide40to50 ? 11.0 : Math.min(11.5, Math.max(livW.preferred, hasDrawing ? drawW.preferred : 0)), max: isWide40to50 ? 13.5 : (r.bed3 ? 14.9 : 14.0) },
      { type: 'kitchen', min: kitColMinS, preferred: Math.max(kitW.preferred, dinW.preferred), max: Math.max(kitW.max, dinW.max) },
    ]);
  }
  if (!colWidths) return null;
  const [cL, cC, cR] = sliceSpan(x0, W, colWidths);

  const r2Max = hasWing ? Math.max(8.75, roundFt(14.9 - stepFt, 2)) : 14.9;
  const r2MinS = hasWing ? Math.max(8.75, roundFt(10.0 - stepFt, 2)) : 10.0;
  const rHeights = solveAxisFlex(H, [
    { type: 'other_bedroom', min: r.bed3 ? (H < 32.0 ? 11.875 : 12.25) : 9.5, preferred: isWide40to50 ? 14.0 : (r.bed3 ? 13.5 : 12.5), max: 14.9, noBoost: true },
    { type: 'dining', min: 9.0, preferred: 10.25, max: isWide40to50 ? 12.5 : 14.5 },
    { type: 'master_bedroom', min: r2MinS, preferred: Math.min(isWide40to50 ? 14.0 : 13.0, r2Max), max: r2Max, noBoost: true },
  ]);
  if (!rHeights) return null;
  const [r0, r1, r2] = sliceSpan(y0, H, rHeights);

  const eastSplit = computeNsEastColSplit(y0, H, r0.size, r1.start, cR.size);
  if (!eastSplit) return null;

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  // WEST: Bigger Bed 2 | Bigger Baths + Pass | Bigger Master (stepped forward on Option 3 L-shape!)
  if (hasWing && roundFt(r2.size + stepFt, 3) > 14.9) return null;
  rooms.push(mkRoom(r.bed2, cL.start, r0.start, cL.size, r0.size));
  if (!placeWestBathsWithPassage(rooms, r, cL.start, r1.start, cL.size, r1.size, true, pIdxRef, 0, r.living)) return null;
  rooms.push(mkRoom(r.master, cL.start, r2.start, cL.size, roundFt(r2.size + stepFt, 3)));

  // CENTER: Front South = BIG Living Hall (or Drawing Room when enabled — NO foyer!)
  const frontRec = frontReceptionRoom(r);
  rooms.push(mkRoom(frontRec, cC.start, r2.start, cC.size, r2.size, hasDrawing ? {} : { mergeGroup: 'living' }));

  if (r.bed3) {
    // Pin Bedroom 3 flush to the North exterior wall (y0) with NO boxed Passage tunnel —
    // excess depth (if > 14.9 ft) opens straight into the Living Hall!
    const b3H = r0.size > 14.9 ? roundFt(Math.min(14.5, r0.size - 1.5 - T), 3) : r0.size;
    if (b3H < 8.5 || b3H > 14.9) return null;
    const belowB3H = roundFt(r0.size - b3H - (b3H < r0.size - 0.05 ? T : 0), 3);
    if (cC.size > 14.9 && cC.size - 14.0 - T >= 1.5) {
      const b3W = roundFt(Math.min(14.5, cC.size - 1.5 - T), 3);
      const b3Rem = roundFt(cC.size - b3W - T, 3);
      rooms.push(mkRoom(r.bed3, cC.start, r0.start, b3W, b3H));
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(cC.start + b3W + T, 3), r0.start, b3Rem, r0.size));
      if (belowB3H >= 1.5) {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, roundFt(r0.start + b3H + T, 3), b3W, belowB3H));
      }
    } else {
      if (cC.size > 14.9) return null;
      rooms.push(mkRoom(r.bed3, cC.start, r0.start, cC.size, b3H));
      if (belowB3H >= 1.5) {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, roundFt(r0.start + b3H + T, 3), cC.size, belowB3H));
      }
    }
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
  pushSplitNsEastDiningKitchen(rooms, r, cR.start, cR.size, eastSplit, wIdxRef, false);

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

  const r2Max = hasWing ? Math.max(8.5, roundFt(14.9 - stepFt, 2)) : 14.9;
  const r2Min = hasWing ? Math.max(8.5, roundFt(10.0 - stepFt, 2)) : 10.0;
  const rHeights = solveAxisFlex(H, [
    { type: 'other_bedroom', min: r.bed3 ? 12.25 : 10.0, preferred: r.bed3 ? 13.5 : 12.5, max: 14.9, noBoost: true },
    { type: 'dining', min: 9.0, preferred: 10.5, max: 17.25 },
    { type: 'master_bedroom', min: r2Min, preferred: Math.min(13.5, r2Max), max: r2Max, noBoost: true },
  ]);
  if (!rHeights) return null;
  const [r0, r1, r2] = sliceSpan(y0, H, rHeights);

  const eastSplit = computeNsEastColSplit(y0, H, r0.size, r1.start, c3.size);
  if (!eastSplit) return null;

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  if (hasWing && roundFt(r2.size + stepFt, 3) > 14.9) return null;
  rooms.push(mkRoom(r.bed2, c0.start, r0.start, c0.size, r0.size));
  if (!placeWestBathsWithPassage(rooms, r, c0.start, r1.start, c0.size, r1.size, true, pIdxRef, 0, r.living)) return null;
  rooms.push(mkRoom(r.master, c0.start, r2.start, c0.size, roundFt(r2.size + stepFt, 3)));

  if (r.bed3) {
    const b3H = r0.size > 14.9 ? roundFt(Math.min(14.5, r0.size - 1.5 - T), 3) : r0.size;
    if (b3H < 8.5 || b3H > 14.9) return null;
    rooms.push(mkRoom(r.bed3, c1.start, r0.start, c1.size, b3H));
    if (r0.size - b3H - T >= 1.5) {
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, c1.start, roundFt(r0.start + b3H + T, 3), c1.size, roundFt(r0.size - b3H - T, 3)));
    }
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
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, c2.start, r1.start, c2.size, r1.size));
  if (r.utility && !_activeAiPrefs?.disableUtility) {
    rooms.push(mkRoom(r.utility, c2.start, r2.start, c2.size, r2.size));
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, c2.start, r2.start, c2.size, r2.size));
  }

  if (hasPooja) {
    placeNePoojaWithLiving(rooms, r.pooja, r.living, c3.start, y0, c3.size, eastSplit.neH, plotWidth, wIdxRef, 'living');
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, c3.start, y0, c3.size, eastSplit.neH));
  }
  pushSplitNsEastDiningKitchen(rooms, r, c3.start, c3.size, eastSplit, wIdxRef, true);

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
  if (hasDrawing && W < 30.0) return null;

  const hasWing = Boolean(wingInner && Math.abs(wingInner.x - (x0 + W)) <= 0.1 && Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1);
  const stepFtE2 = hasWing ? roundFt(wingInner.w, 3) : 0;
  const compactWingE2 = hasWing && !hasDrawing && W >= 25.0 && W + stepFtE2 >= 30.0;
  if ((W < 27.0 && !compactWingE2) || W > 56.0 || H < 18.0) return null;

  const bed2W = getRoomWidthRange('other_bedroom', plotWidth);
  const livW = getRoomWidthRange('living', plotWidth);
  const mastW = getRoomWidthRange('master_bedroom', plotWidth);
  const kitW = getRoomWidthRange('kitchen', plotWidth);
  const dinW = getRoomWidthRange('dining', plotWidth);
  const poojaW = getRoomWidthRange('pooja', plotWidth);

  const tightHE2 = H < 21.0;
  const leftSplit = solveAxisFlex(H, [
    { type: 'other_bedroom', ...bed2W, min: tightHE2 ? 8.8 : Math.max(bed2W.min, 10.0), max: 14.9, noBoost: true },
    { type: 'master_bedroom', ...mastW, min: tightHE2 ? 8.8 : Math.max(mastW.min, 10.0), max: 14.9, noBoost: true },
  ]);
  const rightSplit = hasWing
    ? (H - wingInner.h - T >= (hasDrawing ? 11.75 : (tightHE2 ? 8.8 : livW.min)) ? [roundFt(H - wingInner.h - T, 3), wingInner.h] : null)
    : solveAxisFlex(H, [
        { type: 'living', ...livW, min: hasDrawing ? 11.75 : (tightHE2 ? 8.8 : livW.min), max: Math.max(livW.max, 22.0) },
        { type: 'kitchen', min: tightHE2 ? 8.0 : Math.max(kitW.min, dinW.min), preferred: Math.max(kitW.preferred, dinW.preferred), max: Math.max(kitW.max, dinW.max, 18.0) },
      ]);
  if (!leftSplit || !rightSplit) return null;
  const [hNW, hSW] = leftSplit;
  const [hNE, hSE] = rightSplit;

  // Give West bedrooms generous length (capped <= 14.9 ft) while keeping East Drawing/Living balanced!
  const shallowE2 = W < 29.0;
  const dinShrink = _activeAiPrefs?.roomSizeBias?.f0_dining || _activeAiPrefs?.roomSizeBias?.dining;
  const dinRatioFrac = (dinShrink && (dinShrink.widthDelta < 0 || dinShrink.depthDelta < 0))
    ? 0.64
    : (hasDrawing ? 0.49 : 0.54);
  const minEastSpanReq = hasDrawing ? 14.8 : (W < 27.0 ? 11.5 : (shallowE2 && !hasWing ? (W < 27.5 && !hasPooja ? 13.24 : 13.45) : (shallowE2 ? 12.75 : 12.5)));
  const seamX = roundFt(x0 + clamp(W * dinRatioFrac, W < 27.0 ? 12.85 : (shallowE2 ? 13.15 : 13.8), Math.min(20.0, W - minEastSpanReq - T)), 3);
  const westSpan = seamX - x0;
  const eastSpan = (x0 + W) - (seamX + T);
  if (westSpan < (W < 27.0 ? 12.8 : (shallowE2 ? 13.1 : 13.4)) || eastSpan < (hasDrawing ? 14.8 : (W < 27.0 ? 11.3 : 12.0))) return null;

  const rooms = [];
  let pIdx = 1;
  const wIdxRef = { n: 1 };

  // West Half: Bigger Bed 2 + Bigger Common Bath | Bigger Master + Bigger Attached Bath
  const e2BathTop = (_activeAiPrefs?.preferBathBed2 === true && r.bathBed2) ? r.bathBed2 : r.bathCommon;
  const e2TopBias = getBathBiasDelta(e2BathTop, 0);
  const e2BotBias = getBathBiasDelta(r.bathMaster, 0);
  const maxSafeBathWD = Math.max(4.125, Math.min(5.75, roundFt(westSpan - (W < 27.0 ? 8.2 : (shallowE2 ? 8.75 : 9.5)) - T, 3)));
  const e2PassMin = tightHE2 ? 3.1 : 3.5;
  const e2TopArea = e2TopBias > 0 ? 48.0 : MAX_BATH_AREA;
  const e2BotArea = e2BotBias > 0 ? 48.0 : MAX_BATH_AREA;
  const bathWDCapPrelim = maxSafeBathWD;
  const e2Bias = e2TopBias || e2BotBias;
  let bathWD = roundFt(clamp(5.0 + clamp(e2Bias, -0.75, 0.75), 4.125, Math.max(4.125, bathWDCapPrelim)), 3);
  const cbH = roundFt(clamp(hNW - e2PassMin - T, 4.25, maxBathLenFor(bathWD, e2TopArea)), 3);
  const cbPassH = roundFt(hNW - cbH - T, 3);
  const abH = roundFt(clamp(hSW - e2PassMin - T, 4.25, maxBathLenFor(bathWD, e2BotArea)), 3);
  const abPassH = roundFt(hSW - abH - T, 3);
  const cbMaxW = Math.min(maxSafeBathWD, roundFt(e2TopArea / cbH, 3), roundFt(cbH * MAX_BATH_ASP, 3));
  const abMaxW = Math.min(maxSafeBathWD, roundFt(e2BotArea / abH, 3), roundFt(abH * MAX_BATH_ASP, 3));
  bathWD = roundFt(clamp(bathWD, 4.125, Math.max(4.125, Math.min(cbMaxW, abMaxW))), 3);
  const b2D = roundFt(westSpan - bathWD - T, 3);
  if (b2D < (W < 27.0 ? 8.2 : (shallowE2 ? 8.75 : 9.25)) || b2D > 15.0 || cbPassH < 3.0 || abPassH < 3.0 || bathWD * cbH < 24.5 || bathWD * abH < 24.5) return null;

  rooms.push(mkRoom(r.bed2, x0, y0, b2D, hNW));
  rooms.push(mkRoom(e2BathTop, roundFt(x0 + b2D + T, 3), y0, bathWD, cbH));
  rooms.push(mkPassage(0, pIdx++, roundFt(x0 + b2D + T, 3), roundFt(y0 + cbH + T, 3), bathWD, cbPassH));

  rooms.push(mkRoom(r.master, x0, roundFt(y0 + hNW + T, 3), b2D, hSW));
  rooms.push(mkPassage(0, pIdx++, roundFt(x0 + b2D + T, 3), roundFt(y0 + hNW + T, 3), bathWD, abPassH));
  rooms.push(mkRoom(r.bathMaster, roundFt(x0 + b2D + T, 3), roundFt(y0 + hNW + T + abPassH + T, 3), bathWD, abH));

  // East Half: NO FOYER! Drawing (when enabled) cleanly on East Front + Living Hall + NE Pooja!
  const ex0 = roundFt(seamX + T, 3);
  if (hasDrawing) {
    const drawW = roundFt(clamp(eastSpan - 7.0 - T, 7.5, 9.0), 3);
    const livD = roundFt(eastSpan - drawW - T, 3);
    if (livD < 7.0 || drawW < 7.5) return null;
    if (hasPooja) {
      const pD = roundFt(clamp(4.25, 4.0, drawW - 2.75 - T), 3);
      const pH = roundFt(clamp(4.5, 4.0, Math.min(5.0, hNE - 7.5 - T)), 3);
      const remNEH = roundFt(hNE - pH - T, 3);
      let drawH = roundFt(clamp(remNEH, 7.5, 9.0), 3);
      let midStripH = roundFt(remNEH - drawH - T, 3);
      if (midStripH > 0.02 && midStripH < 1.5 && remNEH - 1.5 - T >= 7.5) {
        drawH = roundFt(remNEH - 1.5 - T, 3);
        midStripH = roundFt(remNEH - drawH - T, 3);
      }
      const aboveDrawW = roundFt(drawW - pD - T, 3);
      if (drawH < 7.5 || drawH > 9.0 || aboveDrawW < 2.75 || (midStripH > 0.02 && midStripH < 1.5)) return null;
      rooms.push(mkRoom(r.living, ex0, y0, livD, hNE, { mergeGroup: 'living' }));
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(ex0 + livD + T, 3), y0, aboveDrawW, pH));
      rooms.push(mkRoom(r.pooja, roundFt(ex0 + eastSpan - pD, 3), y0, pD, pH));
      if (midStripH >= 1.5) {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(ex0 + livD + T, 3), roundFt(y0 + pH + T, 3), drawW, midStripH));
        rooms.push(mkRoom(r.drawing, roundFt(ex0 + livD + T, 3), roundFt(y0 + pH + T + midStripH + T, 3), drawW, drawH));
      } else {
        rooms.push(mkRoom(r.drawing, roundFt(ex0 + livD + T, 3), roundFt(y0 + pH + T, 3), drawW, drawH));
      }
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
    const pD = eastSpan < 14.0 ? (eastSpan < 12.5 ? 4.0 : 4.25) : roundFt(clamp(4.75, 4.25, 5.5), 3);
    const pH = roundFt(clamp(hNE < 10.5 ? 4.0 : 4.5, 4.0, Math.min(poojaW.max, hNE - 4.0 - T)), 3);
    const livD = roundFt(eastSpan - pD - T, 3);
    const wingH = roundFt(hNE - pH - T, 3);
    const minLivD = eastSpan < 13.5 ? (hasWing ? 6.85 : 7.5) : 8.5;
    if (livD < minLivD || wingH < 3.85 || pH < 4.0) return null;
    const maxLivD2 = roundFt(hNE * 2.15, 3);
    const maxLivH2 = roundFt(livD * 2.12, 3);
    if (livD > maxLivD2 && livD - 2.75 - T >= 8.5) {
      const mainLivD = Math.min(maxLivD2, roundFt(livD - 2.75 - T, 3));
      const wingLivD = roundFt(livD - mainLivD - T, 3);
      rooms.push(mkRoom(r.living, ex0, y0, mainLivD, hNE, { mergeGroup: 'living' }));
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(ex0 + mainLivD + T, 3), y0, wingLivD, hNE));
    } else if (hNE > maxLivH2 && hNE - 2.65 - T >= 7.0) {
      const mainLivH = roundFt(Math.min(maxLivH2, hNE - 2.65 - T), 3);
      const wingLivH = roundFt(hNE - mainLivH - T, 3);
      rooms.push(mkRoom(r.living, ex0, y0, livD, mainLivH, { mergeGroup: 'living' }));
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, ex0, roundFt(y0 + mainLivH + T, 3), livD, wingLivH));
    } else {
      rooms.push(mkRoom(r.living, ex0, y0, livD, hNE, { mergeGroup: 'living' }));
    }
    rooms.push(mkRoom(r.pooja, roundFt(ex0 + livD + T, 3), y0, pD, pH));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(ex0 + livD + T, 3), roundFt(y0 + pH + T, 3), pD, wingH));
  } else {
    const maxLivD2 = roundFt(hNE * 2.15, 3);
    if (eastSpan > maxLivD2 && eastSpan - 2.75 - T >= 8.5) {
      const mainLivD = Math.min(maxLivD2, roundFt(eastSpan - 2.75 - T, 3));
      const wingLivD = roundFt(eastSpan - mainLivD - T, 3);
      rooms.push(mkRoom(r.living, ex0, y0, mainLivD, hNE, { mergeGroup: 'living' }));
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(ex0 + mainLivD + T, 3), y0, wingLivD, hNE));
    } else {
      rooms.push(mkRoom(r.living, ex0, y0, eastSpan, hNE, { mergeGroup: 'living' }));
    }
  }

  // Kitchen length (E-W plot-depth axis = rect.w) strictly <= 7.5 ft; when East SE L-wing is active,
  // Kitchen sits flush inside the stepped-forward SE wing wall and Dining expands seamlessly behind it!
  const seEndX = hasWing ? roundFt(wingInner.x + wingInner.w, 3) : roundFt(x0 + W, 3);
  const seTotalD = roundFt(seEndX - ex0, 3);
  const kitD = roundFt(clamp(seTotalD - (shallowE2 ? 7.0 : 8.0) - T, 6.5, 7.5), 3);
  const dinAreaSpan = roundFt(seTotalD - kitD - T, 3);
  if (dinAreaSpan < (shallowE2 ? 6.35 : 6.6) || kitD < 6.5) return null;

  const dinShrinkWanted = dinShrink && (dinShrink.widthDelta < 0 || dinShrink.depthDelta < 0);
  const maxDinW2 = roundFt(hSE * 2.15, 3);
  if ((dinShrinkWanted || dinAreaSpan > maxDinW2) && dinAreaSpan >= 10.25) {
    const compactDinD = dinShrinkWanted
      ? roundFt(clamp(7.75, 7.0, Math.min(maxDinW2, dinAreaSpan - 2.2 - T)), 3)
      : roundFt(clamp(maxDinW2, 7.0, dinAreaSpan - 2.2 - T), 3);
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
  const minH3E = (r.bed3 || (hasDrawing && W < 30.0)) ? 27.5 : 29.75;
  const hasWing = Boolean(wingInner && Math.abs(wingInner.x - (x0 + W)) <= 0.1 && Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1);
  const stepFtE = hasWing ? roundFt(wingInner.w, 3) : 0;
  const compactWingE3 = hasWing && !hasDrawing && W >= 22.0 && W + stepFtE >= 27.0;
  if ((W < 27.0 && !compactWingE3) || H < minH3E) return null;

  const mastW = getRoomWidthRange('master_bedroom', plotWidth);
  const bed2W = getRoomWidthRange('other_bedroom', plotWidth);
  const kitW = getRoomWidthRange('kitchen', plotWidth);
  const dinW = getRoomWidthRange('dining', plotWidth);
  const livW = getRoomWidthRange('living', plotWidth);
  const drawW = getRoomWidthRange('drawing', plotWidth);

  const isWide40to50E = plotWidth >= 40 && plotWidth <= 50;
  const tightH = H < 29.75;
  const r0CapE = Math.min(bed2W.max, 14.9);
  const r2CapE = Math.min(mastW.max, 14.9);
  const r0MinE = tightH ? 8.625 : (!r.bed3 && hasWing ? 9.5 : (H >= 34.0 ? (isWide40to50E ? 13.5 : 11.25) : Math.max(bed2W.min, 10.25)));
  const r1MinE = tightH ? 8.875 : (!r.bed3 && hasWing ? 9.25 : Math.max(livW.min, 9.5));
  const r1MaxE = (isWide40to50E && H >= 34.0) ? 12.75 : 14.25;
  const r2MinE = tightH ? 9.0 : (H >= 34.0 ? (isWide40to50E ? 13.5 : 11.25) : Math.max(mastW.min, kitW.min, dinW.min, 10.25));
  const r0PrefE = isWide40to50E ? Math.min(r0CapE, 14.0) : Math.min(r0CapE, Math.max(bed2W.preferred, 12.5));
  const r2PrefE = isWide40to50E ? Math.min(r2CapE, 14.0) : Math.min(r2CapE, Math.max(mastW.preferred, kitW.preferred, 12.5));
  let rowHeights = null;
  if (hasWing && wingInner.h >= (isWide40to50E && H >= 34.0 ? 13.5 : 10.25)) {
    const rest = solveAxisFlex(roundFt(H - wingInner.h - T, 3), [
      { type: 'other_bedroom', min: r0MinE, preferred: r0PrefE, max: r0CapE, noBoost: true },
      { type: 'living', min: r1MinE, preferred: hasDrawing ? drawW.preferred : Math.max(livW.preferred, 11.0), max: r1MaxE, noBoost: true },
    ]);
    if (rest) rowHeights = [rest[0], rest[1], wingInner.h];
  }
  if (!rowHeights) {
    const decoupleR2Min = hasWing ? Math.max(r2MinE, roundFt(wingInner.h + 1.5 + T, 3)) : r2MinE;
    rowHeights = solveAxisFlex(H, [
      { type: 'other_bedroom', min: r0MinE, preferred: r0PrefE, max: r0CapE, noBoost: true },
      { type: 'living', min: r1MinE, preferred: hasDrawing ? drawW.preferred : Math.max(livW.preferred, 11.0), max: r1MaxE, noBoost: true },
      { type: 'master_bedroom', min: Math.min(r2CapE, decoupleR2Min), preferred: r2PrefE, max: r2CapE, noBoost: true },
    ]);
    if (!rowHeights && hasWing) {
      const rest2 = solveAxisFlex(roundFt(H - wingInner.h - T, 3), [
        { type: 'other_bedroom', min: r0MinE, preferred: r0PrefE, max: r0CapE, noBoost: true },
        { type: 'living', min: r1MinE, preferred: hasDrawing ? drawW.preferred : Math.max(livW.preferred, 11.0), max: r1MaxE, noBoost: true },
      ]);
      if (rest2) rowHeights = [rest2[0], rest2[1], wingInner.h];
    }
  }
  if (!rowHeights) return null;
  const [r0, r1, r2] = sliceSpan(y0, H, rowHeights);
  const seWingSplit = hasWing && Math.abs(r2.size - wingInner.h) > 0.08;
  if (seWingSplit && r2.size - wingInner.h - T < 1.5) return null;

  const colWidths = solveAxisFlex(W, [
    { type: 'master_bedroom', min: W < 29.5 ? 9.0 : (W >= 32.0 ? 11.25 : 10.25), preferred: 14.0, max: 14.9, noBoost: true },
    { type: 'dining', min: W < 29.5 ? 8.25 : 8.5, preferred: 10.5, max: 14.0, noBoost: true },
    { type: 'living', min: W < 27.0 ? 4.0 : (W < 29.5 ? 8.5 : 9.5), preferred: W < 27.0 ? 6.0 : 11.0, max: 14.0 },
  ]);
  if (!colWidths) return null;
  const [cL, cC, cR] = sliceSpan(x0, W, colWidths);
  if (cR.size < 8.5 && hasPooja && r0.size - 4.5 - T < 2.75) return null;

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
  if (!placeWestBathsWithPassage(rooms, r, cL.start, r1.start, cL.size, r1.size, true, pIdxRef, 0, r.living)) return null;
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
  const bed2AreaE3 = cL.size * r0.size;
  const maxDinWByRatio = Math.min(roundFt(r2.size * 1.85, 3), roundFt(Math.max(7.0, (bed2AreaE3 - 8) / r2.size), 3), 13.5);
  if (dinWTotal > maxDinWByRatio && r.utility && !_activeAiPrefs?.disableUtility && dinWTotal - 4.5 - T >= 7.0) {
    const utilWMax = Math.min(8.0, Math.max(4.5, roundFt(64 / r2.size, 3)));
    const utilW = roundFt(clamp(dinWTotal - maxDinWByRatio - T, 4.5, Math.min(utilWMax, dinWTotal - 7.0 - T)), 3);
    const dinRemW = roundFt(dinWTotal - utilW - T, 3);
    if (dinRemW / r2.size > 2.35 || utilW / r2.size > 2.2) return null;
    const extraDinE3 = dinRemW > maxDinWByRatio + 0.5 && dinRemW - maxDinWByRatio - T >= 2.0 ? roundFt(dinRemW - maxDinWByRatio - T, 3) : 0;
    if (extraDinE3 >= 2.0 && roundFt(dinRemW - extraDinE3 - T, 3) >= 7.0) {
      // Put Living wing on the far LEFT so Utility stays directly adjacent to Dining (connectivity rule!)
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r2.start, extraDinE3, r2.size));
      rooms.push(mkRoom(r.utility, roundFt(cC.start + extraDinE3 + T, 3), r2.start, utilW, r2.size));
      rooms.push(mkRoom(r.dining, roundFt(cC.start + extraDinE3 + T + utilW + T, 3), r2.start, roundFt(dinRemW - extraDinE3 - T, 3), r2.size));
    } else {
      rooms.push(mkRoom(r.utility, cC.start, r2.start, utilW, r2.size));
      rooms.push(mkRoom(r.dining, roundFt(cC.start + utilW + T, 3), r2.start, dinRemW, r2.size));
    }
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
  if (seWingSplit) {
    const innerKitW = roundFt((x0 + W) - kitX, 3);
    const dinWingAboveH = roundFt(r2.size - wingInner.h - T, 3);
    if (innerKitW < 1.5 || dinWingAboveH < 1.5) return null;
    rooms.push(mkMergedWing(r.dining.id, 'dining', r.dining.name, 'dining', 0, wIdxRef.n++, kitX, r2.start, innerKitW, dinWingAboveH));
    rooms.push(mkRoom(r.kitchen, kitX, wingInner.y, kitD, wingInner.h));
  } else {
    rooms.push(mkRoom(r.kitchen, kitX, r2.start, kitD, r2.size));
  }

  return {
    rooms,
    strategyId: altVariant ? 'E_3ROW_ALT' : 'E_3ROW_VASTU',
    strategyLabel: hasDrawing
      ? '3-Row East Vastu (Drawing Entry)'
      : '3-Row East Vastu (Open Living Hall)',
    preferredEntryRoomIds: [hasDrawing ? r.drawing.id : r.living.id],
  };
}

function buildEastSpine3Bhk(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner = null) {
  if (!r.bed3 || !(r.bathBed2 || r.bathCommon) || hasDrawing) return null;
  const hasWing = Boolean(
    wingInner &&
    Math.abs(wingInner.x - (x0 + W)) <= 0.1 &&
    Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1
  );
  const stepFt = hasWing ? roundFt(wingInner.w, 3) : 0;
  if (hasWing && stepFt > 5.0) return null;
  const sW = roundFt(W + stepFt, 3);
  if (sW < 33.5 || W < 30.0 || H < 20.5 || H >= 30.5) return null;

  const hS = hasWing
    ? roundFt(wingInner.h, 3)
    : roundFt(clamp(H * 0.44, H >= 24.5 ? 10.75 : 9.5, Math.min(13.5, H - (hasPooja ? 14.1 : 10.5) - T)), 3);
  const hN = roundFt(H - hS - T, 3);
  if (hN < 10.25 || hS < 9.5) return null;

  const kitMin = hasWing ? Math.max(7.25, Math.min(7.5, stepFt + 2.5)) : 7.0;
  if (kitMin > 7.5) return null;
  const bathMin = sW >= 35.5 ? 4.35 : 4.22;
  const bayWidths = solveAxisFlex(sW, [
    { type: 'master_bedroom', min: 9.0, preferred: 12.75, max: 15.0, noBoost: true },
    { type: 'attached_bath',  min: bathMin, preferred: 4.75, max: 5.5, noBoost: true },
    { type: 'attached_bath',  min: bathMin, preferred: 4.75, max: 5.5, noBoost: true },
    { type: 'other_bedroom',  min: 9.0, preferred: 12.0, max: 15.0, noBoost: true },
    { type: 'kitchen',        min: kitMin, preferred: 7.25, max: 7.5, noBoost: true },
  ]);
  if (!bayWidths) return null;
  const [bM, bBM, bB2, bBed2, bKit] = sliceSpan(x0, sW, bayWidths);

  const yS = roundFt(y0 + hN + T, 3);
  const secondBathE = (r.bathCommon?.required && !r.bathBed2?.required) ? r.bathCommon : (r.bathBed2 || r.bathCommon);
  const esBias = getBathBiasDelta(r.bathMaster, 0) || getBathBiasDelta(secondBathE, 0);
  const esCapArea = esBias > 0 ? 48.0 : MAX_BATH_AREA;
  const maxEsBathH = Math.min(MAX_BATH_SIDE, roundFt(esCapArea / Math.max(bBM.size, bB2.size), 3), roundFt(Math.min(bBM.size, bB2.size) * MAX_BATH_ASP, 3));
  const bathH = roundFt(clamp(hS - 3.25 - T, 4.25, maxEsBathH), 3);
  const passS = roundFt(hS - bathH - T, 3);
  if (bathH < 4.25 || passS < 3.0 || Math.max(bathH, bBM.size) / Math.min(bathH, bBM.size) > 1.72) return null;

  const rooms = [];
  const wIdxRef = { n: 1 };
  const passSpanW = roundFt(bBM.size + T + bB2.size, 3);

  // South Spine (W -> E): Master (SW) -> Att Bath M -> Att Bath B2 -> Bed 2 -> Kitchen (SE, <= 7.5 ft!)
  rooms.push(mkRoom(r.master, bM.start, yS, bM.size, hS));
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bBM.start, yS, passSpanW, passS));
  rooms.push(mkRoom(r.bathMaster, bBM.start, roundFt(yS + passS + T, 3), bBM.size, bathH));
  rooms.push(mkRoom(secondBathE, bB2.start, roundFt(yS + passS + T, 3), bB2.size, bathH));
  rooms.push(mkRoom(r.bed2, bBed2.start, yS, bBed2.size, hS));
  rooms.push(mkRoom(r.kitchen, bKit.start, yS, bKit.size, hS));

  // North Row (W -> E): Bed 3 (NW) -> Living Hall (N) -> Dining (above Kitchen inside innerRect) -> Living/Pooja (NE East Front!)
  const b3W = bM.size;
  if (hN > 14.9) {
    const b3H = roundFt(Math.min(14.5, hN - 2.65 - T), 3);
    if (b3H < 8.5) return null;
    rooms.push(mkRoom(r.bed3, x0, y0, b3W, b3H));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, x0, roundFt(y0 + b3H + T, 3), b3W, roundFt(hN - b3H - T, 3)));
  } else {
    rooms.push(mkRoom(r.bed3, x0, y0, b3W, hN));
  }

  const eastFrontStripW = roundFt(Math.min(4.25, Math.max(3.75, bKit.size - stepFt - 2.5 - T)), 3);
  const kitAvailInInner = roundFt((x0 + W) - bKit.start, 3);
  const livX = roundFt(x0 + b3W + T, 3);

  if (kitAvailInInner < eastFrontStripW + T + 2.65) {
    // Stepped-forward East SE L-wing: if Dining+Kitchen fit horizontally across yS (when stepFt >= 4.75),
    // put Master|Baths|Dining|Kitchen in South row and Bed3+Bed2+Living+Pooja in North row so Kitchen<->Dining shares full hS!
    if (kitAvailInInner < 2.65) {
      if (!hasWing || H < 23.0) return null;
      const seEndAlt = roundFt(x0 + W + stepFt, 3);
      const kitDAlt = 7.25;
      const kitXAlt = roundFt(seEndAlt - kitDAlt, 3);
      const southRem = roundFt(kitXAlt - T - x0, 3);
      const mastMinA = Math.max(9.0, roundFt(southRem * 0.34, 3));
      const southSpecs = solveAxisFlex(southRem, [
        { type: 'master_bedroom', min: 9.0, preferred: Math.min(12.5, mastMinA + 0.5), max: 14.5, noBoost: true },
        { type: 'attached_bath', min: 4.22, preferred: 4.5, max: 5.25, noBoost: true },
        { type: 'attached_bath', min: 4.22, preferred: 4.5, max: 5.25, noBoost: true },
        { type: 'dining', min: 7.0, preferred: 9.0, max: 14.5 },
      ]);
      if (!southSpecs) return null;
      const [sM, sBM, sB2, sDin] = sliceSpan(x0, southRem, southSpecs);
      const maxAltBathH = Math.min(MAX_BATH_SIDE, roundFt(esCapArea / Math.max(sBM.size, sB2.size), 3), roundFt(Math.min(sBM.size, sB2.size) * MAX_BATH_ASP, 3));
      const bathHAlt = roundFt(clamp(hS - 3.25 - T, 4.25, maxAltBathH), 3);
      const passSAlt = roundFt(hS - bathHAlt - T, 3);
      if (bathHAlt < 4.25 || passSAlt < 3.0 || Math.max(bathHAlt, sBM.size) / Math.min(bathHAlt, sBM.size) > 1.72) return null;

      const corrH = roundFt(Math.max(3.25, hN - 14.5 - T), 3);
      const bedNH = roundFt(hN - corrH - T, 3);
      const b3Min = 8.8;
      const b2Min = 8.8;
      const neLivX = roundFt(x0 + Math.max(b3Min + b2Min + T, sM.size + T + sBM.size + T + sB2.size * 0.5) + T, 3);
      const maxBedSpan = roundFt(x0 + W * (2 / 3) - 0.1 - x0, 3);
      const bedSpan = roundFt(Math.min(maxBedSpan, Math.max(b3Min + b2Min + T, sM.size + T + sBM.size + T + sB2.size)), 3);
      const neLivW = roundFt((x0 + W) - (x0 + bedSpan + T), 3);
      if (bedNH < 8.0 || bedNH > 14.9 || bedSpan < b3Min + b2Min + T || neLivW < 9.5 || bedSpan / 2 > 14.9) return null;

      const b3WAlt = roundFt((bedSpan - T) / 2, 3);
      const b2WAlt = roundFt(bedSpan - b3WAlt - T, 3);
      if (b3WAlt * bedNH < 80 || b2WAlt * bedNH < 80) return null;

      const roomsAlt = [];
      const wAlt = { n: 1 };
      const passSpanAlt = roundFt(sBM.size + T + sB2.size, 3);
      roomsAlt.push(mkRoom(r.master, sM.start, yS, sM.size, hS));
      roomsAlt.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wAlt.n++, sBM.start, yS, passSpanAlt, passSAlt));
      roomsAlt.push(mkRoom(r.bathMaster, sBM.start, roundFt(yS + passSAlt + T, 3), sBM.size, bathHAlt));
      roomsAlt.push(mkRoom(secondBathE, sB2.start, roundFt(yS + passSAlt + T, 3), sB2.size, bathHAlt));
      roomsAlt.push(mkRoom(r.dining, sDin.start, yS, sDin.size, hS, { mergeGroup: 'dining' }));
      roomsAlt.push(mkRoom(r.kitchen, kitXAlt, yS, kitDAlt, hS));

      roomsAlt.push(mkRoom(r.bed3, x0, y0, b3WAlt, bedNH));
      roomsAlt.push(mkRoom(r.bed2, roundFt(x0 + b3WAlt + T, 3), y0, b2WAlt, bedNH));
      roomsAlt.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wAlt.n++, x0, roundFt(y0 + bedNH + T, 3), bedSpan, corrH));
      const livNeX = roundFt(x0 + bedSpan + T, 3);
      if (hasPooja) {
        const pRngA = getRoomWidthRange('pooja', plotWidth);
        const pWA = roundFt(clamp(4.25, 4.0, Math.min(pRngA.max, neLivW - 2.75 - T)), 3);
        const pHA = roundFt(clamp(4.5, 4.0, Math.min(5.0, hN - 7.0 - T)), 3);
        const remWA = roundFt(neLivW - pWA - T, 3);
        const remHA = roundFt(hN - pHA - T, 3);
        if (remWA < 2.75 || remHA < 6.5) return null;
        roomsAlt.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wAlt.n++, livNeX, y0, remWA, pHA));
        roomsAlt.push(mkRoom(r.pooja, roundFt(livNeX + remWA + T, 3), y0, pWA, pHA));
        pushSplitHorizontal(roomsAlt, r.living, 'living', livNeX, roundFt(y0 + pHA + T, 3), neLivW, remHA, wAlt);
      } else {
        pushSplitHorizontal(roomsAlt, r.living, 'living', livNeX, y0, neLivW, hN, wAlt);
      }
      return {
        rooms: roomsAlt,
        strategyId: 'E_SPINE_3BHK',
        strategyLabel: 'East Vastu Spine 3BHK (Open Hall · Dual Att. Baths)',
        preferredEntryRoomIds: [r.living.id],
      };
    }
    const dinMinW = hasPooja ? 7.75 : 7.25;
    const dinW = roundFt(clamp(Math.max(dinMinW, kitAvailInInner + 3.5), dinMinW, 10.5), 3);
    const dinX = roundFt((x0 + W) - dinW, 3);
    const livW = roundFt(dinX - T - livX, 3);
    if (livW < 7.25) return null;
    const pHSpine = hasPooja ? 4.0 : 0;
    const dinH = roundFt(clamp(hN * 0.45, 6.25, Math.min(7.5, hasPooja ? hN - pHSpine - T - 2.65 - T : hN - 4.0 - T)), 3);
    const aboveDinH = roundFt(hN - dinH - T, 3);
    const entryW = roundFt(clamp(3.6, 3.25, dinW - (hasPooja ? 4.0 + T : 0)), 3);
    if (dinH < 6.25 || aboveDinH < (hasPooja ? pHSpine + T + 2.65 : 3.5) || entryW < 3.25) return null;
    const entryX = roundFt((x0 + W) - entryW, 3);
    const aboveDinLeftW = roundFt(entryX - T - dinX, 3);
    rooms.push(mkRoom(r.living, livX, y0, livW, hN, { mergeGroup: 'living' }));
    if (hasPooja) {
      const pW = Math.min(4.25, aboveDinLeftW);
      if (pW < 4.0 || (dinX + aboveDinLeftW * 0.5) < x0 + W * (2 / 3) - 0.1) return null;
      const underPoojaH = roundFt(aboveDinH - pHSpine - T, 3);
      if (underPoojaH < 2.65) return null;
      const remTopLeft = roundFt(aboveDinLeftW - pW - T, 3);
      if (remTopLeft >= 1.5) {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, dinX, y0, remTopLeft, pHSpine));
        rooms.push(mkRoom(r.pooja, roundFt(dinX + remTopLeft + T, 3), y0, pW, pHSpine));
      } else {
        rooms.push(mkRoom(r.pooja, dinX, y0, aboveDinLeftW, pHSpine));
      }
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, dinX, roundFt(y0 + pHSpine + T, 3), roundFt(entryX - T - dinX, 3), underPoojaH));
    } else if (aboveDinLeftW >= 1.5) {
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, dinX, y0, aboveDinLeftW, aboveDinH));
    } else {
      return null;
    }
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, entryX, y0, entryW, aboveDinH));
    rooms.push(mkRoom(r.dining, dinX, roundFt(y0 + aboveDinH + T, 3), dinW, dinH, { mergeGroup: 'dining' }));
    return {
      rooms,
      strategyId: 'E_SPINE_3BHK',
      strategyLabel: 'East Vastu Spine 3BHK (Open Hall · Dual Att. Baths)',
      preferredEntryRoomIds: [r.living.id],
    };
  }

  const dinW = roundFt(clamp(7.5, 7.0, Math.min(10.5, (x0 + W) - eastFrontStripW - T - (x0 + b3W + T) - 7.5 - T)), 3);
  const dinX = roundFt((x0 + W) - eastFrontStripW - T - dinW, 3);
  const livW = roundFt(dinX - T - livX, 3);
  const dinKitOv = roundFt(Math.min(dinX + dinW, x0 + W) - Math.max(dinX, bKit.start), 3);
  if (dinW < 7.0 || livW < 7.25 || dinKitOv < 2.75) return null;

  const pHSpine = hasPooja ? roundFt(clamp(4.25, 4.0, Math.min(5.0, hN - 4.25 - T)), 3) : 0;
  const maxDinSpineH = hasPooja ? Math.min(8.75, roundFt(hN - pHSpine - T - 2.65 - T, 3)) : Math.min(hN, 8.75);
  if (hasPooja && maxDinSpineH < 6.4) return null;
  const dinH = roundFt(clamp(hN * 0.65, 6.4, maxDinSpineH), 3);
  const aboveDinH = roundFt(hN - dinH - T, 3);
  if (aboveDinH >= 2.0) {
    rooms.push(mkRoom(r.living, livX, y0, livW, hN, { mergeGroup: 'living' }));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, dinX, y0, dinW, aboveDinH));
    rooms.push(mkRoom(r.dining, dinX, roundFt(y0 + aboveDinH + T, 3), dinW, dinH, { mergeGroup: 'dining' }));
  } else {
    rooms.push(mkRoom(r.living, livX, y0, livW, hN, { mergeGroup: 'living' }));
    rooms.push(mkRoom(r.dining, dinX, y0, dinW, hN, { mergeGroup: 'dining' }));
  }

  const neX = roundFt((x0 + W) - eastFrontStripW, 3);
  if (hasPooja) {
    const entryLivH = roundFt(hN - pHSpine - T, 3);
    if (entryLivH < 4.0 || aboveDinH < pHSpine + T + 2.65) return null;
    rooms.push(mkRoom(r.pooja, neX, y0, eastFrontStripW, pHSpine));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, neX, roundFt(y0 + pHSpine + T, 3), eastFrontStripW, entryLivH));
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, neX, y0, eastFrontStripW, hN));
  }

  return {
    rooms,
    strategyId: 'E_SPINE_3BHK',
    strategyLabel: 'East Vastu Spine 3BHK (Open Hall · Dual Att. Baths)',
    preferredEntryRoomIds: [r.living.id],
  };
}

function buildEast4Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner = null) {
  const hasWing = Boolean(wingInner && Math.abs(wingInner.x - (x0 + W)) <= 0.1 && Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1);
  if (W < (hasWing ? 26.5 : 29.0) || H < 34.0) return null;
  const rowH = hasWing
    ? (() => {
        const rest = solveAxisFlex(roundFt(H - wingInner.h - T, 3), [
          { type: 'other_bedroom', min: 9.5, preferred: 10.75, max: 13.5 },
          { type: 'living', min: 9.5, preferred: 11.25, max: 14.0 },
          { type: 'drawing', min: 9.0, preferred: 10.5, max: 13.0 },
        ]);
        return rest ? [rest[0], rest[1], rest[2], wingInner.h] : null;
      })()
    : solveAxisFlex(H, [
        { type: 'other_bedroom', min: 9.5, preferred: 10.75, max: 13.5 },
        { type: 'living', min: 9.5, preferred: 11.25, max: 14.0 },
        { type: 'drawing', min: 9.0, preferred: 10.5, max: 13.0 },
        { type: 'master_bedroom', min: 9.5, preferred: 11.0, max: 13.5 },
      ]);
  if (!rowH) return null;
  const [r0, r1, r2, r3] = sliceSpan(y0, H, rowH);

  const cRMin4E = hasWing ? 8.0 : 10.35;
  const colW = solveAxisFlex(W, [
    { type: 'master_bedroom', min: W < 29.0 ? 9.25 : 10.0, preferred: 14.0, max: 14.9, noBoost: true },
    { type: 'dining', min: W < 29.0 ? 8.25 : 9.0, preferred: 10.5, max: 14.0 },
    { type: 'living', min: cRMin4E, preferred: 11.5, max: 15.0 },
  ]);
  if (!colW) return null;
  const [cL, cC, cR] = sliceSpan(x0, W, colW);

  const kitD = 7.25;
  const seEndX = hasWing ? roundFt(wingInner.x + wingInner.w, 3) : roundFt(x0 + W, 3);
  const kitX = roundFt(seEndX - kitD, 3);
  const dinWTotal = roundFt(kitX - T - cC.start, 3);
  if (dinWTotal < 7.0) return null;

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  rooms.push(mkRoom(r.bed2, cL.start, r0.start, cL.size, r0.size));
  if (r.bed3) rooms.push(mkRoom(r.bed3, cL.start, r1.start, cL.size, r1.size));
  else rooms.push(mkMergedWing(r.bed2.id, 'other_bedroom', r.bed2.name, 'bed2', 0, wIdxRef.n++, cL.start, r1.start, cL.size, r1.size));
  if (!placeWestBathsWithPassage(rooms, r, cL.start, r2.start, cL.size, r2.size, true, pIdxRef, 0, r.living)) return null;
  rooms.push(mkRoom(r.master, cL.start, r3.start, cL.size, r3.size));

  rooms.push(mkRoom(r.living, cC.start, r0.start, cC.size, r0.size, { mergeGroup: 'living' }));
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r1.start, cC.size, r1.size));
  const bed2AreaE4 = cL.size * r0.size;
  const maxDinW4 = Math.min(roundFt(r3.size * 1.85, 3), roundFt(Math.max(7.0, (bed2AreaE4 - 8) / r3.size), 3), 12.75);
  const wantUtil4 = Boolean(r.utility && !_activeAiPrefs?.disableUtility);
  const splitUtilToR3 = wantUtil4 && dinWTotal - 4.5 - T >= 7.0;
  const splitLivToR3 = !splitUtilToR3 && dinWTotal > maxDinW4 && dinWTotal - 2.75 - T >= 7.0;
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r2.start, cC.size, r2.size));
  if (splitUtilToR3) {
    const utilWMax4 = Math.min(8.0, Math.max(4.5, roundFt(64 / r3.size, 3)));
    const minU4 = Math.max(4.5, dinWTotal - maxDinW4 - T);
    const utilW = roundFt(clamp(minU4, 4.5, Math.min(utilWMax4, dinWTotal - 7.0 - T)), 3);
    const dinRemW = roundFt(dinWTotal - utilW - T, 3);
    if (dinRemW / r3.size > 2.25) return null;
    const extraLiv4 = dinRemW > maxDinW4 + 0.5 && dinRemW - maxDinW4 - T >= 2.0 ? roundFt(dinRemW - maxDinW4 - T, 3) : 0;
    if (extraLiv4 >= 2.0 && roundFt(dinRemW - extraLiv4 - T, 3) >= 7.0) {
      // Put Living wing on the far LEFT so Utility stays directly adjacent to Dining (connectivity rule!)
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r3.start, extraLiv4, r3.size));
      rooms.push(mkRoom(r.utility, roundFt(cC.start + extraLiv4 + T, 3), r3.start, utilW, r3.size));
      rooms.push(mkRoom(r.dining, roundFt(cC.start + extraLiv4 + T + utilW + T, 3), r3.start, roundFt(dinRemW - extraLiv4 - T, 3), r3.size, { mergeGroup: 'dining' }));
    } else {
      rooms.push(mkRoom(r.utility, cC.start, r3.start, utilW, r3.size));
      rooms.push(mkRoom(r.dining, roundFt(cC.start + utilW + T, 3), r3.start, dinRemW, r3.size, { mergeGroup: 'dining' }));
    }
  } else if (splitLivToR3) {
    const livStripW4 = roundFt(clamp(dinWTotal - maxDinW4 - T, 2.75, cC.size), 3);
    const dinRemW = roundFt(dinWTotal - livStripW4 - T, 3);
    if (dinRemW / r3.size > 2.25) return null;
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r3.start, livStripW4, r3.size));
    rooms.push(mkRoom(r.dining, roundFt(cC.start + livStripW4 + T, 3), r3.start, dinRemW, r3.size, { mergeGroup: 'dining' }));
  } else {
    if (dinWTotal / r3.size > 2.25) return null;
    rooms.push(mkRoom(r.dining, cC.start, r3.start, dinWTotal, r3.size, { mergeGroup: 'dining' }));
  }

  if (hasPooja) {
    placeNePoojaWithLiving(rooms, r.pooja, r.living, cR.start, r0.start, cR.size, r0.size, plotWidth, wIdxRef, 'living');
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cR.start, r0.start, cR.size, r0.size));
  }
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cR.start, r1.start, cR.size, r1.size));
  if (hasDrawing) rooms.push(mkRoom(r.drawing, cR.start, r2.start, cR.size, r2.size));
  else rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cR.start, r2.start, cR.size, r2.size));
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

  if (hasDrawing && W < 30.0) return null;
  if (sW < 33.5 || W < 30.0 || H < 20.5) return null;

  // South row width: widen generously (up to 14.5 ft!) when L-wing allows; if narrow wing (<12.75) on deep plot, keep Master at wingInner.h while Bed 2/Kitchen expand cleanly!
  const expandFromNarrowWing = hasWing && wingInner.h < 12.75 && H >= 24.5 && !hasDrawing && roundFt(H - Math.max(13.5, wingInner.h + 1.5 + T) - T, 3) >= (hasPooja ? 11.5 : 10.5);
  const hS = hasWing
    ? (expandFromNarrowWing
        ? roundFt(clamp(Math.max(wingInner.h + 1.5 + T, H * 0.45), 11.75, Math.min(14.5, H - (hasPooja ? 11.5 : 10.5) - T)), 3)
        : roundFt(wingInner.h, 3))
    : (H >= 24.0 ? roundFt(clamp(H * 0.46, r.bed3 ? 11.5 : 11.25, 14.75), 3) : roundFt(clamp(H * 0.44, 9.5, 14.0), 3));
  const hN = roundFt(H - hS - T, 3);
  if (hN < 10.5 || hS < 9.5) return null;

  // 5 bays along E–W South chain depth sW (4 internal walls = 1.5 ft):
  //   Master | Att. Bath (M) | Att. Bath (B2) | Bedroom 2 | Kitchen (SE, strictly <= 7.5 ft!)
  const mMin = Math.max(sW >= 38.0 ? 10.5 : (sW >= 35.0 ? 9.75 : 9.0), 5.0 + stepFt);
  const bathSpineMin = (sW >= 38.0 || (!r.bed3 && sW >= 35.5)) ? 4.35 : 4.22;
  const kitMinW = (r.bed3 && hasPooja) ? (sW < 38.0 ? 6.75 : 7.125) : 6.5;
  const bayWidths = solveAxisFlex(sW, [
    { type: 'master_bedroom', min: mMin, preferred: sW >= 40.0 ? 14.0 : 13.5, max: 15.0, noBoost: true },
    { type: 'attached_bath',  min: bathSpineMin, preferred: 4.65, max: 5.5, noBoost: true },
    { type: 'attached_bath',  min: bathSpineMin, preferred: 4.65, max: 5.5, noBoost: true },
    { type: 'other_bedroom',  min: sW < 38.0 ? 9.0 : 9.5, preferred: sW >= 40.0 ? 13.75 : 13.0, max: 15.0, noBoost: true },
    { type: 'kitchen',        min: kitMinW, preferred: 7.25, max: 7.5, noBoost: true },
  ]);
  if (!bayWidths) return null;
  const [bM, bBM, bB2, bBed2, bKit] = sliceSpan(sX0, sW, bayWidths);
  if (!(r.bathBed2 || r.bathCommon)) return null;
  // North Living portion inside innerRect must fit seating cleanly
  const livBaseW = roundFt((bM.start + bM.size) - x0, 3);
  if (livBaseW < 5.0) return null;

  const yS = roundFt(y0 + hN + T, 3);
  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };

  // === SOUTH (RIGHT) CHAIN: Master (SW) -> Att. Bath M -> Att. Bath B2 -> Bed 2 -> Kitchen (SE, <= 7.5 ft!) ===
  const secondBathW = (r.bathCommon?.required && !r.bathBed2?.required) ? r.bathCommon : (r.bathBed2 || r.bathCommon);
  const wsBias = getBathBiasDelta(r.bathMaster, 0) || getBathBiasDelta(secondBathW, 0);
  const wsCapArea = wsBias > 0 ? 48.0 : MAX_BATH_AREA;
  const maxWsBathH = Math.min(MAX_BATH_SIDE, roundFt(wsCapArea / Math.max(bBM.size, bB2.size), 3), roundFt(Math.min(bBM.size, bB2.size) * MAX_BATH_ASP, 3));
  const bathH = roundFt(clamp(hS - 3.25 - T, 4.25, maxWsBathH), 3);
  const passS = roundFt(hS - bathH - T, 3);
  if (bathH < 4.25 || passS < 3.0 || Math.max(bathH, bBM.size) / Math.min(bathH, bBM.size) > 1.72) return null;

  if (expandFromNarrowWing) {
    const topLivOverMastH = roundFt(hS - wingInner.h - T, 3);
    if (topLivOverMastH < 1.5) return null;
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, x0, yS, livBaseW, topLivOverMastH));
    rooms.push(mkRoom(r.master, bM.start, wingInner.y, bM.size, wingInner.h));
  } else {
    rooms.push(mkRoom(r.master, bM.start, yS, bM.size, hS));
  }
  const passSpanW = roundFt(bBM.size + T + bB2.size, 3);
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bBM.start, yS, passSpanW, passS));
  rooms.push(mkRoom(r.bathMaster, bBM.start, roundFt(yS + passS + T, 3), bBM.size, bathH));
  rooms.push(mkRoom(secondBathW, bB2.start, roundFt(yS + passS + T, 3), bB2.size, bathH));
  rooms.push(mkRoom(r.bed2, bBed2.start, yS, bBed2.size, hS));
  rooms.push(mkRoom(r.kitchen, bKit.start, yS, bKit.size, hS));

  // === NORTH (LEFT) PUBLIC ZONE: ZERO Common Bath, ONE clean open hall ===
  const frontRec = hasDrawing ? r.drawing : r.living;
  const frontNorthSpan = roundFt((bB2.start + bB2.size) - x0, 3);
  if (hasDrawing) {
    let drawW = livBaseW;
    let livFrontW = passSpanW;
    if (drawW < 7.5 || drawW > 9.0 || livFrontW < 7.5) {
      drawW = roundFt(clamp(frontNorthSpan * 0.5, 7.5, Math.min(9.0, frontNorthSpan - 7.5 - T)), 3);
      livFrontW = roundFt(frontNorthSpan - drawW - T, 3);
    }
    if (drawW < 7.5 || livFrontW < 7.5) return null;
    rooms.push(mkRoom(r.drawing, x0, y0, drawW, hN));
    // Split tall narrow Living main rect vertically so aspect ratio stays <= 2.15:1 (fixes 40–55×55 West G+2 9BHK +Drawing!)
    const maxLivH = roundFt(livFrontW * 2.15, 3);
    if (hN > maxLivH && hN - 1.5 - T >= 8.0) {
      const mainLivH = roundFt(Math.min(maxLivH, hN - 1.5 - T), 3);
      const wingLivH = roundFt(hN - mainLivH - T, 3);
      rooms.push(mkRoom(r.living, roundFt(x0 + drawW + T, 3), y0, livFrontW, mainLivH, { mergeGroup: 'living' }));
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(x0 + drawW + T, 3), roundFt(y0 + mainLivH + T, 3), livFrontW, wingLivH));
    } else {
      rooms.push(mkRoom(r.living, roundFt(x0 + drawW + T, 3), y0, livFrontW, hN, { mergeGroup: 'living' }));
    }
  } else {
    rooms.push(mkRoom(r.living, x0, y0, frontNorthSpan, hN, { mergeGroup: 'living' }));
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
    if (!r.bed3) {
      // On 2BHK West Spine, Living wing sits immediately West of Pooja (zero Bed 3 wall block),
      // so spanning bKit.size (6.5–7.25 ft) keeps Pooja cleanly connected without pinching < 2.75 ft arch!
      rooms.push(mkRoom(r.pooja, bKit.start, y0, bKit.size, pH));
      return true;
    }
    const pW = roundFt(clamp(4.0, 4.0, Math.min(pRng.max, bKit.size - 2.15 - T)), 3);
    const passLeftW = roundFt(bKit.size - pW - T, 3);
    if (passLeftW < 2.15) return false;
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bKit.start, y0, passLeftW, pH));
    rooms.push(mkRoom(r.pooja, roundFt(bKit.start + passLeftW + T, 3), y0, pW, pH));
    return true;
  };

  if (r.bed3) {
    // Pin Bedroom 3 FLUSH to the North exterior wall (y0) so it ALWAYS gets a real exterior window!
    // Excess depth below Bed 3 opens seamlessly into the Living Hall (no windowless box, no boxed Passage tunnel).
    const openStripMin = 3.5;
    const rawB3H = roundFt(hN - openStripMin - T, 3);
    if (rawB3H < 8.5) return null;
    let b3H = rawB3H > 14.9 ? roundFt(clamp(rawB3H - 2.65 - T, 8.5, 14.5), 3) : rawB3H;
    // On tall West Spine plots (hN >= 22.0), cap Bed 3 at 13.5 ft so Dining gets >= 8.5 ft below Bed 3!
    if (hN >= 22.0 && bKit.size < 8.5 && bBed2.size >= 10.0 && b3H > 13.5 && hN - 13.5 - T >= 8.5) {
      b3H = 13.5;
    }
    if (b3H > 14.9) return null;
    const belowB3H = roundFt(hN - b3H - T, 3);
    if (belowB3H < 3.0) return null;
    rooms.push(mkRoom(r.bed3, bBed2.start, y0, bBed2.size, b3H));
    // Expand Dining West into lower Bed 3 zone when Kitchen column <= 7.5 ft so Dining is comfortable (>= 8.5x9.5 ft)
    // and strictly smaller than Bed 2, trimming Living Hall bloat on large West-facing plots!
    const bed2Area3 = bBed2.size * hS;
    const expandDin3 = (dinH) => {
      if (bKit.size >= 8.5 || bBed2.size < 10.0 || dinH < 7.5) return 0;
      const maxByBed2 = roundFt((bed2Area3 - 12) / dinH, 3);
      const maxTotalDinW = Math.min(12.25, maxByBed2, roundFt(bKit.size + T + bBed2.size - 3.5 - T, 3));
      const leftW = roundFt(maxTotalDinW - bKit.size - T, 3);
      return leftW >= 2.75 ? leftW : 0;
    };

    if (hasPooja) {
      if (!placeSpinePooja()) return null;
      const canRearLiv = openEastH - 3.0 - T >= 6.85;
      const rawDinH3 = canRearLiv ? roundFt(clamp(openEastH - 3.0 - T, 6.85, 9.25), 3) : Math.min(openEastH, 13.5);
      const dinH3 = (canRearLiv && belowB3H >= 8.0 && rawDinH3 > belowB3H) ? belowB3H : rawDinH3;
      const midH3 = roundFt(openEastH - dinH3 - T, 3);
      const dinY3 = roundFt(y0 + hN - dinH3, 3);
      const dinLeft3 = (belowB3H >= dinH3 - 0.05) ? expandDin3(dinH3) : 0;
      const placeDinRow3 = (useY, useH) => {
        if (dinLeft3 > 0) {
          const remB2Left = roundFt(bBed2.size - dinLeft3 - T, 3);
          const dinW3 = roundFt(dinLeft3 + T + bKit.size, 3);
          const dinX3 = roundFt((bKit.start + bKit.size) - dinW3, 3);
          if (remB2Left >= 2.75) {
            const topGapH = roundFt(belowB3H - useH - T, 3);
            if (topGapH >= 1.5) {
              rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bBed2.start, roundFt(y0 + b3H + T, 3), bBed2.size, topGapH));
            }
            rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bBed2.start, useY, remB2Left, useH));
            rooms.push(mkRoom(r.dining, dinX3, useY, dinW3, useH, { mergeGroup: 'dining' }));
            return true;
          }
        }
        return false;
      };
      if (dinLeft3 > 0 && midH3 >= 3.0 && placeDinRow3(dinY3, dinH3)) {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bKit.start, roundFt(y0 + pH + T, 3), bKit.size, midH3));
      } else {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bBed2.start, roundFt(y0 + b3H + T, 3), bBed2.size, belowB3H));
        if (midH3 >= 3.0 || (midH3 >= 1.2 && !canRearLiv)) {
          rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bKit.start, roundFt(y0 + pH + T, 3), bKit.size, midH3));
          rooms.push(mkRoom(r.dining, bKit.start, dinY3, bKit.size, dinH3, { mergeGroup: 'dining' }));
        } else {
          rooms.push(mkRoom(r.dining, bKit.start, roundFt(y0 + pH + T, 3), bKit.size, openEastH, { mergeGroup: 'dining' }));
        }
      }
    } else {
      const canRearLivNoP = hN - 3.0 - T >= 6.85;
      const dinH3 = canRearLivNoP ? roundFt(clamp(hN - 3.0 - T, 6.85, 9.25), 3) : Math.min(hN, 13.5);
      const topH3 = roundFt(hN - dinH3 - T, 3);
      const dinY3 = roundFt(y0 + hN - dinH3, 3);
      const dinLeft3 = (belowB3H >= dinH3 - 0.05) ? expandDin3(dinH3) : 0;
      const remB2Left = dinLeft3 > 0 ? roundFt(bBed2.size - dinLeft3 - T, 3) : 0;
      if (dinLeft3 > 0 && remB2Left >= 2.75 && (topH3 >= 3.0 || (topH3 >= 1.2 && !canRearLivNoP))) {
        const dinW3 = roundFt(dinLeft3 + T + bKit.size, 3);
        const dinX3 = roundFt((bKit.start + bKit.size) - dinW3, 3);
        const topGapH = roundFt(belowB3H - dinH3 - T, 3);
        if (topGapH >= 1.5) {
          rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bBed2.start, roundFt(y0 + b3H + T, 3), bBed2.size, topGapH));
        }
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bBed2.start, dinY3, remB2Left, dinH3));
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bKit.start, y0, bKit.size, topH3));
        rooms.push(mkRoom(r.dining, dinX3, dinY3, dinW3, dinH3, { mergeGroup: 'dining' }));
      } else {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bBed2.start, roundFt(y0 + b3H + T, 3), bBed2.size, belowB3H));
        if (topH3 >= 3.0 || (topH3 >= 1.2 && !canRearLivNoP)) {
          rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, bKit.start, y0, bKit.size, topH3));
          rooms.push(mkRoom(r.dining, bKit.start, dinY3, bKit.size, dinH3, { mergeGroup: 'dining' }));
        } else {
          rooms.push(mkRoom(r.dining, bKit.start, y0, bKit.size, hN, { mergeGroup: 'dining' }));
        }
      }
    }
  } else {
    // 2BHK: Keep Dining strictly smaller than Bedroom 2, ONE clean rectangle touching Kitchen SE full width!
    const bed2Area = bBed2.size * hS;
    const maxDinArea = Math.max(60, bed2Area - 10);
    const dinH = roundFt(clamp(Math.min(openEastH, 11.5), 7.25, openEastH), 3);
    const maxDinWByArea = roundFt(maxDinArea / dinH, 3);
    const desiredDinW = clamp(Math.min(14.0, maxDinWByArea), bKit.size, bKit.size + T + bBed2.size);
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
  if (sW < 29.0 || W < 25.5 || (W >= 36.0 && H >= 20.5) || H < 18.0) return null;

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
  const targetDinW = roundFt(clamp(remS * 0.36, remS >= 19.5 ? 8.0 : 7.25, 8.75), 3);
  const mastW = roundFt(clamp(remS - targetDinW, 10.0, 14.5), 3);
  const dinColW = roundFt(remS - mastW, 3);
  if (dinColW < 7.25 || mastW < 10.0) return null;

  const pRng = hasPooja ? getRoomWidthRange('pooja', plotWidth) : null;
  const poojaW = hasPooja ? roundFt(clamp(4.25, 4.0, Math.min(4.75, pRng.max)), 3) : 0;

  // Comfortable full-sized attached baths (aspect <= 1.70!); leave >= 3.50 ft on Master East alcove so Master door always sits beside Att. Bath!
  const abH = roundFt(clamp(Math.max(targetBathH, 25.5 / bathSW), 4.75, Math.min(MAX_BATH_SIDE, roundFt(bathSW * MAX_BATH_ASP, 3), hS - 3.5 - T)), 3);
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

  // Cap Bedroom 2 height strictly <= 15.0 ft (using <= 14.5 ft when hN > 15.0 so Living strip >= 1.5 ft)
  // while keeping Att. Bath 2 strictly OUTSIDE NE (y >= y0 + H/3 + 0.05)!
  const useB2Cap = hN > 15.0;
  const pHCheck = hasPooja ? roundFt(clamp(4.6, 4.0, Math.min(5.0, hN - 3.25 - T)), 3) : 0;
  const topLivNeededForPooja = hasPooja ? roundFt(pHCheck + T + 2.65, 3) : 1.5;
  // ALWAYS keep Bedroom 2 flush to North exterior wall (y0) so it never loses its North window!
  const putCapStripOnTop = false;
  const b2TopStripH = putCapStripOnTop ? roundFt(Math.max(hasPooja ? topLivNeededForPooja : 1.5, hN - 14.5 - T), 3) : 0;
  const b2MainH = useB2Cap
    ? (putCapStripOnTop ? roundFt(hN - b2TopStripH - T, 3) : Math.min(14.5, roundFt(hN - 1.5 - T, 3)))
    : hN;
  const b2ExcessH = putCapStripOnTop ? b2TopStripH : roundFt(hN - b2MainH - (useB2Cap ? T : 0), 3);
  const b2StartY = putCapStripOnTop ? roundFt(y0 + b2TopStripH + T, 3) : y0;
  const finalB2H = useB2Cap ? b2MainH : hN;
  // Pin Att. Bath 2 flush at the BOTTOM of North row when capped so it NEVER creeps upward into NE 1/3!
  const b2AlcoveH = useB2Cap && !putCapStripOnTop
    ? roundFt(hN - bb2H_rear - T, 3)
    : roundFt(finalB2H - bb2H_rear - T, 3);
  if (b2AlcoveH < 3.5 || (useB2Cap && !putCapStripOnTop && b2AlcoveH > 14.9)) return null;
  const b2MainArea = b2MainW * finalB2H + bathNW_rear * Math.min(b2AlcoveH, finalB2H);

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
  pushSplitHorizontal(rooms, r.living, 'living', x0, y0, livW, hN, wIdxRef);

  if (hasPooja) {
    const pH = roundFt(clamp(4.6, 4.0, Math.min(5.0, hN - 3.25 - T)), 3);
    const livUnderPoojaH = roundFt(hN - pH - T, 3);
    if (livUnderPoojaH < 3.0) return null;
    rooms.push(mkRoom(r.pooja, poojaX, y0, poojaW, pH));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, poojaX, roundFt(y0 + pH + T, 3), poojaW, livUnderPoojaH));
  }

  // Bedroom 2 (sharing front wall with Pooja) + Att. Bath 2 tucked on OPPOSITE (East-South rear) wall above Kitchen!
  const b2BathX = roundFt(b2StartX + b2MainW + T, 3);
  const b2BathY = useB2Cap ? roundFt(y0 + hN - bb2H_rear, 3) : roundFt(y0 + b2AlcoveH + T, 3);
  if (H >= 20.5 && b2BathY < y0 + H / 3 + 0.04) return null;
  rooms.push(mkRoom(r.bed2, b2StartX, b2StartY, b2MainW, finalB2H, { mergeGroup: 'bed_2' }));
  rooms.push(mkMergedWing(r.bed2.id, 'other_bedroom', r.bed2.name, 'bed_2', 0, wIdxRef.n++, b2BathX, b2StartY, bathNW_rear, putCapStripOnTop ? roundFt(finalB2H - bb2H_rear - T, 3) : b2AlcoveH));
  rooms.push(mkRoom(r.bathBed2, b2BathX, b2BathY, bathNW_rear, bb2H_rear));
  if (useB2Cap) {
    if (putCapStripOnTop) {
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, b2StartX, y0, b2TotalW, b2TopStripH));
    } else {
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, b2StartX, roundFt(y0 + finalB2H + T, 3), b2MainW, b2ExcessH));
    }
  }

  // === SOUTH ROW ===
  rooms.push(mkRoom(r.master, sX0, yS, mastW, hS));
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, sX1, yS, bathSW, mastWingH));
  rooms.push(mkRoom(r.bathMaster, sX1, roundFt(yS + mastWingH + T, 3), bathSW, abH));

  const maxDinW_CS = roundFt(finalDinH * 2.15, 3);
  const splitDinCS = dinColW > maxDinW_CS && dinColW - 2.75 - T >= 6.5 && (placeDinStrip || mastWingH >= 2.0);
  if (splitDinCS) {
    const leftExtraW = roundFt(clamp(dinColW - Math.min(12.0, maxDinW_CS) - T, 2.75, Math.max(2.75, dinColW - 6.5 - T)), 3);
    const dinActualW = roundFt(dinColW - leftExtraW - T, 3);
    if (placeDinStrip) {
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, sX2, yS, dinColW, dinTopStripH));
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, sX2, roundFt(yS + dinTopStripH + T, 3), leftExtraW, finalDinH));
      rooms.push(mkRoom(r.dining, roundFt(sX2 + leftExtraW + T, 3), roundFt(yS + dinTopStripH + T, 3), dinActualW, finalDinH));
    } else {
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, sX2, yS, leftExtraW, hS));
      rooms.push(mkRoom(r.dining, roundFt(sX2 + leftExtraW + T, 3), yS, dinActualW, hS));
    }
  } else if (placeDinStrip) {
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
  const hN = hasPooja && H >= 20.5
    ? roundFt(clamp(H * 0.55, 11.625, 13.0), 3)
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

  const cbH = roundFt(clamp(hN - 3.25 - T, 4.25, maxBathLenFor(cBath)), 3);
  const pH1 = roundFt(hN - cbH - T, 3);
  const abH = roundFt(clamp(hS - 3.25 - T, 4.25, maxBathLenFor(cBath)), 3);
  const pH2 = roundFt(hS - abH - T, 3);
  if (pH1 < 3.0 || pH2 < 3.0) return null;

  rooms.push(mkRoom(r.bathCommon, x1c, y0, cBath, cbH));
  rooms.push(mkPassage(0, pIdxRef.n++, x1c, roundFt(y0 + cbH + T, 3), cBath, pH1));
  rooms.push(mkPassage(0, pIdxRef.n++, x1c, roundFt(y0 + hN + T, 3), cBath, pH2));
  rooms.push(mkRoom(r.bathMaster, x1c, roundFt(y0 + hN + T + pH2 + T, 3), cBath, abH));

  if (hasPooja && hN >= 11.55) {
    const pStripH = 3.0;
    const b2H = roundFt(hN - pStripH - T, 3);
    if (b2H < 8.15) return null;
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
    if (remE >= 2.75) {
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
  if (W < 26.25 || H < (r.bed3 ? 29.5 : 27.5)) return null;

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

  const isWide40to50W3 = plotWidth >= 40 && plotWidth <= 50;
  const tightW2 = !r.bed3 && H < 29.5;
  const compactWing3W = hasWing && r.bed3 && (H - wingInner.h - T < 22.0);
  const r0Min = r.bed3 ? (isWide40to50W3 ? 13.5 : (compactWing3W ? 11.75 : 12.25)) : (tightW2 ? 8.75 : (isWide40to50W3 ? 13.5 : Math.max(bed2W.min, 9.0)));
  const r0Pref = isWide40to50W3 ? 14.0 : (r.bed3 ? 13.0 : Math.max(bed2W.preferred, 10.5) + 0.5);
  const r1MinW3 = (tightW2 || compactWing3W) ? 8.5 : Math.max(livW.min, 9.75);
  const r1MaxW3 = isWide40to50W3 && H >= 33.0 ? 12.75 : 17.5;
  const r2MinW3 = tightW2 ? 9.0 : (isWide40to50W3 ? 13.5 : Math.max(mastW.min, 9.5));
  const r0CapW = 14.9;
  const r2CapW = 14.9;
  let rowHeights = null;
  if (hasWing && wingInner.h >= (isWide40to50W3 && H >= 33.0 ? 13.5 : 0)) {
    const rest = solveAxisFlex(roundFt(H - wingInner.h - T, 3), [
      { type: 'other_bedroom', min: Math.min(r0Min, r0CapW), preferred: Math.min(r0Pref, r0CapW), max: r0CapW, noBoost: true },
      { type: 'living', min: r1MinW3, preferred: hasDrawing ? drawW.preferred : Math.max(livW.preferred, 11.0), max: r1MaxW3, noBoost: isWide40to50W3 && H >= 33.0 },
    ]);
    if (rest) rowHeights = [rest[0], rest[1], wingInner.h];
  }
  if (!rowHeights) {
    rowHeights = solveAxisFlex(H, [
      { type: 'other_bedroom', min: Math.min(r0Min, r0CapW), preferred: Math.min(r0Pref, r0CapW), max: r0CapW, noBoost: true },
      { type: 'living', min: r1MinW3, preferred: hasDrawing ? drawW.preferred : Math.max(livW.preferred, 11.0), max: r1MaxW3, noBoost: isWide40to50W3 && H >= 33.0 },
      { type: 'master_bedroom', min: Math.min(r2MinW3, r2CapW), preferred: Math.min(isWide40to50W3 ? 14.0 : Math.max(mastW.preferred, 11.5), r2CapW), max: r2CapW, noBoost: true },
    ]);
    if (!rowHeights && hasWing) {
      const rest2 = solveAxisFlex(roundFt(H - wingInner.h - T, 3), [
        { type: 'other_bedroom', min: r.bed3 ? (compactWing3W ? 11.75 : 12.25) : (tightW2 ? 8.75 : Math.max(bed2W.min, 9.0)), preferred: Math.min(r0Pref, r0CapW), max: r0CapW, noBoost: true },
        { type: 'living', min: r1MinW3, preferred: hasDrawing ? drawW.preferred : Math.max(livW.preferred, 11.0), max: 17.5 },
      ]);
      if (rest2) rowHeights = [rest2[0], rest2[1], wingInner.h];
    }
  }
  if (!rowHeights) return null;
  const [r0, r1, r2] = sliceSpan(y0, H, rowHeights);

  // East rear column cR locked strictly to 6.75–7.5 ft so Kitchen depth <= 7.5 ft with ZERO waste strip!
  const cLMax = hasWing ? Math.max(9.0, roundFt(14.9 - stepFt, 2)) : 14.9;
  const cLMinW3 = Math.min(W < 27.5 ? 9.25 : 9.5, cLMax);
  const colWidths = solveAxisFlex(W, [
    { type: 'master_bedroom', min: cLMinW3, preferred: Math.min(13.5, cLMax), max: cLMax, noBoost: true },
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
  if (hasWing && roundFt(cL.size + stepFt, 3) > 14.9) return null;
  if (hasWing && Math.abs(r2.size - wingInner.h) > 0.08) return null;
  rooms.push(mkRoom(r.master, hasWing ? wingInner.x : cL.start, r2.start, roundFt(cL.size + stepFt, 3), r2.size));

  // CENTER: N=Bed3 (flush North wall, NO boxed Passage!) OR Living wing | C=Living Hall | S=Bounded Baths (<= 7.5 ft, asp <= 1.70) + Pass
  if (r.bed3) {
    const b3H = r0.size > 14.9 ? roundFt(Math.min(14.5, r0.size - 1.5 - T), 3) : r0.size;
    if (b3H < 8.5 || b3H > 14.9) return null;
    const belowB3H = roundFt(r0.size - b3H - (b3H < r0.size - 0.05 ? T : 0), 3);
    if (cC.size > 14.9 && cC.size - 14.0 - T >= 1.5) {
      const b3W = 14.0;
      const b3Rem = roundFt(cC.size - b3W - T, 3);
      rooms.push(mkRoom(r.bed3, cC.start, r0.start, b3W, b3H));
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(cC.start + b3W + T, 3), r0.start, b3Rem, r0.size));
      if (belowB3H >= 1.5) {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, roundFt(r0.start + b3H + T, 3), b3W, belowB3H));
      }
    } else {
      rooms.push(mkRoom(r.bed3, cC.start, r0.start, cC.size, b3H));
      if (belowB3H >= 1.5) {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, roundFt(r0.start + b3H + T, 3), cC.size, belowB3H));
      }
    }
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r0.start, cC.size, r0.size));
  }
  const expandDinW3 = (r1.size >= 9.0 && cC.size >= 11.5 && cR.size < 8.5)
    ? roundFt(clamp(10.5 - cR.size - T, 0, Math.min(3.75, cC.size - 7.5 - T)), 3)
    : 0;
  let mergedWideDin = false;
  if (expandDinW3 >= 2.25) {
    const livW3 = roundFt(cC.size - expandDinW3 - T, 3);
    const dinX3 = roundFt(cC.start + livW3 + T, 3);
    const dinW3 = roundFt((cR.start + cR.size) - dinX3, 3);
    if (dinW3 / r1.size <= 2.15 && r1.size / dinW3 <= 2.15) {
      rooms.push(mkRoom(r.living, cC.start, r1.start, livW3, r1.size, { mergeGroup: 'living' }));
      rooms.push(mkRoom(r.dining, dinX3, r1.start, dinW3, r1.size, { mergeGroup: 'dining' }));
      mergedWideDin = true;
    } else {
      rooms.push(mkRoom(r.living, cC.start, r1.start, cC.size, r1.size, { mergeGroup: 'living' }));
    }
  } else {
    rooms.push(mkRoom(r.living, cC.start, r1.start, cC.size, r1.size, { mergeGroup: 'living' }));
  }

  const w3Bias = getBathBiasDelta(r.bathMaster, 0) || getBathBiasDelta(r.bathCommon, 0);
  const w3CapArea = w3Bias > 0 ? 48.0 : MAX_BATH_AREA;
  const rawHw = roundFt((cC.size - T) / 2, 3);
  const maxBHByShort = rawHw > 5.75 ? 5.75 : MAX_BATH_SIDE;
  const bH = roundFt(clamp(r2.size - 3.25 - T, 4.25, Math.min(maxBHByShort, maxBathLenFor(Math.min(rawHw, MAX_BATH_SIDE), w3CapArea))), 3);
  const maxEachBath = Math.min(bH > 5.75 ? 5.75 : MAX_BATH_SIDE, maxBathLenFor(bH, w3CapArea));
  const remTopH = roundFt(r2.size - bH - T, 3);
  const splitTopLivH = remTopH >= 5.0 ? roundFt(remTopH - 3.25 - T, 3) : 0;
  const passS = splitTopLivH >= 1.5 ? 3.25 : remTopH;
  if (passS < 3.0 || rawHw < 4.25 || bH < 4.25) return null;
  if (rawHw > maxEachBath && cC.size - 2 * maxEachBath - 2 * T >= 3.5 && r.utility) {
    const bw = maxEachBath;
    const utilW = roundFt(cC.size - 2 * bw - 2 * T, 3);
    const ux = roundFt(cC.start + 2 * bw + 2 * T, 3);
    if (splitTopLivH >= 1.5) {
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r2.start, roundFt(2 * bw + T, 3), splitTopLivH));
      rooms.push(mkPassage(0, pIdxRef.n++, cC.start, roundFt(r2.start + splitTopLivH + T, 3), roundFt(2 * bw + T, 3), passS));
    } else {
      rooms.push(mkPassage(0, pIdxRef.n++, cC.start, r2.start, roundFt(2 * bw + T, 3), passS));
    }
    const bathTopY = roundFt(r2.start + remTopH + T, 3);
    rooms.push(mkRoom(r.bathMaster, cC.start, bathTopY, bw, bH));
    rooms.push(mkRoom(r.bathCommon, roundFt(cC.start + bw + T, 3), bathTopY, bw, bH));
    rooms.push(mkRoom(r.utility, ux, r2.start, utilW, r2.size));
  } else {
    if (rawHw > maxEachBath) return null;
    if (splitTopLivH >= 1.5) {
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r2.start, cC.size, splitTopLivH));
      rooms.push(mkPassage(0, pIdxRef.n++, cC.start, roundFt(r2.start + splitTopLivH + T, 3), cC.size, passS));
    } else {
      rooms.push(mkPassage(0, pIdxRef.n++, cC.start, r2.start, cC.size, passS));
    }
    const bathTopY = roundFt(r2.start + remTopH + T, 3);
    rooms.push(mkRoom(r.bathMaster, cC.start, bathTopY, rawHw, bH));
    rooms.push(mkRoom(r.bathCommon, roundFt(cC.start + rawHw + T, 3), bathTopY, roundFt(cC.size - rawHw - T, 3), bH));
  }

  // EAST REAR: NE=Pooja (seamless into Living!) | E=Dining (FULL wall to Kitchen SE!) | SE=Kitchen (<= 7.5 ft!)
  if (hasPooja) {
    placeNePoojaWithLiving(rooms, r.pooja, r.living, cR.start, r0.start, cR.size, r0.size, plotWidth, wIdxRef, 'living');
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cR.start, r0.start, cR.size, r0.size));
  }
  if (!mergedWideDin) {
    const maxDinH3W = roundFt(cR.size * 2.1, 3);
    if (r1.size > maxDinH3W && r1.size - 2.65 - T >= 6.5) {
      const dinH3W = roundFt(Math.min(maxDinH3W, r1.size - 2.65 - T), 3);
      const topLivH3W = roundFt(r1.size - dinH3W - T, 3);
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cR.start, r1.start, cR.size, topLivH3W));
      rooms.push(mkRoom(r.dining, cR.start, roundFt(r1.start + topLivH3W + T, 3), cR.size, dinH3W, { mergeGroup: 'dining' }));
    } else {
      rooms.push(mkRoom(r.dining, cR.start, r1.start, cR.size, r1.size, { mergeGroup: 'dining' }));
    }
  }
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
  if (W < 26.5 || H < 34.0) return null;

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

  const cLMax = hasWing ? Math.max(9.25, roundFt(14.9 - stepFt, 2)) : 14.9;
  const colW = solveAxisFlex(W, [
    { type: 'master_bedroom', min: W < 29.0 ? 9.25 : 9.5, preferred: Math.min(13.5, cLMax), max: cLMax, noBoost: true },
    { type: 'dining', min: 8.85, preferred: 11.5, max: 18.0 },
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
  if (hasWing && roundFt(cL.size + stepFt, 3) > 14.9) return null;
  rooms.push(mkRoom(r.master, hasWing ? wingInner.x : cL.start, r3.start, roundFt(cL.size + stepFt, 3), r3.size, { mergeGroup: 'master' }));

  if (r.bed3) {
    const b3H = r0.size > 14.9 ? roundFt(Math.min(14.5, r0.size - 1.5 - T), 3) : r0.size;
    if (b3H < 8.5 || b3H > 14.9) return null;
    const belowB3H = roundFt(r0.size - b3H - (b3H < r0.size - 0.05 ? T : 0), 3);
    if (cC.size > 14.9 && cC.size - 14.0 - T >= 1.5) {
      const b3W = roundFt(Math.min(14.5, cC.size - 1.5 - T), 3);
      const b3Rem = roundFt(cC.size - b3W - T, 3);
      rooms.push(mkRoom(r.bed3, cC.start, r0.start, b3W, b3H));
      rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, roundFt(cC.start + b3W + T, 3), r0.start, b3Rem, r0.size));
      if (belowB3H >= 1.5) {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, roundFt(r0.start + b3H + T, 3), b3W, belowB3H));
      }
    } else {
      if (cC.size > 14.9) return null;
      rooms.push(mkRoom(r.bed3, cC.start, r0.start, cC.size, b3H));
      if (belowB3H >= 1.5) {
        rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, roundFt(r0.start + b3H + T, 3), cC.size, belowB3H));
      }
    }
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r0.start, cC.size, r0.size));
  }
  rooms.push(mkRoom(r.living, cC.start, r1.start, cC.size, r1.size, { mergeGroup: 'living' }));
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r2.start, cC.size, r2.size));

  const w4Bias = getBathBiasDelta(r.bathMaster, 0) || getBathBiasDelta(r.bathCommon, 0);
  const w4CapArea = w4Bias > 0 ? 48.0 : MAX_BATH_AREA;
  const hw = roundFt((cC.size - T) / 2, 3);
  const bH = roundFt(clamp(r3.size - 3.25 - T, 4.25, Math.min(hw > 5.75 ? 5.75 : MAX_BATH_SIDE, maxBathLenFor(Math.min(hw, MAX_BATH_SIDE), w4CapArea))), 3);
  const remTopH4 = roundFt(r3.size - bH - T, 3);
  const splitTopLiv4 = remTopH4 >= 5.0 ? roundFt(remTopH4 - 3.25 - T, 3) : 0;
  const passS = splitTopLiv4 >= 1.5 ? 3.25 : remTopH4;
  if (passS < 3.0 || hw < 4.25 || hw > MAX_BATH_SIDE || bH < 4.25 || (hw > 5.75 && bH > 5.75) || Math.max(hw, bH) / Math.min(hw, bH) > 1.72) return null;
  if (splitTopLiv4 >= 1.5) {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cC.start, r3.start, cC.size, splitTopLiv4));
    rooms.push(mkPassage(0, pIdxRef.n++, cC.start, roundFt(r3.start + splitTopLiv4 + T, 3), cC.size, passS));
  } else {
    rooms.push(mkPassage(0, pIdxRef.n++, cC.start, r3.start, cC.size, passS));
  }
  const bathTopY4 = roundFt(r3.start + remTopH4 + T, 3);
  rooms.push(mkRoom(r.bathMaster, cC.start, bathTopY4, hw, bH));
  rooms.push(mkRoom(r.bathCommon, roundFt(cC.start + hw + T, 3), bathTopY4, roundFt(cC.size - hw - T, 3), bH));

  if (hasPooja) {
    placeNePoojaWithLiving(rooms, r.pooja, r.living, cR.start, r0.start, cR.size, r0.size, plotWidth, wIdxRef, 'living');
  } else {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cR.start, r0.start, cR.size, r0.size));
  }
  const b2AreaW4 = cL.size * r0.size;
  if (cR.size * (r1.size + r2.size) >= b2AreaW4) {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cR.start, r1.start, cR.size, r1.size));
  } else {
    rooms.push(mkMergedWing(r.dining.id, 'dining', r.dining.name, 'dining', 0, wIdxRef.n++, cR.start, r1.start, cR.size, r1.size));
  }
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
/* ============================================================================
 * COMPACT FRONT-LIVING BUILDERS (30x40 ft class plots, and every South plot too
 * narrow for the 3-column layout). The living hall always starts at the road side.
 * ============================================================================ */

/**
 * North / South: bedrooms and baths down the West, one straight living hall from the front
 * door to the back, and Pooja / Dining / Kitchen down the East.
 */
function buildNsFrontSpine(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, front, wingInner = null) {
  if (r.bed3 || W < 23.75 || H < (hasDrawing ? 26.0 : 21.0)) return null;
  const isSouth = front === 'south';
  const hasWing = Boolean(wingInner && Math.abs(wingInner.x - x0) <= 0.1
    && Math.abs(isSouth ? wingInner.y - (y0 + H) : wingInner.y + wingInner.h - y0) <= 0.1);
  if (wingInner && !hasWing) return null;
  const step = hasWing ? roundFt(wingInner.h, 3) : 0;

  const cLW = hasWing ? wingInner.w : roundFt(clamp(W * 0.36, 9.5, 14.0), 3);
  const rest = roundFt(W - cLW - 2 * T, 3);
  // A separate Drawing Room is at most 9 ft wide, so the East column takes the rest.
  const cRW = roundFt(clamp(hasDrawing ? Math.max(rest * 0.45, rest - 9.0) : rest * 0.45, 6.5, 14.5), 3);
  const cCW = roundFt(rest - cRW, 3);
  if (cLW < 9.0 || cLW > 14.9 || cCW < 7.7 || cCW > (hasDrawing ? 9.0 : 18.0)) return null;

  // West column: Bedroom 2 (NW) | baths + passage | Master (SW); the front one uses the wing.
  const colY = isSouth ? y0 : roundFt(y0 - step, 3);
  const colH = roundFt(H + step, 3);
  const bathRow = roundFt(clamp(Math.max(Math.min((colH - 2 * T) * 0.33, 11.0), colH - 2 * T - 28.0), 8.9, 24.0), 3);
  const beds = roundFt(colH - 2 * T - bathRow, 3);
  const masterH = roundFt(clamp(beds * 0.52, 8.5, 14.75), 3);
  const bed2H = roundFt(beds - masterH, 3);
  if (bed2H < 8.25 || bed2H > 14.9) return null;

  const rooms = [];
  const pIdxRef = { n: 1 };
  const wIdxRef = { n: 1 };
  const bathY = roundFt(colY + bed2H + T, 3);
  rooms.push(mkRoom(r.bed2, x0, colY, cLW, bed2H));
  // On long houses keep the corridor short: the surplus becomes an open bay of the living hall.
  const bathZone = bathRow > 13.0 ? roundFt(Math.min(11.5, bathRow - 1.5 - T), 3) : bathRow;
  if (bathZone < bathRow) {
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, x0, bathY, cLW, roundFt(bathRow - bathZone - T, 3)));
  }
  if (!placeWestBathsWithPassage(rooms, r, x0, roundFt(bathY + bathRow - bathZone, 3), cLW, bathZone, true, pIdxRef, 0, r.living)) return null;
  rooms.push(mkRoom(r.master, x0, roundFt(bathY + bathRow + T, 3), cLW, masterH));

  // Centre: living hall, seating at the front door end.
  const cX = roundFt(x0 + cLW + T, 3);
  const drawH = hasDrawing ? 8.75 : 0;
  const hallH = hasDrawing ? roundFt(H - drawH - T, 3) : H;
  const hallY = hasDrawing && !isSouth ? roundFt(y0 + drawH + T, 3) : y0;
  if (hasDrawing) rooms.push(mkRoom(r.drawing, cX, isSouth ? roundFt(y0 + H - drawH, 3) : y0, cCW, drawH));
  const seatH = roundFt(Math.min(cCW * 2.1, Math.max(11.0, hallH * 0.5)), 3);
  const backH = roundFt(hallH - seatH - T, 3);
  const frontY = isSouth ? roundFt(hallY + hallH - seatH, 3) : hallY;
  const backY = isSouth ? hallY : roundFt(hallY + seatH + T, 3);
  if (backH < 2.75) return null;
  rooms.push(mkRoom(r.living, cX, frontY, cCW, seatH, { mergeGroup: 'living' }));
  rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, cX, backY, cCW, backH));

  // East column: Pooja / living bay (NE) | Dining | Kitchen (SE, 7.25 ft deep).
  const eX = roundFt(cX + cCW + T, 3);
  const kitH = 7.25;
  const avail = roundFt(H - kitH - 2 * T, 3);
  const maxDinH = Math.min(12.5, roundFt(cRW * 1.9, 3));
  const topH = roundFt(Math.max(avail - maxDinH, hasPooja
    ? (avail >= 17.0 ? 8.5 : 4.5)
    : clamp(avail * 0.42, 4.5, 10.0)), 3);
  const dinH = roundFt(avail - topH, 3);
  if (dinH < 7.0 || dinH > Math.min(14.5, cRW * 2.2)) return null;
  if (hasPooja) placeNePoojaWithLiving(rooms, r.pooja, r.living, eX, y0, cRW, topH, plotWidth, wIdxRef, 'living');
  else rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, wIdxRef.n++, eX, y0, cRW, topH));
  pushSplitNsEastDiningKitchen(rooms, r, eX, cRW, {
    dinY: roundFt(y0 + topH + T, 3), dinH, kitY: roundFt(y0 + H - kitH, 3), kitH,
  }, wIdxRef, false);

  return {
    rooms,
    strategyId: isSouth ? 'S_FRONT_LIVING' : 'N_FRONT_LIVING',
    strategyLabel: `Compact ${isSouth ? 'South' : 'North'} Vastu (${hasDrawing ? 'Drawing Room' : 'Living Hall'} at the Front Door)`,
    preferredEntryRoomIds: [hasDrawing ? r.drawing.id : r.living.id],
  };
}

/** East: bedrooms on the West, living hall on the road side, kitchen in the SE corner or wing. */
function buildEastTight(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner = null) {
  if (r.bed3 || hasDrawing || W < 21.75 || W > 30.0 || H < 23.5) return null;
  const hasWing = Boolean(wingInner && Math.abs(wingInner.x - (x0 + W)) <= 0.1
    && Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1);
  if (wingInner && !hasWing) return null;

  const bathW = 4.25;
  // Without a kitchen wing the East side must hold Dining + Kitchen side by side (13.25 ft).
  const bedW = roundFt(clamp(Math.min(W * 0.36, hasWing ? 99 : W - bathW - 2 * T - 13.25), 8.25, 10.5), 3);
  const eX = roundFt(x0 + bedW + T + bathW + T, 3);
  const eastW = roundFt(x0 + W - eX, 3);
  if (eastW < 8.6) return null;

  const rooms = [];
  const bX = roundFt(x0 + bedW + T, 3);
  const topH = roundFt((H - T) / 2, 3);
  const botY = roundFt(y0 + topH + T, 3);
  const botH = roundFt(H - topH - T, 3);
  const bathH = roundFt(Math.min(maxBathLenFor(bathW), topH - 3.25 - T, botH - 3.25 - T), 3);
  if (topH > 14.9 || bathW * bathH < 24.5) return null;
  rooms.push(mkRoom(r.bed2, x0, y0, bedW, topH));
  rooms.push(mkRoom(r.bathCommon, bX, y0, bathW, bathH));
  rooms.push(mkPassage(0, 1, bX, roundFt(y0 + bathH + T, 3), bathW, roundFt(topH - bathH - T, 3)));
  rooms.push(mkRoom(r.master, x0, botY, bedW, botH));
  rooms.push(mkPassage(0, 2, bX, botY, bathW, roundFt(botH - bathH - T, 3)));
  rooms.push(mkRoom(r.bathMaster, bX, roundFt(y0 + H - bathH, 3), bathW, bathH));

  const seH = hasWing ? roundFt(wingInner.h, 3) : 9.5;
  const neH = roundFt(H - seH - T, 3);
  if (neH < 9.0) return null;
  if (hasPooja) {
    const pS = 4.25;
    const sideW = roundFt(eastW - pS - T, 3);
    const livH = roundFt(neH - pS - T, 3);
    if (sideW < 2.75 || livH < 7.5) return null;
    rooms.push(mkRoom(r.living, eX, roundFt(y0 + pS + T, 3), eastW, livH, { mergeGroup: 'living' }));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, 1, eX, y0, sideW, pS));
    rooms.push(mkRoom(r.pooja, roundFt(eX + sideW + T, 3), y0, pS, pS));
  } else {
    rooms.push(mkRoom(r.living, eX, y0, eastW, neH, { mergeGroup: 'living' }));
  }
  const seY = roundFt(y0 + neH + T, 3);
  const seW = roundFt((hasWing ? wingInner.x + wingInner.w : x0 + W) - eX, 3);
  const kitW = roundFt(clamp(seW - 7.0 - T, 6.5, 7.5), 3);
  const dinW = roundFt(seW - kitW - T, 3);
  if (dinW < 6.35) return null;
  rooms.push(mkRoom(r.dining, eX, seY, dinW, seH));
  rooms.push(mkRoom(r.kitchen, roundFt(eX + dinW + T, 3), seY, kitW, seH));

  return {
    rooms,
    strategyId: 'E_TIGHT',
    strategyLabel: 'Compact East Vastu (Living Hall at the Front Door)',
    preferredEntryRoomIds: [r.living.id],
  };
}

/**
 * West: living hall (NW) on the road side with Bedroom 2 behind it, a bath strip across the
 * middle, and Master (SW) | Dining | Kitchen (SE) along the South.
 */
function buildWestTight(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner = null) {
  if (r.bed3 || hasDrawing || W < 21.75 || W > 31.0 || H < 23.5 || H > 32.0) return null;
  const hasWing = Boolean(wingInner && Math.abs((wingInner.x + wingInner.w) - x0) <= 0.1
    && Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1);
  if (wingInner && !hasWing) return null;
  const sX = hasWing ? wingInner.x : x0;
  const endX = roundFt(x0 + W, 3);
  const sW = roundFt(endX - sX, 3);
  if (sW < 26.5) return null;

  const southH = hasWing ? roundFt(wingInner.h, 3) : roundFt(clamp(H * 0.4, 9.25, 12.5), 3);
  const northAll = roundFt(H - southH - T, 3);
  const bathH = roundFt(clamp(northAll - T - 9.5, 5.0, 5.25), 3);
  const livH = roundFt(northAll - bathH - T, 3);
  if (livH < 8.25 || livH > 14.5) return null;
  const midY = roundFt(y0 + livH + T, 3);
  const southY = roundFt(y0 + H - southH, 3);

  const kitW = roundFt(clamp(sW - 20.0, 6.5, 7.25), 3);
  const mastW = roundFt(clamp(sW - kitW - 2 * T - 7.25, 10.0, 14.5), 3);
  const dinW = roundFt(sW - kitW - mastW - 2 * T, 3);
  const rooms = [];
  rooms.push(mkRoom(r.master, sX, southY, mastW, southH));
  rooms.push(mkRoom(r.dining, roundFt(sX + mastW + T, 3), southY, dinW, southH));
  rooms.push(mkRoom(r.kitchen, roundFt(endX - kitW, 3), southY, kitW, southH));

  const mBathW = roundFt(clamp(26.5 / bathH, 5.1, 6.1), 3);
  const cBathW = roundFt(clamp(24.7 / bathH, 4.7, Math.max(4.7, kitW)), 3);
  const cBathX = roundFt(endX - cBathW, 3);
  const passX = roundFt(x0 + mBathW + T, 3);
  const passW = roundFt(cBathX - T - passX, 3);
  if (roundFt(sX + mastW, 3) - x0 < 3.0 || passW < 3.5) return null;
  rooms.push(mkRoom(r.bathMaster, x0, midY, mBathW, bathH));
  rooms.push(mkPassage(0, 1, passX, midY, passW, bathH));
  rooms.push(mkRoom(r.bathCommon, cBathX, midY, cBathW, bathH));

  // Bedroom 2 stays narrow enough for the 4 ft Pooja beside it to fall in the North-East quarter.
  const bed2W = roundFt(clamp(Math.min(W * 0.42, hasPooja ? W / 2 - 2.0 - T - 0.05 : 99), Math.max(8.4, cBathW + T + 2.95), 12.0), 3);
  const frontW = roundFt(W - bed2W - T, 3);
  rooms.push(mkRoom(r.bed2, roundFt(endX - bed2W, 3), y0, bed2W, livH));
  if (hasPooja) {
    const pS = 4.0;
    const livW = roundFt(frontW - pS - T, 3);
    if (livW < 6.4) return null;
    rooms.push(mkRoom(r.living, x0, y0, livW, livH, { mergeGroup: 'living' }));
    rooms.push(mkRoom(r.pooja, roundFt(x0 + livW + T, 3), y0, pS, pS));
    rooms.push(mkMergedWing(r.living.id, 'living', r.living.name, 'living', 0, 1, roundFt(x0 + livW + T, 3), roundFt(y0 + pS + T, 3), pS, roundFt(livH - pS - T, 3)));
  } else {
    rooms.push(mkRoom(r.living, x0, y0, frontW, livH, { mergeGroup: 'living' }));
  }

  return {
    rooms,
    strategyId: 'W_TIGHT',
    strategyLabel: 'Compact West Vastu (Living Hall at the Front Door)',
    preferredEntryRoomIds: [r.living.id],
  };
}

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
    else if (strategyId === 'N_FRONT_LIVING') built = buildNsFrontSpine(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, 'north', wingInner);
    else if (strategyId === 'N_2COL_COMPACT') built = buildNorth2Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
  } else if (facing === 'south') {
    if (strategyId === 'S_REF_EAST_ENTRY') built = buildSouthRefEastEntry(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
    else if (strategyId === 'S_4COL_GRAND') built = buildSouth4Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
    else if (strategyId === 'S_3COL_VASTU') built = buildSouth3Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, false, wingInner);
    else if (strategyId === 'S_3COL_ALT') built = buildSouth3Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, true, wingInner);
    else if (strategyId === 'S_FRONT_LIVING') built = buildNsFrontSpine(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, 'south', wingInner);
    else if (strategyId === 'S_2COL_COMPACT') built = buildSouth2Col(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
  } else if (facing === 'east') {
    if (strategyId === 'E_4ROW_GRAND') built = buildEast4Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
    else if (strategyId === 'E_3ROW_VASTU') built = buildEast3Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, false, wingInner);
    else if (strategyId === 'E_3ROW_ALT') built = buildEast3Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, true, wingInner);
    else if (strategyId === 'E_SPINE_3BHK') built = buildEastSpine3Bhk(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
    else if (strategyId === 'E_TIGHT') built = buildEastTight(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
    else if (strategyId === 'E_2ROW_COMPACT') built = buildEast2Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
  } else if (facing === 'west') {
    if (strategyId === 'W_SPINE_VASTU') built = buildWestSpine(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
    else if (strategyId === 'W_COMPACT_SPINE') built = buildWestCompactSpine(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
    else if (strategyId === 'W_4ROW_GRAND') built = buildWest4Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
    else if (strategyId === 'W_3ROW_VASTU') built = buildWest3Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, false, wingInner);
    else if (strategyId === 'W_3ROW_ALT') built = buildWest3Row(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, true, wingInner);
    else if (strategyId === 'W_TIGHT') built = buildWestTight(r, x0, y0, W, H, plotWidth, hasPooja, hasDrawing, wingInner);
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

  const frontSlab = geom.frontCeilingSlab || null;
  // Every ceiling slab runs forward to the porch line, so each upper floor has the same front terrace.
  const frontTerraceRects = (fIdx >= 1 && frontSlab?.clearTerraceRects?.length)
    ? frontSlab.clearTerraceRects
    : [];
  const hasFrontSlabTerrace = frontTerraceRects.length > 0 && externalStair.positionLabel === 'front';

  const pushEastWingTerrace = () => {
    if (!wingInner) return;
    const adjTer = rooms.find((rm) => rm.type === 'open_terrace' && Math.abs((rm.x + rm.w) - wingInner.x) <= 0.1
      && rm.y >= wingInner.y - 0.1 && rm.y + rm.h <= wingInner.y + wingInner.h + 0.1 && rm.h >= wingInner.h * 0.8);
    if (adjTer && wingInner.w - T < 1.25) {
      adjTer.w = roundFt(adjTer.w + wingInner.w, 3);
      adjTer.areaSqFt = roundFt(adjTer.w * adjTer.h, 2);
    } else if (wingInner.w - T >= 1.25) {
      rooms.push(mkTerrace(fIdx, tIdx++, roundFt(wingInner.x + T, 3), wingInner.y, roundFt(wingInner.w - T, 3), wingInner.h, 'Open Terrace'));
    }
  };

  const pushFrontSlabTerraces = () => {
    if (frontTerraceRects.length === 0) return;
    for (const rct of frontTerraceRects) {
      const tr = mkTerrace(fIdx, tIdx++, rct.x, rct.y, rct.w, rct.h, 'Open Terrace');
      tr.isExtension = true;
      tr.isFrontSlabTerrace = true;
      rooms.push(tr);
    }
  };

  const frontTerraceOverlap = (wallSide, s0, s1) => {
    let best = 0;
    for (const rct of frontTerraceRects) {
      if (wallSide === 'north') {
        if (Math.abs((rct.y + rct.h) - y0) <= EXT + 0.2) {
          best = Math.max(best, overlap1D(s0, s1, rct.x, rct.x + rct.w));
        }
      } else if (wallSide === 'south') {
        if (Math.abs(rct.y - (y0 + H)) <= EXT + 0.2) {
          best = Math.max(best, overlap1D(s0, s1, rct.x, rct.x + rct.w));
        }
      } else if (wallSide === 'west') {
        if (Math.abs((rct.x + rct.w) - x0) <= EXT + 0.2) {
          best = Math.max(best, overlap1D(s0, s1, rct.y, rct.y + rct.h));
        }
      } else if (wallSide === 'east') {
        if (Math.abs(rct.x - (x0 + W)) <= EXT + 0.2) {
          best = Math.max(best, overlap1D(s0, s1, rct.y, rct.y + rct.h));
        }
      }
    }
    return best;
  };

  const isNS = side === 'north' || side === 'south';
  const wingOnWestCol = Boolean(wingInner && isNS && Math.abs(wingInner.x - x0) <= 0.1);

  // Compact upper-floor fallback (W < 28, H >= 27, rectangular or North/South West-column L-wing):
  // Keep beds[0] SW, beds[1] NW, Family Lounge strictly in N/E, Open Terrace in SE.
  if (W < 28.0 && H >= 27.0 && (!wingInner || wingOnWestCol) && !(side === 'west' && beds.length >= 2 && W >= 26.5 && H >= 27.5)) {
    const maxWLFor3South = (!wingOnWestCol && side === 'south' && beds.length >= 3)
      ? Math.max(9.5, roundFt(W - 8.5 - (hasFrontSlabTerrace ? 2.85 : 2.75) - 2 * T, 3))
      : 14.5;
    const wL = wingOnWestCol
      ? roundFt(wingInner.w, 3)
      : roundFt(clamp(Math.min(W * 0.52, maxWLFor3South), 9.5, maxWLFor3South), 3);
    const wR = roundFt(W - wL - T, 3);
    const xR = roundFt(x0 + wL + T, 3);
    if (wL < 9.5 || wL > 15.0 || wR < 8.5) return null;

    if (beds.length === 1) {
      // North: Family Lounge (N/NE); South: [Entry Terrace on F2 South stair] + beds[0] (SW <= 14.5) + Att. Bath + Open Terrace (SE)
      const f1FrontReady1 = hasFrontSlabTerrace;
      const botStrip1 = (side === 'south' && !f1FrontReady1) ? (wingOnWestCol && wingInner.h >= 1.5 ? 2.75 : 3.25) : 0;
      const wingSouthStep1 = (f1FrontReady1 && side === 'south' && wingOnWestCol) ? wingInner.h : 0;
      const maxRealBot1 = Math.max(9.25, roundFt(14.5 - wingSouthStep1, 3));
      const realBotH1 = roundFt(clamp(H * 0.44, Math.min(10.0, maxRealBot1), maxRealBot1), 3);
      const botH1 = botStrip1 > 0 ? roundFt(realBotH1 + botStrip1 + T, 3) : realBotH1;
      const topH1 = roundFt(H - botH1 - T, 3);
      const topY1 = y0;
      const botY1 = roundFt(y0 + topH1 + T, 3);
      if (topH1 < 11.5 || botH1 + wingSouthStep1 < 10.5 || realBotH1 < 9.25 || realBotH1 + wingSouthStep1 > 14.9) return null;

      if (wingOnWestCol && side === 'north') {
        if (f1FrontReady1) {
          rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, wingInner.x, wingInner.y, wingInner.w, roundFt(wingInner.h - T, 3)));
        } else {
          rooms.push(mkTerrace(fIdx, tIdx++, wingInner.x, wingInner.y, wingInner.w, wingInner.h, 'Entry Balcony'));
          rooms[rooms.length - 1].mergeGroup = 'entry_balcony';
        }
      }
      if (topH1 > roundFt(W * 2.15, 3) || topH1 > 19.0) {
        const livH1 = roundFt(clamp(topH1 * 0.5, 11.5, Math.min(18.0, roundFt(W * 2.15, 3))), 3);
        const wingLivH1 = roundFt(topH1 - livH1 - T, 3);
        if (wingLivH1 >= 2.65) {
          rooms.push(mkRoom(loungeReq, x0, topY1, W, livH1, { mergeGroup: 'lounge' }));
          rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, x0, roundFt(topY1 + livH1 + T, 3), W, wingLivH1));
        } else {
          rooms.push(mkRoom(loungeReq, x0, topY1, W, topH1, { mergeGroup: 'lounge' }));
        }
      } else {
        rooms.push(mkRoom(loungeReq, x0, topY1, W, topH1, { mergeGroup: 'lounge' }));
      }

      const abBias1 = getBathBiasDelta(attBath, fIdx);
      const abCapA1 = abBias1 > 0 ? 48.0 : MAX_BATH_AREA;
      const minSouthTer1 = (side === 'south' && f1FrontReady1) ? 3.25 : 2.0;
      const bW = wingSouthStep1 > 0
        ? roundFt(Math.min(14.5, wingInner.w), 3)
        : roundFt(clamp(W * 0.46, 9.0, Math.min(14.5, W - 4.25 - (side === 'south' ? minSouthTer1 + T : 0) - T)), 3);
      const abMaxW = Math.min(5.75, roundFt(W - bW - T - (W >= 18.5 ? minSouthTer1 + T : 0), 3));
      const abW = roundFt(clamp(4.75 + abBias1, 4.25, Math.max(4.25, abMaxW)), 3);
      const maxAbH1 = Math.min(maxBathLenFor(abW, abCapA1), realBotH1 > MAX_BATH_SIDE ? roundFt(realBotH1 - 1.5 - T, 3) : realBotH1);
      const abH = roundFt(clamp(Math.min(realBotH1, MAX_BATH_SIDE), 4.25, Math.max(4.25, maxAbH1)), 3);
      const abX = roundFt(x0 + bW + T, 3);
      const remTerW = roundFt(W - bW - abW - 2 * T, 3);
      if (side === 'south' && remTerW < minSouthTer1) return null;

      rooms.push(mkRoom(beds[0], x0, botY1, bW, roundFt(realBotH1 + wingSouthStep1, 3)));
      if (realBotH1 - abH - T >= 1.5) {
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, abX, botY1, abW, roundFt(realBotH1 - abH - T, 3)));
        rooms.push(mkRoom(attBath, abX, roundFt(botY1 + realBotH1 - abH, 3), abW, abH));
      } else {
        const fitAbW = realBotH1 > 5.75 ? Math.min(abW, 5.75) : abW;
        const fitAbH = Math.min(realBotH1, maxBathLenFor(fitAbW, abCapA1));
        rooms.push(mkRoom(attBath, abX, botY1, Math.min(fitAbW, roundFt(abCapA1 / fitAbH, 3)), fitAbH));
      }
      if (remTerW >= 2.0) {
        rooms.push(mkTerrace(fIdx, tIdx++, roundFt(abX + abW + T, 3), botY1, remTerW, realBotH1));
      }
      if (botStrip1 > 0) {
        rooms.push(mkTerrace(fIdx, tIdx++, x0, roundFt(botY1 + realBotH1 + T, 3), W, botStrip1, 'Open Terrace'));
        if (wingOnWestCol) {
          rooms.push(mkTerrace(fIdx, tIdx++, wingInner.x, wingInner.y, wingInner.w, wingInner.h, 'Open Terrace'));
        }
      }
      pushFrontSlabTerraces();
      labelTerraceComponents(rooms, stairEdge, externalStair);
      return { floorIndex: fIdx, floorName: floorReq.floorName, rooms };
    }

    // 2–3 beds on compact width: NW=beds[1], SW=beds[0], W mid baths, NE=Family Lounge, SE=Open Terrace/beds[2]
    const stairAtTopLeft = side === 'north' && (wingOnWestCol || (overlap1D(x0, x0 + wL, stairEdge.start, stairEdge.end) >= 2.6 && overlap1D(xR, xR + wR, stairEdge.start, stairEdge.end) < 2.6));
    const stairAtBotLeft = side === 'south' && (wingOnWestCol || (overlap1D(x0, x0 + wL, stairEdge.start, stairEdge.end) >= 2.6 && overlap1D(xR, xR + wR, stairEdge.start, stairEdge.end) < 2.6));
    const f1NorthHitsLoungeC = hasFrontSlabTerrace && side === 'north' && frontTerraceOverlap('north', xR, xR + wR) >= 2.8;
    const f1SouthHitsFrontC = hasFrontSlabTerrace && side === 'south';
    const topStrip = (stairAtTopLeft && !f1NorthHitsLoungeC) ? (wingOnWestCol && wingInner.h >= 2.0 ? 2.75 : 3.0) : 0;
    const botStrip = (stairAtBotLeft && !f1SouthHitsFrontC) ? (wingOnWestCol && wingInner.h >= 2.0 ? 2.75 : 3.0) : 0;
    const northWingStepC = (wingOnWestCol && side === 'north' && topStrip === 0) ? wingInner.h : 0;
    const southWingStepC = (wingOnWestCol && side === 'south' && botStrip === 0) ? wingInner.h : 0;

    const cBiasTop = getBathBiasDelta(comBath, fIdx);
    const cBiasBot = getBathBiasDelta(attBath, fIdx);
    const cCapTop = cBiasTop > 0 ? 48.0 : MAX_BATH_AREA;
    const cCapBot = cBiasBot > 0 ? 48.0 : MAX_BATH_AREA;
    const minBedSideC = wL >= 10.25 ? 8.0 : 8.4;
    const minBathSideC = 4.25;
    const maxBathHtC = MAX_BATH_SIDE;
    const minBotNeed = Math.max(minBedSideC - southWingStepC, 6.5) + minBathSideC + T + (botStrip > 0 ? botStrip + T : 0);
    const maxTopH = topStrip > 0 ? Math.min(26.0, roundFt(H - minBotNeed - T, 3)) : 22.875;
    const minTopH = topStrip > 0 ? Math.min(maxTopH, 16.25) : 12.75;
    const prefTopH = H > 34.0 ? roundFt((H - T) * 0.50, 3) : Math.max(H * 0.48, topStrip > 0 ? 16.5 : 0);
    const topH = roundFt(clamp(prefTopH, minTopH, Math.max(minTopH, maxTopH)), 3);
    const botH = roundFt(H - topH - T, 3);
    const topY = y0;
    const botY = roundFt(y0 + topH + T, 3);
    if (botH < minBotNeed || maxTopH < Math.max(minBedSideC - northWingStepC, 6.5) + minBathSideC + T) return null;

    const availTopRoomH = roundFt(topH - (topStrip > 0 ? topStrip + T : 0), 3);
    const b2CapH = Math.max(8.0, roundFt(14.5 - northWingStepC, 3));
    const desiredBH = availTopRoomH - b2CapH - T > 4.75 ? availTopRoomH - b2CapH - T : 4.75;
    const bH = roundFt(clamp(desiredBH, minBathSideC, Math.min(maxBathHtC, availTopRoomH - Math.max(6.5, minBedSideC - northWingStepC) - T)), 3);
    const b2H = roundFt(availTopRoomH - bH - T, 3);
    const cbMaxW = Math.min(bH > 5.75 ? 5.75 : MAX_BATH_SIDE, maxBathLenFor(bH, cCapTop), roundFt(wL - 3.25 - T, 3));
    const cbW = roundFt(clamp((bH > 5.75 ? 5.35 : 7.0) + cBiasTop, 4.25, Math.max(4.25, cbMaxW)), 3);
    if (bH < minBathSideC || b2H + northWingStepC < minBedSideC || b2H + northWingStepC > 14.9 || cbW < 4.25 || wL - cbW - T < 3.25 || (comBath && cbW * bH < 24.5) || Math.max(cbW, bH) / Math.min(cbW, bH) > 1.72) return null;
    const cbPassX = roundFt(x0 + cbW + T, 3);
    const cbPassW = roundFt(wL - cbW - T, 3);
    const b2Y = topStrip > 0 ? roundFt(topY + topStrip + T, 3) : (northWingStepC > 0 ? wingInner.y : topY);
    if (topStrip > 0) {
      const entryY = wingOnWestCol && side === 'north' ? wingInner.y : topY;
      const entryH = roundFt(topStrip + (wingOnWestCol && side === 'north' ? wingInner.h : 0), 3);
      rooms.push(mkTerrace(fIdx, tIdx++, x0, entryY, wL, entryH, 'Entry Balcony'));
      rooms[rooms.length - 1].mergeGroup = 'entry_balcony';
    }
    rooms.push(mkRoom(beds[1], x0, b2Y, wL, roundFt(b2H + northWingStepC, 3)));
    const topBathY = topStrip > 0 ? roundFt(b2Y + b2H + T, 3) : roundFt(topY + b2H + T, 3);
    if (comBath) {
      rooms.push(mkRoom(comBath, x0, topBathY, cbW, bH));
      rooms.push(mkPassage(fIdx, pIdxRef.n++, cbPassX, topBathY, cbPassW, bH));
    } else {
      rooms.push(mkPassage(fIdx, pIdxRef.n++, x0, topBathY, wL, bH));
    }

    const availBotRoomH = roundFt(botH - (botStrip > 0 ? botStrip + T : 0), 3);
    const mCapH = Math.max(8.0, roundFt(14.5 - southWingStepC, 3));
    const desiredAbH = availBotRoomH - mCapH - T > 4.75 ? availBotRoomH - mCapH - T : 4.75;
    const abH = roundFt(clamp(desiredAbH, minBathSideC, Math.min(maxBathHtC, availBotRoomH - Math.max(6.5, minBedSideC - southWingStepC) - T)), 3);
    const mH = roundFt(availBotRoomH - abH - T, 3);
    const abMaxW = Math.min(abH > 5.75 ? 5.75 : MAX_BATH_SIDE, maxBathLenFor(abH, cCapBot), roundFt(wL - 3.25 - T, 3));
    const abW = roundFt(clamp((abH > 5.75 ? 5.35 : 7.0) + cBiasBot, 4.25, Math.max(4.25, abMaxW)), 3);
    const abPassX = roundFt(x0 + abW + T, 3);
    const abPassW = roundFt(wL - abW - T, 3);
    if (abH < minBathSideC || mH + southWingStepC < minBedSideC || mH + southWingStepC > 14.9 || abW < 4.25 || abPassW < 3.25 || abW * abH < 24.5 || Math.max(abW, abH) / Math.min(abW, abH) > 1.72) return null;
    // Align bottom Passage flush with top Passage so BOTH connect directly to Family Lounge (zero ISOLATED_ROOM!)
    rooms.push(mkRoom(attBath, x0, botY, abW, abH));
    rooms.push(mkPassage(fIdx, pIdxRef.n++, abPassX, botY, abPassW, abH));
    rooms.push(mkRoom(beds[0], x0, roundFt(botY + abH + T, 3), wL, roundFt(mH + southWingStepC, 3)));
    if (botStrip > 0) {
      const entryH = roundFt(botStrip + (wingOnWestCol && side === 'south' ? wingInner.h : 0), 3);
      rooms.push(mkTerrace(fIdx, tIdx++, x0, roundFt(botY + abH + T + mH + T, 3), wL, entryH, 'Entry Balcony'));
      rooms[rooms.length - 1].mergeGroup = 'entry_balcony';
    }

    const maxLivTopH = roundFt(wR * 2.15, 3);
    if (topH > maxLivTopH && topH - 2.65 - T >= 8.5) {
      const livH_c = roundFt(Math.min(maxLivTopH, topH - 2.65 - T), 3);
      rooms.push(mkRoom(loungeReq, xR, topY, wR, livH_c, { mergeGroup: 'lounge' }));
      rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, xR, roundFt(topY + livH_c + T, 3), wR, roundFt(topH - livH_c - T, 3)));
    } else {
      rooms.push(mkRoom(loungeReq, xR, topY, wR, topH, { mergeGroup: 'lounge' }));
    }
    if (beds.length >= 3) {
      const needSouthLoungeCorridor = f1SouthHitsFrontC && wR - 2.85 - T >= 8.5;
      const needSouthCorridor = !needSouthLoungeCorridor && ((stairAtBotLeft && botStrip > 0) || (botH > 14.9 && wR - 2.75 - T >= 8.5));
      const corridorW = needSouthLoungeCorridor
        ? roundFt(Math.min(3.15, wR - 8.5 - T), 3)
        : (needSouthCorridor ? 2.75 : 0);
      const bedBoxX = corridorW > 0 ? roundFt(xR + corridorW + T, 3) : xR;
      const bedBoxW = corridorW > 0 ? roundFt(wR - corridorW - T, 3) : wR;
      if (needSouthLoungeCorridor) {
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, xR, botY, corridorW, botH));
      } else if (corridorW > 0) {
        rooms.push(mkTerrace(fIdx, tIdx++, xR, botY, corridorW, botH, 'Open Terrace'));
      }
      const b2w = bedBoxW > 14.9 ? roundFt(Math.min(14.5, bedBoxW - 1.5 - T), 3) : bedBoxW;
      const b2h = botH > 14.9 ? roundFt(Math.min(14.5, botH - 1.5 - T), 3) : botH;
      if (b2w < 8.5 || b2h < 8.5) return null;
      let bedBoxY = botY;
      if (b2h < botH && corridorW === 0) {
        const remH = roundFt(botH - b2h - T, 3);
        if (abH - remH - T < 2.65) return null;
        rooms.push(mkTerrace(fIdx, tIdx++, bedBoxX, botY, b2w, remH));
        bedBoxY = roundFt(botY + remH + T, 3);
      } else if (b2h < botH) {
        rooms.push(mkTerrace(fIdx, tIdx++, bedBoxX, roundFt(botY + b2h + T, 3), b2w, roundFt(botH - b2h - T, 3)));
      }
      if (b2w < bedBoxW) {
        rooms.push(mkTerrace(fIdx, tIdx++, roundFt(bedBoxX + b2w + T, 3), botY, roundFt(bedBoxW - b2w - T, 3), botH));
      }
      rooms.push(mkRoom(beds[2], bedBoxX, bedBoxY, b2w, b2h));
    } else {
      rooms.push(mkTerrace(fIdx, tIdx++, xR, botY, wR, botH));
    }
    pushFrontSlabTerraces();
    labelTerraceComponents(rooms, stairEdge, externalStair);
    return { floorIndex: fIdx, floorName: floorReq.floorName, rooms };
  }

  // Narrow East-West 2-row upper-floor branch (e.g. 25×44, 28×48, 30×50, 30×55, 32×50 West/East G+1/G+2!)
  // where H < 27.5 ft but W >= 27.5 ft. Strictly keeps beds[0] SW, beds[1] NW, Family Lounge N/C,
  // zero NE baths, unified Open Terrace, and unobstructed arrival (never straight into a bedroom!).
  if (H < 27.5 && W >= 27.5) {
    const wingOnSouth = Boolean(wingInner && side === 'west' && Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1);
    const wingOnEast = Boolean(wingInner && side === 'east' && Math.abs(wingInner.x - (x0 + W)) <= 0.1 && Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1);
    if (wingInner && !wingOnSouth && !wingOnEast) return null;
    if (wingOnEast && beds.length >= 3) return null;

    const hS = (wingOnSouth || wingOnEast) ? roundFt(wingInner.h, 3) : roundFt(clamp(H * 0.48, 9.0, H > 26.5 ? 13.5 : 12.0), 3);
    const hN = roundFt(H - hS - T, 3);
    if (hS < 9.0 || hN < 9.0) return null;
    const yS = roundFt(y0 + hN + T, 3);
    const isWest = side === 'west';
    const stairHitsNwOnly = isWest && overlap1D(y0, y0 + H * 0.5, stairEdge.start, stairEdge.end) >= 2.0 && overlap1D(y0 + H * 0.5, y0 + H, stairEdge.start, stairEdge.end) < 2.0;

    if (beds.length === 1) {
      // North row: Family Lounge (N/NW, centroid strictly in N!) + Open Terrace (NE)
      // South row: [Entry Balcony on F2 West] + beds[0] (SW) + Att. Bath (S, 0% NE) + Open Terrace (SE -> unified with NE!)
      const f1WestTerrace1 = isWest && hasFrontSlabTerrace && frontTerraceOverlap('west', y0, y0 + hN) >= 2.8;
      const needSwEntryBalcony = isWest && !stairHitsNwOnly && !f1WestTerrace1;
      const eStrip = needSwEntryBalcony ? 3.25 : 0;
      const wingWestStep1 = (wingOnSouth && !needSwEntryBalcony) ? wingInner.w : 0;
      const maxB0W1 = Math.max(8.0, roundFt(14.5 - wingWestStep1, 3));
      const b0W = wingWestStep1 > 0
        ? roundFt(clamp(W * 0.34 - wingWestStep1, 7.5, Math.min(maxB0W1, 13.5 - wingWestStep1)), 3)
        : roundFt(clamp(W * 0.34, 9.0, 13.5), 3);
      const n1Bias = getBathBiasDelta(attBath, fIdx);
      const n1CapA = n1Bias > 0 ? 48.0 : MAX_BATH_AREA;
      const abW = roundFt(clamp(4.75 + n1Bias, 4.25, 5.75), 3);
      const southUsed = roundFt((needSwEntryBalcony ? eStrip + T : 0) + b0W + T + abW, 3);
      const targetLivW = roundFt(clamp(Math.max(W * 0.68, southUsed), southUsed, W - 4.5 - T), 3);
      const terWN = roundFt(W - targetLivW - T, 3);
      const terWS = roundFt(W - southUsed - T, 3);
      if (terWN < 4.5 || terWS < 4.5) return null;

      const abEnd = roundFt(x0 + southUsed, 3);
      const maxAbH_n1 = Math.min(maxBathLenFor(abW, n1CapA), hS > MAX_BATH_SIDE ? roundFt(hS - 1.5 - T, 3) : hS);
      const abH = roundFt(clamp(Math.min(hS, MAX_BATH_SIDE), 4.25, Math.max(4.25, maxAbH_n1)), 3);
      const abTop = roundFt(yS + hS - abH, 3);
      const b0X = needSwEntryBalcony ? roundFt(x0 + eStrip + T, 3) : (wingWestStep1 > 0 ? wingInner.x : x0);
      const b0TotalW = roundFt(b0W + wingWestStep1, 3);
      if (b0TotalW > 14.9) return null;
      const b0Cx = b0X + b0TotalW / 2;
      if (b0Cx >= x0 + W * (2 / 3) - 0.1) return null;
      if ((x0 + targetLivW / 2) <= x0 + W / 3 + 0.05) return null;

      pushSplitHorizontal(rooms, loungeReq, 'lounge', x0, y0, targetLivW, hN, wIdxRef, 8.5);
      rooms.push(mkTerrace(fIdx, tIdx++, roundFt(x0 + targetLivW + T, 3), y0, terWN, hN, 'Open Terrace'));

      if (needSwEntryBalcony) {
        const ebX = wingOnSouth ? wingInner.x : x0;
        const ebW = roundFt((wingOnSouth ? wingInner.w : 0) + eStrip, 3);
        rooms.push(mkTerrace(fIdx, tIdx++, ebX, yS, ebW, hS, 'Entry Balcony'));
        rooms[rooms.length - 1].mergeGroup = 'entry_balcony';
      }
      rooms.push(mkRoom(beds[0], b0X, yS, b0TotalW, hS));
      const abX = roundFt(x0 + (needSwEntryBalcony ? eStrip + T : 0) + b0W + T, 3);
      const abStrip = roundFt(hS - abH - T, 3); // rounded: 1.4999 must still count as the 1.5 ft strip
      if (abStrip >= 1.5) {
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, abX, yS, abW, abStrip));
      }
      rooms.push(mkRoom(attBath, abX, abTop, abW, abStrip >= 1.5 ? abH : Math.min(hS, MAX_BATH_SIDE)));
      rooms.push(mkTerrace(fIdx, tIdx++, roundFt(abEnd + T, 3), yS, terWS, hS, 'Open Terrace'));
      if (wingOnEast) {
        pushEastWingTerrace();
      }

      // Optional common bath omitted on ultra-narrow 1-bed upper floor unless explicitly required (it's optional!)
      if (comBath?.required) return null;
      pushFrontSlabTerraces();
      labelTerraceComponents(rooms, stairEdge, externalStair);
      return { floorIndex: fIdx, floorName: floorReq.floorName, rooms };
    }

    // 2–3 beds on narrow H < 27.5 && W >= 27.5:
    // North row: beds[1] (NW) | Family Lounge (N/C) | Open Terrace (NE)
    // Mid spine (on West-facing when nH >= 8.6): seamless 3.0–3.5 ft Family Lounge strip linking Front Open Terrace / Entry Balcony -> Lounge & baths!
    // South row: [Entry Balcony on F2 W] | beds[0] (SW) | Att. Bath + Com. Bath (S, 0% NE) | [beds[2] SE or Open Terrace SE]
    const groupTwoSouthNarrow = isWest && beds.length === 2 && Boolean(attBath && attBath2);
    const useMidHall = isWest && (wingOnSouth ? (H - wingInner.h - 3.0 - 2 * T >= 8.6) : H >= 22.0);
    let midH = useMidHall ? 3.0 : 0;
    let nH = useMidHall
      ? (wingOnSouth ? roundFt(H - wingInner.h - midH - 2 * T, 3) : roundFt((H - midH - 2 * T) * 0.50, 3))
      : hN;
    let sH = useMidHall
      ? (wingOnSouth ? roundFt(wingInner.h, 3) : roundFt(H - nH - midH - 2 * T, 3))
      : hS;
    if (isWest && hasFrontSlabTerrace && !groupTwoSouthNarrow && useMidHall && !wingOnSouth) {
      // Shift midY slightly North on F1 when needed so Front Open Terrace connects straight into midY Family Lounge (>= 2.85 ft)!
      const stairTopY = externalStair.rect.y;
      const curMidY = y0 + nH + T;
      if (frontTerraceOverlap('west', curMidY, curMidY + midH) < 2.85) {
        const maxNH = roundFt(stairTopY - 3.0 - T - y0, 3);
        const tryMidH = 3.25;
        const trySH = roundFt(H - Math.max(8.6, maxNH) - tryMidH - 2 * T, 3);
        if (maxNH >= 8.6 && trySH >= 8.5) {
          nH = roundFt(Math.min(maxNH, (H - tryMidH - 2 * T) * 0.48), 3);
          if (nH < 8.6) nH = 8.6;
          midH = tryMidH;
          sH = roundFt(H - nH - midH - 2 * T, 3);
        }
      }
    }
    const midY = roundFt(y0 + nH + T, 3);
    const realYS = useMidHall ? roundFt(midY + midH + T, 3) : yS;
    if (nH < 8.6 || sH < 8.5) return null;

    const f1WestTerrace2 = isWest && hasFrontSlabTerrace && (
      (groupTwoSouthNarrow && frontTerraceOverlap('west', y0, y0 + nH) >= 2.8)
      || (!groupTwoSouthNarrow && useMidHall && frontTerraceOverlap('west', midY, midY + midH) >= 2.8)
    );
    const needSwEntryBalcony = isWest && !stairHitsNwOnly && !f1WestTerrace2;
    const eStrip = needSwEntryBalcony ? 3.25 : 0;
    const wingWestStep2 = (wingOnSouth && !needSwEntryBalcony) ? wingInner.w : 0;

    const b1W = roundFt(clamp(W * 0.28, 9.0, 12.0), 3);
    const maxB0Base = wingWestStep2 > 0 ? Math.max(7.5, roundFt(14.5 - wingWestStep2, 3)) : 12.0;
    let b0W = wingWestStep2 > 0
      ? roundFt(clamp(W * 0.28 - wingWestStep2, 7.5, maxB0Base), 3)
      : roundFt(clamp(W * 0.28, 9.0, 12.0), 3);
    if (stairHitsNwOnly && beds.length >= 2 && !groupTwoSouthNarrow) return null;
    const bathMinW = (groupTwoSouthNarrow || comBath) ? 8.375 : 4.25;
    const minSouth = (needSwEntryBalcony ? eStrip + T : 0) + b0W + T + bathMinW;
    const eastColW = roundFt(W - minSouth - T, 3);
    if (eastColW < ((beds.length >= 3 || groupTwoSouthNarrow) ? 8.75 : 4.5)) return null;

    const b0X = needSwEntryBalcony ? roundFt(x0 + eStrip + T, 3) : (wingWestStep2 > 0 ? wingInner.x : x0);
    let bathX = roundFt(x0 + (needSwEntryBalcony ? eStrip + T : 0) + b0W + T, 3);
    let bathColW = (groupTwoSouthNarrow || comBath) ? roundFt(clamp(eastColW >= 10.0 ? 9.0 : 8.375, 8.375, 11.0), 3) : 4.75;
    let realEastW = roundFt(W - ((bathX - x0) + bathColW + T), 3);
    if ((beds.length >= 3 || groupTwoSouthNarrow) && realEastW > 14.9) {
      const growB0 = roundFt(Math.min(Math.max(0, 14.5 - wingWestStep2 - b0W), realEastW - 14.5), 3);
      if (growB0 > 0) {
        b0W = roundFt(b0W + growB0, 3);
        bathX = roundFt(x0 + (needSwEntryBalcony ? eStrip + T : 0) + b0W + T, 3);
        realEastW = roundFt(W - ((bathX - x0) + bathColW + T), 3);
      }
      if (realEastW > 14.9 && (groupTwoSouthNarrow || comBath)) {
        const growBath = roundFt(Math.min(11.0 - bathColW, realEastW - 14.5), 3);
        if (growBath > 0) {
          bathColW = roundFt(bathColW + growBath, 3);
          realEastW = roundFt(W - ((bathX - x0) + bathColW + T), 3);
        }
      }
    }
    if (realEastW < ((beds.length >= 3 || groupTwoSouthNarrow) ? 8.75 : 4.5)) return null;
    if (b0W + wingWestStep2 > 14.9) return null;

    const livW = roundFt(W - b1W - T - realEastW - T, 3);
    if (groupTwoSouthNarrow ? (b1W + T + livW < 8.5) : (livW < 8.5)) return null;

    // Verify NE-free bath zone & SW bedroom zone
    if ((b0X + (b0W + wingWestStep2) / 2) >= x0 + W * (2 / 3) - 0.1) return null;
    if (!groupTwoSouthNarrow && (x0 + b1W / 2) >= x0 + W * (2 / 3) - 0.1) return null;

    if (groupTwoSouthNarrow) {
      // Both West upper bedrooms grouped cleanly on South spine (zero split beds, zero Common Bath!)
      const fullLivWN = roundFt(b1W + T + livW, 3);
      pushSplitHorizontal(rooms, loungeReq, 'lounge', x0, y0, fullLivWN, nH, wIdxRef, 8.5);
    } else {
      if (nH > 14.9) {
        const b1H = roundFt(Math.min(14.5, nH - 2.65 - T), 3);
        if (b1H < 8.0) return null;
        rooms.push(mkRoom(beds[1], x0, y0, b1W, b1H));
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, x0, roundFt(y0 + b1H + T, 3), b1W, roundFt(nH - b1H - T, 3)));
      } else {
        rooms.push(mkRoom(beds[1], x0, y0, b1W, nH));
      }
      pushSplitHorizontal(rooms, loungeReq, 'lounge', roundFt(x0 + b1W + T, 3), y0, livW, nH, wIdxRef, 8.5);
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

    if (needSwEntryBalcony) {
      const ebX = wingOnSouth ? wingInner.x : x0;
      const ebW = roundFt((wingOnSouth ? wingInner.w : 0) + eStrip, 3);
      rooms.push(mkTerrace(fIdx, tIdx++, ebX, realYS, ebW, sH, 'Entry Balcony'));
      rooms[rooms.length - 1].mergeGroup = 'entry_balcony';
    }
    rooms.push(mkRoom(beds[0], b0X, realYS, roundFt(b0W + wingWestStep2, 3), sH));

    const n2Bias = getBathBiasDelta(attBath, fIdx) || getBathBiasDelta(attBath2 || comBath, fIdx);
    const n2CapA = n2Bias > 0 ? 48.0 : MAX_BATH_AREA;
    const estNarrowBathW = (groupTwoSouthNarrow || comBath) ? roundFt((bathColW - T) / 2, 3) : bathColW;
    const maxBathByNarrowAsp = maxBathLenFor(Math.min(estNarrowBathW, 5.75), n2CapA);
    const n2MaxBathH = useMidHall
      ? Math.min(maxBathByNarrowAsp, sH > MAX_BATH_SIDE ? roundFt(sH - 1.5 - T, 3) : sH)
      : Math.min(maxBathByNarrowAsp, roundFt(sH - 3.25 - T, 3));
    const bH = roundFt(clamp(Math.min(sH, MAX_BATH_SIDE) + n2Bias, 4.25, Math.max(4.25, n2MaxBathH)), 3);
    const topStripH = useMidHall
      ? (sH - bH - T >= 1.5 ? roundFt(sH - bH - T, 3) : 0)
      : roundFt(sH - bH - T, 3);
    if (!useMidHall && topStripH < 3.0) return null;
    if (topStripH >= 0.9) {
      if (!useMidHall) {
        rooms.push(mkPassage(fIdx, pIdxRef.n++, bathX, realYS, bathColW, topStripH));
      } else {
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, bathX, realYS, bathColW, topStripH));
      }
    }
    const bathY = topStripH >= 0.9 ? roundFt(realYS + topStripH + T, 3) : realYS;
    const realBathH = topStripH >= 0.9 ? roundFt(sH - topStripH - T, 3) : sH;
    const maxSingleNarrowW = Math.min(realBathH > 5.75 ? 5.75 : MAX_BATH_SIDE, maxBathLenFor(realBathH, n2CapA));
    if (groupTwoSouthNarrow) {
      const hw = roundFt((bathColW - T) / 2, 3);
      if (hw < 4.25 || hw > maxSingleNarrowW || realBathH > MAX_BATH_SIDE || Math.max(hw, realBathH) / Math.min(hw, realBathH) > 1.72 || hw * realBathH < 24.0) return null;
      rooms.push(mkRoom(attBath, bathX, bathY, hw, realBathH));
      rooms.push(mkRoom(attBath2, roundFt(bathX + hw + T, 3), bathY, Math.min(roundFt(bathColW - hw - T, 3), maxSingleNarrowW), realBathH));
    } else if (comBath) {
      const hw = roundFt((bathColW - T) / 2, 3);
      if (hw < 4.25 || hw > maxSingleNarrowW || realBathH > MAX_BATH_SIDE || Math.max(hw, realBathH) / Math.min(hw, realBathH) > 1.72 || hw * realBathH < 24.0) return null;
      rooms.push(mkRoom(attBath, bathX, bathY, hw, realBathH));
      rooms.push(mkRoom(comBath, roundFt(bathX + hw + T, 3), bathY, Math.min(roundFt(bathColW - hw - T, 3), maxSingleNarrowW), realBathH));
    } else {
      const sW_n = roundFt(Math.min(bathColW, maxSingleNarrowW), 3);
      if (sW_n < 4.25 || realBathH > MAX_BATH_SIDE || Math.max(sW_n, realBathH) / Math.min(sW_n, realBathH) > 1.72) return null;
      rooms.push(mkRoom(attBath, bathX, bathY, sW_n, realBathH));
    }

    const eastX = roundFt(bathX + bathColW + T, 3);
    const eastBed = beds.length >= 3 ? beds[2] : (groupTwoSouthNarrow ? beds[1] : null);
    if (eastBed) {
      if (realEastW > 14.9 && realEastW - 14.5 - T >= 1.5) {
        rooms.push(mkRoom(eastBed, eastX, realYS, 14.5, sH));
        rooms.push(mkTerrace(fIdx, tIdx++, roundFt(eastX + 14.5 + T, 3), realYS, roundFt(realEastW - 14.5 - T, 3), sH, 'Open Terrace'));
      } else {
        if (realEastW > 14.9) return null;
        rooms.push(mkRoom(eastBed, eastX, realYS, realEastW, sH));
      }
    } else {
      rooms.push(mkTerrace(fIdx, tIdx++, eastX, realYS, realEastW, sH, 'Open Terrace'));
      if (wingOnEast) {
        pushEastWingTerrace();
      }
    }

    pushFrontSlabTerraces();
    labelTerraceComponents(rooms, stairEdge, externalStair);
    for (const rq of floorReq.rooms) {
      if (rq.required && !rooms.some((rm) => rm.id === rq.id)) return null;
    }
    return { floorIndex: fIdx, floorName: floorReq.floorName, rooms };
  }

  if (W < 26.5 || H < 27.5) return null;

  const wingOnSouthRow = Boolean(wingInner && side === 'west' && Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1);
  const wingOnEastRow = Boolean(wingInner && side === 'east' && Math.abs(wingInner.x - (x0 + W)) <= 0.1 && Math.abs((wingInner.y + wingInner.h) - (y0 + H)) <= 0.1);
  if (wingInner && !wingOnWestCol && !wingOnSouthRow && !wingOnEastRow) return null;

  // On F1 with Front Open Terrace, EXT. STAIR opens onto Front Open Terrace -> F1 ENTRY -> Family Lounge
  // so SW Master Bedroom & NW Bed 2 keep full Vastu proportions with ZERO Entry Balcony carve-outs!
  const isWestF2Balcony = side === 'west' && !hasFrontSlabTerrace;
  const isWestFrontTerraceEntry = side === 'west' && hasFrontSlabTerrace;
  const entryStripFt = 3.25;

  // Estimate column widths — widen L only on F2 West Entry Balcony; keep <= 14.9 ft on F1!
  const wingWestW3 = (isWestFrontTerraceEntry && wingOnSouthRow) ? wingInner.w : 0;
  const cLMin = isWestF2Balcony ? 12.375 : (wingWestW3 > 0 ? Math.max(7.5, roundFt(9.5 - wingWestW3, 3)) : (W < 30.0 ? 9.5 : 10.0));
  const cLPref = isWestF2Balcony ? 13.75 : (wingWestW3 > 0 ? Math.min(11.5, roundFt(14.5 - wingWestW3, 3)) : 12.5);
  const cLMax = isWestF2Balcony ? 16.5 : (wingWestW3 > 0 ? roundFt(14.9 - wingWestW3, 3) : 14.9);
  const cCMin = W < 31.5 ? 8.75 : 9.25;
  const cRMin = beds.length >= 3 && (side === 'west' || side === 'south') ? 9.0 : 5.75;
  const cCMax = (side === 'west' && beds.length === 2)
    ? (W >= 36 ? 12.75 : 13.0)
    : (beds.length >= 2 ? 14.0 : 16.5);
  const cCPref = beds.length >= 2 ? (W >= 36 ? 10.75 : 11.25) : 12.25;
  const cRPref = beds.length >= 2 ? 12.75 : 11.75;

  const cRHasHeadroom = (W - (wingOnWestCol ? wingInner.w : cLPref) - cCPref - 2 * T) >= 14.9;
  const cRMax = Math.max(14.9, roundFt(W - (wingOnWestCol ? wingInner.w : cLMin) - cCMin - 2 * T, 3));
  let colWidths = null;
  if (wingOnWestCol) {
    const rest = solveAxisFlex(roundFt(W - wingInner.w - T, 3), [
      { type: 'family_lounge', roomId: loungeReq?.id, min: cCMin, preferred: cCPref, max: cCMax, noBoost: W >= 48 },
      { type: 'other_bedroom', roomId: cRHasHeadroom ? null : (beds[1]?.id || beds[0]?.id), min: cRMin, preferred: cRPref, max: cRMax, noBoost: true },
    ], fIdx);
    if (rest) colWidths = [wingInner.w, rest[0], rest[1]];
  } else {
    colWidths = solveAxisFlex(W, [
      { type: 'master_bedroom', roomId: beds[0]?.id, min: cLMin, preferred: cLPref, max: cLMax, noBoost: true },
      { type: 'family_lounge', roomId: loungeReq?.id, min: cCMin, preferred: cCPref, max: cCMax, noBoost: W >= 48 },
      { type: 'other_bedroom', roomId: cRHasHeadroom ? null : beds[1]?.id, min: cRMin, preferred: cRPref, max: cRMax, noBoost: true },
    ], fIdx);
  }
  if (!colWidths) return null;
  const [cL, cC, cR] = sliceSpan(x0, W, colWidths);

  // Determine whether L_0 (North) or L_2 (South) needs an Entry Terrace strip (F2 fallback or non-front stair only!)
  const stairOvL0 = side === 'north' ? overlap1D(cL.start, cL.start + cL.size, stairEdge.start, stairEdge.end) : 0;
  const stairOvC0 = side === 'north' ? overlap1D(cC.start, cC.start + cC.size, stairEdge.start, stairEdge.end) : 0;
  const stairOvR0 = side === 'north' ? overlap1D(cR.start, cR.start + cR.size, stairEdge.start, stairEdge.end) : 0;
  const stairOvL2 = side === 'south' ? overlap1D(cL.start, cL.start + cL.size, stairEdge.start, stairEdge.end) : 0;
  const stairOvR2 = side === 'south' ? overlap1D(cR.start, cR.start + cR.size, stairEdge.start, stairEdge.end) : 0;

  const f1NorthFrontReady = hasFrontSlabTerrace && side === 'north' && frontTerraceOverlap('north', cC.start, cC.start + cC.size) >= 2.8;
  const f1SouthFrontReady = hasFrontSlabTerrace && side === 'south' && frontTerraceOverlap('south', cC.start, cC.start + cC.size) >= 2.8;
  const needNorthL0Strip = !f1NorthFrontReady && (side === 'north' && (wingOnWestCol || (stairOvL0 >= 3.0 && stairOvC0 < 3.0 && stairOvR0 < 3.0)));
  const needSouthL2Strip = !f1SouthFrontReady && (side === 'south' && (wingOnWestCol || (stairOvL2 >= 3.0 && stairOvR2 < 3.0)));
  const northWingStep3 = (f1NorthFrontReady && wingOnWestCol) ? wingInner.h : 0;
  const southWingStep3 = (f1SouthFrontReady && wingOnWestCol) ? wingInner.h : 0;
  const northEntryInRect = (wingOnWestCol && wingInner.h >= 1.5) ? 2.65 : entryStripFt;
  const southEntryInRect = (wingOnWestCol && wingInner.h >= 1.5) ? 2.65 : entryStripFt;
  const minUpBedH = cL.size >= 10.5 ? 8.0 : 8.25;
  const r0Min = (needNorthL0Strip && beds.length >= 2)
    ? roundFt(minUpBedH + T + northEntryInRect, 3)
    : (northWingStep3 > 0 ? Math.max(8.0, roundFt(9.5 - northWingStep3, 2)) : (side === 'west' ? 8.75 : 9.25));
  const r2Min = needSouthL2Strip
    ? roundFt(minUpBedH + T + southEntryInRect, 3)
    : (southWingStep3 > 0 ? Math.max(8.5, roundFt(9.5 - southWingStep3, 2)) : (cL.size >= 10.5 ? (wingOnWestCol && H < 30.0 ? 8.35 : 8.8) : 9.5));
  const r0Max = needNorthL0Strip && beds.length >= 2 ? 18.25 : (northWingStep3 > 0 ? roundFt(14.9 - northWingStep3, 3) : 14.9);
  const r2Max = needSouthL2Strip ? 18.25 : (southWingStep3 > 0 ? roundFt(14.9 - southWingStep3, 3) : 14.9);
  const r1Min = side === 'west' ? 8.25 : 9.0;

  let rowHeights = null;
  const westSouthOnlyL0IsLounge = side === 'west' && (
    beds.length === 1 ||
    (beds.length === 2 && hasFrontSlabTerrace && cR.size >= 9.0 && (wingOnSouthRow ? wingInner.h : 10.0) >= 9.0 && (attBath2 || !comBath?.required))
  );
  if (wingOnSouthRow) {
    const r0EffMin = westSouthOnlyL0IsLounge ? Math.max(4.5, Math.min(6.5, roundFt(cC.size / 2.2, 2))) : r0Min;
    const r0EffPref = westSouthOnlyL0IsLounge ? Math.max(r0EffMin, 6.5) : Math.min(13.5, r0Max);
    const rest = solveAxisFlex(roundFt(H - wingInner.h - T, 3), [
      { type: westSouthOnlyL0IsLounge ? 'living' : 'other_bedroom', roomId: westSouthOnlyL0IsLounge ? loungeReq?.id : beds[1]?.id, min: r0EffMin, preferred: r0EffPref, max: r0Max, noBoost: true },
      { type: 'dining', roomId: loungeReq?.id, min: r1Min, preferred: 11.5, max: 28.0 },
    ], fIdx);
    if (rest) rowHeights = [rest[0], rest[1], wingInner.h];
  } else if (wingOnEastRow && wingInner.h >= 11.25) {
    const rest = solveAxisFlex(roundFt(H - wingInner.h - T, 3), [
      { type: 'other_bedroom', roomId: beds[1]?.id, min: r0Min, preferred: Math.min(13.5, r0Max), max: r0Max, noBoost: true },
      { type: 'dining', roomId: loungeReq?.id, min: r1Min, preferred: 11.5, max: 28.0 },
    ], fIdx);
    if (rest) rowHeights = [rest[0], rest[1], wingInner.h];
  }
  if (!rowHeights && !wingOnSouthRow) {
    rowHeights = solveAxisFlex(H, [
      { type: 'other_bedroom', roomId: beds[1]?.id, min: r0Min, preferred: Math.min(r0Max, Math.max(12.5, r0Min + 0.5)), max: r0Max, noBoost: true },
      { type: 'dining', roomId: loungeReq?.id, min: r1Min, preferred: 11.5, max: 28.0 },
      { type: 'master_bedroom', roomId: beds[0]?.id, min: r2Min, preferred: Math.min(r2Max, Math.max(12.5, r2Min + 0.5)), max: r2Max, noBoost: true },
    ], fIdx);
  }
  if (!rowHeights) return null;
  const [r0, r1, r2] = sliceSpan(y0, H, rowHeights);
  const carveWestSwBalcony = side === 'west' && (!hasFrontSlabTerrace || frontTerraceOverlap('west', r1.start, r1.start + r1.size) < 2.8);
  if (side === 'west' && !carveWestSwBalcony && cL.size + wingWestW3 > 14.95) return null;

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

  const putUpperL0Bed = (bedReq) => {
    const cr = cellRects.L_0;
    const stepH = northWingStep3;
    const bedY = stepH > 0 ? wingInner.y : cr.y;
    const bedH = roundFt(cr.h + stepH, 3);
    if (bedH > 14.9) return false;
    if (cr.w > 14.9) {
      if (stepH > 0) return false;
      const bW = roundFt(Math.min(14.5, cr.w - 2.65 - T), 3);
      if (bW < 8.5) return false;
      rooms.push(mkRoom(bedReq, cr.x, cr.y, bW, cr.h));
      rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, roundFt(cr.x + bW + T, 3), cr.y, roundFt(cr.w - bW - T, 3), cr.h));
      used.add('L_0');
      return true;
    }
    rooms.push(mkRoom(bedReq, cr.x, bedY, cr.w, bedH));
    used.add('L_0');
    return true;
  };
  const putUpperR2Bed = (bedReq) => {
    const cr = cellRects.R_2;
    const bedBias = _activeAiPrefs?.roomSizeBias
      ? resolveRoomSizeBias(bedReq.type, _activeAiPrefs, bedReq.id, fIdx)
      : null;
    const growBed = Boolean(bedBias && ((bedBias.widthDelta ?? 0) > 0 || (bedBias.depthDelta ?? 0) > 0));
    const capSide = growBed ? 14.5 : 13.75;
    let bw = cr.w;
    let bh = cr.h;
    if (bw > 14.9 || (growBed && bw > 14.95)) {
      bw = roundFt(Math.min(capSide, cr.w - 1.5 - T), 3);
      if (bw < 8.5) return false;
      rooms.push(mkTerrace(fIdx, tIdx++, roundFt(cr.x + bw + T, 3), cr.y, roundFt(cr.w - bw - T, 3), cr.h, 'Open Terrace'));
    }
    let bedY = cr.y;
    if (bh > 14.9 || (growBed && bh > 14.95)) {
      bh = roundFt(Math.min(capSide, cr.h - 1.5 - T), 3);
      if (bh < 8.5) return false;
      const remH = roundFt(cr.h - bh - T, 3);
      if (side !== 'west' && needSouthL2Strip) {
        rooms.push(mkTerrace(fIdx, tIdx++, cr.x, roundFt(cr.y + bh + T, 3), bw, remH, 'Open Terrace'));
      } else {
        rooms.push(mkTerrace(fIdx, tIdx++, cr.x, cr.y, bw, remH, 'Open Terrace'));
        bedY = roundFt(cr.y + remH + T, 3);
      }
    }
    rooms.push(mkRoom(bedReq, cr.x, bedY, bw, bh));
    used.add('R_2');
    return true;
  };

  // === 1. FAMILY LOUNGE: ALWAYS N / C (C_0 / C_1 — pick better aspect ratio as primary!) ===
  const c0Ratio = Math.max(cC.size, r0.size) / Math.min(cC.size, r0.size);
  const c1Ratio = Math.max(cC.size, r1.size) / Math.min(cC.size, r1.size);
  if (c0Ratio > 2.25 && c1Ratio <= c0Ratio) {
    rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, cC.start, r0.start, cC.size, r0.size));
    used.add('C_0');
    put('C_1', loungeReq, { mergeGroup: 'lounge' });
  } else {
    put('C_0', loungeReq, { mergeGroup: 'lounge' });
    rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, cC.start, r1.start, cC.size, r1.size));
    used.add('C_1');
  }

  // === 2. WEST-FACING: F1 uses Front Open Terrace -> F1 ENTRY -> L_1/L_0 Family Lounge (zero SW carve-out!); F2 keeps Entry Balcony ===
  if (side === 'west') {
    if (carveWestSwBalcony) {
      const entryX = wingInner ? wingInner.x : cL.start;
      const entryW = roundFt((wingInner ? wingInner.w : 0) + entryStripFt, 3);
      const bed0X = roundFt(cL.start + entryStripFt + T, 3);
      const bed0W = roundFt(cL.size - entryStripFt - T, 3);
      if (bed0W < 8.75) return null;

      // Entry Balcony (F2 flat landing -> L_1 Family Lounge via F2 ENTRY terrace door!)
      rooms.push(mkTerrace(fIdx, tIdx++, entryX, r2.start, entryW, r2.size, 'Entry Balcony'));
      rooms[rooms.length - 1].mergeGroup = 'entry_balcony';
      // Primary Bedroom strictly in SW (beds[0])
      rooms.push(mkRoom(beds[0], bed0X, r2.start, bed0W, r2.size));
      used.add('L_2');
    } else {
      const bed0X = wingOnSouthRow ? wingInner.x : cL.start;
      const bed0W = roundFt(cL.size + (wingOnSouthRow ? wingInner.w : 0), 3);
      if (bed0W < 8.75 || bed0W > 14.95 || r2.size > 14.95) return null;
      rooms.push(mkRoom(beds[0], bed0X, r2.start, bed0W, r2.size));
      used.add('L_2');
    }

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
    const c2Bias = getBathBiasDelta(attBath, fIdx) || getBathBiasDelta(attBath2 || comBath, fIdx);
    const c2CapArea = c2Bias > 0 ? 48.0 : MAX_BATH_AREA;
    const isDualC2 = (groupTwoBedsSouth && attBath && attBath2) || (comBath && attBath && (comBath.required || beds.length >= 2));

    if (isDualC2) {
      const rawHw = roundFt((cr.w - T) / 2, 3);
      const wCapEach = Math.min(MAX_BATH_SIDE, rawHw);
      const maxBHByArea = wCapEach > 5.75 ? Math.min(5.75, maxBathLenFor(wCapEach, c2CapArea)) : maxBathLenFor(wCapEach, c2CapArea);
      const minTopReq = (needPass || groupTwoBedsSouth) ? 3.25 : 1.5;
      const prefBH = (wCapEach > 5.75 ? 5.35 : 6.75) + clamp(c2Bias, -0.5, 0.5);
      const maxFitsH = roundFt(cr.h - minTopReq - T, 3);
      let bH = maxFitsH >= 4.25
        ? roundFt(clamp(prefBH, 4.25, Math.min(maxBHByArea, maxFitsH)), 3)
        : (!needPass && !groupTwoBedsSouth && cr.h <= maxBHByArea ? cr.h : 0);
      if (bH < 4.25 || bH > MAX_BATH_SIDE) return null;

      const remTopH = roundFt(cr.h - bH - T, 3);
      const bathY = bH < cr.h - 0.1 ? roundFt(cr.y + remTopH + T, 3) : cr.y;
      if (bH < cr.h - 0.1) {
        // Open Family Lounge wing directly above South baths (zero boxed Passage trapping beds[2]!)
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, cr.x, cr.y, cr.w, remTopH));
      }

      const singleMaxW = Math.min(bH > 5.75 ? 5.75 : MAX_BATH_SIDE, maxBathLenFor(bH, c2CapArea));
      const b1W = roundFt(Math.min(rawHw, singleMaxW), 3);
      const b2RawW = roundFt(cr.w - b1W - T, 3);
      const b2W = roundFt(Math.min(b2RawW, singleMaxW), 3);
      if (b1W < 4.25 || b2W < 4.25 || b1W * bH < 24.0 || b2W * bH < 24.0 || Math.max(b1W, bH) / Math.min(b1W, bH) > 1.72) return null;

      const rightBath = (groupTwoBedsSouth && attBath && attBath2) ? attBath2 : comBath;
      rooms.push(mkRoom(attBath, cr.x, bathY, b1W, bH));
      rooms.push(mkRoom(rightBath, roundFt(cr.x + b1W + T, 3), bathY, b2W, bH));
      const remEW = roundFt(cr.w - b1W - b2W - 2 * T, 3);
      if (remEW >= 1.5 && !groupTwoBedsSouth && beds.length < 3) {
        rooms.push(mkTerrace(fIdx, tIdx++, roundFt(cr.x + b1W + T + b2W + T, 3), bathY, remEW, bH, 'Open Terrace'));
      } else if (remEW > 0.05) {
        return null;
      }
    } else if (attBath) {
      const wantEastBed = groupTwoBedsSouth || beds.length >= 3;
      const maxSingleW = cr.w > MAX_BATH_SIDE ? Math.min(MAX_BATH_SIDE, roundFt(cr.w - 1.5 - T, 3)) : cr.w;
      const aw = cr.w <= 5.75
        ? cr.w
        : roundFt(clamp(7.0 + c2Bias, 5.25, maxSingleW), 3);
      const maxSingleH = Math.min(aw > 5.75 ? 5.75 : MAX_BATH_SIDE, maxBathLenFor(aw, c2CapArea));
      const prefSingleH = (aw > 5.75 ? 5.25 : 6.75) + clamp(c2Bias, -0.5, 0.5);
      const maxAvailH = roundFt(cr.h - (wantEastBed ? 3.25 : 1.5) - T, 3);
      const bH = maxAvailH >= 4.25
        ? roundFt(clamp(prefSingleH, 4.25, Math.min(maxSingleH, maxAvailH)), 3)
        : (cr.h <= maxSingleH && !needPass && !groupTwoBedsSouth ? cr.h : 0);
      if (bH < 4.25 || aw * bH < 24.0 || Math.max(aw, bH) / Math.min(aw, bH) > 1.72) return null;

      const remTopH = roundFt(cr.h - bH - T, 3);
      const bathY = bH < cr.h - 0.1 ? roundFt(cr.y + remTopH + T, 3) : cr.y;
      if (bH < cr.h - 0.1) {
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, cr.x, cr.y, cr.w, remTopH));
      }
      rooms.push(mkRoom(attBath, cr.x, bathY, aw, bH));
      const remEW = roundFt(cr.w - aw - T, 3);
      if (remEW >= 1.5) {
        if (wantEastBed) {
          rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, roundFt(cr.x + aw + T, 3), bathY, remEW, bH));
        } else {
          rooms.push(mkTerrace(fIdx, tIdx++, roundFt(cr.x + aw + T, 3), bathY, remEW, bH, 'Open Terrace'));
        }
      }
    }
    used.add('C_2');

    if (groupTwoBedsSouth) {
      // Group Bedroom 4 right next to Bedroom 3 + Dual Att. Baths along the South spine (R_2)!
      // L_0 seamlessly extends Family Lounge along West front & North (clean, zero split bedrooms!).
      const nw = cellRects.L_0;
      rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, nw.x, nw.y, nw.w, nw.h));
      used.add('L_0');
      if (!putUpperR2Bed(beds[1])) return null;
    } else if (beds.length >= 2) {
      // Non-grouped fallback: beds[1] -> NW (L_0)
      if (!putUpperL0Bed(beds[1])) return null;
    } else {
      // 1-bed upper floors: extend Family Lounge seamlessly into NW
      const nw = cellRects.L_0;
      rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, nw.x, nw.y, nw.w, nw.h));
      used.add('L_0');
    }
    // beds[2] -> SE (R_2, opens West into C_2 Passage — NE & E remain airy unified Open Terrace!)
    if (beds.length >= 3) {
      if (!putUpperR2Bed(beds[2])) return null;
    }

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
      // placeWestBathsWithPassage automatically trims any stacked height > 14.9 ft cleanly into Family Lounge!
      if (!placeWestBathsWithPassage(rooms, bathPair, cL.start, r1.start, cL.size, r1.size, true, pIdxRef, fIdx, loungeReq)) return null;
      used.add('L_1');
    } else if (attBath) {
      const l1Bias = getBathBiasDelta(attBath, fIdx);
      const l1CapArea = l1Bias > 0 ? 48.0 : MAX_BATH_AREA;
      const availPassMaxW = roundFt(cL.size - 3.25 - T, 3);
      const bhMax = Math.min(MAX_BATH_SIDE, r1.size);
      const bhPref = 7.0 + clamp(l1Bias, -0.5, 0.5);
      let bh = roundFt(clamp(bhPref, 4.25, bhMax), 3);
      if (r1.size - bh - T > 0.05 && r1.size - bh - T < 1.5) {
        bh = r1.size >= 8.75 ? roundFt(Math.min(MAX_BATH_SIDE, r1.size - 1.5 - T), 3) : r1.size;
      }
      const bwMaxByCap = Math.min(bh > 5.75 ? 5.75 : MAX_BATH_SIDE, maxBathLenFor(bh, l1CapArea), availPassMaxW);
      const bwPref = (bh > 5.75 ? 5.35 : 7.0) + l1Bias;
      const bw = roundFt(clamp(bwPref, 4.25, Math.max(4.25, bwMaxByCap)), 3);
      if (bw < 4.25 || bw > bwMaxByCap + 0.01 || Math.max(bw, bh) / Math.min(bw, bh) > 1.72) return null;
      const bathZoneY_l1 = roundFt(r1.start + r1.size - bh, 3);
      const passRemW = roundFt(cL.size - bw - T, 3);
      if (r1.size - bh - T >= 1.5) {
        const extraTopL1 = roundFt(r1.size - bh - T, 3);
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, cL.start, r1.start, cL.size, extraTopL1));
      }
      rooms.push(mkRoom(attBath, cL.start, bathZoneY_l1, bw, bh));
      if (passRemW >= 5.375) {
        const pW_l1 = 3.5;
        rooms.push(mkPassage(fIdx, pIdxRef.n++, roundFt(cL.start + bw + T, 3), bathZoneY_l1, pW_l1, bh));
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, roundFt(cL.start + bw + T + pW_l1 + T, 3), bathZoneY_l1, roundFt(passRemW - pW_l1 - T, 3), bh));
      } else {
        rooms.push(mkPassage(fIdx, pIdxRef.n++, roundFt(cL.start + bw + T, 3), bathZoneY_l1, passRemW, bh));
      }
      used.add('L_1');
    }

    // L_0 (NW): North Option 3 L-shape OR stair-on-L_0 routes landing via Entry Terrace straight East to C_0 Lounge!
    if (needNorthL0Strip) {
      const b1H = Math.min(14.5, roundFt(r0.size - northEntryInRect - T, 3));
      const actualNorthStrip = roundFt(r0.size - b1H - T, 3);
      const entryY = wingInner ? wingInner.y : r0.start;
      const entryH = roundFt((wingInner ? wingInner.h : 0) + actualNorthStrip, 3);
      if (beds.length >= 2) {
        const b1Y = roundFt(r0.start + actualNorthStrip + T, 3);
        if (b1H < 8.0 || cL.size > 14.9) return null;
        rooms.push(mkTerrace(fIdx, tIdx++, cL.start, entryY, cL.size, entryH, 'Entry Balcony'));
        rooms[rooms.length - 1].mergeGroup = 'entry_balcony';
        rooms.push(mkRoom(beds[1], cL.start, b1Y, cL.size, b1H));
      } else {
        rooms.push(mkTerrace(fIdx, tIdx++, cL.start, entryY, cL.size, roundFt((wingInner ? wingInner.h : 0) + r0.size, 3), 'Open Terrace'));
      }
      used.add('L_0');
    } else if (beds.length >= 2) {
      if (!putUpperL0Bed(beds[1])) return null;
    } else {
      // 1-bed upper floors: extend Family Lounge seamlessly into NW
      const nw = cellRects.L_0;
      if (wingOnWestCol && side === 'north') {
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, nw.x, wingInner.y, nw.w, roundFt(nw.h + wingInner.h, 3)));
      } else {
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, nw.x, nw.y, nw.w, nw.h));
      }
      used.add('L_0');
    }

    // L_2 (SW): Primary bedroom ALWAYS in SW!
    // When South F2 Entry Terrace hits L_2, carve South Entry Terrace (merged with wingInner); on F1 give Master Bedroom full SW + wing!
    if (needSouthL2Strip) {
      const b0H = Math.min(14.5, roundFt(r2.size - southEntryInRect - T, 3));
      const actualSouthStrip = roundFt(r2.size - b0H - T, 3);
      if (b0H < 8.0 || cL.size > 14.9) return null;
      const entryY = roundFt(r2.start + b0H + T, 3);
      const entryH = roundFt(actualSouthStrip + (wingInner ? wingInner.h : 0), 3);
      rooms.push(mkRoom(beds[0], cL.start, r2.start, cL.size, b0H));
      rooms.push(mkTerrace(fIdx, tIdx++, cL.start, entryY, cL.size, entryH, 'Open Terrace'));
      used.add('L_2');
    } else {
      const bed0H = roundFt(r2.size + southWingStep3, 3);
      if (cL.size > 14.9 || bed0H > 14.9) return null;
      rooms.push(mkRoom(beds[0], cL.start, r2.start, cL.size, bed0H));
      used.add('L_2');
    }

    // South F1 Front Open Terrace alignment: C_2 becomes Family Lounge wing so F1 ENTRY sits directly
    // on the South front wall aligned above Ground mainEntrance; 3rd bed moves cleanly to SE (R_2)!
    if (f1SouthFrontReady) {
      rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, cC.start, r2.start, cC.size, r2.size));
      used.add('C_2');
      if (beds.length >= 3) {
        if (!putUpperR2Bed(beds[2])) return null;
      }
    } else if (beds.length >= 3) {
      // beds[2] (3rd bed on floor): S (C_2) normally; or SE (R_2) when South F2 stair lands on SW (needSouthL2Strip)
      // so C_2 keeps a continuous Entry Terrace -> Family Lounge path!
      if (needSouthL2Strip) {
        const c2StripY = roundFt(r2.start + r2.size - southEntryInRect, 3);
        const c2LoungeH = roundFt(r2.size - southEntryInRect - T, 3);
        if (c2LoungeH < 6.0) return null;
        rooms.push(mkMergedWing(loungeReq.id, 'family_lounge', loungeReq.name, 'lounge', fIdx, wIdxRef.n++, cC.start, r2.start, cC.size, c2LoungeH));
        rooms.push(mkTerrace(fIdx, tIdx++, cC.start, c2StripY, cC.size, southEntryInRect, 'Open Terrace'));
        used.add('C_2');
        if (!putUpperR2Bed(beds[2])) return null;
      } else {
        if (cC.size > 14.9 || r2.size > 14.9) {
          const cw = cC.size > 14.9 ? roundFt(Math.min(14.5, cC.size - 1.5 - T), 3) : cC.size;
          const ch = r2.size > 14.9 ? roundFt(Math.min(14.5, r2.size - 1.5 - T), 3) : r2.size;
          if (cw < 8.5 || ch < 8.5) return null;
          rooms.push(mkRoom(beds[2], cC.start, r2.start, cw, ch));
          if (cw < cC.size) {
            rooms.push(mkTerrace(fIdx, tIdx++, roundFt(cC.start + cw + T, 3), r2.start, roundFt(cC.size - cw - T, 3), ch, 'Open Terrace'));
          }
          if (ch < r2.size) {
            rooms.push(mkTerrace(fIdx, tIdx++, cC.start, roundFt(r2.start + ch + T, 3), cC.size, roundFt(r2.size - ch - T, 3), 'Open Terrace'));
          }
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
    pushEastWingTerrace();
  }

  // Add front terrace bays from Ground Ceiling Slab and unify terrace component labels cleanly!
  pushFrontSlabTerraces();
  labelTerraceComponents(rooms, stairEdge, externalStair);

  for (const rq of floorReq.rooms) {
    if (rq.required && !rooms.some((rm) => rm.id === rq.id)) return null;
  }
  return { floorIndex: fIdx, floorName: floorReq.floorName, rooms };
}

/**
 * Upper floors over the compact ground layouts (30x40 ft class). Used only when the standard
 * upper-floor builder cannot fit. Bedrooms and baths stack over the ground-floor ones; the
 * kitchen / dining side becomes an open terrace.
 */
function buildUpperTight(floorReq, geom, externalStair) {
  const fIdx = floorReq.floorIndex;
  const { x: x0, y: y0, w: W, h: H } = geom.innerRect;
  const side = externalStair.attachSide;
  if (externalStair.positionLabel !== 'front') return null;
  const wing = geom.frontWingInnerRect || null;
  const lounge = floorReq.rooms.find((rm) => rm.type === 'family_lounge');
  const beds = floorReq.rooms.filter((rm) => rm.isBedroom);
  if (!lounge || beds.length < 1 || beds.length > 2) return null;
  const att = floorReq.rooms.find((rm) => rm.type === 'attached_bath' && rm.attachedTo === beds[0].id);
  const att2 = beds[1] ? floorReq.rooms.find((rm) => rm.type === 'attached_bath' && rm.attachedTo === beds[1].id) : null;
  const com = floorReq.rooms.find((rm) => rm.type === 'common_bath');
  if (!att) return null;
  // The stair lands on the front terrace; without one the floor needs a landing balcony.
  const slabRects = geom.frontCeilingSlab?.clearTerraceRects || [];
  const viaTerrace = slabRects.length > 0;

  const rooms = [];
  let tIdx = 1;
  let wIdx = 1;
  let loungeMain = false;
  const addLounge = (x, y, w, h) => {
    if (w < 0.9 || h < 0.9) return;
    if (!loungeMain && Math.max(w, h) / Math.min(w, h) <= 2.2 && Math.min(w, h) >= 7.0) {
      loungeMain = true;
      rooms.push(mkRoom(lounge, x, y, w, h, { mergeGroup: 'lounge' }));
    } else {
      rooms.push(mkMergedWing(lounge.id, 'family_lounge', lounge.name, 'lounge', fIdx, wIdx++, x, y, w, h));
    }
  };
  const addTerrace = (x, y, w, h, balcony = false) => {
    const t = mkTerrace(fIdx, tIdx++, x, y, w, h, balcony ? 'Entry Balcony' : 'Open Terrace');
    if (balcony) t.mergeGroup = 'entry_balcony';
    rooms.push(t);
  };
  const X1 = roundFt(x0 + W, 3);
  const Y1 = roundFt(y0 + H, 3);

  if (side === 'north' || side === 'south') {
    if (W < 23.75 || W > 30.0 || H < 21.0) return null;
    const step = wing ? roundFt(wing.h, 3) : 0;
    const isSouth = side === 'south';
    const cLW = wing ? wing.w : roundFt(clamp(W * 0.38, 9.5, 12.0), 3);
    const cCW = roundFt(clamp((W - cLW - 2 * T) * 0.58, 7.75, 11.0), 3);
    const cX = roundFt(x0 + cLW + T, 3);
    const rX = roundFt(cX + cCW + T, 3);
    const strip = viaTerrace ? 0 : 2.9;
    // Column of the bedrooms, from its north end to its south end.
    let top = !isSouth && viaTerrace ? roundFt(y0 - step, 3) : y0;
    let bot = isSouth && viaTerrace ? roundFt(Y1 + step, 3) : Y1;
    if (strip > 0) {
      if (isSouth) {
        bot = roundFt(Y1 - strip - T, 3);
        addTerrace(x0, roundFt(Y1 - strip, 3), cLW, roundFt(strip + step, 3), true);
      } else {
        top = roundFt(y0 + strip + T, 3);
        addTerrace(x0, roundFt(y0 - step, 3), cLW, roundFt(strip + step, 3), true);
      }
    }
    const colH = roundFt(bot - top, 3);
    const avail = roundFt(colH - 2 * T, 3);
    const stacked = Boolean(com && beds.length === 2 && avail >= 8.9 + 16.5);
    if (com?.required && !stacked) return null;
    const bathRow = stacked ? roundFt(clamp(avail - 23.0, 8.9, 11.0), 3) : roundFt(clamp(avail - 17.0, 4.4, 5.75), 3);
    const bedTotal = roundFt(avail - bathRow, 3);
    const b0H = roundFt(clamp(bedTotal * 0.52, 8.0, 14.5), 3);
    const topH = roundFt(bedTotal - b0H, 3);
    if (topH > 14.9 && beds.length === 2) return null;
    if (topH < (beds.length === 2 ? 8.0 : 1.5)) return null;
    const bathY = roundFt(top + topH + T, 3);
    if (beds.length === 2) rooms.push(mkRoom(beds[1], x0, top, cLW, topH));
    if (stacked) {
      if (!placeWestBathsWithPassage(rooms, { bathCommon: com, bathMaster: att }, x0, bathY, cLW, bathRow, true, { n: 1 }, fIdx, lounge)) return null;
    } else {
      const aW = roundFt(clamp(26.0 / bathRow, 4.25, Math.min(6.0, cLW - 3.25 - T)), 3);
      if (aW * bathRow < 24.0) return null;
      rooms.push(mkRoom(att, x0, bathY, aW, bathRow));
      rooms.push(mkPassage(fIdx, 1, roundFt(x0 + aW + T, 3), bathY, roundFt(cLW - aW - T, 3), bathRow));
    }
    rooms.push(mkRoom(beds[0], x0, roundFt(bathY + bathRow + T, 3), cLW, b0H));
    const mainH = roundFt(Math.min(cCW * 2.1, H - 2.75 - T), 3);
    const restH = roundFt(H - mainH - T, 3);
    addLounge(cX, y0, cCW, mainH);
    addLounge(cX, roundFt(y0 + mainH + T, 3), cCW, restH);
    if (beds.length === 1) addLounge(x0, top, cLW, topH);
    addTerrace(rX, y0, roundFt(X1 - rX, 3), H);
  } else if (side === 'east') {
    if (W < 21.75 || W > 30.0 || H < 23.5) return null;
    const endX = wing ? roundFt(wing.x + wing.w, 3) : X1;
    const bathW = 4.25;
    const bedW = roundFt(clamp(Math.min(W * 0.36, wing ? 99 : W - bathW - 2 * T - 13.25), 8.25, 10.5), 3);
    const bX = roundFt(x0 + bedW + T, 3);
    const eX = roundFt(bX + bathW + T, 3);
    const topH = roundFt((H - T) / 2, 3);
    const botY = roundFt(y0 + topH + T, 3);
    const botH = roundFt(H - topH - T, 3);
    const bathH = roundFt(Math.min(maxBathLenFor(bathW), topH - 3.25 - T, botH - 3.25 - T), 3);
    const passTop = roundFt(topH - bathH - T, 3);
    const twoBeds = beds.length === 2;
    if (com?.required && !twoBeds) return null;
    const seH = wing ? roundFt(wing.h, 3) : 9.5;
    const neH = roundFt(H - seH - T, 3);
    addLounge(eX, y0, roundFt(X1 - eX, 3), neH);
    if (twoBeds) {
      rooms.push(mkRoom(beds[1], x0, y0, bedW, topH));
      const b2 = com || att2;
      if (b2 && b2 === com) rooms.push(mkRoom(com, bX, y0, bathW, bathH));
      else addLounge(bX, y0, bathW, bathH);
      rooms.push(mkPassage(fIdx, 1, bX, roundFt(y0 + bathH + T, 3), bathW, passTop));
    } else {
      addLounge(x0, y0, roundFt(bedW + T + bathW, 3), topH);
    }
    rooms.push(mkRoom(beds[0], x0, botY, bedW, botH));
    rooms.push(mkPassage(fIdx, 2, bX, botY, bathW, roundFt(botH - bathH - T, 3)));
    rooms.push(mkRoom(att, bX, roundFt(Y1 - bathH, 3), bathW, bathH));
    addTerrace(eX, roundFt(y0 + neH + T, 3), roundFt(endX - eX, 3), seH);
  } else {
    if (W < 21.75 || W > 31.0 || H < 23.5 || H > 32.0) return null;
    const sX = wing ? wing.x : x0;
    const bal = viaTerrace ? 0 : 3.25;
    const southH = wing ? roundFt(wing.h, 3) : roundFt(clamp(H * 0.4, 9.25, 12.5), 3);
    const southY = roundFt(Y1 - southH, 3);
    const northAll = roundFt(H - southH - T, 3);
    const bathH = 5.25;
    const bathW = 4.75;
    const livH = roundFt(northAll - bathH - T, 3);
    if (livH < 7.0) return null;
    const midY = roundFt(y0 + livH + T, 3);
    const b0X = bal ? roundFt(x0 + bal + T, 3) : sX;
    const span = roundFt(X1 - b0X, 3);
    const twoBeds = beds.length === 2;
    if (bal && twoBeds) return null;
    const second = twoBeds ? (att2 || com) : null;
    if (com?.required && second !== com) return null;
    const b0W = twoBeds
      ? roundFt(clamp((span - T) * (bal ? 0.5 : 0.53), 9.0, 14.5), 3)
      : roundFt(clamp(span * 0.55, 10.0, 14.5), 3);
    const eX = roundFt(b0X + b0W + T, 3);
    const eW = roundFt(X1 - eX, 3);
    if (eW < (twoBeds ? 8.9 : 3.0) || (twoBeds && eW > 14.9)) return null;
    if (bal) addTerrace(sX, southY, roundFt(x0 - sX + bal, 3), southH, true);
    rooms.push(mkRoom(beds[0], b0X, southY, b0W, southH));
    if (twoBeds) {
      rooms.push(mkRoom(beds[1], eX, southY, eW, southH));
    } else if (bal) {
      // Behind the landing balcony the bath moves to the South wall, beside the bedroom.
      const sBathH = roundFt(Math.min(7.0, southH - 1.5 - T), 3);
      if (eW < 4.5 + T + 3.0) return null;
      addLounge(eX, southY, 4.5, roundFt(southH - sBathH - T, 3));
      rooms.push(mkRoom(att, eX, roundFt(Y1 - sBathH, 3), 4.5, sBathH));
      addTerrace(roundFt(eX + 4.5 + T, 3), southY, roundFt(eW - 4.5 - T, 3), southH);
    } else {
      addTerrace(eX, southY, eW, southH);
    }

    const terW = roundFt(clamp(W * 0.36, 5.0, 11.0), 3);
    addLounge(x0, y0, roundFt(W - terW - T, 3), livH);
    addTerrace(roundFt(X1 - terW, 3), y0, terW, livH);
    // Middle strip: bath over the ground-floor bath, hall, second bath on the East wall.
    const hallX = bal ? x0 : roundFt(x0 + bathW + T, 3);
    if (!bal) rooms.push(mkRoom(att, x0, midY, bathW, bathH));
    const hallEnd = second ? roundFt(X1 - bathW - T, 3) : X1;
    addLounge(hallX, midY, roundFt(hallEnd - hallX, 3), bathH);
    if (second) rooms.push(mkRoom(second, roundFt(X1 - bathW, 3), midY, bathW, bathH));
  }
  if (!loungeMain) return null;

  for (const rct of slabRects) {
    const tr = mkTerrace(fIdx, tIdx++, rct.x, rct.y, rct.w, rct.h, 'Open Terrace');
    tr.isExtension = true;
    tr.isFrontSlabTerrace = true;
    rooms.push(tr);
  }
  labelTerraceComponents(rooms, externalStair.sharedEdge, externalStair);
  for (const rq of floorReq.rooms) {
    if (rq.required && !rooms.some((rm) => rm.id === rq.id)) return null;
  }
  return { floorIndex: fIdx, floorName: floorReq.floorName, rooms };
}

function labelTerraceComponents(rooms, stairEdge, externalStair = null) {
  const terraces = rooms.filter((r) => r.type === 'open_terrace');
  if (terraces.length === 0) return;
  if (terraces.length === 1) {
    terraces[0].name = 'Open Terrace';
    terraces[0].mergeGroup = 'open_terrace';
    return;
  }

  const touches = (a, b) => {
    const gapX = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w));
    const gapY = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h));
    const ovX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const ovY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    const gapLimit = (Boolean(a.isFrontSlabTerrace) !== Boolean(b.isFrontSlabTerrace)) ? (EXT + 0.18) : (T + 0.1);
    return (gapX <= gapLimit && ovY >= 0.4) || (gapY <= gapLimit && ovX >= 0.4);
  };

  const sr = externalStair?.rect || null;
  const touchesStair = (r) => {
    if (sr) {
      const gx = Math.max(r.x - (sr.x + sr.w), sr.x - (r.x + r.w), 0);
      const gy = Math.max(r.y - (sr.y + sr.h), sr.y - (r.y + r.h), 0);
      const ovX = Math.min(r.x + r.w, sr.x + sr.w) - Math.max(r.x, sr.x);
      const ovY = Math.min(r.y + r.h, sr.y + sr.h) - Math.max(r.y, sr.y);
      if ((gx <= EXT + 0.25 && ovY >= 1.5) || (gy <= EXT + 0.25 && ovX >= 1.5)) return true;
    }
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
    const hasFrontSlab = comp.some((x) => x.isFrontSlabTerrace);
    comps.push({ comp, area, hasStair, hasFrontSlab });
  }
  if (comps.length <= 1) {
    for (const t of terraces) {
      t.name = 'Open Terrace';
      t.mergeGroup = 'open_terrace';
    }
    return;
  }

  // Front Open Terrace (above Car Parking & stair-touching) ALWAYS stays the single unified "Open Terrace";
  // on F2 (no front slab terrace), the largest contiguous deck stays "Open Terrace".
  comps.sort((a, b) => ((b.hasFrontSlab ? 1 : 0) - (a.hasFrontSlab ? 1 : 0)) || (b.area - a.area));
  const anyFrontSlab = comps.some((c) => c.hasFrontSlab);
  for (const t of comps[0].comp) {
    t.name = 'Open Terrace';
    t.mergeGroup = 'open_terrace';
  }
  let balcIdx = 1;
  let entryIdx = 1;
  for (let i = 1; i < comps.length; i++) {
    const { comp, hasStair } = comps[i];
    if (hasStair && !anyFrontSlab) {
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

/** With `smallPlotOnly`, just the layouts without a separate dining: the last resort on longer plots. */
export function generateRawCandidates(input, requirements, { smallPlotOnly = false } = {}) {
  _activeAiPrefs = input.aiPreferences || null;
  try {
    const strategiesByFacing = {
      north: ['N_4COL_GRAND', 'N_3COL_VASTU', 'N_3COL_ALT', 'N_2COL_COMPACT'],
      south: ['S_REF_EAST_ENTRY', 'S_4COL_GRAND', 'S_3COL_VASTU', 'S_3COL_ALT', 'S_2COL_COMPACT'],
      east:  ['E_4ROW_GRAND', 'E_3ROW_VASTU', 'E_3ROW_ALT', 'E_SPINE_3BHK', 'E_2ROW_COMPACT'],
      west:  ['W_SPINE_VASTU', 'W_COMPACT_SPINE', 'W_4ROW_GRAND', 'W_3ROW_VASTU', 'W_3ROW_ALT', 'W_2ROW_COMPACT'],
    };

    const strategies = [...(strategiesByFacing[input.facing] || [])];
    // Short plots need the compact layouts; South uses them at any length for a front living hall.
    if (input.facing === 'south') strategies.push('S_FRONT_LIVING');
    else if (input.plotLength < 47) strategies.push({ north: 'N_FRONT_LIVING', east: 'E_TIGHT', west: 'W_TIGHT' }[input.facing]);
    const defer4Col = !input.hasDrawing && input.plotWidth >= 40 && input.plotWidth <= 50 && (input.facing === 'north' || input.facing === 'south');
    const primaryStrategies = defer4Col ? strategies.filter((s) => s !== 'N_4COL_GRAND' && s !== 'S_4COL_GRAND') : strategies;
    const fallbackStrategies = defer4Col ? strategies.filter((s) => s === 'N_4COL_GRAND' || s === 'S_4COL_GRAND') : [];
    const envConfigs = buildEnvelopeStairCandidates(input);
    const candidates = [];

    const runPass = (stratList) => {
      for (const cfg of envConfigs) {
        const { geom, extStair, parking } = cfg;

        const grounds = (smallPlotOnly ? [] : stratList).map((sid) => buildGroundByStrategy(sid, requirements.floors[0], geom, input));
        if (smallPlotOnly || input.plotLength < 47) {
          grounds.push(...smallPlotLayouts(pickGroundReqs(requirements.floors[0]), geom, input));
        }
        for (const groundBuilt of grounds) {
          if (!groundBuilt) continue;

          // Small-plot houses eat in the hall, so only they may leave out the dining.
          const mayMiss = (rq) => rq.type === 'dining' && groundBuilt.strategyId.endsWith('_SMALL_PLOT');
          const missingReq = requirements.floors[0].rooms.find(
            (rq) => rq.required && !mayMiss(rq) && !groundBuilt.rooms.some((rm) => rm.id === rq.id)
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
            const own = groundBuilt.strategyId.endsWith('_SMALL_PLOT') && smallPlotUpper(requirements.floors[f], floorPlans[0], geom, extStair);
            if (own) labelTerraceComponents(own.rooms, extStair.sharedEdge, extStair);
            const up = own || buildUpperFloorPlan(requirements.floors[f], floorPlans[0], geom, extStair)
              || (input.plotLength < 47 ? buildUpperTight(requirements.floors[f], geom, extStair) : null);
            if (!up) {
              upperOk = false;
              break;
            }
            extendUpperFloorRoomsToZeroLot(up, geom.upperFloorMeta, extStair);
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
    };

    runPass(primaryStrategies);
    if (candidates.length === 0 && fallbackStrategies.length > 0) {
      runPass(fallbackStrategies);
    }

    return candidates;
  } finally {
    _activeAiPrefs = null;
  }
}
