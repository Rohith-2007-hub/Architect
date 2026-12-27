/**
 * Staircase Manager (§7 + External Individual-House Staircase Spec).
 *
 * For Individual Houses (G, G+1, and G+2):
 *   - Staircase MUST sit OUTSIDE the enclosed building envelope, attached flush
 *     to the house's main outer wall (front preferred; rear fallback only when
 *     front cannot fit parking + main entry + stair without breaking rules).
 *   - Width (along attached outer wall): 11.0 ft min – 13.0 ft max.
 *   - Depth (projecting outward from outer wall): 8.0 ft min – 10.0 ft max.
 *   - Flights prefer geographic South (+y) ascent whenever geometry permits.
 */

import { STAIR_CONFIG } from './config/floorBhkConfig.js';
import { roundFt, clamp, rectsOverlapArea, EPS } from './config/units.js';

const OPPOSITE_SIDE = Object.freeze({
  north: 'south',
  south: 'north',
  east: 'west',
  west: 'east',
});

/**
 * Exact distance (ft) from the outer edge of `rect` facing the compound wall
 * to the plot boundary on that side (front road boundary or rear boundary).
 */
export function computeStairToCompoundGapFt(rect, plotGeom, positionLabel = 'front') {
  const targetSide = positionLabel === 'rear'
    ? (plotGeom.sides?.rear || OPPOSITE_SIDE[plotGeom.facing] || 'south')
    : plotGeom.facing;
  if (targetSide === 'north') return roundFt(rect.y, 3);
  if (targetSide === 'south') return roundFt(plotGeom.plotH - (rect.y + rect.h), 3);
  if (targetSide === 'west') return roundFt(rect.x, 3);
  return roundFt(plotGeom.plotW - (rect.x + rect.w), 3);
}

function shouldAttachToFrontWing(plotGeom, attachSide, startAlongWall, wWall, positionLabel) {
  if (positionLabel !== 'front' || !plotGeom.frontWingRect || attachSide !== plotGeom.facing) {
    return false;
  }
  const wing = plotGeom.frontWingRect;
  const w0 = (attachSide === 'north' || attachSide === 'south') ? wing.x : wing.y;
  const w1 = (attachSide === 'north' || attachSide === 'south') ? wing.x + wing.w : wing.y + wing.h;
  return startAlongWall >= w0 - 0.05 && startAlongWall + wWall <= w1 + 0.05;
}

/**
 * Build an external staircase attached flush to `attachSide` of `plotGeom.outerRect`
 * (or `plotGeom.frontWingRect` when Option 3 L-shaped front wing is active and the stair
 * attaches along the stepped-forward wing face).
 *
 * @param {object} plotGeom Plot geometry descriptor
 * @param {'north'|'south'|'east'|'west'} attachSide Outer wall edge of house where stair attaches
 * @param {number} startAlongWall Coordinate (x for N/S wall, y for E/W wall) of stair's min corner along wall
 * @param {number} stairWidth Parallel to outer wall (strictly 11..13 ft)
 * @param {number} stairDepth Perpendicular projection outward from outer wall (strictly 8..10 ft)
 * @param {string} [positionLabel='front'] 'front' | 'rear' | 'side'
 */
export function buildExternalStaircase(plotGeom, attachSide, startAlongWall, stairWidth, stairDepth, positionLabel = 'front', floorCount = 2) {
  const wWall = roundFt(stairWidth, 3);
  const dOut = roundFt(stairDepth, 3);
  const attachedToFrontWing = shouldAttachToFrontWing(plotGeom, attachSide, startAlongWall, wWall, positionLabel);
  const outer = attachedToFrontWing ? plotGeom.frontWingRect : plotGeom.outerRect;

  let rect;
  let sharedEdge;
  let approachRect;
  let entrySide;

  if (attachSide === 'north') {
    const x = roundFt(startAlongWall, 3);
    const y = roundFt(outer.y - dOut, 3);
    rect = { x, y, w: wWall, h: dOut };
    sharedEdge = { side: 'north', orientation: 'h', start: x, end: roundFt(x + wWall, 3), wallPos: outer.y };
    approachRect = { x: roundFt(x - 0.25, 3), y: roundFt(Math.max(0, y - 2.5), 3), w: roundFt(wWall + 0.5, 3), h: roundFt(Math.min(2.5, y), 3) };
    entrySide = 'north';
  } else if (attachSide === 'south') {
    const x = roundFt(startAlongWall, 3);
    const y = roundFt(outer.y + outer.h, 3);
    rect = { x, y, w: wWall, h: dOut };
    sharedEdge = { side: 'south', orientation: 'h', start: x, end: roundFt(x + wWall, 3), wallPos: y };
    approachRect = { x: roundFt(x - 0.25, 3), y: roundFt(y + dOut, 3), w: roundFt(wWall + 0.5, 3), h: roundFt(Math.min(2.5, plotGeom.plotH - (y + dOut)), 3) };
    entrySide = 'south';
  } else if (attachSide === 'east') {
    const x = roundFt(outer.x + outer.w, 3);
    const y = roundFt(startAlongWall, 3);
    rect = { x, y, w: dOut, h: wWall };
    sharedEdge = { side: 'east', orientation: 'v', start: y, end: roundFt(y + wWall, 3), wallPos: x };
    approachRect = { x: roundFt(x + dOut, 3), y: roundFt(y - 0.25, 3), w: roundFt(Math.min(2.5, plotGeom.plotW - (x + dOut)), 3), h: roundFt(wWall + 0.5, 3) };
    entrySide = 'east';
  } else {
    const x = roundFt(outer.x - dOut, 3);
    const y = roundFt(startAlongWall, 3);
    rect = { x, y, w: dOut, h: wWall };
    sharedEdge = { side: 'west', orientation: 'v', start: y, end: roundFt(y + wWall, 3), wallPos: outer.x };
    approachRect = { x: roundFt(Math.max(0, x - 2.5), 3), y: roundFt(y - 0.25, 3), w: roundFt(Math.min(2.5, x), 3), h: roundFt(wWall + 0.5, 3) };
    entrySide = 'west';
  }

  // Compute real dog-leg internal stair flights inside the external enclosure (with 0.5 ft parapet/wall margin)
  const pad = 0.5;
  const inner = {
    x: roundFt(rect.x + pad, 3),
    y: roundFt(rect.y + pad, 3),
    w: roundFt(rect.w - 2 * pad, 3),
    h: roundFt(rect.h - 2 * pad, 3),
  };

  // Orient flights:
  //   - North/South stairs: run East↔West so Flight 1 walks away from terrace and Flight 2 finishes
  //     directly on the terrace-adjacent side (`upperLandingRect` / `upperTerraceEdge`), NEVER trapping
  //     arrivals at the outer road parapet (`plotLength < 60` AND `plotLength >= 60`).
  //   - East/West stairs: run North↔South (`inner.h = 10–12 ft`) with South ascent on Flight 1 and
  //     North return on Flight 2 arriving cleanly onto the North terrace-adjacent landing (`ul`).
  const runNS = attachSide === 'east' || attachSide === 'west';
  const mainOuter = plotGeom.outerRect;
  const terraceOnEast = (attachSide === 'north' || attachSide === 'south')
    ? Math.abs(rect.x - mainOuter.x) <= Math.abs((mainOuter.x + mainOuter.w) - (rect.x + rect.w))
    : false;
  // One flight pair per storey: the last one reaches the roof, where the water tanks are.
  const tiers = Math.max(1, floorCount);
  const stairOpts = { runNS, terraceOnEast, rect, floorCount, tiers };
  const stairGeom = buildDoglegInside(inner, runNS, entrySide, attachSide, stairOpts);

  // Compute explicit non-overlapping upper-floor flat landing slab + upperFlights inside `inner`
  // aligned identically with Tier 0 (`flights`) so upper-floor doors & terrace gates NEVER cover treads!
  const upperLayout = computeUpperStairLayout(inner, attachSide, sharedEdge, stairOpts, stairGeom);
  stairGeom.upperLandingRect = upperLayout.upperLandingRect;
  stairGeom.upperLandingDepthFt = upperLayout.upperLandingDepthFt;
  stairGeom.upperLandingSide = upperLayout.upperLandingSide;
  stairGeom.upperLandingEdge = upperLayout.upperLandingEdge;
  stairGeom.upperTerraceEdge = upperLayout.upperTerraceEdge || null;
  stairGeom.upperFlights = upperLayout.upperFlights;
  stairGeom.upperLandings = upperLayout.upperLandings;
  stairGeom.tiers = tiers;

  const stairToCompoundGapFt = computeStairToCompoundGapFt(rect, plotGeom, positionLabel);
  const frontGapFt = positionLabel === 'front' ? stairToCompoundGapFt : null;

  return {
    id: 'ext_stair',
    name: 'External Staircase',
    isExternal: true,
    attachSide,
    positionLabel, // 'front' | 'rear'
    attachedToFrontWing,
    floorCount,
    tiers,
    stairWidthFt: wWall,
    stairDepthFt: dOut,
    stairToCompoundGapFt,
    frontGapFt,
    rect,
    innerRect: inner,
    sharedEdge,
    approachRect,
    wallThickness: pad,
    areaSqFt: roundFt(rect.w * rect.h, 2),
    stairInfo: stairGeom,
  };
}

function computeUpperStairLayout(inner, attachSide, sharedEdge = null, opts = {}, baseGeom = null) {
  const side = OPPOSITE_SIDE[attachSide] || 'south';
  const outerBox = opts.rect || {
    x: roundFt(inner.x - 0.5, 3),
    y: roundFt(inner.y - 0.5, 3),
    w: roundFt(inner.w + 1.0, 3),
    h: roundFt(inner.h + 1.0, 3),
  };

  if (attachSide === 'north' || attachSide === 'south') {
    // Flights run E↔W in `remW` and Step 16 ALWAYS arrives straight into `upperLandingRect` along the
    // Front-Open-Terrace-adjacent side (`upperTerraceEdge`), spanning full `inner.h` so it touches BOTH
    // `upperTerraceEdge` (F1 Front Open Terrace) AND `sharedEdge` (F2 on G+2) with ZERO flight overlap!
    const terraceOnEast = opts.terraceOnEast !== undefined ? opts.terraceOnEast : true;
    const ulW = roundFt(clamp(inner.w * 0.27, 2.75, 3.0), 2);
    const ulX = terraceOnEast ? roundFt(inner.x + inner.w - ulW, 3) : inner.x;
    const upperLandingRect = { x: ulX, y: inner.y, w: ulW, h: inner.h };
    const edge = sharedEdge
      ? { side, orientation: sharedEdge.orientation, start: ulX, end: roundFt(ulX + ulW, 3), wallPos: sharedEdge.wallPos }
      : null;
    const upperTerraceEdge = {
      side: terraceOnEast ? 'east' : 'west',
      orientation: 'v',
      start: inner.y,
      end: roundFt(inner.y + inner.h, 3),
      wallPos: terraceOnEast ? roundFt(outerBox.x + outerBox.w, 3) : outerBox.x,
    };
    const flights = baseGeom?.flights ? baseGeom.flights.map((f) => ({ ...f, rect: { ...f.rect } })) : [];
    const landings = baseGeom?.landings ? baseGeom.landings.map((l) => ({ ...l })) : [];
    return {
      upperLandingRect,
      upperLandingDepthFt: ulW,
      upperLandingSide: side,
      upperLandingEdge: edge,
      upperTerraceEdge,
      upperFlights: flights,
      upperLandings: landings,
    };
  }

  // East / West stairs: flights run N↔S with full flight width (3.0–4.25 ft); Step 16 arrives at the
  // North top flat landing (`topLandH = 2.70–3.00 ft`), touching BOTH North `Front Open Terrace` AND
  // the house wall `sharedEdge` (`>= 2.70 ft` span) with ZERO overlap against `flight_1` or `flight_2`!
  const topLandH = baseGeom?._topLandH ?? roundFt(clamp(inner.h * 0.26, 2.70, 3.0), 2);
  const tiers = opts.tiers ?? 1;
  const f2Rect = baseGeom?.flights?.[1]?.rect;
  const gap = baseGeom?._gap ?? 0.5;
  const upperLandingRect = tiers >= 2
    ? { x: inner.x, y: inner.y, w: inner.w, h: topLandH }
    : attachSide === 'west'
      ? {
          x: roundFt((f2Rect ? f2Rect.x : inner.x + inner.w * 0.5) - gap / 2, 3),
          y: inner.y,
          w: roundFt((inner.x + inner.w) - ((f2Rect ? f2Rect.x : inner.x + inner.w * 0.5) - gap / 2), 3),
          h: topLandH,
        }
      : {
          x: inner.x,
          y: inner.y,
          w: roundFt(((f2Rect ? f2Rect.x + f2Rect.w : inner.x + inner.w * 0.5) + gap / 2) - inner.x, 3),
          h: topLandH,
        };
  const houseSideSpan = attachSide === 'west'
    ? {
        start: roundFt((f2Rect ? f2Rect.x : inner.x + inner.w * 0.5) - gap / 2, 3),
        end: roundFt(inner.x + inner.w, 3),
      }
    : {
        start: inner.x,
        end: roundFt((f2Rect ? f2Rect.x + f2Rect.w : inner.x + inner.w * 0.5) + gap / 2, 3),
      };
  const upperTerraceEdge = {
    side: 'north',
    orientation: 'h',
    start: houseSideSpan.start,
    end: houseSideSpan.end,
    wallPos: outerBox.y,
  };
  const edge = sharedEdge
    ? {
        side,
        orientation: sharedEdge.orientation,
        start: upperLandingRect.y,
        end: roundFt(upperLandingRect.y + upperLandingRect.h, 3),
        wallPos: sharedEdge.wallPos,
      }
    : null;
  const flights = baseGeom?.flights ? baseGeom.flights.map((f) => ({ ...f, rect: { ...f.rect } })) : [];
  const landings = baseGeom?.landings ? baseGeom.landings.map((l) => ({ ...l })) : [];
  return {
    upperLandingRect,
    upperLandingDepthFt: topLandH,
    upperLandingSide: side,
    upperLandingEdge: edge,
    upperTerraceEdge,
    upperFlights: flights,
    upperLandings: landings,
  };
}

function buildDoglegInside(rect, runNS, entrySide, attachSide = 'south', opts = {}) {
  const { floorToFloorHeight, preferredRisers, railGapFt } = STAIR_CONFIG;
  const risers = preferredRisers;
  const halfRisers = Math.ceil(risers / 2); // 8 risers per flight
  const treadsPerFlight = halfRisers - 1;   // 7 treads per flight
  const riserInches = roundFt((floorToFloorHeight * 12) / risers, 2);

  if (runNS) {
    // East / West external stairs: flights run North↔South inside the external enclosure.
    // Flight 1 (road side) descends South to South mid-landing; Flight 2 (house side) ascends North
    // stopping cleanly before the North top flat landing (`topLandH`) so Step 16 exits directly onto
    // Front Open Terrace (`G`/`G+1`) or shared `F1`/`F2` flat landing (`G+2`) with ZERO overlap!
    const gap = clamp(railGapFt, 0.35, Math.max(0.35, rect.w - 6.0));
    const flightW = roundFt(clamp((rect.w - gap) / 2, 3.0, 4.75), 2);
    const totalFlightsW = 2 * flightW + gap;
    const xStart = roundFt(rect.x + (rect.w - totalFlightsW) / 2, 3);
    const topLandH = roundFt(clamp(rect.h * 0.26, 2.70, 3.0), 2);
    const landingDepth = roundFt(clamp(Math.min(flightW, 3.0), 2.45, Math.max(2.45, rect.h - topLandH - 4.8)), 2);
    const flightLen2 = roundFt(rect.h - topLandH - landingDepth, 3);
    const tiers = opts.tiers ?? 1;
    const flightLen1 = tiers >= 2 ? flightLen2 : roundFt(rect.h - landingDepth, 3);
    const f1Y = tiers >= 2 ? roundFt(rect.y + topLandH, 3) : rect.y;
    const f2Y = roundFt(rect.y + topLandH, 3);
    const treadInches = roundFt((flightLen2 / treadsPerFlight) * 12, 2);

    const leftFlightRect = { x: xStart, y: f1Y, w: flightW, h: flightLen1 };
    const rightFlightRect = { x: roundFt(xStart + flightW + gap, 3), y: f2Y, w: flightW, h: flightLen2 };
    const landing = { x: xStart, y: roundFt(rect.y + rect.h - landingDepth, 3), w: roundFt(totalFlightsW, 3), h: landingDepth };

    if (attachSide === 'east') {
      const f1Rect = { x: roundFt(xStart + flightW + gap, 3), y: f1Y, w: flightW, h: flightLen1 };
      const f2Rect = { x: xStart, y: f2Y, w: flightW, h: flightLen2 };
      return {
        stairType: 'dogleg',
        risers,
        riserInches,
        treadInches,
        flightWidthFt: flightW,
        principalAscentDir: 'south',
        isSouthAscent: true,
        _topLandH: topLandH,
        _gap: gap,
        entryEdge: { side: 'north', orientation: 'h', start: f1Rect.x, end: roundFt(f1Rect.x + flightW, 3), wallPos: roundFt(rect.y - 0.5, 3) },
        flights: [
          { id: 'flight_1', rect: f1Rect, treads: treadsPerFlight, direction: 'south', startStep: 1, endStep: halfRisers },
          { id: 'flight_2', rect: f2Rect, treads: treadsPerFlight, direction: 'north', startStep: halfRisers + 1, endStep: risers },
        ],
        landings: [landing],
        headroomOk: true,
        entrySide,
        proportionsOk: flightW >= 2.9 && treadInches >= 8.2 && riserInches <= 8.0,
      };
    }

    // West-facing (or fallback): Flight 1 on West (road), Flight 2 on East (house).
    return {
      stairType: 'dogleg',
      risers,
      riserInches,
      treadInches,
      flightWidthFt: flightW,
      principalAscentDir: 'south',
      isSouthAscent: true,
      _topLandH: topLandH,
      _gap: gap,
      entryEdge: { side: 'north', orientation: 'h', start: leftFlightRect.x, end: roundFt(leftFlightRect.x + flightW, 3), wallPos: roundFt(rect.y - 0.5, 3) },
      flights: [
        { id: 'flight_1', rect: leftFlightRect, treads: treadsPerFlight, direction: 'south', startStep: 1, endStep: halfRisers },
        { id: 'flight_2', rect: rightFlightRect, treads: treadsPerFlight, direction: 'north', startStep: halfRisers + 1, endStep: risers },
      ],
      landings: [landing],
      headroomOk: true,
      entrySide,
      proportionsOk: flightW >= 2.9 && treadInches >= 8.2 && riserInches <= 8.0,
    };
  }

  // North & South external stairs: flights run East↔West inside 11–13 × 7.5–10 ft box.
  // Flight 1 sits along the outer ROAD edge moving away from Front Open Terrace;
  // Flight 2 sits along the inner HOUSE edge returning directly into `ul` on the terrace-adjacent side!
  const terraceOnEast = opts.terraceOnEast !== undefined ? opts.terraceOnEast : true;
  const ulW = roundFt(clamp(rect.w * 0.27, 2.75, 3.0), 2);
  const ulX = terraceOnEast ? roundFt(rect.x + rect.w - ulW, 3) : rect.x;
  const remW = roundFt(rect.w - ulW, 3);
  const gap = clamp(railGapFt, 0.3, Math.max(0.3, rect.h - 6.0));
  const flightW = Math.floor(((rect.h - gap) / 2) * 1000) / 1000;
  const totalFlightsH = roundFt(2 * flightW + gap, 3);
  const yStart = roundFt(rect.y + (rect.h - totalFlightsH) / 2, 3);
  const landingDepth = roundFt(clamp(Math.min(flightW, 2.75), 2.25, Math.max(2.25, remW - 4.75)), 2);
  const flightLen = roundFt(remW - landingDepth, 3);
  const treadInches = roundFt((flightLen / treadsPerFlight) * 12, 2);

  const fX = terraceOnEast ? roundFt(rect.x + landingDepth, 3) : roundFt(rect.x + ulW, 3);
  const yNorthFlight = yStart;
  const ySouthFlight = roundFt(yStart + flightW + gap, 3);
  const f1Y = attachSide === 'south' ? ySouthFlight : yNorthFlight;
  const f2Y = attachSide === 'south' ? yNorthFlight : ySouthFlight;
  const f1Rect = { x: fX, y: f1Y, w: flightLen, h: flightW };
  const f2Rect = { x: fX, y: f2Y, w: flightLen, h: flightW };
  const landing = terraceOnEast
    ? { x: rect.x, y: yStart, w: landingDepth, h: totalFlightsH }
    : { x: roundFt(rect.x + ulW + flightLen, 3), y: yStart, w: landingDepth, h: totalFlightsH };
  const f1Dir = terraceOnEast ? 'west' : 'east';
  const f2Dir = terraceOnEast ? 'east' : 'west';
  const roadWallPos = attachSide === 'north' ? roundFt(rect.y - 0.5, 3) : roundFt(rect.y + rect.h + 0.5, 3);

  return {
    stairType: 'dogleg',
    risers,
    riserInches,
    treadInches,
    flightWidthFt: flightW,
    principalAscentDir: f1Dir,
    isSouthAscent: false,
    entryEdge: { side: attachSide === 'north' ? 'north' : 'south', orientation: 'h', start: ulX, end: roundFt(ulX + ulW, 3), wallPos: roadWallPos },
    flights: [
      { id: 'flight_1', rect: f1Rect, treads: treadsPerFlight, direction: f1Dir, startStep: 1, endStep: halfRisers },
      { id: 'flight_2', rect: f2Rect, treads: treadsPerFlight, direction: f2Dir, startStep: halfRisers + 1, endStep: risers },
    ],
    landings: [landing],
    headroomOk: true,
    entrySide,
    proportionsOk: flightW >= 2.9 && treadInches >= 8.2 && riserInches <= 8.0,
  };
}

/**
 * Validate an external staircase strictly against the user's dimensional & attachment rules.
 */
export function validateExternalStaircase(extStair, plotGeom, parking, mainEntranceDoor) {
  const issues = [];
  if (!extStair) {
    return { passed: false, issues: [{ code: 'EXT_STAIR_MISSING', message: 'Individual house is missing its required external attached staircase.' }] };
  }

  // 1. Exact size constraints: 11–13 ft width, 8–10 ft depth
  if (extStair.stairWidthFt < STAIR_CONFIG.externalMinWidthFt - EPS || extStair.stairWidthFt > STAIR_CONFIG.externalMaxWidthFt + EPS) {
    issues.push({
      code: 'EXT_STAIR_WIDTH_OUT_OF_RANGE',
      message: `External staircase width (${extStair.stairWidthFt} ft) must be between ${STAIR_CONFIG.externalMinWidthFt} and ${STAIR_CONFIG.externalMaxWidthFt} ft.`,
    });
  }
  const maxAllowedDepth = plotGeom.plotLength < 60
    ? STAIR_CONFIG.externalMaxDepthShortPlotFt
    : STAIR_CONFIG.externalMaxDepthFt;
  if (extStair.stairDepthFt < STAIR_CONFIG.externalMinDepthFt - EPS || extStair.stairDepthFt > maxAllowedDepth + EPS) {
    issues.push({
      code: 'EXT_STAIR_DEPTH_OUT_OF_RANGE',
      message: `External staircase depth (${extStair.stairDepthFt} ft) must be between ${STAIR_CONFIG.externalMinDepthFt} and ${maxAllowedDepth} ft for a ${plotGeom.plotLength} ft plot.`,
    });
  }

  // 2. Strictly inside plot boundary
  const r = extStair.rect;
  const pr = plotGeom.plotRect;
  if (r.x < -EPS || r.y < -EPS || r.x + r.w > pr.w + EPS || r.y + r.h > pr.h + EPS) {
    issues.push({ code: 'EXT_STAIR_OUT_OF_PLOT', message: 'External staircase extends outside plot boundary.' });
  }

  // 3. Strictly outside house outerRect (and optional frontWingRect) & flush-attached along one edge
  const o = plotGeom.outerRect;
  const wing = plotGeom.frontWingRect || null;
  const overlapsBox = (box) => {
    const ox = Math.min(r.x + r.w, box.x + box.w) - Math.max(r.x, box.x);
    const oy = Math.min(r.y + r.h, box.y + box.h) - Math.max(r.y, box.y);
    return ox > 0.02 && oy > 0.02;
  };
  if (overlapsBox(o) || (wing && overlapsBox(wing))) {
    issues.push({ code: 'EXT_STAIR_OVERLAPS_BUILDING', message: 'External staircase overlaps the enclosed building envelope.' });
  }
  const se = extStair.sharedEdge;
  if (!se) {
    issues.push({ code: 'EXT_STAIR_NOT_ATTACHED', message: 'External staircase is not attached to the house main outer wall.' });
  } else {
    const matchesEdge = (box) => {
      if (se.orientation === 'h') {
        const spanOk = se.start >= box.x - 0.05 && se.end <= box.x + box.w + 0.05;
        const posOk = se.side === 'north'
          ? Math.abs(se.wallPos - box.y) <= 0.05
          : Math.abs(se.wallPos - (box.y + box.h)) <= 0.05;
        return spanOk && posOk;
      }
      const spanOk = se.start >= box.y - 0.05 && se.end <= box.y + box.h + 0.05;
      const posOk = se.side === 'west'
        ? Math.abs(se.wallPos - box.x) <= 0.05
        : Math.abs(se.wallPos - (box.x + box.w)) <= 0.05;
      return spanOk && posOk;
    };
    const wallSpanOk = matchesEdge(o) || (wing && matchesEdge(wing));
    if (!wallSpanOk) {
      issues.push({ code: 'EXT_STAIR_OVERHANGS_WALL', message: 'External staircase extends past the end of the house outer wall.' });
    }
  }

  // 4. Must NOT overlap parking bay
  if (parking?.bayRect) {
    const b = parking.bayRect;
    const px = Math.min(r.x + r.w, b.x + b.w) - Math.max(r.x, b.x);
    const py = Math.min(r.y + r.h, b.y + b.h) - Math.max(r.y, b.y);
    if (px > 0.05 && py > 0.05) {
      issues.push({ code: 'EXT_STAIR_OVERLAPS_PARKING', message: 'External staircase overlaps the parking bay.' });
    }
  }

  // 5. Must NOT block main entrance door
  if (mainEntranceDoor && se && mainEntranceDoor.side === se.side) {
    const d0 = se.orientation === 'h' ? mainEntranceDoor.x : mainEntranceDoor.y;
    const d1 = se.orientation === 'h' ? mainEntranceDoor.xEnd : mainEntranceDoor.yEnd;
    if (Math.min(d1, se.end) - Math.max(d0, se.start) > -0.25) {
      issues.push({ code: 'EXT_STAIR_BLOCKS_MAIN_DOOR', message: 'External staircase blocks the main entrance door.' });
    }
  }

  // 6. Front staircase-to-compound-wall gap: min 2.0 ft (Opt 1 & 2) and 4.0–6.0 ft (Opt 3 Open Yard)!
  if (extStair.positionLabel === 'front') {
    const gapFt = computeStairToCompoundGapFt(r, plotGeom, 'front');
    if (gapFt < STAIR_CONFIG.externalCompactGapMinFt - EPS) {
      issues.push({
        code: 'EXT_STAIR_FRONT_GAP_TOO_SMALL',
        message: `Gap between front external staircase and compound wall (${roundFt(gapFt, 2)} ft) is below the 2 ft minimum.`,
      });
    } else if (gapFt > STAIR_CONFIG.externalYardGapMaxFt + 0.05) {
      issues.push({
        code: 'EXT_STAIR_FRONT_GAP_TOO_LARGE',
        message: `Gap between front external staircase and compound wall (${roundFt(gapFt, 2)} ft) exceeds 6 ft maximum.`,
      });
    }
  }

  // 7. Upper-floor flat landing slab & non-overlapping upperFlights check (when present)
  const ul = extStair.stairInfo?.upperLandingRect;
  if (ul && extStair.innerRect && se) {
    const inn = extStair.innerRect;
    const insideInn = ul.x >= inn.x - 0.05 && ul.y >= inn.y - 0.05
      && ul.x + ul.w <= inn.x + inn.w + 0.05 && ul.y + ul.h <= inn.y + inn.h + 0.05;
    const pad = extStair.wallThickness ?? 0.5;
    const flushToWall = extStair.attachSide === 'north'
      ? Math.abs((ul.y + ul.h + pad) - se.wallPos) <= 0.06
      : extStair.attachSide === 'south'
        ? Math.abs((ul.y - pad) - se.wallPos) <= 0.06
        : extStair.attachSide === 'east'
          ? Math.abs((ul.x - pad) - se.wallPos) <= 0.06
          : Math.abs((ul.x + ul.w + pad) - se.wallPos) <= 0.06;
    if (!insideInn || !flushToWall) {
      issues.push({
        code: 'EXT_STAIR_UPPER_LANDING_INVALID',
        message: 'Upper-floor staircase flat landing does not align cleanly inside the stair enclosure along the house wall.',
      });
    }
    const allFlights = [
      ...(extStair.stairInfo?.flights || []),
      ...(extStair.stairInfo?.upperFlights || []),
    ];
    for (const fl of allFlights) {
      const fr = fl.rect;
      const fInside = fr.x >= inn.x - 0.05 && fr.y >= inn.y - 0.05
        && fr.x + fr.w <= inn.x + inn.w + 0.05 && fr.y + fr.h <= inn.y + inn.h + 0.05;
      if (!fInside || rectsOverlapArea(ul, fr) > 0.02) {
        issues.push({
          code: 'EXT_STAIR_UPPER_LANDING_OVERLAPS_FLIGHT',
          message: `Upper-floor staircase landing overlaps ${fl.id} or flight extends outside stair enclosure.`,
        });
      }
    }
    const allLandings = [
      ...(extStair.stairInfo?.landings || []),
      ...(extStair.stairInfo?.upperLandings || []),
    ];
    for (const ml of allLandings) {
      if (rectsOverlapArea(ul, ml) > 0.02) {
        issues.push({
          code: 'EXT_STAIR_UPPER_LANDING_OVERLAPS_FLIGHT',
          message: 'Upper-floor staircase flat landing overlaps mid-landing slab.',
        });
      }
    }
  }

  return { passed: issues.length === 0, issues };
}

/**
 * Legacy helper retained for compatibility if an internal stair strategy is added later (e.g. Duplex).
 */
export function buildStairGeometry(rect, stairType = 'dogleg', preferredAscentDir = 'south', entrySide = 'north') {
  return buildDoglegInside(rect, rect.h >= rect.w - 0.1, entrySide);
}
