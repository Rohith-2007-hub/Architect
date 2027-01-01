/**
 * Pure Vector SVG Residential Floor-Plan Renderer (§23).
 * Completely decoupled from the generation engine — reads validated North-up
 * geometry and transforms it into a crisp, viewer-facing architectural SVG
 * where the ROAD-FACING side is ALWAYS at the bottom facing the viewer,
 * with ALL text horizontally upright and an accurate rotated North arrow.
 */

import { formatLength, formatDims, formatArea, formatCents, roundFt } from '../engine/config/units.js';
import { getVastuZoneForPoint } from '../engine/directionMapper.js';
import { houseShell } from '../engine/houseShell.js';

export const ROOM_FILLS = Object.freeze({
  living:         '#f9f8f7',
  drawing:        '#f6f4f2',
  dining:         '#f6f4f0',
  kitchen:        '#f7f1ee',
  pooja:          '#f4f0e4',
  master_bedroom: '#f0f2f0',
  other_bedroom:  '#f3f5f2',
  attached_bath:  '#edf2f3',
  common_bath:    '#eaeff0',
  utility:        '#f3f2f1',
  store:          '#f1efec',
  foyer:          '#f3f2f1',
  passage:        '#f6f5f3',
  staircase:      '#eeedea',
  family_lounge:  '#f7f6f5',
  open_terrace:   '#eef0ec',
  shaft:          '#e7e6e5',
});

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Where the plot sits on the drawing: units per foot, and the margins before the plot's corner. */
export const PLAN_SHEET = Object.freeze({ scale: 14, padLeft: 112, padTop: 104 });

/**
 * Create pure coordinate transform from world North-up coords (+x East, +y South)
 * into viewer-facing coords where the road-facing side is ALWAYS at the bottom.
 */
function createViewTransform(facing, plotW, plotH) {
  if (facing === 'north') {
    // 180° rotation: Top=S, Bottom=N (Road), Left=E, Right=W, North Arrow DOWN
    return {
      viewW: plotW,
      viewH: plotH,
      northAngle: 180,
      cardinals: { top: 'SOUTH', bottom: 'NORTH', left: 'EAST', right: 'WEST' },
      edgeKeyToSide: { top: 'south', bottom: 'north', left: 'east', right: 'west' },
      dirMap: { north: 'down', south: 'up', east: 'left', west: 'right' },
      toViewPt: (x, y) => ({ x: roundFt(plotW - x, 3), y: roundFt(plotH - y, 3) }),
      toViewRect: (r) => ({ x: roundFt(plotW - (r.x + r.w), 3), y: roundFt(plotH - (r.y + r.h), 3), w: r.w, h: r.h }),
      toViewOrient: (o) => o,
    };
  }
  if (facing === 'east') {
    // 90° CW rotation: Top=W, Bottom=E (Road), Left=S, Right=N, North Arrow RIGHT
    return {
      viewW: plotH,
      viewH: plotW,
      northAngle: 90,
      cardinals: { top: 'WEST', bottom: 'EAST', left: 'SOUTH', right: 'NORTH' },
      edgeKeyToSide: { top: 'west', bottom: 'east', left: 'south', right: 'north' },
      dirMap: { north: 'right', south: 'left', east: 'down', west: 'up' },
      toViewPt: (x, y) => ({ x: roundFt(plotH - y, 3), y: roundFt(x, 3) }),
      toViewRect: (r) => ({ x: roundFt(plotH - (r.y + r.h), 3), y: roundFt(r.x, 3), w: r.h, h: r.w }),
      toViewOrient: (o) => (o === 'h' ? 'v' : 'h'),
    };
  }
  if (facing === 'west') {
    // 90° CCW rotation: Top=E, Bottom=W (Road), Left=N, Right=S, North Arrow LEFT
    return {
      viewW: plotH,
      viewH: plotW,
      northAngle: -90,
      cardinals: { top: 'EAST', bottom: 'WEST', left: 'NORTH', right: 'SOUTH' },
      edgeKeyToSide: { top: 'east', bottom: 'west', left: 'north', right: 'south' },
      dirMap: { north: 'left', south: 'right', east: 'up', west: 'down' },
      toViewPt: (x, y) => ({ x: roundFt(y, 3), y: roundFt(plotW - x, 3) }),
      toViewRect: (r) => ({ x: roundFt(r.y, 3), y: roundFt(plotW - (r.x + r.w), 3), w: r.h, h: r.w }),
      toViewOrient: (o) => (o === 'h' ? 'v' : 'h'),
    };
  }
  // facing === 'south': 0° rotation: Top=N, Bottom=S (Road), Left=W, Right=E, North Arrow UP
  return {
    viewW: plotW,
    viewH: plotH,
    northAngle: 0,
    cardinals: { top: 'NORTH', bottom: 'SOUTH', left: 'WEST', right: 'EAST' },
    edgeKeyToSide: { top: 'north', bottom: 'south', left: 'west', right: 'east' },
    dirMap: { north: 'up', south: 'down', east: 'right', west: 'left' },
    toViewPt: (x, y) => ({ x: roundFt(x, 3), y: roundFt(y, 3) }),
    toViewRect: (r) => ({ x: r.x, y: r.y, w: r.w, h: r.h }),
    toViewOrient: (o) => o,
  };
}

/** Map wall endpoints {x0/x, y0/y, xEnd/x1, yEnd/y1} into a view rect. */
function wallSegToViewRect(seg, vt) {
  const x0 = seg.x0 ?? seg.x;
  const y0 = seg.y0 ?? seg.y;
  const x1 = seg.x1 ?? seg.xEnd;
  const y1 = seg.y1 ?? seg.yEnd;
  return vt.toViewRect({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
}

/** Exact view-space pixel rect for ENTRY / F1 ENTRY / F2 ENTRY / BACK DOOR badge. */
function getDoorBadgeBox(d, px, py, ps, vt, floorIndex, upperHouseEntryDoorId) {
  if (!d || d.isTerraceGate || d.kind === 'open_arch') return null;
  const isMain = d.kind === 'main_door';
  const isUpperEntry = floorIndex >= 1 && (Boolean(d.isMainUpperEntry) || d.id === upperHouseEntryDoorId);
  const isRear = d.kind === 'rear_door';
  if (!isMain && !isUpperEntry && !isRear) return null;

  const vr = wallSegToViewRect(d, vt);
  const x = px(vr.x);
  const y = py(vr.y);
  const w = Math.max(2, ps(vr.w));
  const h = Math.max(2, ps(vr.h));
  const vo = vt.toViewOrient(d.orientation);
  const vSwing = vt.dirMap[d.swingDir];

  if (isMain) {
    let mx = x + w / 2;
    let my = y + h + 11;
    if (vo === 'v') {
      mx = vSwing === 'right' ? x - 25 : x + w + 25;
      my = y + h / 2;
    }
    return { x: mx - 22, y: my - 6.5, w: 44, h: 13, mx, my, label: 'ENTRY', fill: '#855938', fontSize: 7.2 };
  }
  if (isUpperEntry) {
    const label = `F${floorIndex} ENTRY`;
    const bw = 48;
    let mx = x + w / 2;
    let my = y + h / 2;
    if (vo === 'h') my = vSwing === 'down' ? y - 10 : y + h + 10;
    else mx = vSwing === 'right' ? x - bw / 2 - 4 : x + w + bw / 2 + 4;
    return { x: mx - bw / 2, y: my - 6.5, w: bw, h: 13, mx, my, label, fill: '#7b6958', fontSize: 6.8 };
  }
  const mx = x + w / 2;
  const my = y - 11;
  return { x: mx - 28, y: my - 6.5, w: 56, h: 13, mx, my, label: 'BACK DOOR', fill: '#2b5a56', fontSize: 6.8 };
}

function boxesOverlapPx(a, b, pad = 0) {
  return (
    a.x < b.x + b.w + pad &&
    a.x + a.w + pad > b.x &&
    a.y < b.y + b.h + pad &&
    a.y + a.h + pad > b.y
  );
}

/** Compute combined area for merged room groups (parent + seamless extension wings). */
function computeMergedAreaMap(rooms) {
  const totals = new Map();
  for (const r of rooms) {
    const key = r.mergeGroup ? `mg:${r.mergeGroup}` : `id:${r.id}`;
    totals.set(key, (totals.get(key) || 0) + r.w * r.h);
  }
  return totals;
}

/**
 * Render one floor of a validated candidate into a self-contained SVG string.
 *
 * @param {object} candidate Validated candidate object from floorPlanEngine
 * @param {number} floorIndex 0 = Ground, 1 = First, 2 = Second
 * @param {object} [opts] { unit, showFurniture, showVastuGrid, showDimensions, openingMarks }
 */
export function renderFloorPlanSvg(candidate, floorIndex = 0, opts = {}) {
  const {
    unit = candidate.input?.unit || 'ft',
    showFurniture = true,
    showVastuGrid = false,
    showDimensions = true,
    openingMarks = null,
  } = opts;

  const fp = candidate.floors[floorIndex] || candidate.floors[0];
  const geom = candidate.plotGeom;
  const isGround = fp.floorIndex === 0;
  const shell = houseShell(candidate);
  const stair = shell.hasStairs ? candidate.externalStair : null;
  const passage = isGround ? null : shell.passage;
  const stepsHere = shell.steps?.floorIndex === fp.floorIndex && !shell.steps.inShaft ? shell.steps : null;

  const vt = createViewTransform(geom.facing, geom.plotW, geom.plotH);

  // World scale: 1 ft = 14 SVG user units (crisp proportions at every zoom!)
  const S = PLAN_SHEET.scale;
  const padLeft = PLAN_SHEET.padLeft;
  const padRight = 112;
  const padTop = PLAN_SHEET.padTop;
  const padBottom = 198; // Always includes bottom road strip + non-overlapping blueprint title footer

  const plotPxW = vt.viewW * S;
  const plotPxH = vt.viewH * S;
  const vbW = plotPxW + padLeft + padRight;
  const vbH = plotPxH + padTop + padBottom;

  const px = (vx) => roundFt(padLeft + vx * S, 2);
  const py = (vy) => roundFt(padTop + vy * S, 2);
  const ps = (v) => roundFt(v * S, 2);

  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vbW} ${vbH}" width="${vbW}" height="${vbH}" role="img" aria-label="${esc(fp.floorName)} Floor Plan" style="font-family: Inter, 'Segoe UI', system-ui, -apple-system, sans-serif; background:#ffffff;">`);

  // Defs: subtle hatches for terrace, parking, setbacks
  out.push(`<defs>
    <pattern id="hatchSetback" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1="0" y1="0" x2="0" y2="8" stroke="#d7dbd5" stroke-width="1"/>
    </pattern>
    <pattern id="hatchParking" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
      <line x1="0" y1="0" x2="0" y2="10" stroke="#d9d6d3" stroke-width="1.2"/>
    </pattern>
    <pattern id="hatchTerrace" width="12" height="12" patternUnits="userSpaceOnUse">
      <path d="M 12 0 L 0 0 0 12" fill="none" stroke="#d0d4cd" stroke-width="0.7"/>
    </pattern>
    <marker id="arrowUp" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="8.5" markerHeight="8.5" orient="auto">
      <path d="M 0 0.5 L 9.5 5 L 0 9.5 L 2 5 z" fill="#5e6d97"/>
    </marker>
    <marker id="dimTick" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="5" markerHeight="5" orient="auto">
      <line x1="0" y1="8" x2="8" y2="0" stroke="#5d5853" stroke-width="1.3"/>
    </marker>
  </defs>`);

  // 1. Road strip ALWAYS at the BOTTOM facing the viewer (cleanly outside Bldg dim line!)
  const roadW = ps(vt.viewW + 2);
  const roadH = ps(3.2);
  const roadX = padLeft - ps(1);
  const roadY = padTop + plotPxH + 32;
  out.push(`<rect x="${roadX}" y="${roadY}" width="${roadW}" height="${roadH}" fill="#ebe9e7" stroke="#aba6a1" stroke-width="1" rx="2"/>`);
  const roadCy = roadY + roadH / 2;
  const roadText = `ROAD (${geom.facing.toUpperCase()})`;
  const roadLabelW = roadText.length * 8.2 + 18;
  out.push(`<line x1="${roadX + 10}" y1="${roadCy}" x2="${roadX + roadW - 10}" y2="${roadCy}" stroke="#7d7772" stroke-width="1.4" stroke-dasharray="12 8"/>`);
  out.push(`<rect x="${roadX + roadW / 2 - roadLabelW / 2}" y="${roadCy - 9}" width="${roadLabelW}" height="18" rx="3" fill="#ebe9e7"/>`);
  out.push(`<text x="${roadX + roadW / 2}" y="${roadCy + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="#49443f" letter-spacing="1.4">${roadText}</text>`);

  // 2. Plot boundary & open setback lawn area
  out.push(`<rect x="${padLeft}" y="${padTop}" width="${plotPxW}" height="${plotPxH}" fill="url(#hatchSetback)" stroke="#211c18" stroke-width="2.5"/>`);
  out.push(`<rect x="${padLeft + 3}" y="${padTop + 3}" width="${plotPxW - 6}" height="${plotPxH - 6}" fill="none" stroke="#5d5853" stroke-width="1" stroke-dasharray="6 3"/>`);

  const upperHouseEntryDoorId = fp.connectivity?.upperHouseEntryDoor?.id ||
    fp.connectivity?.doors?.find((d) => d.isMainUpperEntry)?.id ||
    fp.connectivity?.upperStairDoor?.id || null;
  const doorBadges = (fp.connectivity?.doors || [])
    .map((d) => getDoorBadgeBox(d, px, py, ps, vt, fp.floorIndex, upperHouseEntryDoorId))
    .filter(Boolean);

  // 3. Parking bay & vehicles (ground floor)
  let parkingPillObstacle = null;
  if (isGround && candidate.parking) {
    const pk = candidate.parking;
    const vb = vt.toViewRect(pk.bayRect || pk.pedGateRect);
    if (pk.bayRect) out.push(`<rect x="${px(vb.x)}" y="${py(vb.y)}" width="${ps(vb.w)}" height="${ps(vb.h)}" fill="#f3f2f0" stroke="#7d7772" stroke-width="1.2" stroke-dasharray="4 2"/>`);
    if (pk.bayRect) out.push(`<rect x="${px(vb.x)}" y="${py(vb.y)}" width="${ps(vb.w)}" height="${ps(vb.h)}" fill="url(#hatchParking)" opacity="0.55"/>`);

    if (pk.pedestrianPath) {
      const vp = vt.toViewRect(pk.pedestrianPath);
      out.push(`<rect x="${px(vp.x)}" y="${py(vp.y)}" width="${ps(vp.w)}" height="${ps(vp.h)}" fill="#eeecd3" fill-opacity="0.45" stroke="#94773a" stroke-width="0.9" stroke-dasharray="3 3"/>`);
    }

    const vehBoxes = [];
    for (const v of pk.vehicles) {
      const vv = vt.toViewRect(v);
      vehBoxes.push({ x: px(vv.x) - 2, y: py(vv.y) - 2, w: ps(vv.w) + 4, h: ps(vv.h) + 4 });
      if (v.kind === 'car') {
        const horiz = vv.w >= vv.h;
        out.push(`<g>
          <rect x="${px(vv.x)}" y="${py(vv.y)}" width="${ps(vv.w)}" height="${ps(vv.h)}" rx="7" fill="#d9d6d3" stroke="#49443f" stroke-width="1.4"/>
          <rect x="${px(vv.x + (horiz ? vv.w * 0.2 : vv.w * 0.12))}" y="${py(vv.y + (horiz ? vv.h * 0.12 : vv.h * 0.2))}" width="${ps(horiz ? vv.w * 0.58 : vv.w * 0.76)}" height="${ps(horiz ? vv.h * 0.76 : vv.h * 0.58)}" rx="4" fill="#ebe9e7" stroke="#5d5853" stroke-width="0.9"/>
          <text x="${px(vv.x + vv.w / 2)}" y="${py(vv.y + vv.h / 2) + 3}" text-anchor="middle" font-size="8.5" font-weight="600" fill="#312c28">CAR</text>
        </g>`);
      } else {
        out.push(`<g>
          <rect x="${px(vv.x)}" y="${py(vv.y)}" width="${ps(vv.w)}" height="${ps(vv.h)}" rx="4" fill="#d9d6d3" stroke="#49443f" stroke-width="1.1"/>
          <text x="${px(vv.x + vv.w / 2)}" y="${py(vv.y + vv.h / 2) + 3}" text-anchor="middle" font-size="7" font-weight="600" fill="#312c28">BIKE</text>
        </g>`);
      }
    }

    if (pk.gateRect) {
      const vg = vt.toViewRect(pk.gateRect);
      out.push(`<rect x="${px(vg.x)}" y="${py(vg.y)}" width="${Math.max(4, ps(vg.w))}" height="${Math.max(4, ps(vg.h))}" fill="#b58e4b" fill-opacity="0.7" stroke="#6e4932" stroke-width="0.8"/>`);
    }
    const pkLabel = pk.bayRect && `${pk.label.replace(' Parking', '').toUpperCase()} · ${formatDims(pk.bayUv.du, pk.bayUv.dv, unit)}`;
    const bayLeftPx = px(vb.x);
    const bayRightPx = px(vb.x + vb.w);
    const bayTopPx = py(vb.y);
    const bayBotPx = py(vb.y + vb.h);
    const pkFont = ps(vb.w) < 126 ? 6.5 : 7.2;
    const pkLw = pkLabel && Math.min(ps(vb.w) - 4, Math.max(76, pkLabel.length * (pkFont * 0.66) + 12));
    const pkH = 13;
    const pkObs = [
      ...doorBadges,
      ...(geom.frontCeilingSlab?.columns || []).map((c) => {
        const vc = vt.toViewRect(c);
        return { x: px(vc.x) - 2, y: py(vc.y) - 2, w: ps(vc.w) + 4, h: ps(vc.h) + 4 };
      }),
    ];
    if (pk.gateRect) {
      const vg = vt.toViewRect(pk.gateRect);
      pkObs.push({ x: px(vg.x) - 2, y: py(vg.y) - 2, w: Math.max(4, ps(vg.w)) + 4, h: Math.max(6, ps(vg.h)) + 4 });
    }
    const xMinPk = bayLeftPx + pkLw / 2 + 2;
    const xMaxPk = bayRightPx - pkLw / 2 - 2;
    const pkXs = xMaxPk >= xMinPk
      ? [(bayLeftPx + bayRightPx) / 2, xMinPk, xMaxPk]
      : [(bayLeftPx + bayRightPx) / 2];
    const pkYs = [
      bayTopPx + 14,
      bayTopPx + 24,
      bayBotPx - 14,
      bayTopPx + ps(vb.h) / 2,
    ];
    let pkBest = { cx: (bayLeftPx + bayRightPx) / 2, cy: bayTopPx + 14, score: Infinity };
    for (const cy of pkYs) {
      for (const cx of pkXs) {
        const box = { x: cx - pkLw / 2, y: cy - 9, w: pkLw, h: pkH };
        const hitDoorOrCol = pkObs.some((o) => boxesOverlapPx(box, o, 2));
        const hitVeh = vehBoxes.some((o) => boxesOverlapPx(box, o, 1));
        const pen = (hitDoorOrCol ? 100 : 0) + (hitVeh ? 10 : 0);
        if (pen < pkBest.score) pkBest = { cx, cy, score: pen };
        if (pen === 0) break;
      }
      if (pkBest.score === 0) break;
    }
    const pkLx = pkBest.cx;
    const pkLy = pkBest.cy;
    parkingPillObstacle = { x: pkLx - pkLw / 2, y: pkLy - 9, w: pkLw, h: pkH };
    if (pkLabel) out.push(`<g>
      <rect x="${pkLx - pkLw / 2}" y="${pkLy - 9}" width="${pkLw}" height="${pkH}" rx="3" fill="rgba(255,255,255,0.94)" stroke="#aba6a1" stroke-width="0.6"/>
      <text x="${pkLx}" y="${pkLy + 0.5}" text-anchor="middle" font-size="${pkFont}" font-weight="700" fill="#49443f">${esc(pkLabel)}</text>
    </g>`);
  }

  // 3b. Exterior Rear Corner Washroom (Option 1: 3–5 ft rear, Option 3: <= 9 ft rear; NEVER NE!)
  if (isGround && candidate.rearCornerBath) {
    drawRearCornerBath(out, candidate.rearCornerBath, px, py, ps, unit, vt);
  }

  // 3c. Ground Floor Extended Ceiling / Portico Slab projection (to 1 ft back of front compound wall)
  if (isGround && geom.frontCeilingSlab?.outerRects?.length) {
    drawGroundCeilingSlabProjection(out, geom, stair, px, py, ps, vt);
  }

  // 4. Outer building shell (dark 9" external wall fill — seamless L-shape when Option 3 adds frontWingRect!
  //    On upper floors with Open Terrace bays, draw dark walls ONLY around enclosed rooms and render
  //    Open Terrace as ONE unified, airy tiled deck with a thin 6" light-slate parapet!)
  const upperMeta = !isGround ? (geom.upperFloorMeta || null) : null;
  const outer = upperMeta?.upperOuterRect || geom.outerRect;
  const inner = upperMeta?.upperInnerRect || geom.innerRect;
  const vOuter = vt.toViewRect(outer);
  const vInner = vt.toViewRect(inner);
  const wingOuterSrc = upperMeta ? upperMeta.upperWingOuterRect : geom.frontWingRect;
  const wingInnerSrc = upperMeta ? upperMeta.upperWingInnerRect : geom.frontWingInnerRect;
  const vWingOuter = wingOuterSrc ? vt.toViewRect(wingOuterSrc) : null;
  const vWingInner = wingInnerSrc ? vt.toViewRect(wingInnerSrc) : null;
  const bldgMinX = vWingOuter ? Math.min(vOuter.x, vWingOuter.x) : vOuter.x;
  const bldgMaxX = vWingOuter ? Math.max(vOuter.x + vOuter.w, vWingOuter.x + vWingOuter.w) : (vOuter.x + vOuter.w);
  const bldgMinY = vWingOuter ? Math.min(vOuter.y, vWingOuter.y) : vOuter.y;
  const bldgMaxY = vWingOuter ? Math.max(vOuter.y + vOuter.h, vWingOuter.y + vWingOuter.h) : (vOuter.y + vOuter.h);
  const bldgW = roundFt(bldgMaxX - bldgMinX, 3);
  const bldgH = roundFt(bldgMaxY - bldgMinY, 3);
  const extThick = geom.extWallThickness ?? 0.75;
  const intThick = geom.intWallThickness ?? 0.375;

  const terraceRooms = fp.rooms.filter((r) => r.type === 'open_terrace');
  const enclosedRooms = fp.rooms.filter((r) => r.type !== 'open_terrace');
  const frontSlabForFloor = (fp.floorIndex >= 1 && upperMeta?.upperFrontSlabOuterRects?.length)
    ? { ...geom.frontCeilingSlab, outerRects: upperMeta.upperFrontSlabOuterRects, clearTerraceRects: upperMeta.upperFrontSlabClearRects }
    : (geom.frontCeilingSlab || null);

  if (passage) drawPassage(out, passage, px, py, ps, vt);
  if (fp.shell) {
    drawHandDrawnShell(out, fp, px, py, ps, vt);
  } else if (terraceRooms.length > 0) {
    drawUpperFloorTerraceAndShell(out, enclosedRooms, terraceRooms, vInner, vWingInner, extThick, intThick, px, py, ps, vt, {
      floorIndex: fp.floorIndex,
      frontCeilingSlab: frontSlabForFloor,
      vOuter,
      vWingOuter,
      vExtStair: stair?.rect ? vt.toViewRect(stair.rect) : null,
      internalWalls: fp.connectivity?.internalWalls || [],
      upperStairDoor: fp.connectivity?.upperStairDoor || null,
      vPassage: (passage?.slabs || []).map((r) => vt.toViewRect(r)),
    });
  } else {
    out.push(`<rect x="${px(vOuter.x)}" y="${py(vOuter.y)}" width="${ps(vOuter.w)}" height="${ps(vOuter.h)}" fill="#312c28"/>`);
    if (vWingOuter) {
      out.push(`<rect x="${px(vWingOuter.x)}" y="${py(vWingOuter.y)}" width="${ps(vWingOuter.w)}" height="${ps(vWingOuter.h)}" fill="#312c28"/>`);
    }
    out.push(`<rect x="${px(vInner.x)}" y="${py(vInner.y)}" width="${ps(vInner.w)}" height="${ps(vInner.h)}" fill="#49443f"/>`);
    if (vWingInner) {
      out.push(`<rect x="${px(vWingInner.x)}" y="${py(vWingInner.y)}" width="${ps(vWingInner.w)}" height="${ps(vWingInner.h)}" fill="#49443f"/>`);
      // If frontWingInnerRect stops at outerRect's front edge rather than innerRect's edge,
      // bridge the 9" shared wall band so no dark outer seam cuts through the L-shaped plinth.
      if (vWingInner.y > vInner.y + vInner.h - 0.02 && vWingInner.y - (vInner.y + vInner.h) <= extThick + 0.15) {
        out.push(`<rect x="${px(vWingInner.x)}" y="${py(vInner.y + vInner.h)}" width="${ps(vWingInner.w)}" height="${ps(vWingInner.y - (vInner.y + vInner.h))}" fill="#49443f"/>`);
      }
    }
  }

  // 4b. External attached staircase (shown identically on Ground, First, and Second floors,
  //     with an explicit flat concrete upper-floor landing slab on First & Second floors!)
  if (stair) {
    drawExternalStaircase(
      out,
      stair,
      fp.floorIndex,
      candidate.floors.length,
      px,
      py,
      ps,
      unit,
      vt,
      fp.connectivity?.upperStairDoor || null
    );
    drawStairGlass(out, shell.stairWalls[fp.floorIndex] || [], px, py, ps, vt);
  }
  if (stepsHere) drawRoofSteps(out, stepsHere, px, py, ps, vt);

  // 5. Rooms (clear internal rectangles painted over wall base -> exact walls!)
  for (const room of fp.rooms) {
    if (room.type === 'open_terrace' && terraceRooms.length > 0) continue; // Already drawn seamlessly in Step 4!
    const vr = vt.toViewRect(room);
    const fill = ROOM_FILLS[room.type] || '#fbfaf9';
    out.push(`<rect x="${px(vr.x)}" y="${py(vr.y)}" width="${ps(vr.w)}" height="${ps(vr.h)}" fill="${fill}"/>`);
    if (room.type === 'staircase' && room.stairInfo) {
      drawStaircase(out, room, px, py, ps, vt);
    }
  }

  // 5b. Unify seamless merged room seams (Living Hall, Dining, Lounge, Bed wings, L-wing) AND Open Terrace seams!
  const roomsById = new Map(fp.rooms.map((r) => [r.id, r]));
  const mergedWallIds = new Set();
  const mergedSegs = [];
  for (const w of fp.connectivity?.internalWalls || []) {
    const a = roomsById.get(w.roomA);
    const b = roomsById.get(w.roomB);
    const sameMergeGroup = Boolean(a?.mergeGroup && b?.mergeGroup && a.mergeGroup === b.mergeGroup);
    const bothTerrace = a?.type === 'open_terrace' && b?.type === 'open_terrace';
    const bothPassage = a?.type === 'passage' && b?.type === 'passage';
    const openLivingDining = candidate.strategyId === 'W_SPINE_VASTU' &&
      ((a?.type === 'living' && b?.type === 'dining') || (a?.type === 'dining' && b?.type === 'living'));
    if (!sameMergeGroup && !bothTerrace && !bothPassage && !openLivingDining) continue;

    mergedWallIds.add(w.id);
    const vw = wallSegToViewRect(w, vt);
    const fill = openLivingDining ? ROOM_FILLS.living : (ROOM_FILLS[a.type] || '#fbfaf9');
    const groupKey = sameMergeGroup
      ? `mg:${a.mergeGroup}`
      : openLivingDining
        ? 'ld_open'
        : bothTerrace
          ? 'terrace'
          : 'passage';
    mergedSegs.push({ ...vw, fill, groupKey, bothTerrace });
    if (bothTerrace) {
      // Zero internal wall lines or dashed seams across Open Terrace bays — seamless open tiled deck!
      out.push(`<rect x="${px(vw.x) - 0.8}" y="${py(vw.y) - 0.8}" width="${Math.max(1, ps(vw.w)) + 1.6}" height="${Math.max(1, ps(vw.h)) + 1.6}" fill="${ROOM_FILLS.open_terrace}"/>`);
      out.push(`<rect x="${px(vw.x) - 0.8}" y="${py(vw.y) - 0.8}" width="${Math.max(1, ps(vw.w)) + 1.6}" height="${Math.max(1, ps(vw.h)) + 1.6}" fill="url(#hatchTerrace)" opacity="0.85"/>`);
    } else {
      out.push(`<rect x="${px(vw.x) - 0.5}" y="${py(vw.y) - 0.5}" width="${Math.max(1, ps(vw.w)) + 1}" height="${Math.max(1, ps(vw.h)) + 1}" fill="${fill}"/>`);
    }
  }

  // 5c. Eliminate tiny 4.5" T-junction corner squares inside seamlessly merged halls & L-wings!
  const insidePlinthView = (rect) => {
    const inMain = rect.x >= vInner.x - 0.05 && rect.y >= vInner.y - 0.05 &&
      rect.x + rect.w <= vInner.x + vInner.w + 0.05 && rect.y + rect.h <= vInner.y + vInner.h + 0.05;
    if (inMain) return true;
    if (!vWingInner) return false;
    return rect.x >= vWingInner.x - 0.05 && rect.y >= vWingInner.y - 0.05 &&
      rect.x + rect.w <= vWingInner.x + vWingInner.w + 0.05 && rect.y + rect.h <= vWingInner.y + vWingInner.h + 0.05;
  };
  for (let i = 0; i < mergedSegs.length; i++) {
    for (let j = i + 1; j < mergedSegs.length; j++) {
      const s1 = mergedSegs[i];
      const s2 = mergedSegs[j];
      if (s1.groupKey !== s2.groupKey || s1.bothTerrace || s2.bothTerrace) continue;
      const s1Horiz = s1.w >= s1.h;
      const s2Horiz = s2.w >= s2.h;
      if (s1Horiz === s2Horiz) continue;
      const hSeg = s1Horiz ? s1 : s2;
      const vSeg = s1Horiz ? s2 : s1;
      if (hSeg.h > 0.6 || vSeg.w > 0.6) continue;
      const gapX = Math.max(hSeg.x - (vSeg.x + vSeg.w), vSeg.x - (hSeg.x + hSeg.w), 0);
      const gapY = Math.max(vSeg.y - (hSeg.y + hSeg.h), hSeg.y - (vSeg.y + vSeg.h), 0);
      if (gapX <= 0.6 && gapY <= 0.6) {
        const corner = { x: vSeg.x, y: hSeg.y, w: vSeg.w, h: hSeg.h };
        if (insidePlinthView(corner)) {
          out.push(`<rect x="${px(corner.x) - 0.6}" y="${py(corner.y) - 0.6}" width="${Math.max(1, ps(corner.w)) + 1.2}" height="${Math.max(1, ps(corner.h)) + 1.2}" fill="${hSeg.fill}"/>`);
        }
      }
    }
  }
  // Also fill diagonal 4.5" corner notches between two rooms in the same mergeGroup (or open Living/Dining).
  const vRooms = fp.rooms.map((r) => ({ room: r, vr: vt.toViewRect(r) }));
  for (let i = 0; i < vRooms.length; i++) {
    for (let j = i + 1; j < vRooms.length; j++) {
      const a = vRooms[i];
      const b = vRooms[j];
      const sameMg = Boolean(a.room.mergeGroup && b.room.mergeGroup && a.room.mergeGroup === b.room.mergeGroup);
      const openLD = candidate.strategyId === 'W_SPINE_VASTU' &&
        ((a.room.type === 'living' && b.room.type === 'dining') || (a.room.type === 'dining' && b.room.type === 'living'));
      if (!sameMg && !openLD) continue;
      const gx0 = Math.min(a.vr.x + a.vr.w, b.vr.x + b.vr.w);
      const gx1 = Math.max(a.vr.x, b.vr.x);
      const gy0 = Math.min(a.vr.y + a.vr.h, b.vr.y + b.vr.h);
      const gy1 = Math.max(a.vr.y, b.vr.y);
      const dw = gx1 - gx0;
      const dh = gy1 - gy0;
      if (dw > 0.02 && dw <= 0.6 && dh > 0.02 && dh <= 0.6) {
        const corner = { x: gx0, y: gy0, w: dw, h: dh };
        if (insidePlinthView(corner)) {
          const fill = openLD ? ROOM_FILLS.living : (ROOM_FILLS[a.room.type] || '#fbfaf9');
          out.push(`<rect x="${px(corner.x) - 0.6}" y="${py(corner.y) - 0.6}" width="${Math.max(1, ps(corner.w)) + 1.2}" height="${Math.max(1, ps(corner.h)) + 1.2}" fill="${fill}"/>`);
        }
      }
    }
  }

  // 6. Optional Vastu 3×3 zone overlay (rotated accurately with true cardinal labels upright!)
  if (showVastuGrid) {
    const labels = [['NW', 'N', 'NE'], ['W', 'C', 'E'], ['SW', 'S', 'SE']];
    const cw = inner.w / 3;
    const ch = inner.h / 3;
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) {
        const wz = { x: inner.x + col * cw, y: inner.y + row * ch, w: cw, h: ch };
        const vz = vt.toViewRect(wz);
        const zx = px(vz.x);
        const zy = py(vz.y);
        out.push(`<rect x="${zx}" y="${zy}" width="${ps(vz.w)}" height="${ps(vz.h)}" fill="none" stroke="#9165b8" stroke-width="1" stroke-dasharray="5 4" opacity="0.65"/>`);
        out.push(`<rect x="${zx + 4}" y="${zy + 4}" width="24" height="14" rx="3" fill="rgba(255,255,255,0.9)" stroke="#c0a5db" stroke-width="0.6"/>`);
        out.push(`<text x="${zx + 16}" y="${zy + 14}" text-anchor="middle" font-size="9" font-weight="800" fill="#7b519f">${labels[row][col]}</text>`);
      }
    }
  }

  // 7. Furniture & fixtures (drawn beneath room text badges so labels never get obscured)
  if (showFurniture) {
    for (const room of fp.rooms) {
      for (const item of room.furniture || []) {
        drawFurnitureItem(out, item, px, py, ps, vt);
      }
    }
  }

  // 8. Doors, Open Arches & Main/Upper Entrance (skip dashed arch lines across seamlessly merged room seams!)
  for (const d of fp.connectivity?.doors || []) {
    if (d.isOpenSeam || (d.kind === 'open_arch' && mergedWallIds.has(d.wallId))) continue;
    drawDoor(out, d, px, py, ps, vt, { floorIndex: fp.floorIndex, upperHouseEntryDoorId });
  }

  // 9. Windows & Ventilators (strictly on external walls!)
  for (const win of fp.windows || []) {
    drawWindow(out, win, px, py, vt);
  }

  // 9a. Marks that tie doors and windows to the builder's list
  if (openingMarks) {
    for (const o of [...(fp.connectivity?.doors || []), ...(fp.windows || [])]) {
      const mark = openingMarks.get(o.id);
      if (!mark) continue;
      const vr = wallSegToViewRect(o, vt);
      const [cx, cy, w] = [px(vr.x + vr.w / 2), py(vr.y + vr.h / 2), mark.length * 6 + 6];
      out.push(`<rect x="${cx - w / 2}" y="${cy - 6.5}" width="${w}" height="13" rx="3" fill="#ffffff" stroke="#4a423c" stroke-width="0.8"/><text x="${cx}" y="${cy + 3.2}" text-anchor="middle" font-size="9" font-weight="700" fill="#2d2926">${mark}</text>`);
    }
  }

  // 9b. Ground Floor 9"×9" RCC portico columns + clean non-overlapping overhang annotation
  let frontSetbackObstacle = null;
  if (isGround && geom.frontCeilingSlab?.columns?.length) {
    drawGroundPorticoColumns(out, geom.frontCeilingSlab.columns, px, py, ps, vt);
  }

  // 10. Room labels (clean upright centered pills; skip duplicate labels on seamless extension wings,
  //     show ONE clean label across adjacent/continuous Passage rooms, and ONE unified label with
  //     combined sq ft per contiguous Open Terrace deck!)
  const mergedAreas = computeMergedAreaMap(fp.rooms);
  const largestPassage = fp.rooms
    .filter((r) => r.type === 'passage')
    .sort((a, b) => (b.w * b.h) - (a.w * a.h))[0] || null;
  const terraceCompInfo = computeTerraceLabelAnchors(terraceRooms, vt);
  const upperEntryDoorObj = fp.connectivity?.upperHouseEntryDoor ||
    fp.connectivity?.doors?.find((d) => d.isMainUpperEntry) ||
    fp.connectivity?.upperStairDoor || null;
  const upperEntryView = upperEntryDoorObj ? wallSegToViewRect(upperEntryDoorObj, vt) : null;
  const roomPills = [];
  for (const room of fp.rooms) {
    if (room.isExtension && room.type !== 'open_terrace') continue;
    if (room.isSpace && room.type === 'passage') continue;
    if (room.type === 'passage' && largestPassage && room.id !== largestPassage.id) continue;
    if (room.type === 'open_terrace' && !terraceCompInfo.anchors.has(room.id)) continue;
    let vr = vt.toViewRect(room);
    if (vr.w < 2.2 || vr.h < 2.2) continue;

    let cx = px(vr.x + vr.w / 2);
    let cy = py(vr.y + vr.h / 2);
    if (room.type === 'open_terrace' && upperEntryView && fp.floorIndex >= 1) {
      const eCy = py(upperEntryView.y + upperEntryView.h + 0.7);
      if (Math.abs(cy - eCy) < 20 && ps(vr.h) >= 40) {
        cy = Math.min(py(vr.y + vr.h) - 15, cy + 12);
      }
    }
    const minPx = Math.min(ps(vr.w), ps(vr.h));
    let nameSize = room.type === 'passage' ? 7.5 : minPx < 62 ? 8.2 : 9.8;
    let dimSize = minPx < 62 ? 7 : 8.0;
    const isTiny = room.type === 'passage' && (vr.w < 4.5 || vr.h < 4.5);

    const shortName = room.name
      .replace('Attached Bath (Master)', 'Att. Bath')
      .replace(/Attached Bath \(Bed (\d+)\)/, 'Att. Bath $1')
      .replace('Master Bedroom', 'Master Bed')
      .replace('Common Bath', 'Common Bath')
      .replace('Drawing Room', 'Drawing')
      .replace('Dining Area', 'Dining')
      .replace('Living Hall', 'Living Hall')
      .replace('Living Room', 'Living Hall')
      .replace('Utility Area', 'Utility')
      .replace('Pooja Room', 'Pooja')
      .replace('Open Terrace', 'Open Terrace')
      .replace('Family Lounge', 'Family Lounge');

    const zone = ['passage', 'open_terrace', 'shaft'].includes(room.type)
      ? ''
      : getVastuZoneForPoint(room.x + room.w / 2, room.y + room.h / 2, inner);

    const groupKey = room.mergeGroup ? `mg:${room.mergeGroup}` : `id:${room.id}`;
    const totalArea = mergedAreas.get(groupKey) || (room.w * room.h);
    const isMergedMulti = room.mergeGroup && fp.rooms.filter((x) => x.mergeGroup === room.mergeGroup).length > 1;
    // Display exact room clear dims (for merged bedrooms, show MAIN W×D + total area instead of hiding dims!)
    const terraceArea = room.type === 'open_terrace' ? terraceCompInfo.anchors.get(room.id) : null;
    const dimStr = terraceArea != null
      ? formatArea(terraceArea, unit)
      : isMergedMulti && room.isBedroom
        ? `${formatDims(room.w, room.h, unit)} (${formatArea(totalArea, unit)})`
        : isMergedMulti
          ? `${formatArea(totalArea, unit)} total`
          : formatDims(room.w, room.h, unit);

    if (room.type === 'staircase') {
      const isTopFloor = fp.floorIndex === candidate.floors.length - 1;
      const asc = room.stairInfo?.principalAscentDir?.toUpperCase() || '';
      const stairTag = fp.floorIndex === 0
        ? `UP ${asc}`
        : isTopFloor
          ? `DN`
          : `UP/DN ${asc}`;
      const labelTxt = `STAIR · ${stairTag}`;
      const lw = Math.min(ps(vr.w) - 4, Math.max(60, labelTxt.length * 4.8 + 10));
      const sy = py(vr.y + vr.h) - 16;
      out.push(`<g>
        <rect x="${cx - lw / 2}" y="${sy - 7}" width="${lw}" height="13" rx="3" fill="rgba(255,255,255,0.94)" stroke="#7d7772" stroke-width="0.7"/>
        <text x="${cx}" y="${sy + 2.5}" text-anchor="middle" font-size="6.8" font-weight="700" fill="#312c28">${esc(labelTxt)}</text>
      </g>`);
      continue;
    }

    if (isTiny) {
      out.push(`<text x="${cx}" y="${cy + 3}" text-anchor="middle" font-size="7" font-weight="600" fill="#7d7772">${esc(shortName)}</text>`);
      continue;
    }

    // Ensure narrow rooms (e.g. side-by-side / stacked baths & compact utility/pooja) keep text strictly inside room bounds!
    const availW = Math.max(36, ps(vr.w) - 8);
    const estNameW = shortName.length * nameSize * 0.60 + 8;
    const estDimW = dimStr.length * dimSize * 0.56 + 8;
    const maxEstW = Math.max(estNameW, estDimW);
    if (maxEstW > availW) {
      const s = Math.max(0.68, availW / maxEstW);
      nameSize = roundFt(Math.max(5.8, nameSize * s), 2);
      dimSize = roundFt(Math.max(5.2, dimSize * s), 2);
    }

    const boxW = Math.min(
      ps(vr.w) - 4,
      Math.max(44, shortName.length * (nameSize * 0.60) + 10, dimStr.length * (dimSize * 0.56) + 10)
    );
    const boxH = Math.min(ps(vr.h) - 4, zone ? 31 : 24);
    // In the hall and dining area the name moves to free floor, so the TV, sofa and table stay visible.
    if (showFurniture && ['living', 'family_lounge', 'dining'].includes(room.type)) {
      const spot = freeLabelSpot(fp, room, { cx, cy, boxW, boxH }, px, py, ps, vt);
      if (spot) ({ vr, cx, cy } = spot);
    }
    roomPills.push({
      vr,
      cx,
      cy,
      boxW,
      boxH,
      nameSize,
      dimSize,
      shortName,
      dimStr,
      zone,
      minX: px(vr.x) + boxW / 2 + 2,
      maxX: px(vr.x + vr.w) - boxW / 2 - 2,
      minY: py(vr.y) + boxH / 2 + 2,
      maxY: py(vr.y + vr.h) - boxH / 2 - 2,
    });
  }

  // Repel any colliding adjacent room pills (e.g. stacked baths or door badge overlap) strictly inside their own rooms
  for (let i = 0; i < roomPills.length; i++) {
    const a = roomPills[i];
    const boxOf = (p) => ({ x: p.cx - p.boxW / 2, y: p.cy - p.boxH / 2, w: p.boxW, h: p.boxH });
    for (const db of doorBadges) {
      if (boxesOverlapPx(boxOf(a), db, 2)) {
        const upY = Math.max(a.minY, db.y - a.boxH / 2 - 3);
        const dnY = Math.min(a.maxY, db.y + db.h + a.boxH / 2 + 3);
        if (!boxesOverlapPx({ ...boxOf(a), y: upY - a.boxH / 2 }, db, 1)) a.cy = upY;
        else if (!boxesOverlapPx({ ...boxOf(a), y: dnY - a.boxH / 2 }, db, 1)) a.cy = dnY;
      }
    }
    for (let j = i + 1; j < roomPills.length; j++) {
      const b = roomPills[j];
      const ba = boxOf(a);
      const bb = boxOf(b);
      if (!boxesOverlapPx(ba, bb, 2)) continue;
      if (Math.abs(a.cy - b.cy) >= Math.abs(a.cx - b.cx)) {
        if (a.cy <= b.cy) {
          a.cy = Math.max(a.minY, a.cy - 4);
          b.cy = Math.min(b.maxY, b.cy + 4);
        } else {
          a.cy = Math.min(a.maxY, a.cy + 4);
          b.cy = Math.max(b.minY, b.cy - 4);
        }
      } else if (a.cx <= b.cx) {
        a.cx = Math.max(a.minX, a.cx - 4);
        b.cx = Math.min(b.maxX, b.cx + 4);
      } else {
        a.cx = Math.min(a.maxX, a.cx + 4);
        b.cx = Math.max(b.minX, b.cx - 4);
      }
    }
  }

  for (const p of roomPills) {
    out.push(`<g pointer-events="none">
      <rect x="${p.cx - p.boxW / 2}" y="${p.cy - p.boxH / 2}" width="${p.boxW}" height="${p.boxH}" rx="4" fill="rgba(255,255,255,0.9)" stroke="rgba(148,163,184,0.45)" stroke-width="0.6"/>
      <text x="${p.cx}" y="${p.cy - (p.zone ? 4.5 : 2)}" text-anchor="middle" font-size="${p.nameSize}" font-weight="700" fill="#211c18">${esc(p.shortName)}</text>
      <text x="${p.cx}" y="${p.cy + (p.zone ? 5.5 : 8)}" text-anchor="middle" font-size="${p.dimSize}" font-weight="500" fill="#5d5853">${esc(p.dimStr)}</text>
      ${p.zone ? `<text x="${p.cx}" y="${p.cy + 13.5}" text-anchor="middle" font-size="6.8" font-weight="700" fill="#896bbc">${p.zone}</text>` : ''}
    </g>`);
  }

  // 11. Dimension lines & Setback callouts (all text upright!)
  if (showDimensions) {
    drawDimensionLine(out, padLeft, padTop - 16, padLeft + plotPxW, padTop - 16, `Plot ${formatLength(vt.viewW, unit)}`, 'h');
    drawDimensionLine(out, padLeft - 18, padTop, padLeft - 18, padTop + plotPxH, `Plot ${formatLength(vt.viewH, unit)}`, 'v');

    const bx0 = px(bldgMinX);
    const bx1 = px(bldgMaxX);
    const by0 = py(bldgMinY);
    const by1 = py(bldgMaxY);
    if (!geom.isEmpty) drawDimensionLine(out, bx0, padTop + plotPxH + 16, bx1, padTop + plotPxH + 16, `Bldg ${formatLength(bldgW, unit)}`, 'h', '#5e6d97');
    if (!geom.isEmpty) drawDimensionLine(out, padLeft + plotPxW + 18, by0, padLeft + plotPxW + 18, by1, `Bldg ${formatLength(bldgH, unit)}`, 'v', '#5e6d97');

    const sb = geom.isEmpty ? {} : geom.setbacks.cardinal;
    const topSide = vt.edgeKeyToSide.top;
    const botSide = vt.edgeKeyToSide.bottom;
    const leftSide = vt.edgeKeyToSide.left;
    const rightSide = vt.edgeKeyToSide.right;
    const sideAbbr = (s) => s[0].toUpperCase();

    if (sb[topSide] >= 1.8) {
      const label = `${sideAbbr(topSide)} Rear Setback: ${formatLength(sb[topSide], unit)}`;
      const half = label.length * 2.25 + 4;
      // The steel steps may stand in the middle of this strip; the text then moves beside them.
      const at = stepsHere ? [stepsHere.flight, stepsHere.platform].map((r) => vt.toViewRect(r)) : [];
      const [from, to] = at.length ? [px(Math.min(...at.map((r) => r.x))), px(Math.max(...at.map((r) => r.x + r.w)))] : [0, 0];
      const mid = padLeft + plotPxW / 2;
      const clear = !at.length || mid + half < from || mid - half > to;
      const labelX = clear ? mid : from - padLeft > padLeft + plotPxW - to ? Math.max(padLeft + half, from - half) : Math.min(padLeft + plotPxW - half, to + half);
      out.push(`<text x="${labelX}" y="${padTop + ps(sb[topSide] / 2) + 3}" text-anchor="middle" font-size="8" font-weight="700" fill="#3c4c28">${label}</text>`);
    }
    if (sb[botSide] >= 1.8) {
      const sbText = `${sideAbbr(botSide)} Setback: ${formatLength(sb[botSide], unit)}`;
      const sbW = sbText.length * 4.9 + 10;
      const sbH = 11;
      const frontObstaclesPx = [
        ...doorBadges,
        ...roomPills.map((p) => ({ x: p.cx - p.boxW / 2 - 2, y: p.cy - p.boxH / 2 - 2, w: p.boxW + 4, h: p.boxH + 4 })),
      ];
      if (parkingPillObstacle) frontObstaclesPx.push(parkingPillObstacle);
      if (isGround && candidate.parking) {
        const pk = candidate.parking;
        if (pk.gateRect) {
          const vg = vt.toViewRect(pk.gateRect);
          frontObstaclesPx.push({ x: px(vg.x) - 2, y: py(vg.y) - 3, w: Math.max(4, ps(vg.w)) + 4, h: Math.max(6, ps(vg.h)) + 6 });
        }
        for (const v of pk.vehicles || []) {
          const vv = vt.toViewRect(v);
          frontObstaclesPx.push({ x: px(vv.x) - 2, y: py(vv.y) - 2, w: ps(vv.w) + 4, h: ps(vv.h) + 4 });
        }
      }
      if (stair?.rect) {
        const vs = vt.toViewRect(stair.rect);
        frontObstaclesPx.push({ x: px(vs.x) - 2, y: py(vs.y) - 2, w: ps(vs.w) + 4, h: ps(vs.h) + 26 });
      }
      if (vWingOuter) {
        frontObstaclesPx.push({ x: px(vWingOuter.x) - 2, y: py(vWingOuter.y) - 2, w: ps(vWingOuter.w) + 4, h: ps(vWingOuter.h) + 4 });
      }
      if (isGround && geom.frontCeilingSlab?.columns) {
        for (const c of geom.frontCeilingSlab.columns) {
          const vc = vt.toViewRect(c);
          frontObstaclesPx.push({ x: px(vc.x) - 2, y: py(vc.y) - 2, w: ps(vc.w) + 4, h: ps(vc.h) + 4 });
        }
      }

      // Candidate X positions: gaps between front obstacles, open sides, and plot center
      const obstacles = [];
      if (isGround && candidate.parking?.bayRect) obstacles.push(vt.toViewRect(candidate.parking.bayRect));
      if (stair?.rect) obstacles.push(vt.toViewRect(stair.rect));
      if (vWingOuter) obstacles.push(vWingOuter);
      const obsSorted = obstacles.filter((o) => o.y + o.h >= vt.viewH - sb[botSide] - 0.5).sort((a, b) => a.x - b.x);
      const fXCands = [];
      if (obsSorted.length >= 2) {
        for (let i = 0; i < obsSorted.length - 1; i++) {
          const gapL = obsSorted[i].x + obsSorted[i].w;
          const gapR = obsSorted[i + 1].x;
          if (gapR - gapL >= 2.2) fXCands.push(px((gapL + gapR) / 2));
        }
      }
      if (obsSorted.length >= 1) {
        const leftFree = obsSorted[0].x;
        const rightFree = vt.viewW - (obsSorted[obsSorted.length - 1].x + obsSorted[obsSorted.length - 1].w);
        if (leftFree >= 3.0) fXCands.push(px(leftFree / 2));
        if (rightFree >= 3.0) fXCands.push(px(vt.viewW - rightFree / 2));
      }
      fXCands.push(padLeft + plotPxW / 2, padLeft + sbW / 2 + 8, padLeft + plotPxW - sbW / 2 - 8);
      for (const f of [0.22, 0.36, 0.64, 0.78]) fXCands.push(padLeft + plotPxW * f);

      const frontEdgePxY = isGround && geom.frontCeilingSlab?.outerRects?.length
        ? py(roundFt(vt.viewH - (geom.frontCeilingSlab.slabFrontOffsetFt ?? 1.0), 3))
        : null;
      const sbBotY = padTop + plotPxH;
      const sbTopY = sbBotY - ps(sb[botSide]);
      const fYCands = sb[botSide] <= 12.0
        ? [sbBotY - ps(sb[botSide] / 2) + 3, sbBotY - 6, sbTopY + 14]
        : [
            sbBotY - ps(sb[botSide] * 0.45),
            sbBotY - ps(sb[botSide] * 0.25),
            sbTopY + 26,
            sbBotY - 6,
            sbBotY - 22,
          ].filter((y) => y >= sbTopY + 10 && y <= sbBotY - 4);

      let bestSb = { x: padLeft + plotPxW / 2, y: sbBotY - 6, pen: Infinity };
      for (const cy of fYCands) {
        const nearSlabLine = frontEdgePxY !== null && Math.abs((cy - 3) - frontEdgePxY) < 7;
        for (const rawCx of fXCands) {
          const cx = Math.max(padLeft + sbW / 2 + 3, Math.min(padLeft + plotPxW - sbW / 2 - 3, rawCx));
          const box = { x: cx - sbW / 2, y: cy - 8.5, w: sbW, h: sbH };
          let pen = nearSlabLine ? 2 : 0;
          for (const o of frontObstaclesPx) {
            if (boxesOverlapPx(box, o, 2)) pen += 50;
          }
          if (pen < bestSb.pen) bestSb = { x: cx, y: cy, pen };
          if (pen === 0) break;
        }
        if (bestSb.pen === 0) break;
      }

      const fLblX = bestSb.x;
      const fLblY = bestSb.y;
      out.push(`<rect x="${roundFt(fLblX - sbW / 2, 1)}" y="${roundFt(fLblY - 8.5, 1)}" width="${roundFt(sbW, 1)}" height="${sbH}" rx="2.5" fill="rgba(255,255,255,0.88)"/>`);
      out.push(`<text x="${roundFt(fLblX, 1)}" y="${roundFt(fLblY, 1)}" text-anchor="middle" font-size="8" font-weight="700" fill="#3c4c28">${esc(sbText)}</text>`);
      frontSetbackObstacle = { x: fLblX - sbW / 2 - 2, y: fLblY - 9.5, w: sbW + 4, h: sbH + 2 };
    }
    if (sb[leftSide] >= 1.8 && !(!isGround && leftSide === upperMeta?.zeroLotSide)) {
      const lx = padLeft + ps(sb[leftSide] / 2);
      const ly = padTop + plotPxH / 2;
      out.push(`<text x="${lx}" y="${ly}" text-anchor="middle" font-size="7.5" font-weight="700" fill="#3c4c28" transform="rotate(-90 ${lx} ${ly})">${sideAbbr(leftSide)}: ${formatLength(sb[leftSide], unit)}</text>`);
    }
    if (sb[rightSide] >= 1.8 && !(!isGround && rightSide === upperMeta?.zeroLotSide)) {
      const rx = padLeft + plotPxW - ps(sb[rightSide] / 2);
      const ry = padTop + plotPxH / 2;
      out.push(`<text x="${rx}" y="${ry}" text-anchor="middle" font-size="7.5" font-weight="700" fill="#3c4c28" transform="rotate(-90 ${rx} ${ry})">${sideAbbr(rightSide)}: ${formatLength(sb[rightSide], unit)}</text>`);
    }
  }

  // 11a. Ground Floor Ceiling Slab Overhang annotation placed strictly clear of Car/Bike, Stair, Entry & Setback labels
  if (isGround && geom.frontCeilingSlab?.outerRects?.length) {
    drawGroundCeilingSlabAnnotation(
      out,
      geom,
      candidate.parking,
      stair,
      fp.connectivity?.mainEntrance || null,
      [frontSetbackObstacle, parkingPillObstacle, ...doorBadges].filter(Boolean),
      padLeft,
      plotPxW,
      padTop,
      plotPxH,
      px,
      py,
      ps,
      vt
    );
  }

  // 11b. Explicit stair-to-compound-wall gap dimension line & badge (always rendered above hatch/border!)
  if (stair && !stair.isHandPlaced) {
    drawStairCompoundGap(out, stair, padTop, plotPxH, px, py, ps, unit, vt);
  }

  // 12. Cardinal Direction Badges + Rotated True-North Arrow
  drawCompassAndCardinals(out, vbW, vbH, padLeft, padTop, plotPxW, plotPxH, vt);

  // 13. Blueprint Title Block Footer (ALWAYS neatly below bottom road strip; swatches never collide!)
  const footerY = padTop + plotPxH + 88;
  const compactFooter = plotPxW < 600;
  const footerH = compactFooter ? 80 : 68;
  const swatchX = compactFooter ? padLeft + 14 : padLeft + plotPxW - 216;
  const swatchY = compactFooter ? footerY + 64 : footerY + 14;
  const baseOuterArea = geom.outerUv.du * geom.outerUv.dv;
  const wingArea = geom.frontWingRect ? geom.frontWingRect.w * geom.frontWingRect.h : 0;
  const hasWingIncluded = geom.outerAreaSqFt && Math.abs(geom.outerAreaSqFt - baseOuterArea) > 0.5;
  const plinthArea = geom.frontWingRect
    ? (hasWingIncluded ? geom.outerAreaSqFt : baseOuterArea + wingArea)
    : geom.outerAreaSqFt;
  const plinthText = geom.frontWingRect
    ? `${formatDims(bldgW, bldgH, unit)} L-shape (${formatArea(plinthArea, unit)})`
    : `${formatDims(geom.outerUv.du, geom.outerUv.dv, unit)} (${formatArea(plinthArea, unit)})`;
  out.push(`<g>
    <rect x="${padLeft}" y="${footerY}" width="${plotPxW}" height="${footerH}" rx="6" fill="#fbfaf9" stroke="#d9d6d3" stroke-width="1"/>
    <text x="${padLeft + 14}" y="${footerY + 22}" font-size="13" font-weight="800" fill="#211c18">${esc(fp.floorName.toUpperCase())} — ${esc(candidate.input.facing.toUpperCase())}-FACING ${candidate.input.floors}${candidate.input.bhk ? ` ${candidate.input.bhk}BHK` : ''}</text>
    <text x="${padLeft + 14}" y="${footerY + 39}" font-size="10" fill="#5d5853">Plot: ${formatDims(geom.plotWidth, geom.plotLength, unit)} (${formatArea(geom.plotWidth * geom.plotLength, unit)}, ${formatCents(geom.plotWidth * geom.plotLength)})${geom.isEmpty ? '' : `  ·  Plinth: ${plinthText}`}${candidate.isHandDrawn ? '' : `  ·  Score: ${candidate.scores.overall}/100`}</text>
    <text x="${padLeft + 14}" y="${footerY + 54}" font-size="8.5" fill="#7d7772">Strategy: ${esc(candidate.strategyLabel)}  ·  Ext wall: 9"  ·  Int wall: 4.5"${terraceRooms.length > 0 ? '  ·  Parapet: 6"' : ''}${compactFooter ? '' : '  ·  Facing viewer (Road at bottom).'}</text>
    <g transform="translate(${swatchX}, ${swatchY})">
      <rect x="0" y="0" width="12" height="6" fill="#312c28"/>
      <text x="16" y="6" font-size="8" fill="#49443f">Ext Wall</text>
      <rect x="64" y="0" width="12" height="6" fill="#476e82"/>
      <text x="80" y="6" font-size="8" fill="#49443f">Window</text>
      <rect x="128" y="0" width="12" height="6" fill="#855938"/>
      <text x="144" y="6" font-size="8" fill="#49443f">Door</text>
    </g>
  </g>`);

  // On-screen only: one invisible shape per room, so a room can be picked in the plan or the list.
  if (opts.interactive) {
    for (const room of fp.rooms) {
      const vr = vt.toViewRect(room);
      out.push(`<rect class="room-hit" data-room="${esc(room.mergeGroup || room.id)}" x="${px(vr.x)}" y="${py(vr.y)}" width="${ps(vr.w)}" height="${ps(vr.h)}" fill="none" pointer-events="all"/>`);
    }
  }

  out.push(`</svg>`);
  return out.join('\n');
}

/** The open way beside and behind an upper floor, with the solid wall that stands over the compound wall. */
function drawPassage(out, passage, px, py, ps, vt) {
  out.push('<g class="open-passage">');
  for (const r of passage.slabs) {
    const v = vt.toViewRect(r);
    const at = `x="${px(v.x)}" y="${py(v.y)}" width="${ps(v.w)}" height="${ps(v.h)}"`;
    out.push(`<rect ${at} fill="${ROOM_FILLS.open_terrace}"/><rect ${at} fill="url(#hatchTerrace)" opacity="0.85"/>`);
  }
  for (const w of passage.walls) {
    const v = vt.toViewRect(w.rect);
    out.push(`<rect class="passage-wall" x="${px(v.x)}" y="${py(v.y)}" width="${ps(v.w)}" height="${ps(v.h)}" fill="#8f8983" stroke="#5d5853" stroke-width="0.8"/>`);
  }
  out.push('</g>');
}

/** Where the walls of the stair tower have their tall glass. */
function drawStairGlass(out, walls, px, py, ps, vt) {
  for (const w of walls) {
    if (!w.glass) continue;
    const [a, b] = w.glass;
    const v = vt.toViewRect(w.orientation === 'h' ? { ...w.rect, x: a, w: b - a } : { ...w.rect, y: a, h: b - a });
    out.push(`<rect class="stair-glass" x="${px(v.x)}" y="${py(v.y)}" width="${ps(v.w)}" height="${ps(v.h)}" fill="#dcebf2" stroke="#3a596a" stroke-width="0.9"/>`);
  }
}

/** Steel steps to the roof, in the open strip behind the house. */
function drawRoofSteps(out, steps, px, py, ps, vt) {
  const f = vt.toViewRect(steps.flight);
  const p = vt.toViewRect(steps.platform);
  const [x, y, w, h] = [px(f.x), py(f.y), ps(f.w), ps(f.h)];
  const toRight = p.x > f.x; // the road is always below, so the steps always run left or right
  out.push(`<g class="roof-steps"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#f6f5f4" stroke="#49443f" stroke-width="1"/>`);
  for (let i = 1; i < steps.treads; i++) out.push(`<line x1="${roundFt(x + (w * i) / steps.treads, 2)}" y1="${y}" x2="${roundFt(x + (w * i) / steps.treads, 2)}" y2="${y + h}" stroke="#aba6a1" stroke-width="0.7"/>`);
  out.push(`<rect x="${px(p.x)}" y="${py(p.y)}" width="${ps(p.w)}" height="${ps(p.h)}" fill="#e2dfdc" stroke="#49443f" stroke-width="1"/>`);
  const label = 'STEEL STEPS TO ROOF';
  const lw = Math.min(w - 4, 82);
  const mid = y + h / 2;
  out.push(`<rect x="${x + (w - lw) / 2}" y="${mid - 5.5}" width="${lw}" height="11" rx="2.5" fill="rgba(255,255,255,0.96)" stroke="#49443f" stroke-width="0.6"/>
    <text x="${x + w / 2}" y="${mid + 2.2}" text-anchor="middle" font-size="6" font-weight="800" fill="#211c18">${label}</text>
    <text x="${px(p.x) + ps(p.w) / 2}" y="${py(p.y) + ps(p.h) / 2 + 2.2}" text-anchor="middle" font-size="6.4" font-weight="800" fill="#211c18">${toRight ? 'UP \u25b6' : '\u25c0 UP'}</text></g>`);
}

function drawHandDrawnShell(out, fp, px, py, ps, vt) {
  const box = (r, fill, more = '') => {
    const v = vt.toViewRect(r);
    out.push(`<rect x="${px(v.x)}" y="${py(v.y)}" width="${ps(v.w)}" height="${ps(v.h)}" fill="${fill}"${more}/>`);
  };
  const { walls, guards, guardPosts, seams } = fp.shell;
  for (const r of [...guards, ...guardPosts]) box(r, '#b9b3ad');
  for (const r of fp.rooms.filter((o) => o.type === 'open_terrace')) {
    box(r, ROOM_FILLS.open_terrace);
    box(r, 'url(#hatchTerrace)', ' opacity="0.85"');
  }
  for (const r of walls) box(r, '#312c28');
  // Open sides between hall, dining and the space between rooms.
  for (const r of seams) box({ x: r.x - 0.04, y: r.y - 0.04, w: r.w + 0.08, h: r.h + 0.08 }, ROOM_FILLS.passage);
}

function drawExternalStaircase(out, ext, floorIndex, totalFloors, px, py, ps, unit, vt, upperStairDoor = null) {
  const vr = vt.toViewRect(ext.rect);
  const vInn = vt.toViewRect(ext.innerRect);
  out.push(`<g class="external-staircase">
    <rect x="${px(vr.x)}" y="${py(vr.y)}" width="${ps(vr.w)}" height="${ps(vr.h)}" fill="#5d5853" stroke="#211c18" stroke-width="1.4"/>
    <rect x="${px(vInn.x)}" y="${py(vInn.y)}" width="${ps(vInn.w)}" height="${ps(vInn.h)}" fill="#f6f5f4"/>`);

  const isTop = floorIndex === totalFloors - 1 && totalFloors > 1;
  const upperStairData = floorIndex >= 1
    ? {
        ...ext.stairInfo,
        flights: ext.stairInfo.upperFlights || ext.stairInfo.flights,
        landings: ext.stairInfo.upperLandings || ext.stairInfo.landings,
      }
    : ext.stairInfo;
  drawStaircase(out, { stairInfo: upperStairData }, px, py, ps, vt, {
    showStartMarker: floorIndex === 0,
  });

  // On First & Second Floors (floorIndex >= 1), render the explicit non-overlapping flat concrete
  // upper-floor landing slab flush with Flight 2's arrival & Front Open Terrace / F2 entry!
  let upperLandingView = null;
  if (floorIndex >= 1) {
    const rawLanding = ext.stairInfo?.upperLandingRect || computeFallbackUpperLanding(ext);
    if (rawLanding) {
      upperLandingView = vt.toViewRect(rawLanding);
      const lx = px(upperLandingView.x);
      const ly = py(upperLandingView.y);
      const lwPx = ps(upperLandingView.w);
      const lhPx = ps(upperLandingView.h);
      out.push(`<g class="upper-stair-landing">
        <rect x="${lx}" y="${ly}" width="${lwPx}" height="${lhPx}" fill="#ebe9e7" stroke="#5d5853" stroke-width="1.15"/>
        <rect x="${lx + 2}" y="${ly + 2}" width="${Math.max(2, lwPx - 4)}" height="${Math.max(2, lhPx - 4)}" fill="none" stroke="#aba6a1" stroke-width="0.6" stroke-dasharray="3 2"/>
      </g>`);
    }
    // Render crisp OPEN threshold break across the 0.5 ft stair perimeter wall onto F1 Front Open Terrace
    if (upperStairDoor?.isTerraceGate) {
      const vg = wallSegToViewRect(upperStairDoor, vt);
      const gx = px(vg.x);
      const gy = py(vg.y);
      const gw = Math.max(3, ps(vg.w));
      const gh = Math.max(3, ps(vg.h));
      const vo = vt.toViewOrient(upperStairDoor.orientation);
      out.push(`<g class="stair-terrace-threshold">
        <rect x="${gx - (vo === 'v' ? 1 : 0)}" y="${gy - (vo === 'h' ? 1 : 0)}" width="${gw + (vo === 'v' ? 2 : 0)}" height="${gh + (vo === 'h' ? 2 : 0)}" fill="${ROOM_FILLS.open_terrace}"/>
        <rect x="${gx - (vo === 'v' ? 1 : 0)}" y="${gy - (vo === 'h' ? 1 : 0)}" width="${gw + (vo === 'v' ? 2 : 0)}" height="${gh + (vo === 'h' ? 2 : 0)}" fill="url(#hatchTerrace)" opacity="0.85"/>
        ${vo === 'h'
          ? `<line x1="${gx}" y1="${gy}" x2="${gx}" y2="${gy + gh}" stroke="#211c18" stroke-width="1.2"/><line x1="${gx + gw}" y1="${gy}" x2="${gx + gw}" y2="${gy + gh}" stroke="#211c18" stroke-width="1.2"/>`
          : `<line x1="${gx}" y1="${gy}" x2="${gx + gw}" y2="${gy}" stroke="#211c18" stroke-width="1.2"/><line x1="${gx}" y1="${gy + gh}" x2="${gx + gw}" y2="${gy + gh}" stroke="#211c18" stroke-width="1.2"/>`}
      </g>`);
    }
  }

  // Open exterior threshold indicator right on the parapet wall at Step 1 (proves outside entry, NEVER from inside house!)
  const ee = ext.stairInfo.entryEdge;
  if (ee && floorIndex === 0) {
    const tRect = ee.orientation === 'h'
      ? { x: ee.start, y: ee.wallPos - 0.25, w: ee.end - ee.start, h: 0.5 }
      : { x: ee.wallPos - 0.25, y: ee.start, w: 0.5, h: ee.end - ee.start };
    const ve = vt.toViewRect(tRect);
    out.push(`<rect x="${px(ve.x)}" y="${py(ve.y)}" width="${Math.max(4, ps(ve.w))}" height="${Math.max(4, ps(ve.h))}" fill="#b58e4b" stroke="#6e4932" stroke-width="0.7"/>`);
  }

  const f1Dir = ext.stairInfo.flights?.[0]?.direction;
  const f2Dir = ext.stairInfo.flights?.[1]?.direction;
  const ascTxt = (f1Dir === 'north' && f2Dir === 'south')
    ? 'N→S'
    : ext.stairInfo.principalAscentDir.toUpperCase();
  const tag = totalFloors === 1
    ? `${ext.isDrawn ? 'STAIRS' : 'EXT. STAIR'} · UP ${ascTxt}`
    : floorIndex === 0
      ? `${ext.isDrawn ? 'STAIRS' : 'EXT. STAIR'} · UP ${ascTxt}`
      : isTop
        ? `${ext.isDrawn ? 'STAIRS' : 'EXT. STAIR'} · DOWN`
        : `${ext.isDrawn ? 'STAIRS' : 'EXT. STAIR'} · UP/DN`;
  const dims = totalFloors === 1
    ? `TO TERRACE · ${formatLength(ext.stairWidthFt, unit)} × ${formatLength(ext.stairDepthFt, unit)}`
    : floorIndex >= 1
      ? `LANDING · ${formatLength(ext.stairWidthFt, unit)} × ${formatLength(ext.stairDepthFt, unit)}`
      : `${formatLength(ext.stairWidthFt, unit)} × ${formatLength(ext.stairDepthFt, unit)}`;

  // Place EXT. STAIR pill strictly inside the flat unobstructed upperLandingRect (on upper floors)
  // or blank mid-landing / rail gap (on Ground floor) so it NEVER covers stair treads or arrows!
  if (upperLandingView) {
    const ulW = ps(upperLandingView.w);
    const ulH = ps(upperLandingView.h);
    const cx = px(upperLandingView.x + upperLandingView.w / 2);
    const cy = py(upperLandingView.y + upperLandingView.h / 2);
    if (ulW >= 72 && ulH >= 24) {
      const lw = Math.min(ulW - 4, Math.max(70, Math.max(tag.length * 4.3, dims.length * 4.0) + 10));
      const pillH = ulH < 32 ? 20 : 22;
      out.push(`
        <rect x="${cx - lw / 2}" y="${cy - pillH / 2}" width="${lw}" height="${pillH}" rx="3" fill="rgba(255,255,255,0.96)" stroke="#49443f" stroke-width="0.7"/>
        <text x="${cx}" y="${cy - 1.5}" text-anchor="middle" font-size="6.1" font-weight="800" fill="#211c18">${esc(tag)}</text>
        <text x="${cx}" y="${cy + 7.0}" text-anchor="middle" font-size="5.3" font-weight="700" fill="#5d5853">${esc(dims)}</text>
      </g>`);
    } else {
      // Compact 3-line horizontal pill sized to fit strictly INSIDE narrow E/W G+1 or N/S upperLandingView!
      const subTag = isTop ? 'DOWN' : 'UP / DOWN';
      const dimShort = `${formatLength(ext.stairWidthFt, unit)} × ${formatLength(ext.stairDepthFt, unit)}`;
      const pillW = Math.max(30, ulW - 4);
      const pillH = Math.min(ulH - 4, 29);
      const fs1 = pillW < 36 ? 4.4 : 4.9;
      const fs2 = pillW < 36 ? 4.0 : 4.5;
      out.push(`
        <rect x="${cx - pillW / 2}" y="${cy - pillH / 2}" width="${pillW}" height="${pillH}" rx="2.5" fill="rgba(255,255,255,0.96)" stroke="#49443f" stroke-width="0.7"/>
        <text x="${cx}" y="${cy - 5.2}" text-anchor="middle" font-size="${fs1}" font-weight="800" fill="#211c18">STAIRS</text>
        <text x="${cx}" y="${cy + 2.0}" text-anchor="middle" font-size="${fs2}" font-weight="700" fill="#444c64">${esc(subTag)}</text>
        <text x="${cx}" y="${cy + 9.0}" text-anchor="middle" font-size="${fs2}" font-weight="600" fill="#5d5853">${esc(dimShort)}</text>
      </g>`);
    }
    return;
  }

  const landing = upperStairData.landings?.[0];
  let cx = px(vr.x + vr.w / 2);
  let labelCy = py(vr.y + vr.h / 2);
  if (landing) {
    const vl = vt.toViewRect(landing);
    if (vl.w >= vl.h) {
      cx = px(vl.x + vl.w / 2);
      labelCy = py(vl.y + vl.h / 2);
    } else {
      const landingOnLeft = vl.x <= vInn.x + 0.25;
      cx = landingOnLeft
        ? px(vInn.x + vl.w + (vInn.w - vl.w) / 2)
        : px(vInn.x + (vInn.w - vl.w) / 2);
      labelCy = py(vInn.y + vInn.h / 2);
    }
  }
  const lw = Math.min(ps(vInn.w) - 6, Math.max(82, Math.max(tag.length * 4.3, dims.length * 4.0) + 12));
  const pillH = 22;
  out.push(`
    <rect x="${cx - lw / 2}" y="${labelCy - pillH / 2}" width="${lw}" height="${pillH}" rx="3" fill="rgba(255,255,255,0.96)" stroke="#49443f" stroke-width="0.7"/>
    <text x="${cx}" y="${labelCy - 1.5}" text-anchor="middle" font-size="6.4" font-weight="800" fill="#211c18">${esc(tag)}</text>
    <text x="${cx}" y="${labelCy + 7.2}" text-anchor="middle" font-size="5.5" font-weight="700" fill="#5d5853">${esc(dims)}</text>
  </g>`);
}

function computeFallbackUpperLanding(ext) {
  const inn = ext.innerRect;
  const side = ext.sharedEdge?.side || ext.attachSide;
  if (!inn) return null;
  const depthNS = roundFt(Math.min(3.25, inn.h * 0.4), 3);
  const depthEW = roundFt(Math.min(3.25, inn.w * 0.4), 3);
  // sharedEdge sits on the house wall side, which is OPPOSITE attachSide's outward face:
  //   attachSide === 'north' -> house wall is at inn.y + inn.h (south edge of stair)
  //   attachSide === 'south' -> house wall is at inn.y (north edge of stair)
  //   attachSide === 'west'  -> house wall is at inn.x + inn.w (east edge of stair)
  //   attachSide === 'east'  -> house wall is at inn.x (west edge of stair)
  if (side === 'north') return { x: inn.x, y: roundFt(inn.y + inn.h - depthNS, 3), w: inn.w, h: depthNS };
  if (side === 'south') return { x: inn.x, y: inn.y, w: inn.w, h: depthNS };
  if (side === 'west') return { x: roundFt(inn.x + inn.w - depthEW, 3), y: inn.y, w: depthEW, h: inn.h };
  if (side === 'east') return { x: inn.x, y: inn.y, w: depthEW, h: inn.h };
  return null;
}

/** Group adjacent Open Terrace bays into connected components and pick one anchor label per deck. */
function computeTerraceLabelAnchors(terraceRooms, vt = null) {
  const anchors = new Map();
  if (!terraceRooms || terraceRooms.length === 0) return { anchors };
  const n = terraceRooms.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (a, b) => { parent[find(a)] = find(b); };
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = terraceRooms[i];
      const b = terraceRooms[j];
      if (a.mergeGroup && b.mergeGroup) {
        if (a.mergeGroup === b.mergeGroup) union(i, j);
        continue;
      }
      if (a.mergeGroup || b.mergeGroup) continue;
      const gapX = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w), 0);
      const gapY = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h), 0);
      const ovX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const ovY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if ((gapX <= 0.9 && ovY >= 0.3) || (gapY <= 0.9 && ovX >= 0.3)) union(i, j);
    }
  }
  const comps = new Map();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    if (!comps.has(root)) comps.set(root, []);
    comps.get(root).push(terraceRooms[i]);
  }
  for (const list of comps.values()) {
    const eligible = list.filter((r) => {
      const vr = vt ? vt.toViewRect(r) : r;
      return vr.w >= 2.2 && vr.h >= 2.2;
    });
    const pool = eligible.length > 0 ? eligible : list;
    const best = pool.slice().sort((a, b) => (b.w * b.h) - (a.w * a.h))[0];
    const totalArea = list.reduce((s, r) => s + r.w * r.h, 0);
    anchors.set(best.id, totalArea);
  }
  return { anchors };
}

/** Subtract sorted covered intervals [a, b] from [lo, hi]. */
function subtractIntervals(lo, hi, covered) {
  if (!covered.length) return [[lo, hi]];
  const sorted = covered
    .map(([a, b]) => [Math.max(lo, a), Math.min(hi, b)])
    .filter(([a, b]) => b - a > 0.05)
    .sort((a, b) => a[0] - b[0]);
  const res = [];
  let cur = lo;
  for (const [a, b] of sorted) {
    if (a > cur + 0.05) res.push([cur, a]);
    cur = Math.max(cur, b);
  }
  if (hi > cur + 0.05) res.push([cur, hi]);
  return res;
}

function rectAbutsCoverage(edgeSide, edgePos, s0, s1, rects, tol = 0.12) {
  const cov = [];
  for (const r of rects) {
    if (!r) continue;
    if (edgeSide === 'top' && Math.abs((r.y + r.h) - edgePos) <= tol) cov.push([r.x, r.x + r.w]);
    else if (edgeSide === 'bottom' && Math.abs(r.y - edgePos) <= tol) cov.push([r.x, r.x + r.w]);
    else if (edgeSide === 'left' && Math.abs((r.x + r.w) - edgePos) <= tol) cov.push([r.y, r.y + r.h]);
    else if (edgeSide === 'right' && Math.abs(r.x - edgePos) <= tol) cov.push([r.y, r.y + r.h]);
  }
  return subtractIntervals(s0, s1, cov);
}

function drawGroundCeilingSlabProjection(out, geom, extStair, px, py, ps, vt) {
  const slab = geom.frontCeilingSlab;
  if (!slab?.outerRects?.length) return;
  const vSlabs = slab.outerRects.map((r) => vt.toViewRect(r));
  const vOuter = vt.toViewRect(geom.outerRect);
  const vWingOuter = geom.frontWingRect ? vt.toViewRect(geom.frontWingRect) : null;
  const vExtStair = extStair?.rect ? vt.toViewRect(extStair.rect) : null;
  const blockers = [vOuter, vWingOuter, vExtStair].filter(Boolean);

  out.push(`<g class="front-ceiling-slab">`);
  for (const vr of vSlabs) {
    out.push(`<rect x="${px(vr.x)}" y="${py(vr.y)}" width="${ps(vr.w)}" height="${ps(vr.h)}" fill="#7d7772" fill-opacity="0.08"/>`);
  }
  for (let i = 0; i < vSlabs.length; i++) {
    const vr = vSlabs[i];
    const others = vSlabs.filter((_, idx) => idx !== i);
    const covAll = [...others, ...blockers];
    for (const [x0, x1] of rectAbutsCoverage('top', vr.y, vr.x, vr.x + vr.w, covAll)) {
      out.push(`<line x1="${px(x0)}" y1="${py(vr.y)}" x2="${px(x1)}" y2="${py(vr.y)}" stroke="#5d5853" stroke-width="1.35" stroke-dasharray="6 3"/>`);
    }
    for (const [x0, x1] of rectAbutsCoverage('bottom', vr.y + vr.h, vr.x, vr.x + vr.w, covAll)) {
      out.push(`<line x1="${px(x0)}" y1="${py(vr.y + vr.h)}" x2="${px(x1)}" y2="${py(vr.y + vr.h)}" stroke="#5d5853" stroke-width="1.35" stroke-dasharray="6 3"/>`);
    }
    for (const [y0, y1] of rectAbutsCoverage('left', vr.x, vr.y, vr.y + vr.h, covAll)) {
      out.push(`<line x1="${px(vr.x)}" y1="${py(y0)}" x2="${px(vr.x)}" y2="${py(y1)}" stroke="#5d5853" stroke-width="1.35" stroke-dasharray="6 3"/>`);
    }
    for (const [y0, y1] of rectAbutsCoverage('right', vr.x + vr.w, vr.y, vr.y + vr.h, covAll)) {
      out.push(`<line x1="${px(vr.x + vr.w)}" y1="${py(y0)}" x2="${px(vr.x + vr.w)}" y2="${py(y1)}" stroke="#5d5853" stroke-width="1.35" stroke-dasharray="6 3"/>`);
    }
  }
  out.push(`</g>`);
}

function drawGroundPorticoColumns(out, columns, px, py, ps, vt) {
  out.push(`<g class="front-portico-columns">`);
  for (const col of columns) {
    const vc = vt.toViewRect(col);
    const x = px(vc.x);
    const y = py(vc.y);
    const w = Math.max(5, ps(vc.w));
    const h = Math.max(5, ps(vc.h));
    out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#49443f" stroke="#211c18" stroke-width="1.1"/>`);
    out.push(`<line x1="${x + 1.5}" y1="${y + 1.5}" x2="${x + w - 1.5}" y2="${y + h - 1.5}" stroke="#d9d6d3" stroke-width="0.7"/>`);
    out.push(`<line x1="${x + w - 1.5}" y1="${y + 1.5}" x2="${x + 1.5}" y2="${y + h - 1.5}" stroke="#d9d6d3" stroke-width="0.7"/>`);
  }
  out.push(`</g>`);
}

function drawGroundCeilingSlabAnnotation(out, geom, parking, extStair, mainEntrance, extraObstacles, padLeft, plotPxW, padTop, plotPxH, px, py, ps, vt) {
  const slab = geom.frontCeilingSlab;
  if (!slab?.outerRects?.length) return;
  const vSlabs = slab.outerRects.map((r) => vt.toViewRect(r));
  const frontOffsetFt = slab.slabFrontOffsetFt ?? 1.0;
  const frontEdgeViewY = roundFt(vt.viewH - frontOffsetFt, 3);
  const frontEdgePxY = py(frontEdgeViewY);

  // Collect obstacle boxes in SVG pixel space so label never obscures cars, bikes, parking dims, ENTRY, stair, Gap, columns or setback!
  const obstacles = [...(extraObstacles || [])];
  if (parking) {
    for (const v of parking.vehicles || []) {
      const vv = vt.toViewRect(v);
      obstacles.push({ x: px(vv.x) - 2, y: py(vv.y) - 2, w: ps(vv.w) + 4, h: ps(vv.h) + 4 });
    }
    if (parking.gateRect) {
      const vg = vt.toViewRect(parking.gateRect);
      obstacles.push({ x: px(vg.x) - 2, y: py(vg.y) - 4, w: Math.max(4, ps(vg.w)) + 4, h: Math.max(6, ps(vg.h)) + 6 });
    }
    if (parking.pedGateRect) {
      const vp = vt.toViewRect(parking.pedGateRect);
      obstacles.push({ x: px(vp.x) - 2, y: py(vp.y) - 4, w: Math.max(4, ps(vp.w)) + 4, h: Math.max(6, ps(vp.h)) + 6 });
    }
  }
  if (extStair?.rect) {
    const vs = vt.toViewRect(extStair.rect);
    obstacles.push({ x: px(vs.x) - 2, y: py(vs.y) - 2, w: ps(vs.w) + 4, h: ps(vs.h) + 26 });
  }
  for (const col of slab.columns || []) {
    const vc = vt.toViewRect(col);
    obstacles.push({ x: px(vc.x) - 2, y: py(vc.y) - 2, w: ps(vc.w) + 4, h: ps(vc.h) + 4 });
  }
  if (mainEntrance) {
    const vm = wallSegToViewRect(mainEntrance, vt);
    obstacles.push({ x: px(vm.x) - 4, y: py(vm.y) - 4, w: ps(vm.w) + 8, h: ps(vm.h) + 20 });
  }

  const overlapArea = (box) => {
    let area = 0;
    for (const o of obstacles) {
      const ox = Math.min(box.x + box.w, o.x + o.w) - Math.max(box.x, o.x);
      const oy = Math.min(box.y + box.h, o.y + o.h) - Math.max(box.y, o.y);
      if (ox > 0 && oy > 0) area += ox * oy;
    }
    return area;
  };

  const frontSegments = vSlabs
    .filter((r) => Math.abs((r.y + r.h) - frontEdgeViewY) <= 0.2 && r.w >= 3.5)
    .sort((a, b) => b.w - a.w);
  const segs = frontSegments.length > 0 ? frontSegments : vSlabs.slice().sort((a, b) => b.w - a.w);
  if (segs.length === 0) return;

  const fullLabel = "CEILING SLAB OVERHANG (1' BACK OF COMPOUND)";
  const medLabel = "CEILING SLAB OVERHANG (1' BACK)";
  const shortLabel = "CEILING SLAB (1' BACK)";
  const variants = [
    { label: fullLabel, fontSize: 5.9, minSegPx: 162 },
    { label: medLabel, fontSize: 5.6, minSegPx: 118 },
    { label: shortLabel, fontSize: 5.4, minSegPx: 72 },
  ];

  let chosen = null;
  let bestFallback = { score: Infinity, box: null };

  for (const seg of segs) {
    const segPxW = ps(seg.w);
    const segTopPx = py(seg.y);
    const segBotPx = py(seg.y + seg.h);
    const yCands = [
      frontEdgePxY,
      frontEdgePxY - 7,
      frontEdgePxY - 15,
      frontEdgePxY - 24,
      segTopPx + 10,
      Math.min(padTop + plotPxH - 6.5, frontEdgePxY + 6.5),
      (segTopPx + segBotPx) / 2,
    ].filter((cy) => cy >= padTop + 7 && cy <= padTop + plotPxH - 6.5);

    for (const v of variants) {
      if (segPxW < v.minSegPx && v.label !== shortLabel) continue;
      const pillW = Math.min(Math.max(76, segPxW - 4), Math.max(78, v.label.length * (v.fontSize * 0.62) + 12));
      const pillH = 10.5;
      const minCx = Math.max(padLeft + pillW / 2 + 2, px(seg.x) + pillW / 2 + 2);
      const maxCx = Math.min(padLeft + plotPxW - pillW / 2 - 2, px(seg.x + seg.w) - pillW / 2 - 2);
      if (maxCx < minCx) continue;
      const xCands = [0.5, 0, 1, 0.25, 0.75, 0.12, 0.88].map((f) => minCx + (maxCx - minCx) * f);
      for (const cy of yCands) {
        for (const cx of xCands) {
          const box = { x: cx - pillW / 2, y: cy - pillH / 2, w: pillW, h: pillH };
          const ov = overlapArea(box);
          if (ov === 0) {
            chosen = { ...box, cx, cy, label: v.label, fontSize: v.fontSize };
            break;
          }
          if (ov < bestFallback.score) {
            bestFallback = { score: ov, box: { ...box, cx, cy, label: v.label, fontSize: v.fontSize } };
          }
        }
        if (chosen) break;
      }
      if (chosen) break;
    }
    if (chosen) break;
  }

  // Last-resort: scan the entire front slab / 1-ft band clear of every obstacle using shortLabel
  if (!chosen) {
    const pillW = 84;
    const pillH = 10.5;
    const minCx = padLeft + pillW / 2 + 4;
    const maxCx = padLeft + plotPxW - pillW / 2 - 4;
    const yCands = [frontEdgePxY, frontEdgePxY - 12, frontEdgePxY + 6.5, padTop + plotPxH - 6.5];
    for (const cy of yCands) {
      if (cy < padTop + 7 || cy > padTop + plotPxH - 6) continue;
      for (let i = 0; i <= 10; i++) {
        const cx = minCx + ((maxCx - minCx) * i) / 10;
        const box = { x: cx - pillW / 2, y: cy - pillH / 2, w: pillW, h: pillH };
        const ov = overlapArea(box);
        if (ov === 0) {
          chosen = { ...box, cx, cy, label: shortLabel, fontSize: 5.4 };
          break;
        }
        if (ov < bestFallback.score) {
          bestFallback = { score: ov, box: { ...box, cx, cy, label: shortLabel, fontSize: 5.4 } };
        }
      }
      if (chosen) break;
    }
  }

  if (!chosen) chosen = bestFallback.box;
  if (!chosen) return;

  out.push(`<g class="ceiling-slab-annotation" pointer-events="none">
    <rect x="${roundFt(chosen.x, 1)}" y="${roundFt(chosen.y, 1)}" width="${roundFt(chosen.w, 1)}" height="${roundFt(chosen.h, 1)}" rx="2.5" fill="rgba(255,255,255,0.95)" stroke="#7d7772" stroke-width="0.7"/>
    <text x="${roundFt(chosen.cx, 1)}" y="${roundFt(chosen.cy + 2.1, 1)}" text-anchor="middle" font-size="${chosen.fontSize}" font-weight="800" fill="#49443f">${esc(chosen.label)}</text>
  </g>`);
}

/**
 * Render wall-free unified Open Terrace decks (with thin 6" light-slate parapet on outer edges only)
 * and crisp dark exterior / #49443f interior shells strictly around enclosed rooms.
 */
function drawUpperFloorTerraceAndShell(out, enclosedRooms, terraceRooms, vInner, vWingInner, extThick, intThick, px, py, ps, vt, ctx = {}) {
  const vEnc = enclosedRooms.map((r) => vt.toViewRect(r));
  const frontSlabRooms = terraceRooms.filter((r) => r.isFrontSlabTerrace);
  const innerTerRooms = terraceRooms.filter((r) => !r.isFrontSlabTerrace);
  const vFrontTer = frontSlabRooms.map((r) => vt.toViewRect(r));
  const vInnerTer = innerTerRooms.map((r) => vt.toViewRect(r));
  const vAllTer = [...vInnerTer, ...vFrontTer];
  const vFrontOuters = (ctx.floorIndex >= 1 && frontSlabRooms.length > 0 && ctx.frontCeilingSlab?.outerRects?.length)
    ? ctx.frontCeilingSlab.outerRects.map((r) => vt.toViewRect(r))
    : [];

  const ptInZones = (x, y) => {
    const inMain = x >= vInner.x - 0.05 && x <= vInner.x + vInner.w + 0.05 &&
      y >= vInner.y - 0.05 && y <= vInner.y + vInner.h + 0.05;
    if (inMain) return true;
    if (!vWingInner) return false;
    return x >= vWingInner.x - 0.05 && x <= vWingInner.x + vWingInner.w + 0.05 &&
      y >= vWingInner.y - 0.05 && y <= vWingInner.y + vWingInner.h + 0.05;
  };
  const isOuterEdge = (vr, side) => {
    const midX = vr.x + vr.w / 2;
    const midY = vr.y + vr.h / 2;
    if (side === 'left') return !ptInZones(vr.x - 0.25, midY);
    if (side === 'right') return !ptInZones(vr.x + vr.w + 0.25, midY);
    if (side === 'top') return !ptInZones(midX, vr.y - 0.25);
    return !ptInZones(midX, vr.y + vr.h + 0.25);
  };
  const faceHitsRoom = (vr, side, list) => {
    const eps = 0.05;
    return list.some((o) => {
      if (o === vr) return false;
      if (side === 'left') {
        return o.x + o.w <= vr.x + eps && vr.x - (o.x + o.w) <= 0.85 &&
          Math.min(vr.y + vr.h, o.y + o.h) > Math.max(vr.y, o.y) + eps;
      }
      if (side === 'right') {
        return o.x >= vr.x + vr.w - eps && o.x - (vr.x + vr.w) <= 0.85 &&
          Math.min(vr.y + vr.h, o.y + o.h) > Math.max(vr.y, o.y) + eps;
      }
      if (side === 'top') {
        return o.y + o.h <= vr.y + eps && vr.y - (o.y + o.h) <= 0.85 &&
          Math.min(vr.x + vr.w, o.x + o.w) > Math.max(vr.x, o.x) + eps;
      }
      return o.y >= vr.y + vr.h - eps && o.y - (vr.y + vr.h) <= 0.85 &&
        Math.min(vr.x + vr.w, o.x + o.w) > Math.max(vr.x, o.x) + eps;
    });
  };

  // A. Paint unified Open Terrace tile deck across BOTH Front Open Terrace outer slab and inner terrace bays!
  const terDeck = vInnerTer.map((t) => {
    const padL = isOuterEdge(t, 'left') ? extThick : 0;
    const padR = isOuterEdge(t, 'right') ? extThick : 0;
    const padT = isOuterEdge(t, 'top') ? extThick : 0;
    const padB = isOuterEdge(t, 'bottom') ? extThick : 0;
    return {
      orig: t,
      isFrontSlab: false,
      x: roundFt(t.x - padL, 3),
      y: roundFt(t.y - padT, 3),
      w: roundFt(t.w + padL + padR, 3),
      h: roundFt(t.h + padT + padB, 3),
      outerL: padL > 0,
      outerR: padR > 0,
      outerT: padT > 0,
      outerB: padB > 0,
    };
  });
  const frontDeckItems = (vFrontOuters.length > 0 ? vFrontOuters : vFrontTer).map((t) => ({
    orig: t,
    isFrontSlab: true,
    x: t.x,
    y: t.y,
    w: t.w,
    h: t.h,
    outerL: false,
    outerR: false,
    outerT: false,
    outerB: false,
  }));
  const allDeck = [...terDeck, ...frontDeckItems];

  const paintDeck = (x, y, w, h) => {
    if (w <= 0.01 || h <= 0.01) return;
    out.push(`<rect x="${px(x) - 0.5}" y="${py(y) - 0.5}" width="${ps(w) + 1}" height="${ps(h) + 1}" fill="${ROOM_FILLS.open_terrace}"/>`);
    out.push(`<rect x="${px(x) - 0.5}" y="${py(y) - 0.5}" width="${ps(w) + 1}" height="${ps(h) + 1}" fill="url(#hatchTerrace)" opacity="0.85"/>`);
  };
  for (const td of allDeck) {
    paintDeck(td.x, td.y, td.w, td.h);
  }
  // Bridge gaps & terrace-bridge seams cleanly between adjacent Open Terrace bays so deck is 100% continuous!
  for (let i = 0; i < allDeck.length; i++) {
    for (let j = i + 1; j < allDeck.length; j++) {
      const a = allDeck[i];
      const b = allDeck[j];
      const ovY0 = Math.max(a.y, b.y);
      const ovY1 = Math.min(a.y + a.h, b.y + b.h);
      const ovX0 = Math.max(a.x, b.x);
      const ovX1 = Math.min(a.x + a.w, b.x + b.w);
      const gapX = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w), 0);
      const gapY = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h), 0);
      if (ovY1 - ovY0 > 0.05 && gapX > 0.01 && gapX <= 0.85) {
        paintDeck(Math.min(a.x + a.w, b.x + b.w), ovY0, gapX, ovY1 - ovY0);
      } else if (ovX1 - ovX0 > 0.05 && gapY > 0.01 && gapY <= 0.85) {
        paintDeck(ovX0, Math.min(a.y + a.h, b.y + b.h), ovX1 - ovX0, gapY);
      } else if (gapX > 0.01 && gapX <= 0.85 && gapY > 0.01 && gapY <= 0.85) {
        paintDeck(Math.min(a.x + a.w, b.x + b.w), Math.min(a.y + a.h, b.y + b.h), gapX, gapY);
      }
    }
  }
  for (const w of ctx.internalWalls || []) {
    if (!w.isTerraceBridge) continue;
    const vw = wallSegToViewRect(w, vt);
    paintDeck(vw.x, vw.y, vw.w, vw.h);
  }

  // B. Enclosed-room outer shells (#312c28 exterior & terrace-facing walls; #49443f internal partitions)
  const encShells = vEnc.map((e) => {
    const padL = isOuterEdge(e, 'left') ? extThick : (faceHitsRoom(e, 'left', vEnc) || faceHitsRoom(e, 'left', vAllTer) ? intThick : intThick / 2);
    const padR = isOuterEdge(e, 'right') ? extThick : (faceHitsRoom(e, 'right', vEnc) || faceHitsRoom(e, 'right', vAllTer) ? intThick : intThick / 2);
    const padT = isOuterEdge(e, 'top') ? extThick : (faceHitsRoom(e, 'top', vEnc) || faceHitsRoom(e, 'top', vAllTer) ? intThick : intThick / 2);
    const padB = isOuterEdge(e, 'bottom') ? extThick : (faceHitsRoom(e, 'bottom', vEnc) || faceHitsRoom(e, 'bottom', vAllTer) ? intThick : intThick / 2);
    return {
      x: roundFt(e.x - padL, 3),
      y: roundFt(e.y - padT, 3),
      w: roundFt(e.w + padL + padR, 3),
      h: roundFt(e.h + padT + padB, 3),
    };
  });
  for (const es of encShells) {
    out.push(`<rect x="${px(es.x)}" y="${py(es.y)}" width="${ps(es.w)}" height="${ps(es.h)}" fill="#312c28"/>`);
  }
  // Draw #49443f fill along internal partition gaps strictly between two enclosed rooms!
  for (let i = 0; i < vEnc.length; i++) {
    for (let j = i + 1; j < vEnc.length; j++) {
      const a = vEnc[i];
      const b = vEnc[j];
      const ovY0 = Math.max(a.y, b.y);
      const ovY1 = Math.min(a.y + a.h, b.y + b.h);
      const ovX0 = Math.max(a.x, b.x);
      const ovX1 = Math.min(a.x + a.w, b.x + b.w);
      const gapX = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w), 0);
      const gapY = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h), 0);
      if (ovY1 - ovY0 > 0.05 && gapX > 0.01 && gapX <= 0.65) {
        out.push(`<rect x="${px(Math.min(a.x + a.w, b.x + b.w))}" y="${py(ovY0)}" width="${ps(gapX)}" height="${ps(ovY1 - ovY0)}" fill="#49443f"/>`);
      } else if (ovX1 - ovX0 > 0.05 && gapY > 0.01 && gapY <= 0.65) {
        out.push(`<rect x="${px(ovX0)}" y="${py(Math.min(a.y + a.h, b.y + b.h))}" width="${ps(ovX1 - ovX0)}" height="${ps(gapY)}" fill="#49443f"/>`);
      }
    }
  }

  // C. Thin 6" light-slate parapet rail strictly along exposed outer open-sky edges of Open Terrace!
  const parapetFt = 0.28; // ~4 px crisp open-deck railing, visibly much lighter than 9" house wall!
  const drawParapet = (x, y, w, h) => {
    out.push(`<rect class="terrace-parapet" x="${px(x)}" y="${py(y)}" width="${Math.max(2.5, ps(w))}" height="${Math.max(2.5, ps(h))}" fill="#d9d6d3" stroke="#7d7772" stroke-width="0.9"/>`);
  };
  const passage = ctx.vPassage || [];
  const vFrontBlockers = [ctx.vOuter, ctx.vWingOuter, ctx.vExtStair, ...passage].filter(Boolean);
  for (const td of terDeck) {
    if (td.outerT) {
      const cov = [...encShells, ...vFrontOuters, ...passage].filter((s) => Math.abs(s.y - td.y) < 0.2 || Math.abs((s.y + s.h) - td.y) < 0.2).map((s) => [s.x, s.x + s.w]);
      for (const [x0, x1] of subtractIntervals(td.x, td.x + td.w, cov)) drawParapet(x0, td.y, x1 - x0, parapetFt);
    }
    if (td.outerB) {
      const cov = [...encShells, ...vFrontOuters, ...passage].filter((s) => Math.abs((s.y + s.h) - (td.y + td.h)) < 0.2 || Math.abs(s.y - (td.y + td.h)) < 0.2).map((s) => [s.x, s.x + s.w]);
      for (const [x0, x1] of subtractIntervals(td.x, td.x + td.w, cov)) drawParapet(x0, td.y + td.h - parapetFt, x1 - x0, parapetFt);
    }
    if (td.outerL) {
      const cov = [...encShells, ...vFrontOuters, ...passage].filter((s) => Math.abs(s.x - td.x) < 0.2 || Math.abs((s.x + s.w) - td.x) < 0.2).map((s) => [s.y, s.y + s.h]);
      for (const [y0, y1] of subtractIntervals(td.y, td.y + td.h, cov)) drawParapet(td.x, y0, parapetFt, y1 - y0);
    }
    if (td.outerR) {
      const cov = [...encShells, ...vFrontOuters, ...passage].filter((s) => Math.abs((s.x + s.w) - (td.x + td.w)) < 0.2 || Math.abs(s.x - (td.x + td.w)) < 0.2).map((s) => [s.y, s.y + s.h]);
      for (const [y0, y1] of subtractIntervals(td.y, td.y + td.h, cov)) drawParapet(td.x + td.w - parapetFt, y0, parapetFt, y1 - y0);
    }
  }
  for (let i = 0; i < vFrontOuters.length; i++) {
    const vo = vFrontOuters[i];
    const covAll = [...vFrontOuters.filter((_, idx) => idx !== i), ...vFrontBlockers];
    for (const [x0, x1] of rectAbutsCoverage('top', vo.y, vo.x, vo.x + vo.w, covAll)) {
      drawParapet(x0, vo.y, x1 - x0, parapetFt);
    }
    for (const [x0, x1] of rectAbutsCoverage('bottom', vo.y + vo.h, vo.x, vo.x + vo.w, covAll)) {
      drawParapet(x0, vo.y + vo.h - parapetFt, x1 - x0, parapetFt);
    }
    for (const [y0, y1] of rectAbutsCoverage('left', vo.x, vo.y, vo.y + vo.h, covAll)) {
      drawParapet(vo.x, y0, parapetFt, y1 - y0);
    }
    for (const [y0, y1] of rectAbutsCoverage('right', vo.x + vo.w, vo.y, vo.y + vo.h, covAll)) {
      drawParapet(vo.x + vo.w - parapetFt, y0, parapetFt, y1 - y0);
    }
  }
}

function drawStairCompoundGap(out, ext, padTop, plotPxH, px, py, ps, unit, vt) {
  const vr = vt.toViewRect(ext.rect);
  const isFront = ext.positionLabel !== 'rear';
  const fallbackGapFt = isFront
    ? Math.max(0, roundFt(vt.viewH - (vr.y + vr.h), 3))
    : Math.max(0, roundFt(vr.y, 3));
  const gapFt = Number.isFinite(ext.stairToCompoundGapFt) ? ext.stairToCompoundGapFt : fallbackGapFt;

  const gy0 = isFront ? py(vr.y + vr.h) : padTop;
  const gy1 = isFront ? padTop + plotPxH : py(vr.y);
  const gapPx = Math.max(0, gy1 - gy0);

  // Pick horizontal anchor X clear of the amber entry threshold bar when it lies on the facing outer edge.
  let gx = px(vr.x + vr.w / 2);
  const ee = ext.stairInfo?.entryEdge;
  if (ee) {
    const tRect = ee.orientation === 'h'
      ? { x: ee.start, y: ee.wallPos - 0.25, w: ee.end - ee.start, h: 0.5 }
      : { x: ee.wallPos - 0.25, y: ee.start, w: 0.5, h: ee.end - ee.start };
    const ve = vt.toViewRect(tRect);
    const eeOnGapEdge = isFront
      ? Math.abs((ve.y + ve.h / 2) - (vr.y + vr.h)) < 0.8
      : Math.abs((ve.y + ve.h / 2) - vr.y) < 0.8;
    if (eeOnGapEdge) {
      const ex0 = ve.x;
      const ex1 = ve.x + ve.w;
      const freeLeft = ex0 - vr.x;
      const freeRight = (vr.x + vr.w) - ex1;
      gx = freeRight >= freeLeft
        ? px(ex1 + freeRight / 2)
        : px(vr.x + freeLeft / 2);
    }
  }

  const label = `Gap: ${formatLength(gapFt, unit)}`;
  const color = '#3a596a';
  const strokeSoft = '#a9c3d0';

  if (gapPx >= 26) {
    // Full clear gap (approx. >= 1'-10"): draw vertical dimension line + upright pill right in the open gap!
    const lineY0 = gy0 + (isFront ? 3 : 2);
    const lineY1 = gy1 - (isFront ? 2 : 3);
    const pillW = Math.min(Math.max(52, ps(vr.w) - 10), Math.max(48, label.length * 4.8 + 10));
    const pillH = 13.5;
    const midY = (lineY0 + lineY1) / 2;
    const pillX = Math.max(px(vr.x) + 2, Math.min(px(vr.x + vr.w) - pillW - 2, gx - pillW / 2));
    out.push(`<g class="stair-compound-gap" data-gap-ft="${roundFt(gapFt, 2)}">
      <line x1="${gx}" y1="${lineY0}" x2="${gx}" y2="${lineY1}" stroke="${color}" stroke-width="1.15"/>
      <line x1="${gx - 4}" y1="${lineY0}" x2="${gx + 4}" y2="${lineY0}" stroke="${color}" stroke-width="1.15"/>
      <line x1="${gx - 4}" y1="${lineY1}" x2="${gx + 4}" y2="${lineY1}" stroke="${color}" stroke-width="1.15"/>
      <rect x="${pillX}" y="${midY - pillH / 2}" width="${pillW}" height="${pillH}" rx="3" fill="rgba(255,255,255,0.96)" stroke="${strokeSoft}" stroke-width="0.9"/>
      <text x="${pillX + pillW / 2}" y="${midY + 2.6}" text-anchor="middle" font-size="7.2" font-weight="800" fill="${color}">${esc(label)}</text>
    </g>`);
  } else {
    // Compact gap (<= ~1'-10", e.g. 0'-6" or 1'-0"): slim badge tucked directly inside stair's non-threshold band
    // so it NEVER clips the plot border, road strip, ENTRY, amber threshold, or EXT. STAIR pill!
    const pillW = Math.min(Math.max(46, ps(vr.w) - 8), Math.max(44, label.length * 4.4 + 8));
    const pillH = gapPx >= 15 ? 11.5 : 10.5;
    const pillX = Math.max(px(vr.x) + 2, Math.min(px(vr.x + vr.w) - pillW - 2, gx - pillW / 2));
    const pillCy = isFront
      ? (gapPx >= 15 ? (gy0 + gy1) / 2 : gy1 - pillH / 2 - 1.5)
      : (gapPx >= 15 ? (gy0 + gy1) / 2 : gy0 + pillH / 2 + 1.5);
    out.push(`<g class="stair-compound-gap" data-gap-ft="${roundFt(gapFt, 2)}">
      ${gapPx >= 4 ? `<line x1="${gx}" y1="${gy0 + 1}" x2="${gx}" y2="${gy1 - 1}" stroke="${color}" stroke-width="1.05"/>
      <line x1="${gx - 3}" y1="${gy0 + 1}" x2="${gx + 3}" y2="${gy0 + 1}" stroke="${color}" stroke-width="1.05"/>
      <line x1="${gx - 3}" y1="${gy1 - 1}" x2="${gx + 3}" y2="${gy1 - 1}" stroke="${color}" stroke-width="1.05"/>` : ''}
      <rect x="${pillX}" y="${pillCy - pillH / 2}" width="${pillW}" height="${pillH}" rx="2.5" fill="rgba(255,255,255,0.96)" stroke="${strokeSoft}" stroke-width="0.8"/>
      <text x="${pillX + pillW / 2}" y="${pillCy + 2.2}" text-anchor="middle" font-size="6.4" font-weight="800" fill="${color}">${esc(label)}</text>
    </g>`);
  }
}

function drawStaircase(out, room, px, py, ps, vt, opts = {}) {
  const { reverseArrows = false, showStartMarker = true } = opts;
  const st = room.stairInfo;
  for (const l of st.landings || []) {
    const vl = vt.toViewRect(l);
    out.push(`<rect x="${px(vl.x)}" y="${py(vl.y)}" width="${ps(vl.w)}" height="${ps(vl.h)}" fill="#ebe9e7" stroke="#7d7772" stroke-width="0.9"/>`);
  }
  const oppDir = { up: 'down', down: 'up', left: 'right', right: 'left' };
  for (const f of st.flights || []) {
    const vr = vt.toViewRect(f.rect);
    out.push(`<rect x="${px(vr.x)}" y="${py(vr.y)}" width="${ps(vr.w)}" height="${ps(vr.h)}" fill="#fbfaf9" stroke="#49443f" stroke-width="1"/>`);
    const rawDir = vt.dirMap[f.direction];
    const vDir = reverseArrows ? (oppDir[rawDir] || rawDir) : rawDir;
    const vertFlight = vDir === 'up' || vDir === 'down';
    const n = f.treads;
    for (let i = 1; i < n; i++) {
      if (vertFlight) {
        const y = vr.y + (vr.h * i) / n;
        out.push(`<line x1="${px(vr.x)}" y1="${py(y)}" x2="${px(vr.x + vr.w)}" y2="${py(y)}" stroke="#5d5853" stroke-width="0.8"/>`);
      } else {
        const x = vr.x + (vr.w * i) / n;
        out.push(`<line x1="${px(x)}" y1="${py(vr.y)}" x2="${px(x)}" y2="${py(vr.y + vr.h)}" stroke="#5d5853" stroke-width="0.8"/>`);
      }
    }
    const cx = px(vr.x + vr.w / 2);
    const cy = py(vr.y + vr.h / 2);
    const dLen = Math.min(Math.max(10, (vertFlight ? ps(vr.h) : ps(vr.w)) * 0.24), 22);
    let x1 = cx; let y1 = cy; let x2 = cx; let y2 = cy;
    if (vDir === 'down') { y1 = cy - dLen; y2 = cy + dLen; }
    else if (vDir === 'up') { y1 = cy + dLen; y2 = cy - dLen; }
    else if (vDir === 'right') { x1 = cx - dLen; x2 = cx + dLen; }
    else { x1 = cx + dLen; x2 = cx - dLen; }
    out.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#5e6d97" stroke-width="1.9" marker-end="url(#arrowUp)"/>`);
    if (showStartMarker && f.id === 'flight_1') {
      const m1x = vDir === 'right' ? x1 - 7 : vDir === 'left' ? x1 + 7 : cx;
      const m1y = vDir === 'down' ? y1 - 3 : vDir === 'up' ? y1 + 8 : cy + 2.5;
      out.push(`<text x="${m1x}" y="${m1y}" text-anchor="middle" font-size="6.2" font-weight="800" fill="#444c64">1</text>`);
    }
  }
}

/** Place in the room (or a wing of the same hall) where a label covers the least furniture. */
function freeLabelSpot(fp, room, { cx, cy, boxW, boxH }, px, py, ps, vt) {
  const parts = fp.rooms.filter((r) => r.id === room.id || (r.isExtension && r.type === room.type && r.mergeGroup === room.mergeGroup));
  const chairs = (i) => (i.kind !== 'dining_table' ? i
    : i.w >= i.h ? { x: i.x, y: i.y - 0.75, w: i.w, h: i.h + 1.5 } : { x: i.x - 0.75, y: i.y, w: i.w + 1.5, h: i.h });
  const busy = [
    ...parts.flatMap((r) => r.furniture || []).map((i) => ({ r: chairs(i), k: 1 })),
    ...(fp.connectivity?.doors || []).filter((d) => d.swingRect).map((d) => ({ r: d.swingRect, k: 0.5 })),
  ].map(({ r, k }) => {
    const v = vt.toViewRect(r);
    return { x0: px(v.x) - 1, y0: py(v.y) - 1, x1: px(v.x + v.w) + 1, y1: py(v.y + v.h) + 1, k };
  });
  let best = null;
  for (const part of parts) {
    const vr = vt.toViewRect(part);
    const [x0, x1] = [px(vr.x) + boxW / 2 + 3, px(vr.x + vr.w) - boxW / 2 - 3];
    const [y0, y1] = [py(vr.y) + boxH / 2 + 3, py(vr.y + vr.h) - boxH / 2 - 3];
    if (x1 < x0 || y1 < y0) continue;
    const at = (x, y) => {
      let cost = Math.hypot(x - cx, y - cy) * 0.4 + (part.id === room.id ? 0 : 60);
      for (const b of busy) {
        cost += b.k * 2 * Math.max(0, Math.min(x + boxW / 2, b.x1) - Math.max(x - boxW / 2, b.x0))
          * Math.max(0, Math.min(y + boxH / 2, b.y1) - Math.max(y - boxH / 2, b.y0));
      }
      if (!best || cost < best.cost) best = { cost, vr, cx: x, cy: y };
    };
    for (let i = 0; i <= 12; i++) for (let j = 0; j <= 12; j++) at(x0 + ((x1 - x0) * i) / 12, y0 + ((y1 - y0) * j) / 12);
  }
  return best;
}

function drawFurnitureItem(out, it, px, py, ps, vt) {
  const vr = vt.toViewRect(it);
  const x = px(vr.x);
  const y = py(vr.y);
  const w = ps(vr.w);
  const h = ps(vr.h);

  switch (it.kind) {
    case 'bed': {
      const vSide = vt.dirMap[it.side] || 'up';
      out.push(`<g opacity="0.92">
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="#e7ecf2" stroke="#5d5853" stroke-width="1.1"/>
        ${vSide === 'down' || vSide === 'up'
          ? `<rect x="${x + 4}" y="${vSide === 'down' ? y + h - 14 : y + 4}" width="${w / 2 - 6}" height="10" rx="2" fill="#ffffff" stroke="#7d7772" stroke-width="0.8"/>
             <rect x="${x + w / 2 + 2}" y="${vSide === 'down' ? y + h - 14 : y + 4}" width="${w / 2 - 6}" height="10" rx="2" fill="#ffffff" stroke="#7d7772" stroke-width="0.8"/>`
          : `<rect x="${vSide === 'right' ? x + w - 14 : x + 4}" y="${y + 4}" width="10" height="${h / 2 - 6}" rx="2" fill="#ffffff" stroke="#7d7772" stroke-width="0.8"/>
             <rect x="${vSide === 'right' ? x + w - 14 : x + 4}" y="${y + h / 2 + 2}" width="10" height="${h / 2 - 6}" rx="2" fill="#ffffff" stroke="#7d7772" stroke-width="0.8"/>`}
      </g>`);
      break;
    }
    case 'wardrobe':
      out.push(`<g opacity="0.9"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#e6e5e5" stroke="#555350" stroke-width="1"/><line x1="${x}" y1="${y}" x2="${x + w}" y2="${y + h}" stroke="#75726f" stroke-width="0.7"/></g>`);
      break;
    case 'sofa':
      out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="#ddd3aa" stroke="#5b3d2c" stroke-width="1"/>`);
      break;
    case 'coffee_table':
      out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="#efead6" stroke="#6e4932" stroke-width="0.9"/>`);
      break;
    case 'tv_unit': {
      // Cabinet, with the screen as a dark bar on the wall side and the letters TV on it.
      const wall = vt.dirMap[it.side] || (w >= h ? 'up' : 'left');
      const t = Math.min(4, Math.min(w, h) * 0.3);
      const flat = wall === 'up' || wall === 'down';
      const sx = flat ? x + w * 0.1 : wall === 'left' ? x + 1 : x + w - t - 1;
      const sy = flat ? (wall === 'up' ? y + 1 : y + h - t - 1) : y + h * 0.1;
      const cx = x + w / 2 + (flat ? 0 : wall === 'left' ? t / 2 : -t / 2);
      const cy = y + h / 2 + (flat ? (wall === 'up' ? t / 2 : -t / 2) : 0);
      out.push(`<g class="tv-unit">
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#e3d2bd" stroke="#6e4932" stroke-width="0.9"/>
        <rect x="${sx}" y="${sy}" width="${flat ? w * 0.8 : t}" height="${flat ? t : h * 0.8}" rx="1" fill="#312c28"/>
        <text x="${cx}" y="${cy + 2.5}" text-anchor="middle" font-size="7" font-weight="800" fill="#3d2a1e"${flat ? '' : ` transform="rotate(-90 ${cx} ${cy})"`}>TV</text>
      </g>`);
      break;
    }
    case 'dining_table': {
      const horiz = w >= h;
      out.push(`<g>
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="#e7d5c1" stroke="#754737" stroke-width="1"/>
        ${horiz
          ? [0.25, 0.75].map((f) => `<circle cx="${x + w * f}" cy="${y - 6}" r="4" fill="#f3ebe1" stroke="#754737" stroke-width="0.8"/><circle cx="${x + w * f}" cy="${y + h + 6}" r="4" fill="#f3ebe1" stroke="#754737" stroke-width="0.8"/>`).join('')
          : [0.25, 0.75].map((f) => `<circle cx="${x - 6}" cy="${y + h * f}" r="4" fill="#f3ebe1" stroke="#754737" stroke-width="0.8"/><circle cx="${x + w + 6}" cy="${y + h * f}" r="4" fill="#f3ebe1" stroke="#754737" stroke-width="0.8"/>`).join('')}
      </g>`);
      break;
    }
    case 'counter':
      out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#ebe9e7" stroke="#5d5853" stroke-width="0.9"/>`);
      break;
    case 'stove':
      out.push(`<g>
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#312c28"/>
        <circle cx="${x + w * 0.3}" cy="${y + h * 0.3}" r="2.6" fill="none" stroke="#bb7e54" stroke-width="1.2"/>
        <circle cx="${x + w * 0.7}" cy="${y + h * 0.3}" r="2.6" fill="none" stroke="#bb7e54" stroke-width="1.2"/>
        <circle cx="${x + w * 0.3}" cy="${y + h * 0.7}" r="2.6" fill="none" stroke="#bb7e54" stroke-width="1.2"/>
        <circle cx="${x + w * 0.7}" cy="${y + h * 0.7}" r="2.6" fill="none" stroke="#bb7e54" stroke-width="1.2"/>
      </g>`);
      break;
    case 'sink':
      out.push(`<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#ebf0f3" stroke="#3a596a" stroke-width="0.9"/><circle cx="${x + w / 2}" cy="${y + h / 2}" r="2" fill="#3a596a"/></g>`);
      break;
    case 'fridge':
      out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#d9d6d3" stroke="#49443f" stroke-width="1"/>`);
      break;
    case 'shower':
      out.push(`<g><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#dceff1" stroke="#377483" stroke-width="0.9"/><line x1="${x}" y1="${y}" x2="${x + w}" y2="${y + h}" stroke="#377483" stroke-width="0.6" stroke-dasharray="2 2"/><circle cx="${x + w / 2}" cy="${y + h / 2}" r="2" fill="#32606c"/></g>`);
      break;
    case 'wc':
      out.push(`<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w * 0.42}" ry="${h * 0.42}" fill="#ffffff" stroke="#49443f" stroke-width="0.9"/>`);
      break;
    case 'basin':
      out.push(`<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w * 0.44}" ry="${h * 0.4}" fill="#ebf0f3" stroke="#476e82" stroke-width="0.8"/>`);
      break;
    case 'altar':
      out.push(`<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#cbbe79" stroke="#775a31" stroke-width="1"/><circle cx="${x + w / 2}" cy="${y + h / 2}" r="3" fill="#ad6b49"/></g>`);
      break;
    case 'washer':
      out.push(`<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#ebe9e7" stroke="#5d5853" stroke-width="0.9"/><circle cx="${x + w / 2}" cy="${y + h / 2}" r="${Math.min(w, h) * 0.3}" fill="#ffffff" stroke="#5d5853" stroke-width="0.8"/></g>`);
      break;
    default:
      out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#e9e8e7" stroke="#797572" stroke-width="0.8"/>`);
  }
}

function drawDoor(out, d, px, py, ps, vt, ctx = {}) {
  if (d.isTerraceGate) return;
  const vr = wallSegToViewRect(d, vt);
  const x = px(vr.x);
  const y = py(vr.y);
  const w = Math.max(2, ps(vr.w));
  const h = Math.max(2, ps(vr.h));
  const vo = vt.toViewOrient(d.orientation);
  const vSwing = vt.dirMap[d.swingDir];
  const isMain = d.kind === 'main_door';
  const isUpperEntry = (ctx.floorIndex >= 1 && (Boolean(d.isMainUpperEntry) || d.id === ctx.upperHouseEntryDoorId));
  const isTerraceDoor = Boolean(d.isTerraceDoor);
  const isStairAccess = Boolean(d.isStairAccess) && !isUpperEntry;

  if (d.kind === 'open_arch') {
    out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#fafaf9"/>`);
    if (vo === 'h') {
      out.push(`<line x1="${x}" y1="${y + h / 2}" x2="${x + w}" y2="${y + h / 2}" stroke="#aba6a1" stroke-width="0.9" stroke-dasharray="4 3"/>`);
    } else {
      out.push(`<line x1="${x + w / 2}" y1="${y}" x2="${x + w / 2}" y2="${y + h}" stroke="#aba6a1" stroke-width="0.9" stroke-dasharray="4 3"/>`);
    }
    return;
  }

  out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#ffffff"/>`);
  const leafColor = isMain ? '#855938' : isUpperEntry ? '#7b6958' : (isTerraceDoor || isStairAccess) ? '#2b5a56' : '#5b3d2c';
  const arcR = ps(d.width) * 0.85;

  if (vo === 'h') {
    const hx = x;
    const hy = vSwing === 'down' ? y + h : y;
    const ey = vSwing === 'down' ? hy + arcR : hy - arcR;
    const sweep = vSwing === 'down' ? 1 : 0;
    out.push(`<line x1="${hx}" y1="${hy}" x2="${hx}" y2="${ey}" stroke="${leafColor}" stroke-width="${isMain || isUpperEntry ? 2.6 : (isTerraceDoor || isStairAccess) ? 2.0 : 1.6}"/>`);
    out.push(`<path d="M ${hx + arcR} ${hy} A ${arcR} ${arcR} 0 0 ${sweep} ${hx} ${ey}" fill="none" stroke="${leafColor}" stroke-width="0.9" stroke-dasharray="2 2"/>`);
  } else {
    const hx = vSwing === 'right' ? x + w : x;
    const hy = y;
    const ex = vSwing === 'right' ? hx + arcR : hx - arcR;
    const sweep = vSwing === 'right' ? 0 : 1;
    out.push(`<line x1="${hx}" y1="${hy}" x2="${ex}" y2="${hy}" stroke="${leafColor}" stroke-width="${isMain || isUpperEntry ? 2.6 : isTerraceDoor ? 2.0 : 1.6}"/>`);
    out.push(`<path d="M ${hx} ${hy + arcR} A ${arcR} ${arcR} 0 0 ${sweep} ${ex} ${hy}" fill="none" stroke="${leafColor}" stroke-width="0.9" stroke-dasharray="2 2"/>`);
  }

  const badge = getDoorBadgeBox(d, px, py, ps, vt, ctx.floorIndex, ctx.upperHouseEntryDoorId);
  if (badge) {
    out.push(`<rect x="${badge.x}" y="${badge.y}" width="${badge.w}" height="${badge.h}" rx="3" fill="${badge.fill}"/>`);
    out.push(`<text x="${badge.mx}" y="${badge.my + 2.5}" text-anchor="middle" font-size="${badge.fontSize}" font-weight="800" fill="#ffffff">${esc(badge.label)}</text>`);
  }
}

function drawRearCornerBath(out, cb, px, py, ps, unit, vt) {
  const vr = vt.toViewRect(cb.rect);
  const x = px(vr.x);
  const y = py(vr.y);
  const w = ps(vr.w);
  const h = ps(vr.h);
  out.push(`<g class="rear-corner-bath">
    <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#49443f" stroke="#211c18" stroke-width="1"/>
    <rect x="${x + 3.5}" y="${y + 3.5}" width="${Math.max(4, w - 7)}" height="${Math.max(4, h - 7)}" fill="#eaeff0"/>
    <ellipse cx="${x + w * 0.30}" cy="${y + h * 0.50}" rx="${Math.max(3, Math.min(7, w * 0.14))}" ry="${Math.max(4, Math.min(9, h * 0.22))}" fill="#ffffff" stroke="#49443f" stroke-width="0.8"/>
    ${(() => {
      const vd = vt.dirMap[cb.doorSide] || 'right';
      if (vd === 'right') return `<rect x="${x + w - 4}" y="${y + h * 0.3}" width="4.5" height="${h * 0.4}" fill="#855938"/>`;
      if (vd === 'left') return `<rect x="${x - 0.5}" y="${y + h * 0.3}" width="4.5" height="${h * 0.4}" fill="#855938"/>`;
      if (vd === 'down') return `<rect x="${x + w * 0.3}" y="${y + h - 4}" width="${w * 0.4}" height="4.5" fill="#855938"/>`;
      return `<rect x="${x + w * 0.3}" y="${y - 0.5}" width="${w * 0.4}" height="4.5" fill="#855938"/>`;
    })()}
    <rect x="${x + w / 2 - Math.min(w - 8, 52) / 2}" y="${y + h / 2 - 10}" width="${Math.min(w - 8, 52)}" height="20" rx="2.5" fill="rgba(255,255,255,0.92)" stroke="#7d7772" stroke-width="0.5"/>
    <text x="${x + w / 2}" y="${y + h / 2 - 1.5}" text-anchor="middle" font-size="5.6" font-weight="800" fill="#211c18">EXT. BATH</text>
    <text x="${x + w / 2}" y="${y + h / 2 + 6.5}" text-anchor="middle" font-size="5.2" font-weight="600" fill="#5d5853">${esc(formatDims(cb.widthFt, cb.depthFt, unit))}</text>
  </g>`);
}

function drawWindow(out, win, px, py, vt) {
  const vr = wallSegToViewRect(win, vt);
  const x = px(vr.x);
  const y = py(vr.y);
  const w = Math.max(2, px(vr.x + vr.w) - x);
  const h = Math.max(2, py(vr.y + vr.h) - y);
  const vo = vt.toViewOrient(win.orientation);
  const isVent = win.kind === 'ventilator';
  const stroke = isVent ? '#326f69' : '#476e82';
  const fill = isVent ? '#d9eeea' : '#ebf0f3';

  out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.2"/>`);
  if (vo === 'h') {
    out.push(`<line x1="${x}" y1="${y + h / 2}" x2="${x + w}" y2="${y + h / 2}" stroke="${stroke}" stroke-width="1.2"/>`);
  } else {
    out.push(`<line x1="${x + w / 2}" y1="${y}" x2="${x + w / 2}" y2="${y + h}" stroke="${stroke}" stroke-width="1.2"/>`);
  }
}

function drawDimensionLine(out, x1, y1, x2, y2, label, orient, color = '#5d5853') {
  out.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="1" marker-start="url(#dimTick)" marker-end="url(#dimTick)"/>`);
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const tw = label.length * 5.6 + 8;
  if (orient === 'h') {
    out.push(`<rect x="${mx - tw / 2}" y="${my - 7}" width="${tw}" height="14" rx="2" fill="#ffffff"/>`);
    out.push(`<text x="${mx}" y="${my + 3}" text-anchor="middle" font-size="9" font-weight="700" fill="${color}">${esc(label)}</text>`);
  } else {
    out.push(`<g transform="rotate(-90 ${mx} ${my})">
      <rect x="${mx - tw / 2}" y="${my - 7}" width="${tw}" height="14" rx="2" fill="#ffffff"/>
      <text x="${mx}" y="${my + 3}" text-anchor="middle" font-size="9" font-weight="700" fill="${color}">${esc(label)}</text>
    </g>`);
  }
}

function drawCompassAndCardinals(out, vbW, vbH, padLeft, padTop, plotPxW, plotPxH, vt) {
  const c = vt.cardinals;
  const col = (name) => (name === 'NORTH' ? '#444c64' : '#7d7772');
  out.push(`<text x="${padLeft + plotPxW / 2}" y="26" text-anchor="middle" font-size="11" font-weight="800" fill="${col(c.top)}" letter-spacing="2">${c.top === 'NORTH' ? '▲ ' : ''}${c.top}</text>`);
  out.push(`<text x="${padLeft + plotPxW / 2}" y="${vbH - 8}" text-anchor="middle" font-size="10" font-weight="800" fill="${col(c.bottom)}" letter-spacing="2">${c.bottom === 'NORTH' ? '▼ ' : ''}${c.bottom} (FRONT / ROAD)</text>`);
  out.push(`<text x="36" y="${padTop + plotPxH / 2 + 4}" text-anchor="middle" font-size="10" font-weight="700" fill="${col(c.left)}" letter-spacing="1.6">${c.left}</text>`);
  out.push(`<text x="${vbW - 36}" y="${padTop + plotPxH / 2 + 4}" text-anchor="middle" font-size="10" font-weight="700" fill="${col(c.right)}" letter-spacing="1.6">${c.right}</text>`);

  // Crisp True-North Arrow badge in top-right corner (pointer rotates to actual North!)
  const cx = vbW - 44;
  const cy = 44;
  // Position upright 'N' chip outside the arrow tip so 'N' is never upside down!
  const rad = ((vt.northAngle - 90) * Math.PI) / 180;
  const nx = roundFt(Math.cos(rad) * 23, 1);
  const ny = roundFt(Math.sin(rad) * 23, 1);
  out.push(`<g transform="translate(${cx}, ${cy})">
    <circle cx="0" cy="0" r="24" fill="#fbfaf9" stroke="#312c28" stroke-width="1.4"/>
    <g transform="rotate(${vt.northAngle})">
      <polygon points="0,-18 6,4 0,0 -6,4" fill="#444c64"/>
      <polygon points="0,16 5,3 0,0 -5,3" fill="#d9d6d3" stroke="#5d5853" stroke-width="0.6"/>
    </g>
    <rect x="${nx - 6}" y="${ny - 5}" width="12" height="10" rx="2" fill="#444c64"/>
    <text x="${nx}" y="${ny + 2.5}" text-anchor="middle" font-size="7.2" font-weight="800" fill="#ffffff">N</text>
  </g>`);
}
