/**
 * Pure Vector SVG Residential Floor-Plan Renderer (§23).
 * Completely decoupled from the generation engine — reads validated North-up
 * geometry and transforms it into a crisp, viewer-facing architectural SVG
 * where the ROAD-FACING side is ALWAYS at the bottom facing the viewer,
 * with ALL text horizontally upright and an accurate rotated North arrow.
 */

import { formatLength, formatDims, formatArea, roundFt } from '../engine/config/units.js';
import { getVastuZoneForPoint } from '../engine/directionMapper.js';
import { getUnitPalette } from '../engine/rental/rentalConfig.js';

const ROOM_FILLS = Object.freeze({
  living:         '#f4f8fc',
  drawing:        '#eef4fa',
  dining:         '#faf5ec',
  kitchen:        '#fdf0e8',
  pooja:          '#fdf6db',
  master_bedroom: '#eff4ee',
  other_bedroom:  '#f2f6f1',
  attached_bath:  '#eaf4f6',
  common_bath:    '#e6f1f4',
  utility:        '#f0f2f4',
  foyer:          '#f5f3ef',
  passage:        '#f7f6f2',
  staircase:      '#f0eee8',
  family_lounge:  '#f2f5fa',
  open_terrace:   '#eef3e9',
  shaft:          '#e2e6ea',
  lift:           '#dbeafe',
});

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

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
 * @param {object} [opts] { unit, showFurniture, showVastuGrid, showDimensions }
 */
export function renderFloorPlanSvg(candidate, floorIndex = 0, opts = {}) {
  const {
    unit = candidate.input?.unit || 'ft',
    showFurniture = true,
    showVastuGrid = false,
    showDimensions = true,
  } = opts;

  const fp = candidate.floors[floorIndex] || candidate.floors[0];
  const geom = candidate.plotGeom;
  const isGround = fp.floorIndex === 0;
  const isRental = candidate.buildingType === 'rental' || Boolean(fp.isRentalFloor);

  const vt = createViewTransform(geom.facing, geom.plotW, geom.plotH);

  // World scale: 1 ft = 14 SVG user units (crisp proportions at every zoom!)
  const S = 14;
  const padLeft = 112;
  const padRight = 112;
  const padTop = 104;
  const padBottom = isRental ? 228 : 198; // Extra room for rental unit legend strip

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
      <line x1="0" y1="0" x2="0" y2="8" stroke="#d5dfd1" stroke-width="1"/>
    </pattern>
    <pattern id="hatchParking" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
      <line x1="0" y1="0" x2="0" y2="10" stroke="#cbd5e1" stroke-width="1.2"/>
    </pattern>
    <pattern id="hatchTerrace" width="12" height="12" patternUnits="userSpaceOnUse">
      <path d="M 12 0 L 0 0 0 12" fill="none" stroke="#cfd8c9" stroke-width="0.7"/>
    </pattern>
    <marker id="arrowUp" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="8.5" markerHeight="8.5" orient="auto">
      <path d="M 0 0.5 L 9.5 5 L 0 9.5 L 2 5 z" fill="#1d4ed8"/>
    </marker>
    <marker id="dimTick" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="5" markerHeight="5" orient="auto">
      <line x1="0" y1="8" x2="8" y2="0" stroke="#475569" stroke-width="1.3"/>
    </marker>
  </defs>`);

  // 1. Road strip ALWAYS at the BOTTOM facing the viewer (cleanly outside Bldg dim line!)
  const roadW = ps(vt.viewW + 2);
  const roadH = ps(3.2);
  const roadX = padLeft - ps(1);
  const roadY = padTop + plotPxH + 32;
  out.push(`<rect x="${roadX}" y="${roadY}" width="${roadW}" height="${roadH}" fill="#e2e8f0" stroke="#94a3b8" stroke-width="1" rx="2"/>`);
  const roadCy = roadY + roadH / 2;
  const roadText = `ROAD (${geom.facing.toUpperCase()})`;
  const roadLabelW = roadText.length * 8.2 + 18;
  out.push(`<line x1="${roadX + 10}" y1="${roadCy}" x2="${roadX + roadW - 10}" y2="${roadCy}" stroke="#64748b" stroke-width="1.4" stroke-dasharray="12 8"/>`);
  out.push(`<rect x="${roadX + roadW / 2 - roadLabelW / 2}" y="${roadCy - 9}" width="${roadLabelW}" height="18" rx="3" fill="#e2e8f0"/>`);
  out.push(`<text x="${roadX + roadW / 2}" y="${roadCy + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="#334155" letter-spacing="1.4">${roadText}</text>`);

  // 2. Plot boundary & open setback lawn area
  out.push(`<rect x="${padLeft}" y="${padTop}" width="${plotPxW}" height="${plotPxH}" fill="url(#hatchSetback)" stroke="#0f172a" stroke-width="2.5"/>`);
  out.push(`<rect x="${padLeft + 3}" y="${padTop + 3}" width="${plotPxW - 6}" height="${plotPxH - 6}" fill="none" stroke="#475569" stroke-width="1" stroke-dasharray="6 3"/>`);

  // 3. Parking bay & vehicles (ground floor)
  if (isGround && candidate.parking) {
    const pk = candidate.parking;
    const vb = vt.toViewRect(pk.bayRect);
    out.push(`<rect x="${px(vb.x)}" y="${py(vb.y)}" width="${ps(vb.w)}" height="${ps(vb.h)}" fill="#edf2f7" stroke="#64748b" stroke-width="1.2" stroke-dasharray="4 2"/>`);
    out.push(`<rect x="${px(vb.x)}" y="${py(vb.y)}" width="${ps(vb.w)}" height="${ps(vb.h)}" fill="url(#hatchParking)" opacity="0.55"/>`);

    if (pk.pedestrianPath) {
      const vp = vt.toViewRect(pk.pedestrianPath);
      out.push(`<rect x="${px(vp.x)}" y="${py(vp.y)}" width="${ps(vp.w)}" height="${ps(vp.h)}" fill="#fef9c3" fill-opacity="0.45" stroke="#ca8a04" stroke-width="0.9" stroke-dasharray="3 3"/>`);
    }

    for (const v of pk.vehicles) {
      const vv = vt.toViewRect(v);
      if (v.kind === 'car') {
        const horiz = vv.w >= vv.h;
        out.push(`<g>
          <rect x="${px(vv.x)}" y="${py(vv.y)}" width="${ps(vv.w)}" height="${ps(vv.h)}" rx="7" fill="#cbd5e1" stroke="#334155" stroke-width="1.4"/>
          <rect x="${px(vv.x + (horiz ? vv.w * 0.2 : vv.w * 0.12))}" y="${py(vv.y + (horiz ? vv.h * 0.12 : vv.h * 0.2))}" width="${ps(horiz ? vv.w * 0.58 : vv.w * 0.76)}" height="${ps(horiz ? vv.h * 0.76 : vv.h * 0.58)}" rx="4" fill="#e2e8f0" stroke="#475569" stroke-width="0.9"/>
          <text x="${px(vv.x + vv.w / 2)}" y="${py(vv.y + vv.h / 2) + 3}" text-anchor="middle" font-size="8.5" font-weight="600" fill="#1e293b">CAR</text>
        </g>`);
      } else {
        out.push(`<g>
          <rect x="${px(vv.x)}" y="${py(vv.y)}" width="${ps(vv.w)}" height="${ps(vv.h)}" rx="4" fill="#cbd5e1" stroke="#334155" stroke-width="1.1"/>
          <text x="${px(vv.x + vv.w / 2)}" y="${py(vv.y + vv.h / 2) + 3}" text-anchor="middle" font-size="7" font-weight="600" fill="#1e293b">BIKE</text>
        </g>`);
      }
    }

    if (pk.gateRect) {
      const vg = vt.toViewRect(pk.gateRect);
      out.push(`<rect x="${px(vg.x)}" y="${py(vg.y)}" width="${Math.max(4, ps(vg.w))}" height="${Math.max(4, ps(vg.h))}" fill="#f59e0b" fill-opacity="0.7" stroke="#92400e" stroke-width="0.8"/>`);
    }
    const pkLabel = `${pk.label.replace(' Parking', '').toUpperCase()} · ${formatDims(pk.bayUv.du, pk.bayUv.dv, unit)}`;
    const pkLx = px(vb.x + vb.w / 2);
    const pkLy = py(vb.y) + 14;
    const pkLw = Math.min(ps(vb.w) - 4, Math.max(82, pkLabel.length * 4.8 + 12));
    out.push(`<g>
      <rect x="${pkLx - pkLw / 2}" y="${pkLy - 9}" width="${pkLw}" height="13" rx="3" fill="rgba(255,255,255,0.94)" stroke="#94a3b8" stroke-width="0.6"/>
      <text x="${pkLx}" y="${pkLy + 0.5}" text-anchor="middle" font-size="7.2" font-weight="700" fill="#334155">${esc(pkLabel)}</text>
    </g>`);
  }

  // 3b. Exterior Rear Corner Washroom (Option 1: 3–5 ft rear, Option 3: <= 9 ft rear; NEVER NE!)
  if (isGround && candidate.rearCornerBath) {
    drawRearCornerBath(out, candidate.rearCornerBath, px, py, ps, unit, vt);
  }

  // 4. Outer building shell (dark 9" external wall fill — seamless L-shape when Option 3 adds frontWingRect!
  //    On upper floors with Open Terrace bays, draw dark walls ONLY around enclosed rooms and render
  //    Open Terrace as ONE unified, airy tiled deck with a thin 6" light-slate parapet!)
  const outer = geom.outerRect;
  const inner = geom.innerRect;
  const vOuter = vt.toViewRect(outer);
  const vInner = vt.toViewRect(inner);
  const vWingOuter = geom.frontWingRect ? vt.toViewRect(geom.frontWingRect) : null;
  const vWingInner = geom.frontWingInnerRect ? vt.toViewRect(geom.frontWingInnerRect) : null;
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

  if (terraceRooms.length > 0) {
    drawUpperFloorTerraceAndShell(out, enclosedRooms, terraceRooms, vInner, vWingInner, extThick, intThick, px, py, ps, vt);
  } else {
    out.push(`<rect x="${px(vOuter.x)}" y="${py(vOuter.y)}" width="${ps(vOuter.w)}" height="${ps(vOuter.h)}" fill="#1e293b"/>`);
    if (vWingOuter) {
      out.push(`<rect x="${px(vWingOuter.x)}" y="${py(vWingOuter.y)}" width="${ps(vWingOuter.w)}" height="${ps(vWingOuter.h)}" fill="#1e293b"/>`);
    }
    out.push(`<rect x="${px(vInner.x)}" y="${py(vInner.y)}" width="${ps(vInner.w)}" height="${ps(vInner.h)}" fill="#334155"/>`);
    if (vWingInner) {
      out.push(`<rect x="${px(vWingInner.x)}" y="${py(vWingInner.y)}" width="${ps(vWingInner.w)}" height="${ps(vWingInner.h)}" fill="#334155"/>`);
      // If frontWingInnerRect stops at outerRect's front edge rather than innerRect's edge,
      // bridge the 9" shared wall band so no dark outer seam cuts through the L-shaped plinth.
      if (vWingInner.y > vInner.y + vInner.h - 0.02 && vWingInner.y - (vInner.y + vInner.h) <= extThick + 0.15) {
        out.push(`<rect x="${px(vWingInner.x)}" y="${py(vInner.y + vInner.h)}" width="${ps(vWingInner.w)}" height="${ps(vWingInner.y - (vInner.y + vInner.h))}" fill="#334155"/>`);
      }
    }
  }

  // 4b. External attached staircase (shown identically on Ground, First, and Second floors,
  //     with an explicit flat concrete upper-floor landing slab on First & Second floors!)
  if (candidate.externalStair) {
    drawExternalStaircase(out, candidate.externalStair, fp.floorIndex, candidate.floors.length, px, py, ps, unit, vt);
  }

  // 5. Rooms (clear internal rectangles painted over wall base -> exact walls!)
  for (const room of fp.rooms) {
    if (room.type === 'open_terrace' && terraceRooms.length > 0) continue; // Already drawn seamlessly in Step 4!
    const vr = vt.toViewRect(room);
    const fill = ROOM_FILLS[room.type] || '#f8fafc';
    out.push(`<rect x="${px(vr.x)}" y="${py(vr.y)}" width="${ps(vr.w)}" height="${ps(vr.h)}" fill="${fill}"/>`);
    if (isRental && room.unitIndex != null) {
      const pal = getUnitPalette(room.unitIndex);
      out.push(`<rect x="${px(vr.x)}" y="${py(vr.y)}" width="${ps(vr.w)}" height="${ps(vr.h)}" fill="${pal.tint}" fill-opacity="0.34"/>`);
    } else if (isRental && room.isCommon && room.type === 'passage') {
      out.push(`<rect x="${px(vr.x)}" y="${py(vr.y)}" width="${ps(vr.w)}" height="${ps(vr.h)}" fill="#e2e8f0" fill-opacity="0.45"/>`);
    }
    if (room.type === 'staircase' && room.stairInfo) {
      drawStaircase(out, room, px, py, ps, vt);
    } else if (room.type === 'lift') {
      const lx0 = px(vr.x);
      const ly0 = py(vr.y);
      const lx1 = px(vr.x + vr.w);
      const ly1 = py(vr.y + vr.h);
      out.push(`<rect x="${lx0 + 2}" y="${ly0 + 2}" width="${Math.max(4, ps(vr.w) - 4)}" height="${Math.max(4, ps(vr.h) - 4)}" fill="#e0f2fe" stroke="#0369a1" stroke-width="1.4"/>`);
      out.push(`<line x1="${lx0 + 2}" y1="${ly0 + 2}" x2="${lx1 - 2}" y2="${ly1 - 2}" stroke="#0284c7" stroke-width="1.1"/>`);
      out.push(`<line x1="${lx1 - 2}" y1="${ly0 + 2}" x2="${lx0 + 2}" y2="${ly1 - 2}" stroke="#0284c7" stroke-width="1.1"/>`);
    }
  }

  // 5a. Rental unit boundaries (distinct dashed/solid colored perimeter around each independent unit)
  if (isRental && Array.isArray(fp.units) && fp.units.length > 0) {
    for (const unit of fp.units) {
      const pal = unit.palette || getUnitPalette(unit.unitIndex);
      const vb = vt.toViewRect(unit.worldBounds);
      out.push(`<rect class="rental-unit-boundary" data-unit="${esc(unit.unitId)}" x="${px(vb.x) - 1.5}" y="${py(vb.y) - 1.5}" width="${ps(vb.w) + 3}" height="${ps(vb.h) + 3}" fill="none" stroke="${pal.border}" stroke-width="2.6" stroke-dasharray="9 4" rx="2"/>`);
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
    const fill = openLivingDining ? ROOM_FILLS.living : (ROOM_FILLS[a.type] || '#f8fafc');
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
          const fill = openLD ? ROOM_FILLS.living : (ROOM_FILLS[a.room.type] || '#f8fafc');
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
        out.push(`<rect x="${zx}" y="${zy}" width="${ps(vz.w)}" height="${ps(vz.h)}" fill="none" stroke="#9333ea" stroke-width="1" stroke-dasharray="5 4" opacity="0.65"/>`);
        out.push(`<rect x="${zx + 4}" y="${zy + 4}" width="24" height="14" rx="3" fill="rgba(255,255,255,0.9)" stroke="#c084fc" stroke-width="0.6"/>`);
        out.push(`<text x="${zx + 16}" y="${zy + 14}" text-anchor="middle" font-size="9" font-weight="800" fill="#7e22ce">${labels[row][col]}</text>`);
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
  const upperHouseEntryDoorId = fp.connectivity?.upperHouseEntryDoor?.id ||
    fp.connectivity?.doors?.find((d) => d.isMainUpperEntry)?.id ||
    fp.connectivity?.upperStairDoor?.id || null;
  for (const d of fp.connectivity?.doors || []) {
    if (d.kind === 'open_arch' && mergedWallIds.has(d.wallId)) continue;
    drawDoor(out, d, px, py, ps, vt, { floorIndex: fp.floorIndex, upperHouseEntryDoorId });
  }

  // 9. Windows & Ventilators (strictly on external walls!)
  for (const win of fp.windows || []) {
    drawWindow(out, win, px, py, vt);
  }

  // 10. Room labels (clean upright centered pills; skip duplicate labels on seamless extension wings,
  //     show ONE clean label across adjacent/continuous Passage rooms, and ONE unified label with
  //     combined sq ft per contiguous Open Terrace deck!)
  const mergedAreas = computeMergedAreaMap(fp.rooms);
  const largestPassage = fp.rooms
    .filter((r) => r.type === 'passage')
    .sort((a, b) => (b.w * b.h) - (a.w * a.h))[0] || null;
  const terraceCompInfo = computeTerraceLabelAnchors(terraceRooms);
  for (const room of fp.rooms) {
    if (room.isExtension) continue;
    if (!isRental && room.type === 'passage' && largestPassage && room.id !== largestPassage.id) continue;
    if (room.type === 'open_terrace' && !terraceCompInfo.anchors.has(room.id)) continue;
    const vr = vt.toViewRect(room);
    if (vr.w < 2.2 || vr.h < 2.2) continue;

    const cx = px(vr.x + vr.w / 2);
    const cy = py(vr.y + vr.h / 2);
    const minPx = Math.min(ps(vr.w), ps(vr.h));
    const nameSize = room.type === 'passage' ? 7.5 : minPx < 62 ? 8.2 : 9.8;
    const dimSize = minPx < 62 ? 7 : 8.0;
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
        <rect x="${cx - lw / 2}" y="${sy - 7}" width="${lw}" height="13" rx="3" fill="rgba(255,255,255,0.94)" stroke="#64748b" stroke-width="0.7"/>
        <text x="${cx}" y="${sy + 2.5}" text-anchor="middle" font-size="6.8" font-weight="700" fill="#1e293b">${esc(labelTxt)}</text>
      </g>`);
      continue;
    }

    if (isTiny) {
      out.push(`<text x="${cx}" y="${cy + 3}" text-anchor="middle" font-size="7" font-weight="600" fill="#64748b">${esc(shortName)}</text>`);
      continue;
    }

    const boxW = Math.min(ps(vr.w) - 6, Math.max(58, shortName.length * (nameSize * 0.62) + 12, dimStr.length * (dimSize * 0.56) + 12));
    const boxH = zone ? 31 : 24;
    out.push(`<g pointer-events="none">
      <rect x="${cx - boxW / 2}" y="${cy - boxH / 2}" width="${boxW}" height="${boxH}" rx="4" fill="rgba(255,255,255,0.9)" stroke="rgba(148,163,184,0.45)" stroke-width="0.6"/>
      <text x="${cx}" y="${cy - (zone ? 4.5 : 2)}" text-anchor="middle" font-size="${nameSize}" font-weight="700" fill="#0f172a">${esc(shortName)}</text>
      <text x="${cx}" y="${cy + (zone ? 5.5 : 8)}" text-anchor="middle" font-size="${dimSize}" font-weight="500" fill="#475569">${esc(dimStr)}</text>
      ${zone ? `<text x="${cx}" y="${cy + 13.5}" text-anchor="middle" font-size="6.8" font-weight="700" fill="#7c3aed">${zone}</text>` : ''}
    </g>`);
  }

  // 10b. Rental unit identifier badges (Unit 1 · 1BHK, etc.) & unit entry indicators
  if (isRental && Array.isArray(fp.units) && fp.units.length > 0) {
    for (const unit of fp.units) {
      const pal = unit.palette || getUnitPalette(unit.unitIndex);
      const vb = vt.toViewRect(unit.worldBounds);
      const labelTxt = `${unit.unitLabel.toUpperCase()} · ${unit.typeLabel.toUpperCase()}`;
      const badgeW = Math.min(ps(vb.w) - 10, Math.max(76, labelTxt.length * 5.8 + 14));
      const bx = px(vb.x) + 6;
      const by = py(vb.y) + 5;
      out.push(`<g class="rental-unit-badge" pointer-events="none">
        <rect x="${bx}" y="${by}" width="${badgeW}" height="16" rx="4" fill="${pal.badgeBg}" stroke="#ffffff" stroke-width="0.9"/>
        <text x="${bx + badgeW / 2}" y="${by + 11}" text-anchor="middle" font-size="8" font-weight="800" fill="${pal.badgeText}" letter-spacing="0.4">${esc(labelTxt)}</text>
      </g>`);
    }
    for (const d of fp.connectivity?.doors || []) {
      if (!d.isUnitEntry || !d.unitEntryLabel) continue;
      const vd = wallSegToViewRect(d, vt);
      const dx = px(vd.x + vd.w / 2);
      const dy = py(vd.y + vd.h / 2);
      const lw = Math.max(26, d.unitEntryLabel.length * 5.2 + 8);
      out.push(`<g pointer-events="none">
        <rect x="${dx - lw / 2}" y="${dy - 7}" width="${lw}" height="13" rx="3" fill="#92400e" stroke="#ffffff" stroke-width="0.7"/>
        <text x="${dx}" y="${dy + 2.5}" text-anchor="middle" font-size="6.8" font-weight="800" fill="#ffffff">${esc(d.unitEntryLabel)}</text>
      </g>`);
    }
  }

  // 11. Dimension lines & Setback callouts (all text upright!)
  if (showDimensions) {
    drawDimensionLine(out, padLeft, padTop - 16, padLeft + plotPxW, padTop - 16, `Plot ${formatLength(vt.viewW, unit)}`, 'h');
    drawDimensionLine(out, padLeft - 18, padTop, padLeft - 18, padTop + plotPxH, `Plot ${formatLength(vt.viewH, unit)}`, 'v');

    const bx0 = px(bldgMinX);
    const bx1 = px(bldgMaxX);
    const by0 = py(bldgMinY);
    const by1 = py(bldgMaxY);
    drawDimensionLine(out, bx0, padTop + plotPxH + 16, bx1, padTop + plotPxH + 16, `Bldg ${formatLength(bldgW, unit)}`, 'h', '#1d4ed8');
    drawDimensionLine(out, padLeft + plotPxW + 18, by0, padLeft + plotPxW + 18, by1, `Bldg ${formatLength(bldgH, unit)}`, 'v', '#1d4ed8');

    const sb = geom.setbacks.cardinal;
    const topSide = vt.edgeKeyToSide.top;
    const botSide = vt.edgeKeyToSide.bottom;
    const leftSide = vt.edgeKeyToSide.left;
    const rightSide = vt.edgeKeyToSide.right;
    const sideAbbr = (s) => s[0].toUpperCase();

    if (sb[topSide] >= 1.8) {
      out.push(`<text x="${padLeft + plotPxW / 2}" y="${padTop + ps(sb[topSide] / 2) + 3}" text-anchor="middle" font-size="8" font-weight="700" fill="#3f6212">${sideAbbr(topSide)} Rear Setback: ${formatLength(sb[topSide], unit)}</text>`);
    }
    if (sb[botSide] >= 1.8) {
      // Shift front setback label horizontally into the open space beside parking, wing & external stair (never cross threshold!)
      let fLblX = padLeft + plotPxW / 2;
      const obstacles = [];
      if (isGround && candidate.parking?.bayRect) obstacles.push(vt.toViewRect(candidate.parking.bayRect));
      if (candidate.externalStair?.rect) obstacles.push(vt.toViewRect(candidate.externalStair.rect));
      if (vWingOuter) obstacles.push(vWingOuter);
      const obsSorted = obstacles.filter((o) => o.y + o.h >= vt.viewH - sb[botSide] - 0.5).sort((a, b) => a.x - b.x);
      if (obsSorted.length >= 2) {
        let bestGap = 0;
        let bestMid = fLblX;
        for (let i = 0; i < obsSorted.length - 1; i++) {
          const gapL = obsSorted[i].x + obsSorted[i].w;
          const gapR = obsSorted[i + 1].x;
          if (gapR - gapL > bestGap) {
            bestGap = gapR - gapL;
            bestMid = px((gapL + gapR) / 2);
          }
        }
        if (bestGap >= 3.5) fLblX = bestMid;
      } else if (obsSorted.length === 1) {
        const o = obsSorted[0];
        const leftFree = o.x;
        const rightFree = vt.viewW - (o.x + o.w);
        fLblX = leftFree >= rightFree ? px(leftFree / 2) : px(o.x + o.w + rightFree / 2);
      }
      const fLblY = sb[botSide] <= 12.0
        ? padTop + plotPxH - ps(sb[botSide] / 2) + 3
        : padTop + plotPxH - 12;
      out.push(`<text x="${fLblX}" y="${fLblY}" text-anchor="middle" font-size="8" font-weight="700" fill="#3f6212">${sideAbbr(botSide)} Setback: ${formatLength(sb[botSide], unit)}</text>`);
    }
    if (sb[leftSide] >= 1.8) {
      const lx = padLeft + ps(sb[leftSide] / 2);
      const ly = padTop + plotPxH / 2;
      out.push(`<text x="${lx}" y="${ly}" text-anchor="middle" font-size="7.5" font-weight="700" fill="#3f6212" transform="rotate(-90 ${lx} ${ly})">${sideAbbr(leftSide)}: ${formatLength(sb[leftSide], unit)}</text>`);
    }
    if (sb[rightSide] >= 1.8) {
      const rx = padLeft + plotPxW - ps(sb[rightSide] / 2);
      const ry = padTop + plotPxH / 2;
      out.push(`<text x="${rx}" y="${ry}" text-anchor="middle" font-size="7.5" font-weight="700" fill="#3f6212" transform="rotate(-90 ${rx} ${ry})">${sideAbbr(rightSide)}: ${formatLength(sb[rightSide], unit)}</text>`);
    }
  }

  // 11b. Explicit stair-to-compound-wall gap dimension line & badge (always rendered above hatch/border!)
  if (candidate.externalStair) {
    drawStairCompoundGap(out, candidate.externalStair, padTop, plotPxH, px, py, ps, unit, vt);
  }

  // 12. Cardinal Direction Badges + Rotated True-North Arrow
  drawCompassAndCardinals(out, vbW, vbH, padLeft, padTop, plotPxW, plotPxH, vt);

  // 13. Blueprint Title Block Footer (ALWAYS neatly below bottom road strip; swatches never collide!)
  const footerY = padTop + plotPxH + 88;
  const compactFooter = plotPxW < 600;
  const footerH = isRental ? (compactFooter ? 106 : 94) : (compactFooter ? 80 : 68);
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
  const titleText = isRental
    ? `${fp.floorName.toUpperCase()} — ${candidate.input.facing.toUpperCase()}-FACING RENTAL BUILDING (${candidate.input.totalUnits} UNITS · ${candidate.input.floors})`
    : `${fp.floorName.toUpperCase()} — ${candidate.input.facing.toUpperCase()}-FACING ${candidate.input.floors} ${candidate.input.bhk}BHK`;
  let rentalLegendSvg = '';
  if (isRental && Array.isArray(fp.units) && fp.units.length > 0) {
    let lx = padLeft + 14;
    const ly = footerY + (compactFooter ? 86 : 74);
    for (const u of fp.units) {
      const pal = u.palette || getUnitPalette(u.unitIndex);
      const txt = `${u.unitLabel}: ${u.typeLabel} (${formatArea(u.carpetAreaSqFt, unit)})`;
      rentalLegendSvg += `<g transform="translate(${lx}, ${ly})">
        <rect x="0" y="-8" width="10" height="10" rx="2" fill="${pal.tint}" stroke="${pal.border}" stroke-width="1.5"/>
        <text x="14" y="0" font-size="8.2" font-weight="700" fill="#1e293b">${esc(txt)}</text>
      </g>`;
      lx += Math.max(105, txt.length * 5.2 + 28);
    }
  }
  out.push(`<g>
    <rect x="${padLeft}" y="${footerY}" width="${plotPxW}" height="${footerH}" rx="6" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1"/>
    <text x="${padLeft + 14}" y="${footerY + 22}" font-size="13" font-weight="800" fill="#0f172a">${esc(titleText)}</text>
    <text x="${padLeft + 14}" y="${footerY + 39}" font-size="10" fill="#475569">Plot: ${formatDims(geom.plotWidth, geom.plotLength, unit)} (${formatArea(geom.plotWidth * geom.plotLength, unit)})  ·  Plinth: ${plinthText}  ·  Score: ${candidate.scores.overall}/100</text>
    <text x="${padLeft + 14}" y="${footerY + 54}" font-size="8.5" fill="#64748b">Strategy: ${esc(candidate.strategyLabel)}  ·  Ext wall: 9"  ·  Int wall: 4.5"${terraceRooms.length > 0 ? '  ·  Parapet: 6"' : ''}  ·  Facing viewer (Road at bottom).</text>
    <g transform="translate(${swatchX}, ${swatchY})">
      <rect x="0" y="0" width="12" height="6" fill="#1e293b"/>
      <text x="16" y="6" font-size="8" fill="#334155">Ext Wall</text>
      <rect x="64" y="0" width="12" height="6" fill="#0284c7"/>
      <text x="80" y="6" font-size="8" fill="#334155">Window</text>
      <rect x="128" y="0" width="12" height="6" fill="#b45309"/>
      <text x="144" y="6" font-size="8" fill="#334155">Door</text>
    </g>
    ${rentalLegendSvg}
  </g>`);

  out.push(`</svg>`);
  return out.join('\n');
}

function drawExternalStaircase(out, ext, floorIndex, totalFloors, px, py, ps, unit, vt) {
  const vr = vt.toViewRect(ext.rect);
  const vInn = vt.toViewRect(ext.innerRect);
  out.push(`<g class="external-staircase">
    <rect x="${px(vr.x)}" y="${py(vr.y)}" width="${ps(vr.w)}" height="${ps(vr.h)}" fill="#475569" stroke="#0f172a" stroke-width="1.4"/>
    <rect x="${px(vInn.x)}" y="${py(vInn.y)}" width="${ps(vInn.w)}" height="${ps(vInn.h)}" fill="#f1f5f9"/>`);

  const upperStairData = floorIndex >= 1
    ? {
        ...ext.stairInfo,
        flights: ext.stairInfo.upperFlights || ext.stairInfo.flights,
        landings: ext.stairInfo.upperLandings || ext.stairInfo.landings,
      }
    : ext.stairInfo;
  drawStaircase(out, { stairInfo: upperStairData }, px, py, ps, vt);

  // On First & Second Floors (floorIndex >= 1), render the explicit non-overlapping flat concrete
  // upper-floor landing slab flush along the house entry wall so ALL stair treads stay 100% unobstructed!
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
        <rect x="${lx}" y="${ly}" width="${lwPx}" height="${lhPx}" fill="#e2e8f0" stroke="#475569" stroke-width="1.15"/>
        <rect x="${lx + 2}" y="${ly + 2}" width="${Math.max(2, lwPx - 4)}" height="${Math.max(2, lhPx - 4)}" fill="none" stroke="#94a3b8" stroke-width="0.6" stroke-dasharray="3 2"/>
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
    out.push(`<rect x="${px(ve.x)}" y="${py(ve.y)}" width="${Math.max(4, ps(ve.w))}" height="${Math.max(4, ps(ve.h))}" fill="#f59e0b" stroke="#92400e" stroke-width="0.7"/>`);
  }

  const isTop = floorIndex === totalFloors - 1 && totalFloors > 1;
  const f1Dir = ext.stairInfo.flights?.[0]?.direction;
  const f2Dir = ext.stairInfo.flights?.[1]?.direction;
  const ascTxt = (f1Dir === 'north' && f2Dir === 'south')
    ? 'N→S'
    : ext.stairInfo.principalAscentDir.toUpperCase();
  const tag = totalFloors === 1
    ? `EXT. STAIR · UP ${ascTxt}`
    : floorIndex === 0
      ? `EXT. STAIR · UP ${ascTxt}`
      : isTop
        ? `EXT. STAIR · DN`
        : `EXT. STAIR · UP/DN`;
  const dims = totalFloors === 1
    ? `TO TERRACE · ${formatLength(ext.stairWidthFt, unit)} × ${formatLength(ext.stairDepthFt, unit)}`
    : floorIndex >= 1
      ? `LANDING · ${formatLength(ext.stairWidthFt, unit)} × ${formatLength(ext.stairDepthFt, unit)}`
      : `${formatLength(ext.stairWidthFt, unit)} × ${formatLength(ext.stairDepthFt, unit)}`;

  // Place EXT. STAIR pill where it NEVER covers treads, arrows, or the '1' start marker:
  //   - Upper floors: center neatly inside the flat unobstructed upperLandingRect!
  //   - Ground floor: center inside the blank landing (N/S) or along the mid-rail gap (E/W)!
  const landing = upperStairData.landings?.[0];
  let cx = px(vr.x + vr.w / 2);
  let labelCy = py(vr.y + vr.h / 2);
  if (upperLandingView && ps(upperLandingView.w) >= 72 && ps(upperLandingView.h) >= 24) {
    cx = px(upperLandingView.x + upperLandingView.w / 2);
    labelCy = py(upperLandingView.y + upperLandingView.h / 2);
  } else if (landing) {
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
  const lw = Math.min(ps(vInn.w) - 6, Math.max(92, Math.max(tag.length * 4.4, dims.length * 4.1) + 12));
  const pillH = upperLandingView && ps(upperLandingView.h) < 32 ? 20 : 22;
  out.push(`
    <rect x="${cx - lw / 2}" y="${labelCy - pillH / 2}" width="${lw}" height="${pillH}" rx="3" fill="rgba(255,255,255,0.96)" stroke="#334155" stroke-width="0.7"/>
    <text x="${cx}" y="${labelCy - 1.5}" text-anchor="middle" font-size="6.4" font-weight="800" fill="#0f172a">${esc(tag)}</text>
    <text x="${cx}" y="${labelCy + 7.2}" text-anchor="middle" font-size="5.6" font-weight="700" fill="#475569">${esc(dims)}</text>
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
function computeTerraceLabelAnchors(terraceRooms) {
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
      if (a.mergeGroup && b.mergeGroup && a.mergeGroup !== b.mergeGroup) continue;
      const gapX = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w), 0);
      const gapY = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h), 0);
      if (gapX <= 0.9 && gapY <= 0.9) union(i, j);
    }
  }
  const comps = new Map();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    if (!comps.has(root)) comps.set(root, []);
    comps.get(root).push(terraceRooms[i]);
  }
  for (const list of comps.values()) {
    const best = list.slice().sort((a, b) => (b.w * b.h) - (a.w * a.h))[0];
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

/**
 * Render wall-free unified Open Terrace decks (with thin 6" light-slate parapet on outer edges only)
 * and crisp dark exterior / #334155 interior shells strictly around enclosed rooms.
 */
function drawUpperFloorTerraceAndShell(out, enclosedRooms, terraceRooms, vInner, vWingInner, extThick, intThick, px, py, ps, vt) {
  const vEnc = enclosedRooms.map((r) => vt.toViewRect(r));
  const vTer = terraceRooms.map((r) => vt.toViewRect(r));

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

  // A. Expand Open Terrace bays to outer plinth edges ONLY (no thick black wall!) + seamless bridges
  const terDeck = vTer.map((t) => {
    const padL = isOuterEdge(t, 'left') ? extThick : 0;
    const padR = isOuterEdge(t, 'right') ? extThick : 0;
    const padT = isOuterEdge(t, 'top') ? extThick : 0;
    const padB = isOuterEdge(t, 'bottom') ? extThick : 0;
    return {
      orig: t,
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
  const paintDeck = (x, y, w, h) => {
    if (w <= 0.01 || h <= 0.01) return;
    out.push(`<rect x="${px(x) - 0.5}" y="${py(y) - 0.5}" width="${ps(w) + 1}" height="${ps(h) + 1}" fill="${ROOM_FILLS.open_terrace}"/>`);
    out.push(`<rect x="${px(x) - 0.5}" y="${py(y) - 0.5}" width="${ps(w) + 1}" height="${ps(h) + 1}" fill="url(#hatchTerrace)" opacity="0.85"/>`);
  };
  for (const td of terDeck) {
    paintDeck(td.x, td.y, td.w, td.h);
  }
  // Bridge gaps & corner notches cleanly between adjacent Open Terrace bays so deck is 100% continuous!
  for (let i = 0; i < terDeck.length; i++) {
    for (let j = i + 1; j < terDeck.length; j++) {
      const a = terDeck[i];
      const b = terDeck[j];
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

  // B. Enclosed-room outer shells (#1e293b exterior & terrace-facing walls; #334155 internal partitions)
  const encShells = vEnc.map((e) => {
    const padL = isOuterEdge(e, 'left') ? extThick : (faceHitsRoom(e, 'left', vEnc) || faceHitsRoom(e, 'left', vTer) ? intThick : intThick / 2);
    const padR = isOuterEdge(e, 'right') ? extThick : (faceHitsRoom(e, 'right', vEnc) || faceHitsRoom(e, 'right', vTer) ? intThick : intThick / 2);
    const padT = isOuterEdge(e, 'top') ? extThick : (faceHitsRoom(e, 'top', vEnc) || faceHitsRoom(e, 'top', vTer) ? intThick : intThick / 2);
    const padB = isOuterEdge(e, 'bottom') ? extThick : (faceHitsRoom(e, 'bottom', vEnc) || faceHitsRoom(e, 'bottom', vTer) ? intThick : intThick / 2);
    return {
      x: roundFt(e.x - padL, 3),
      y: roundFt(e.y - padT, 3),
      w: roundFt(e.w + padL + padR, 3),
      h: roundFt(e.h + padT + padB, 3),
    };
  });
  for (const es of encShells) {
    out.push(`<rect x="${px(es.x)}" y="${py(es.y)}" width="${ps(es.w)}" height="${ps(es.h)}" fill="#1e293b"/>`);
  }
  // Draw #334155 fill along internal partition gaps strictly between two enclosed rooms!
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
        out.push(`<rect x="${px(Math.min(a.x + a.w, b.x + b.w))}" y="${py(ovY0)}" width="${ps(gapX)}" height="${ps(ovY1 - ovY0)}" fill="#334155"/>`);
      } else if (ovX1 - ovX0 > 0.05 && gapY > 0.01 && gapY <= 0.65) {
        out.push(`<rect x="${px(ovX0)}" y="${py(Math.min(a.y + a.h, b.y + b.h))}" width="${ps(ovX1 - ovX0)}" height="${ps(gapY)}" fill="#334155"/>`);
      }
    }
  }

  // C. Thin 6" light-slate parapet rail strictly along outer open-sky edges of Open Terrace!
  const parapetFt = 0.28; // ~4 px crisp open-deck railing, visibly much lighter than 9" house wall!
  const drawParapet = (x, y, w, h) => {
    out.push(`<rect class="terrace-parapet" x="${px(x)}" y="${py(y)}" width="${Math.max(2.5, ps(w))}" height="${Math.max(2.5, ps(h))}" fill="#cbd5e1" stroke="#64748b" stroke-width="0.9"/>`);
  };
  for (const td of terDeck) {
    if (td.outerT) {
      const cov = encShells.filter((s) => Math.abs(s.y - td.y) < 0.2).map((s) => [s.x, s.x + s.w]);
      for (const [x0, x1] of subtractIntervals(td.x, td.x + td.w, cov)) drawParapet(x0, td.y, x1 - x0, parapetFt);
    }
    if (td.outerB) {
      const cov = encShells.filter((s) => Math.abs((s.y + s.h) - (td.y + td.h)) < 0.2).map((s) => [s.x, s.x + s.w]);
      for (const [x0, x1] of subtractIntervals(td.x, td.x + td.w, cov)) drawParapet(x0, td.y + td.h - parapetFt, x1 - x0, parapetFt);
    }
    if (td.outerL) {
      const cov = encShells.filter((s) => Math.abs(s.x - td.x) < 0.2).map((s) => [s.y, s.y + s.h]);
      for (const [y0, y1] of subtractIntervals(td.y, td.y + td.h, cov)) drawParapet(td.x, y0, parapetFt, y1 - y0);
    }
    if (td.outerR) {
      const cov = encShells.filter((s) => Math.abs((s.x + s.w) - (td.x + td.w)) < 0.2).map((s) => [s.y, s.y + s.h]);
      for (const [y0, y1] of subtractIntervals(td.y, td.y + td.h, cov)) drawParapet(td.x + td.w - parapetFt, y0, parapetFt, y1 - y0);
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
  const color = '#0369a1';
  const strokeSoft = '#7dd3fc';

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

function drawStaircase(out, room, px, py, ps, vt) {
  const st = room.stairInfo;
  for (const l of st.landings || []) {
    const vl = vt.toViewRect(l);
    out.push(`<rect x="${px(vl.x)}" y="${py(vl.y)}" width="${ps(vl.w)}" height="${ps(vl.h)}" fill="#e2e8f0" stroke="#64748b" stroke-width="0.9"/>`);
  }
  for (const f of st.flights || []) {
    const vr = vt.toViewRect(f.rect);
    out.push(`<rect x="${px(vr.x)}" y="${py(vr.y)}" width="${ps(vr.w)}" height="${ps(vr.h)}" fill="#f8fafc" stroke="#334155" stroke-width="1"/>`);
    const vDir = vt.dirMap[f.direction];
    const vertFlight = vDir === 'up' || vDir === 'down';
    const n = f.treads;
    for (let i = 1; i < n; i++) {
      if (vertFlight) {
        const y = vr.y + (vr.h * i) / n;
        out.push(`<line x1="${px(vr.x)}" y1="${py(y)}" x2="${px(vr.x + vr.w)}" y2="${py(y)}" stroke="#475569" stroke-width="0.8"/>`);
      } else {
        const x = vr.x + (vr.w * i) / n;
        out.push(`<line x1="${px(x)}" y1="${py(vr.y)}" x2="${px(x)}" y2="${py(vr.y + vr.h)}" stroke="#475569" stroke-width="0.8"/>`);
      }
    }
    const cx = px(vr.x + vr.w / 2);
    const cy = py(vr.y + vr.h / 2) - (vertFlight ? 0 : 0);
    const dLen = Math.min(Math.max(10, (vertFlight ? ps(vr.h) : ps(vr.w)) * 0.24), 22);
    let x1 = cx; let y1 = cy; let x2 = cx; let y2 = cy;
    if (vDir === 'down') { y1 = cy - dLen; y2 = cy + dLen; }
    else if (vDir === 'up') { y1 = cy + dLen; y2 = cy - dLen; }
    else if (vDir === 'right') { x1 = cx - dLen; x2 = cx + dLen; }
    else { x1 = cx + dLen; x2 = cx - dLen; }
    out.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#1d4ed8" stroke-width="1.9" marker-end="url(#arrowUp)"/>`);
    if (f.id === 'flight_1') {
      const m1x = vDir === 'right' ? x1 - 7 : vDir === 'left' ? x1 + 7 : cx;
      const m1y = vDir === 'down' ? y1 - 3 : vDir === 'up' ? y1 + 8 : cy + 2.5;
      out.push(`<text x="${m1x}" y="${m1y}" text-anchor="middle" font-size="6.2" font-weight="800" fill="#1e3a8a">1</text>`);
    }
  }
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
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="#dbeafe" stroke="#475569" stroke-width="1.1"/>
        ${vSide === 'down' || vSide === 'up'
          ? `<rect x="${x + 4}" y="${vSide === 'down' ? y + h - 14 : y + 4}" width="${w / 2 - 6}" height="10" rx="2" fill="#ffffff" stroke="#64748b" stroke-width="0.8"/>
             <rect x="${x + w / 2 + 2}" y="${vSide === 'down' ? y + h - 14 : y + 4}" width="${w / 2 - 6}" height="10" rx="2" fill="#ffffff" stroke="#64748b" stroke-width="0.8"/>`
          : `<rect x="${vSide === 'right' ? x + w - 14 : x + 4}" y="${y + 4}" width="10" height="${h / 2 - 6}" rx="2" fill="#ffffff" stroke="#64748b" stroke-width="0.8"/>
             <rect x="${vSide === 'right' ? x + w - 14 : x + 4}" y="${y + h / 2 + 2}" width="10" height="${h / 2 - 6}" rx="2" fill="#ffffff" stroke="#64748b" stroke-width="0.8"/>`}
      </g>`);
      break;
    }
    case 'wardrobe':
      out.push(`<g opacity="0.9"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#e7e5e4" stroke="#57534e" stroke-width="1"/><line x1="${x}" y1="${y}" x2="${x + w}" y2="${y + h}" stroke="#78716c" stroke-width="0.7"/></g>`);
      break;
    case 'sofa':
      out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="#fde68a" stroke="#78350f" stroke-width="1"/>`);
      break;
    case 'coffee_table':
      out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="#fef3c7" stroke="#92400e" stroke-width="0.9"/>`);
      break;
    case 'tv_unit':
      out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#475569" opacity="0.8"/>`);
      break;
    case 'dining_table': {
      const horiz = w >= h;
      out.push(`<g>
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="#fed7aa" stroke="#9a3412" stroke-width="1"/>
        ${horiz
          ? [0.25, 0.75].map((f) => `<circle cx="${x + w * f}" cy="${y - 6}" r="4" fill="#ffedd5" stroke="#9a3412" stroke-width="0.8"/><circle cx="${x + w * f}" cy="${y + h + 6}" r="4" fill="#ffedd5" stroke="#9a3412" stroke-width="0.8"/>`).join('')
          : [0.25, 0.75].map((f) => `<circle cx="${x - 6}" cy="${y + h * f}" r="4" fill="#ffedd5" stroke="#9a3412" stroke-width="0.8"/><circle cx="${x + w + 6}" cy="${y + h * f}" r="4" fill="#ffedd5" stroke="#9a3412" stroke-width="0.8"/>`).join('')}
      </g>`);
      break;
    }
    case 'counter':
      out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#e2e8f0" stroke="#475569" stroke-width="0.9"/>`);
      break;
    case 'stove':
      out.push(`<g>
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#1e293b"/>
        <circle cx="${x + w * 0.3}" cy="${y + h * 0.3}" r="2.6" fill="none" stroke="#f97316" stroke-width="1.2"/>
        <circle cx="${x + w * 0.7}" cy="${y + h * 0.3}" r="2.6" fill="none" stroke="#f97316" stroke-width="1.2"/>
        <circle cx="${x + w * 0.3}" cy="${y + h * 0.7}" r="2.6" fill="none" stroke="#f97316" stroke-width="1.2"/>
        <circle cx="${x + w * 0.7}" cy="${y + h * 0.7}" r="2.6" fill="none" stroke="#f97316" stroke-width="1.2"/>
      </g>`);
      break;
    case 'sink':
      out.push(`<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#e0f2fe" stroke="#0369a1" stroke-width="0.9"/><circle cx="${x + w / 2}" cy="${y + h / 2}" r="2" fill="#0369a1"/></g>`);
      break;
    case 'fridge':
      out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#cbd5e1" stroke="#334155" stroke-width="1"/>`);
      break;
    case 'shower':
      out.push(`<g><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#cffafe" stroke="#0891b2" stroke-width="0.9"/><line x1="${x}" y1="${y}" x2="${x + w}" y2="${y + h}" stroke="#0891b2" stroke-width="0.6" stroke-dasharray="2 2"/><circle cx="${x + w / 2}" cy="${y + h / 2}" r="2" fill="#0e7490"/></g>`);
      break;
    case 'wc':
      out.push(`<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w * 0.42}" ry="${h * 0.42}" fill="#ffffff" stroke="#334155" stroke-width="0.9"/>`);
      break;
    case 'basin':
      out.push(`<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w * 0.44}" ry="${h * 0.4}" fill="#e0f2fe" stroke="#0284c7" stroke-width="0.8"/>`);
      break;
    case 'altar':
      out.push(`<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#fde047" stroke="#a16207" stroke-width="1"/><circle cx="${x + w / 2}" cy="${y + h / 2}" r="3" fill="#ea580c"/></g>`);
      break;
    case 'washer':
      out.push(`<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#e2e8f0" stroke="#475569" stroke-width="0.9"/><circle cx="${x + w / 2}" cy="${y + h / 2}" r="${Math.min(w, h) * 0.3}" fill="#ffffff" stroke="#475569" stroke-width="0.8"/></g>`);
      break;
    default:
      out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#e5e7eb" stroke="#6b7280" stroke-width="0.8"/>`);
  }
}

function drawDoor(out, d, px, py, ps, vt, ctx = {}) {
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
      out.push(`<line x1="${x}" y1="${y + h / 2}" x2="${x + w}" y2="${y + h / 2}" stroke="#94a3b8" stroke-width="0.9" stroke-dasharray="4 3"/>`);
    } else {
      out.push(`<line x1="${x + w / 2}" y1="${y}" x2="${x + w / 2}" y2="${y + h}" stroke="#94a3b8" stroke-width="0.9" stroke-dasharray="4 3"/>`);
    }
    return;
  }

  out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#ffffff"/>`);
  const leafColor = isMain ? '#b45309' : isUpperEntry ? '#3730a3' : (isTerraceDoor || isStairAccess) ? '#0f766e' : '#78350f';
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

  if (isMain) {
    // Bottom road-facing wall -> badge below; East-side entry (South Ref template) -> badge outside the side wall!
    let mx = x + w / 2;
    let my = y + h + 11;
    if (vo === 'v') {
      mx = vSwing === 'right' ? x - 25 : x + w + 25;
      my = y + h / 2;
    }
    out.push(`<rect x="${mx - 22}" y="${my - 6.5}" width="44" height="13" rx="3" fill="#b45309"/>`);
    out.push(`<text x="${mx}" y="${my + 2.5}" text-anchor="middle" font-size="7.2" font-weight="800" fill="#ffffff">ENTRY</text>`);
  } else if (isUpperEntry) {
    // Upper-floor landing entry door -> indigo F1/F2 ENTRY badge placed cleanly on the exterior/landing side!
    const badgeLabel = `F${ctx.floorIndex} ENTRY`;
    const bw = 48;
    let mx = x + w / 2;
    let my = y + h / 2;
    if (vo === 'h') {
      my = vSwing === 'down' ? y - 10 : y + h + 10;
    } else {
      mx = vSwing === 'right' ? x - bw / 2 - 4 : x + w + bw / 2 + 4;
    }
    out.push(`<rect x="${mx - bw / 2}" y="${my - 6.5}" width="${bw}" height="13" rx="3" fill="#3730a3"/>`);
    out.push(`<text x="${mx}" y="${my + 2.5}" text-anchor="middle" font-size="6.8" font-weight="800" fill="#ffffff">${esc(badgeLabel)}</text>`);
  } else if (d.kind === 'rear_door') {
    // Back door sits on the rear (top) exterior wall -> BACK DOOR badge cleanly outside above the wall!
    const mx = x + w / 2;
    const my = y - 11;
    out.push(`<rect x="${mx - 28}" y="${my - 6.5}" width="56" height="13" rx="3" fill="#0f766e"/>`);
    out.push(`<text x="${mx}" y="${my + 2.5}" text-anchor="middle" font-size="6.8" font-weight="800" fill="#ffffff">BACK DOOR</text>`);
  }
}

function drawRearCornerBath(out, cb, px, py, ps, unit, vt) {
  const vr = vt.toViewRect(cb.rect);
  const x = px(vr.x);
  const y = py(vr.y);
  const w = ps(vr.w);
  const h = ps(vr.h);
  out.push(`<g class="rear-corner-bath">
    <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#334155" stroke="#0f172a" stroke-width="1"/>
    <rect x="${x + 3.5}" y="${y + 3.5}" width="${Math.max(4, w - 7)}" height="${Math.max(4, h - 7)}" fill="#e6f1f4"/>
    <ellipse cx="${x + w * 0.30}" cy="${y + h * 0.50}" rx="${Math.max(3, Math.min(7, w * 0.14))}" ry="${Math.max(4, Math.min(9, h * 0.22))}" fill="#ffffff" stroke="#334155" stroke-width="0.8"/>
    ${(() => {
      const vd = vt.dirMap[cb.doorSide] || 'right';
      if (vd === 'right') return `<rect x="${x + w - 4}" y="${y + h * 0.3}" width="4.5" height="${h * 0.4}" fill="#b45309"/>`;
      if (vd === 'left') return `<rect x="${x - 0.5}" y="${y + h * 0.3}" width="4.5" height="${h * 0.4}" fill="#b45309"/>`;
      if (vd === 'down') return `<rect x="${x + w * 0.3}" y="${y + h - 4}" width="${w * 0.4}" height="4.5" fill="#b45309"/>`;
      return `<rect x="${x + w * 0.3}" y="${y - 0.5}" width="${w * 0.4}" height="4.5" fill="#b45309"/>`;
    })()}
    <rect x="${x + w / 2 - Math.min(w - 8, 52) / 2}" y="${y + h / 2 - 10}" width="${Math.min(w - 8, 52)}" height="20" rx="2.5" fill="rgba(255,255,255,0.92)" stroke="#64748b" stroke-width="0.5"/>
    <text x="${x + w / 2}" y="${y + h / 2 - 1.5}" text-anchor="middle" font-size="5.6" font-weight="800" fill="#0f172a">EXT. BATH</text>
    <text x="${x + w / 2}" y="${y + h / 2 + 6.5}" text-anchor="middle" font-size="5.2" font-weight="600" fill="#475569">${esc(formatDims(cb.widthFt, cb.depthFt, unit))}</text>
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
  const stroke = isVent ? '#0d9488' : '#0284c7';
  const fill = isVent ? '#ccfbf1' : '#e0f2fe';

  out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.2"/>`);
  if (vo === 'h') {
    out.push(`<line x1="${x}" y1="${y + h / 2}" x2="${x + w}" y2="${y + h / 2}" stroke="${stroke}" stroke-width="1.2"/>`);
  } else {
    out.push(`<line x1="${x + w / 2}" y1="${y}" x2="${x + w / 2}" y2="${y + h}" stroke="${stroke}" stroke-width="1.2"/>`);
  }
}

function drawDimensionLine(out, x1, y1, x2, y2, label, orient, color = '#475569') {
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
  const col = (name) => (name === 'NORTH' ? '#1e3a8a' : '#64748b');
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
    <circle cx="0" cy="0" r="24" fill="#f8fafc" stroke="#1e293b" stroke-width="1.4"/>
    <g transform="rotate(${vt.northAngle})">
      <polygon points="0,-18 6,4 0,0 -6,4" fill="#1e3a8a"/>
      <polygon points="0,16 5,3 0,0 -5,3" fill="#cbd5e1" stroke="#475569" stroke-width="0.6"/>
    </g>
    <rect x="${nx - 6}" y="${ny - 5}" width="12" height="10" rx="2" fill="#1e3a8a"/>
    <text x="${nx}" y="${ny + 2.5}" text-anchor="middle" font-size="7.2" font-weight="800" fill="#ffffff">N</text>
  </g>`);
}
