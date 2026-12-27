/**
 * Plot Geometry & Setback Envelope Calculator (§4).
 *
 * Computes:
 *   - Plot boundary (world coords, North-up)
 *   - Compound wall perimeter
 *   - Side, rear, and front setbacks (2 ft minimum on left, right, rear)
 *   - Outer building envelope (including wall thickness)
 *   - Inner clear building envelope (inside 9" external walls)
 *   - Road strip metadata
 *
 * Supports expanded setbacks (> 2 ft) on wide or deep plots when beneficial.
 */

import { roundFt, rectsOverlapArea } from './config/units.js';
import { PLOT_LIMITS, WALL_CONFIG } from './config/widthProfiles.js';
import {
  getWorldPlotDimensions,
  getCardinalSides,
  uvToWorldRect,
  worldToUvRect,
} from './directionMapper.js';

/**
 * Build a complete plot & envelope geometry descriptor.
 *
 * @param {object} input Normalized input from inputValidator
 * @param {object} setbacks { front, rear, sideU0, sideU1 } in feet (uv frame)
 * @param {object} [porchNotchUv] Optional recessed open porch bay in uv coords { u, du, dv }
 * @param {object} [frontWingSpec] Optional L-shaped Option 3 front wing { u, du, stepFt } in uv coords
 */
export function buildPlotGeometry(input, setbacks, porchNotchUv = null, frontWingSpec = null) {
  const { plotWidth, plotLength, facing } = input;
  const { plotW, plotH } = getWorldPlotDimensions(plotWidth, plotLength, facing);
  const sides = getCardinalSides(facing);
  const extWall = WALL_CONFIG.external;

  const front = roundFt(setbacks.front, 3);
  const rear = roundFt(setbacks.rear, 3);
  const sideU0 = roundFt(setbacks.sideU0, 3);
  const sideU1 = roundFt(setbacks.sideU1, 3);

  const outerUv = {
    u: sideU0,
    v: front,
    du: roundFt(plotWidth - sideU0 - sideU1, 3),
    dv: roundFt(plotLength - front - rear, 3),
  };

  const innerUv = {
    u: roundFt(outerUv.u + extWall, 3),
    v: roundFt(outerUv.v + extWall, 3),
    du: roundFt(outerUv.du - 2 * extWall, 3),
    dv: roundFt(outerUv.dv - 2 * extWall, 3),
  };

  const outerRect = uvToWorldRect(outerUv.u, outerUv.v, outerUv.du, outerUv.dv, plotWidth, plotLength, facing);
  const innerRect = uvToWorldRect(innerUv.u, innerUv.v, innerUv.du, innerUv.dv, plotWidth, plotLength, facing);

  // Cardinal setbacks mapped cleanly for display & validation
  const cardinalSetbacks = {};
  cardinalSetbacks[sides.front] = front;
  cardinalSetbacks[sides.rear] = rear;
  cardinalSetbacks[sides.sideU0] = sideU0;
  cardinalSetbacks[sides.sideU1] = sideU1;

  // Front open area rectangle (between road boundary v=0 and building front v=front)
  const frontOpenUv = { u: 0, v: 0, du: plotWidth, dv: front };
  const frontOpenRect = uvToWorldRect(0, 0, plotWidth, front, plotWidth, plotLength, facing);

  // Rear open setback strip
  const rearOpenRect = uvToWorldRect(0, plotLength - rear, plotWidth, rear, plotWidth, plotLength, facing);

  // Optional recessed car-porch notch (open to road, strictly outside building enclosure)
  let porchRect = null;
  if (porchNotchUv) {
    porchRect = uvToWorldRect(
      porchNotchUv.u,
      0,
      porchNotchUv.du,
      porchNotchUv.dv,
      plotWidth,
      plotLength,
      facing
    );
  }

  // Optional L-shaped front wing (Option 3 stepped-forward non-parking wing!)
  //   frontWingRect (outer shell): v ∈ [front - stepFt, front]
  //   frontWingInnerRect (disjoint clear interior): v ∈ [front - stepFt + extWall, front + extWall],
  //     ending EXACTLY at innerRect's front edge with zero overlap with innerRect.
  let frontStepFt = 0;
  let frontWingUv = null;
  let frontWingInnerUv = null;
  let frontWingRect = null;
  let frontWingInnerRect = null;
  if (frontWingSpec && frontWingSpec.stepFt > 0.05) {
    const step = roundFt(frontWingSpec.stepFt, 3);
    const wingU = roundFt(frontWingSpec.u, 3);
    const wingDu = roundFt(frontWingSpec.du, 3);
    const wingV = roundFt(front - step, 3);
    if (
      wingV >= 0 &&
      wingU >= outerUv.u - 1e-4 &&
      wingU + wingDu <= outerUv.u + outerUv.du + 1e-4 &&
      wingDu > 2 * extWall
    ) {
      frontStepFt = step;
      frontWingUv = { u: wingU, v: wingV, du: wingDu, dv: step };
      frontWingInnerUv = {
        u: roundFt(wingU + extWall, 3),
        v: roundFt(wingV + extWall, 3),
        du: roundFt(wingDu - 2 * extWall, 3),
        dv: step,
      };
      frontWingRect = uvToWorldRect(
        frontWingUv.u,
        frontWingUv.v,
        frontWingUv.du,
        frontWingUv.dv,
        plotWidth,
        plotLength,
        facing
      );
      frontWingInnerRect = uvToWorldRect(
        frontWingInnerUv.u,
        frontWingInnerUv.v,
        frontWingInnerUv.du,
        frontWingInnerUv.dv,
        plotWidth,
        plotLength,
        facing
      );
    }
  }

  // Side setback strips
  const sideU0OpenRect = uvToWorldRect(0, front, sideU0, outerUv.dv, plotWidth, plotLength, facing);
  const sideU1OpenRect = uvToWorldRect(plotWidth - sideU1, front, sideU1, outerUv.dv, plotWidth, plotLength, facing);

  // Road strip outside the plot along road-facing side
  const roadDepth = 10;
  let roadRect;
  switch (facing) {
    case 'north': roadRect = { x: -4, y: -roadDepth, w: plotW + 8, h: roadDepth }; break;
    case 'south': roadRect = { x: -4, y: plotH, w: plotW + 8, h: roadDepth }; break;
    case 'east':  roadRect = { x: plotW, y: -4, w: roadDepth, h: plotH + 8 }; break;
    case 'west':  roadRect = { x: -roadDepth, y: -4, w: roadDepth, h: plotH + 8 }; break;
  }

  const envelopeValid =
    sideU0 >= PLOT_LIMITS.minSideSetback - 1e-4 &&
    sideU1 >= PLOT_LIMITS.minSideSetback - 1e-4 &&
    rear >= PLOT_LIMITS.minRearSetback - 1e-4 &&
    front >= 0 &&
    innerUv.du > 0 &&
    innerUv.dv > 0;

  return {
    plotWidth,
    plotLength,
    plotW,
    plotH,
    facing,
    sides,
    plotRect: { x: 0, y: 0, w: plotW, h: plotH },
    compoundWallThickness: WALL_CONFIG.compound,
    extWallThickness: extWall,
    intWallThickness: WALL_CONFIG.internal,
    setbacks: {
      front,
      rear,
      sideU0,
      sideU1,
      left: sideU0,   // facing-relative left (u0)
      right: sideU1,  // facing-relative right (u1)
      cardinal: cardinalSetbacks,
    },
    outerUv,
    innerUv,
    outerRect,
    innerRect,
    frontOpenUv,
    frontOpenRect,
    rearOpenRect,
    sideU0OpenRect,
    sideU1OpenRect,
    porchNotchUv,
    porchRect,
    frontStepFt,
    frontWingUv,
    frontWingInnerUv,
    frontWingRect,
    frontWingInnerRect,
    roadRect,
    outerAreaSqFt: roundFt(outerUv.du * outerUv.dv + (frontWingUv ? frontWingUv.du * frontWingUv.dv : 0), 2),
    innerAreaSqFt: roundFt(innerUv.du * innerUv.dv + (frontWingInnerUv ? frontWingInnerUv.du * frontWingInnerUv.dv : 0), 2),
    frontCeilingSlab: null,
    envelopeValid,
  };
}

function mergeUvRectsAxis(rects, horizontalFirst = true) {
  let list = rects.map((r) => ({
    u: roundFt(r.u, 3),
    v: roundFt(r.v, 3),
    du: roundFt(r.du, 3),
    dv: roundFt(r.dv, 3),
  }));

  const mergePass = (horiz) => {
    let changed = true;
    while (changed) {
      changed = false;
      list.sort((a, b) => (horiz ? (a.v - b.v || a.u - b.u) : (a.u - b.u || a.v - b.v)));
      for (let i = 0; i < list.length && !changed; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i];
          const b = list[j];
          if (horiz) {
            if (Math.abs(a.v - b.v) < 1e-3 && Math.abs(a.dv - b.dv) < 1e-3 && Math.abs((a.u + a.du) - b.u) < 1e-3) {
              list[i] = { u: a.u, v: a.v, du: roundFt((b.u + b.du) - a.u, 3), dv: a.dv };
              list.splice(j, 1);
              changed = true;
              break;
            }
          } else if (Math.abs(a.u - b.u) < 1e-3 && Math.abs(a.du - b.du) < 1e-3 && Math.abs((a.v + a.dv) - b.v) < 1e-3) {
            list[i] = { u: a.u, v: a.v, du: a.du, dv: roundFt((b.v + b.dv) - a.v, 3) };
            list.splice(j, 1);
            changed = true;
            break;
          }
        }
      }
    }
  };

  if (horizontalFirst) {
    mergePass(true);
    mergePass(false);
  } else {
    mergePass(false);
    mergePass(true);
  }
  return list;
}

function mergeUvRectsBest(rects) {
  if (!rects || rects.length === 0) return [];
  const hFirst = mergeUvRectsAxis(rects, true);
  const vFirst = mergeUvRectsAxis(rects, false);
  const minSide = (arr) => Math.min(...arr.map((r) => Math.min(r.du, r.dv)));
  const mH = minSide(hFirst);
  const mV = minSide(vFirst);
  if (Math.abs(mH - mV) > 0.05) return mH > mV ? hFirst : vFirst;
  return hFirst.length <= vFirst.length ? hFirst : vFirst;
}

function uvRectsOverlap(a, b, tol = 1e-3) {
  const ou = Math.min(a.u + a.du, b.u + b.du) - Math.max(a.u, b.u);
  const ov = Math.min(a.v + a.dv, b.v + b.dv) - Math.max(a.v, b.v);
  return ou > tol && ov > tol;
}

function uvRectContains(outer, inner, tol = 1e-3) {
  return (
    inner.u >= outer.u - tol &&
    inner.v >= outer.v - tol &&
    inner.u + inner.du <= outer.u + outer.du + tol &&
    inner.v + inner.dv <= outer.v + outer.dv + tol
  );
}

/**
 * Attach the extended Ground Floor Ceiling Slab (reaching v = 1.0 ft back of the front
 * road compound wall) plus walkable F1 Front Open Terrace bays and 9"x9" porch columns.
 */
export function attachGroundCeilingSlab(plotGeom, parking, extStair) {
  if (!plotGeom || !plotGeom.outerUv) return plotGeom;

  const { plotWidth, plotLength, facing, outerUv, frontWingUv, setbacks } = plotGeom;
  const front = roundFt(setbacks.front, 3);
  const vSlabFront = 1.0;

  if (front <= vSlabFront + 0.5) {
    plotGeom.frontCeilingSlab = null;
    return plotGeom;
  }

  const bayUv = parking?.bayUv
    || (parking?.bayRect ? worldToUvRect(parking.bayRect, plotWidth, plotLength, facing) : null);

  const uSlab0 = roundFt(Math.max(1.0, Math.min(outerUv.u, bayUv ? bayUv.u : outerUv.u)), 3);
  const uSlab1 = roundFt(Math.min(plotWidth - 1.0, Math.max(outerUv.u + outerUv.du, bayUv ? bayUv.u + bayUv.du : 0)), 3);
  if (uSlab1 <= uSlab0 + 1.0) {
    plotGeom.frontCeilingSlab = null;
    return plotGeom;
  }

  const base = {
    u: uSlab0,
    v: vSlabFront,
    du: roundFt(uSlab1 - uSlab0, 3),
    dv: roundFt(front - vSlabFront, 3),
  };

  const cuts = [];
  if (frontWingUv && uvRectsOverlap(base, frontWingUv)) {
    cuts.push({ u: frontWingUv.u, v: frontWingUv.v, du: frontWingUv.du, dv: frontWingUv.dv });
  }

  let extStairUv = null;
  if (extStair?.rect) {
    const sUv = worldToUvRect(extStair.rect, plotWidth, plotLength, facing);
    extStairUv = sUv;
    if (uvRectsOverlap(base, sUv)) {
      if (sUv.v - vSlabFront < 3.0) {
        // Omit <3 ft slivers directly in front of the stair enclosure when front gap = 2 ft
        cuts.push({
          u: sUv.u,
          v: vSlabFront,
          du: sUv.du,
          dv: roundFt((sUv.v + sUv.dv) - vSlabFront, 3),
        });
      } else {
        cuts.push({ u: sUv.u, v: sUv.v, du: sUv.du, dv: sUv.dv });
      }
    }
  }

  const uniqSorted = (vals) => {
    const arr = vals.slice().sort((a, b) => a - b);
    const out = [];
    for (const v of arr) {
      if (out.length === 0 || v - out[out.length - 1] > 1e-3) out.push(roundFt(v, 3));
    }
    return out;
  };

  const uBreaks = [uSlab0, uSlab1];
  const vBreaks = [vSlabFront, front];
  for (const c of cuts) {
    const cU0 = Math.max(uSlab0, Math.min(uSlab1, c.u));
    const cU1 = Math.max(uSlab0, Math.min(uSlab1, c.u + c.du));
    const cV0 = Math.max(vSlabFront, Math.min(front, c.v));
    const cV1 = Math.max(vSlabFront, Math.min(front, c.v + c.dv));
    uBreaks.push(cU0, cU1);
    vBreaks.push(cV0, cV1);
  }
  const us = uniqSorted(uBreaks);
  const vs = uniqSorted(vBreaks);

  const keptCells = [];
  for (let i = 0; i < us.length - 1; i++) {
    for (let j = 0; j < vs.length - 1; j++) {
      const cu = us[i];
      const cv = vs[j];
      const cdu = roundFt(us[i + 1] - cu, 3);
      const cdv = roundFt(vs[j + 1] - cv, 3);
      if (cdu <= 0.04 || cdv <= 0.04) continue;
      const midU = cu + cdu / 2;
      const midV = cv + cdv / 2;
      const insideCut = cuts.some((c) =>
        midU >= c.u - 1e-4 && midU <= c.u + c.du + 1e-4 &&
        midV >= c.v - 1e-4 && midV <= c.v + c.dv + 1e-4
      );
      if (!insideCut) {
        keptCells.push({ u: cu, v: cv, du: cdu, dv: cdv });
      }
    }
  }

  const outerUvRects = mergeUvRectsBest(keptCells);

  // Derive walkable clearTerraceRects minus 0.5 ft parapet along exposed compound edges (v=1.0, uSlab0, uSlab1)
  const parapetFt = WALL_CONFIG.parapet || 0.5;
  const touchesObstacleEdge = (side, edgeVal, span0, span1) => {
    const obstacles = [];
    if (frontWingUv) obstacles.push(frontWingUv);
    if (extStairUv) obstacles.push(extStairUv);
    return obstacles.some((o) => {
      if (side === 'left') {
        return Math.abs((o.u + o.du) - edgeVal) <= 0.05 && Math.min(span1, o.v + o.dv) - Math.max(span0, o.v) > 0.05;
      }
      return Math.abs(o.u - edgeVal) <= 0.05 && Math.min(span1, o.v + o.dv) - Math.max(span0, o.v) > 0.05;
    });
  };

  const clearCells = [];
  for (const c of keptCells) {
    let u0 = c.u;
    let u1 = roundFt(c.u + c.du, 3);
    let v0 = c.v;
    const v1 = roundFt(c.v + c.dv, 3);

    if (Math.abs(v0 - vSlabFront) <= 1e-3) v0 = roundFt(v0 + parapetFt, 3);
    if (Math.abs(u0 - uSlab0) <= 1e-3 && !touchesObstacleEdge('left', uSlab0, c.v, c.v + c.dv)) {
      u0 = roundFt(u0 + parapetFt, 3);
    }
    if (Math.abs(u1 - uSlab1) <= 1e-3 && !touchesObstacleEdge('right', uSlab1, c.v, c.v + c.dv)) {
      u1 = roundFt(u1 - parapetFt, 3);
    }
    const du = roundFt(u1 - u0, 3);
    const dv = roundFt(v1 - v0, 3);
    if (du >= 0.45 && dv >= 0.45) {
      clearCells.push({ u: u0, v: v0, du, dv });
    }
  }
  const clearUvRects = mergeUvRectsBest(clearCells);

  const toWorldWithUv = (r) => ({
    ...uvToWorldRect(r.u, r.v, r.du, r.dv, plotWidth, plotLength, facing),
    uv: { u: r.u, v: r.v, du: r.du, dv: r.dv },
  });
  const outerRects = outerUvRects.map(toWorldWithUv);
  const clearTerraceRects = clearUvRects.map(toWorldWithUv);

  // Place 9"x9" (0.75x0.75 ft) porch columns along front slab perimeter (v = 1.0..1.75)
  // strictly outside vehicles, driveway entry lanes, pedestrian path, stair, and front wing.
  const colSize = 0.75;
  const colV = vSlabFront;
  const vehiclesUv = (parking?.vehicles || []).map((v) => worldToUvRect(v, plotWidth, plotLength, facing));
  const pedUv = parking?.pedestrianPath
    ? worldToUvRect(parking.pedestrianPath, plotWidth, plotLength, facing)
    : null;
  const approachUv = extStair?.approachRect
    ? worldToUvRect(extStair.approachRect, plotWidth, plotLength, facing)
    : null;

  const paddedObstacles = [];
  const isParallelBike = parking?.type === 'bike' && (bayUv?.dv ?? 0) < 7.0;
  for (const v of vehiclesUv) {
    // Exclude both vehicle footprint and straight-in driveway corridor from road v=0
    // (for single_car, rePark can still shift the vehicle clear of outer slab corner columns!)
    paddedObstacles.push({
      u: roundFt(v.u - (isParallelBike ? 0.25 : 0.15), 3),
      v: 0,
      du: roundFt(v.du + (isParallelBike ? 0.5 : 0.3), 3),
      dv: roundFt(v.v + v.dv + 0.25, 3),
    });
  }
  if (pedUv) {
    paddedObstacles.push({
      u: roundFt(pedUv.u - 0.2, 3),
      v: 0,
      du: roundFt(pedUv.du + 0.4, 3),
      dv: roundFt(Math.max(front, pedUv.v + pedUv.dv), 3),
    });
  }
  if (extStairUv) {
    paddedObstacles.push({
      u: roundFt(extStairUv.u - 0.25, 3),
      v: roundFt(extStairUv.v - 0.25, 3),
      du: roundFt(extStairUv.du + 0.5, 3),
      dv: roundFt(extStairUv.dv + 0.5, 3),
    });
  }
  if (approachUv) {
    paddedObstacles.push({
      u: roundFt(approachUv.u - 0.2, 3),
      v: roundFt(approachUv.v - 0.2, 3),
      du: roundFt(approachUv.du + 0.4, 3),
      dv: roundFt(approachUv.dv + 0.4, 3),
    });
  }
  if (frontWingUv) {
    paddedObstacles.push({ u: frontWingUv.u, v: frontWingUv.v, du: frontWingUv.du, dv: frontWingUv.dv });
  }

  // Allow structural corner columns near bay outer edges as long as vehicles + door clearances fit in rePark,
  // while protecting the interior vehicle lanes and at least one >= 3.6 ft pedestrian walkway!
  const bayInteriorBlocked = (colUv) => {
    if (!bayUv) return false;
    const u0 = colUv.u;
    const u1 = colUv.u + colUv.du;
    if (u1 <= bayUv.u + 0.05 || u0 >= bayUv.u + bayUv.du - 0.05) return false;
    if (isParallelBike) return true;
    const minLeftBayMargin = u0 >= bayUv.u - 0.05 && u0 <= bayUv.u + 1.35;
    const minRightBayMargin = u1 <= bayUv.u + bayUv.du + 0.05 && u1 >= bayUv.u + bayUv.du - 1.35;
    if (!minLeftBayMargin && !minRightBayMargin) return true;
    if (parking?.type === 'single_car' && bayUv.du < 8.75) return true;
    return false;
  };

  // Prioritize outer slab corners & structural transitions first; avoid center spans that face main doors.
  const candUs = [
    roundFt(uSlab1 - colSize, 3),
    uSlab0,
  ];
  if (extStairUv) {
    candUs.push(
      roundFt(extStairUv.u + extStairUv.du + 0.35, 3),
      roundFt(extStairUv.u - colSize - 0.35, 3)
    );
  }
  if (bayUv) {
    candUs.push(
      roundFt(bayUv.u + bayUv.du + 0.15, 3),
      roundFt(bayUv.u - colSize - 0.15, 3)
    );
  }
  if (frontWingUv) {
    candUs.push(
      roundFt(frontWingUv.u - colSize - 0.15, 3),
      roundFt(frontWingUv.u + frontWingUv.du + 0.15, 3)
    );
  }

  const chosenColsUv = [];
  const tryPlaceCol = (u, allowBayOverlap = false) => {
    if (u < uSlab0 - 1e-3 || u + colSize > uSlab1 + 1e-3) return false;
    const colUv = { u, v: colV, du: colSize, dv: colSize };
    if (!outerUvRects.some((r) => uvRectContains(r, colUv))) return false;
    if (!allowBayOverlap && paddedObstacles.some((o) => uvRectsOverlap(colUv, o))) return false;
    if (allowBayOverlap) {
      // Even in fallback, NEVER overlap stair, approach, frontWing, or pedPath, and keep bay margins clear!
      const hardObs = paddedObstacles.slice(vehiclesUv.length);
      if (hardObs.some((o) => uvRectsOverlap(colUv, o))) return false;
      if (bayInteriorBlocked(colUv)) return false;
    } else if (bayInteriorBlocked(colUv)) {
      return false;
    }
    if (chosenColsUv.some((c) => Math.abs(c.u - u) < 4.5)) return false;
    chosenColsUv.push(colUv);
    return true;
  };

  for (const u of candUs) {
    if (chosenColsUv.length >= 4) break;
    tryPlaceCol(u, false);
  }
  // If fewer than 2 columns placed (e.g. tight 30x50/45x65 bays touching uSlab0), place outer structural corner
  // columns safely inside bay outer edge margins where rePark can shift vehicles cleanly!
  if (chosenColsUv.length < 2) {
    for (const u of [uSlab0, roundFt(uSlab1 - colSize, 3)]) {
      if (chosenColsUv.length >= 4) break;
      tryPlaceCol(u, true);
    }
  }

  chosenColsUv.sort((a, b) => a.u - b.u);
  const columns = chosenColsUv.map((c, idx) => ({
    id: `col_${idx + 1}`,
    ...uvToWorldRect(c.u, c.v, c.du, c.dv, plotWidth, plotLength, facing),
    uv: c,
  }));

  plotGeom.frontCeilingSlab = {
    slabFrontOffsetFt: vSlabFront,
    uvSpan: { u0: uSlab0, u1: uSlab1, v0: vSlabFront, v1: front },
    outerRects,
    clearTerraceRects,
    columns,
  };
  return plotGeom;
}

/**
 * Extend rectangle `r` outward by `deltaFt` along cardinal `side`.
 */
function extendRectOnSide(r, side, deltaFt) {
  if (!r || !side || deltaFt <= 0.01) return r ? { ...r } : null;
  switch (side) {
    case 'south': return { x: r.x, y: r.y, w: r.w, h: roundFt(r.h + deltaFt, 3) };
    case 'north': return { x: r.x, y: roundFt(r.y - deltaFt, 3), w: r.w, h: roundFt(r.h + deltaFt, 3) };
    case 'east':  return { x: r.x, y: r.y, w: roundFt(r.w + deltaFt, 3), h: r.h };
    case 'west':  return { x: roundFt(r.x - deltaFt, 3), y: r.y, w: roundFt(r.w + deltaFt, 3), h: r.h };
    default: return { ...r };
  }
}

/**
 * Compute the thin extension strip created by extending `r` outward by `deltaFt` on `side`.
 */
function getExtensionStrip(r, side, deltaFt) {
  switch (side) {
    case 'south': return { x: r.x, y: roundFt(r.y + r.h, 3), w: r.w, h: deltaFt };
    case 'north': return { x: r.x, y: roundFt(r.y - deltaFt, 3), w: r.w, h: deltaFt };
    case 'east':  return { x: roundFt(r.x + r.w, 3), y: r.y, w: deltaFt, h: r.h };
    case 'west':  return { x: roundFt(r.x - deltaFt, 3), y: r.y, w: deltaFt, h: r.h };
    default: return null;
  }
}

function edgeAlignsOnSide(rect, refRect, side, tol = 0.12) {
  if (!rect || !refRect) return false;
  switch (side) {
    case 'south': return Math.abs((rect.y + rect.h) - (refRect.y + refRect.h)) <= tol;
    case 'north': return Math.abs(rect.y - refRect.y) <= tol;
    case 'east':  return Math.abs((rect.x + rect.w) - (refRect.x + refRect.w)) <= tol;
    case 'west':  return Math.abs(rect.x - refRect.x) <= tol;
    default: return false;
  }
}

function clampRectToPlot(r, plotRect) {
  const x0 = Math.max(plotRect.x, r.x);
  const y0 = Math.max(plotRect.y, r.y);
  const x1 = Math.min(plotRect.x + plotRect.w, r.x + r.w);
  const y1 = Math.min(plotRect.y + plotRect.h, r.y + r.h);
  return { x: roundFt(x0, 3), y: roundFt(y0, 3), w: roundFt(Math.max(0, x1 - x0), 3), h: roundFt(Math.max(0, y1 - y0), 3) };
}

/**
 * Compute single-source-of-truth upper-floor setback metadata:
 *   - Constant ~2 ft setback side (`zeroLotSide`): eliminated on F1+ by extending rooms,
 *     balcony & slabs flush to the plot boundary (0 ft gap; stair stays aligned with Ground).
 *   - Bigger Vastu setback side (`wideSetbackSide`, 3.5–6 ft): stays OPEN below on Ground Floor,
 *     and carries a thin cantilevered perimeter parapet/compound wall at F1 level along the
 *     outer plot line (tied back with slim concrete cross beams & end returns).
 */
export function computeUpperFloorSetbackMeta(plotGeom, extStair = null) {
  if (!plotGeom?.setbacks || !plotGeom?.outerRect || !plotGeom?.innerRect) return null;
  const { sideU0, sideU1 } = plotGeom.setbacks;
  let zeroLotUvSide = null;
  const isEW = plotGeom.facing === 'east' || plotGeom.facing === 'west';
  if (sideU0 <= 2.1 && sideU1 > sideU0 + 0.1) zeroLotUvSide = 'sideU0';
  else if (sideU1 <= 2.1 && sideU0 > sideU1 + 0.1) zeroLotUvSide = 'sideU1';
  else if (sideU0 <= 2.1 && sideU1 <= 2.1) zeroLotUvSide = isEW ? 'sideU1' : 'sideU0';
  else return null;

  const wideSetbackUvSide = zeroLotUvSide === 'sideU0' ? 'sideU1' : 'sideU0';
  const zeroLotSide = plotGeom.sides[zeroLotUvSide];
  const zeroLotShiftFt = roundFt(plotGeom.setbacks[zeroLotUvSide], 3);
  const wideSetbackSide = plotGeom.sides[wideSetbackUvSide];
  const wideSetbackFt = roundFt(plotGeom.setbacks[wideSetbackUvSide], 3);
  const stairRect = extStair?.rect || null;
  const { plotWidth, plotLength, facing, outerUv, frontCeilingSlab } = plotGeom;

  const canExtendStrip = (rect, deltaFt) => {
    const strip = getExtensionStrip(rect, zeroLotSide, deltaFt);
    if (!strip) return false;
    if (stairRect && rectsOverlapArea(strip, stairRect) > 0.02) return false;
    const ext = extendRectOnSide(rect, zeroLotSide, deltaFt);
    return (
      ext.x >= plotGeom.plotRect.x - 0.02 &&
      ext.y >= plotGeom.plotRect.y - 0.02 &&
      ext.x + ext.w <= plotGeom.plotRect.x + plotGeom.plotRect.w + 0.02 &&
      ext.y + ext.h <= plotGeom.plotRect.y + plotGeom.plotRect.h + 0.02
    );
  };

  const upperOuterRect = clampRectToPlot(extendRectOnSide(plotGeom.outerRect, zeroLotSide, zeroLotShiftFt), plotGeom.plotRect);
  const upperInnerRect = extendRectOnSide(plotGeom.innerRect, zeroLotSide, zeroLotShiftFt);

  // Compute exact stair overlap inside upperInnerRect (if a side stair ever touches zeroLotSide)
  let stairNotchInUpperInner = null;
  if (stairRect && rectsOverlapArea(stairRect, upperInnerRect) > 0.02) {
    const ox0 = Math.max(stairRect.x, upperInnerRect.x);
    const oy0 = Math.max(stairRect.y, upperInnerRect.y);
    const ox1 = Math.min(stairRect.x + stairRect.w, upperInnerRect.x + upperInnerRect.w);
    const oy1 = Math.min(stairRect.y + stairRect.h, upperInnerRect.y + upperInnerRect.h);
    stairNotchInUpperInner = { x: roundFt(ox0, 3), y: roundFt(oy0, 3), w: roundFt(ox1 - ox0, 3), h: roundFt(oy1 - oy0, 3) };
  }

  let upperWingOuterRect = plotGeom.frontWingRect ? { ...plotGeom.frontWingRect } : null;
  let upperWingInnerRect = plotGeom.frontWingInnerRect ? { ...plotGeom.frontWingInnerRect } : null;
  let wingExtended = false;
  if (
    plotGeom.frontWingRect &&
    plotGeom.frontWingInnerRect &&
    edgeAlignsOnSide(plotGeom.frontWingRect, plotGeom.outerRect, zeroLotSide, 0.12) &&
    canExtendStrip(plotGeom.frontWingRect, zeroLotShiftFt)
  ) {
    upperWingOuterRect = clampRectToPlot(extendRectOnSide(plotGeom.frontWingRect, zeroLotSide, zeroLotShiftFt), plotGeom.plotRect);
    upperWingInnerRect = extendRectOnSide(plotGeom.frontWingInnerRect, zeroLotSide, zeroLotShiftFt);
    wingExtended = true;
  }

  // Extend the front terrace slab rects on zeroLotSide when clear of extStair, so the side parapet
  // stands exactly over the compound wall. Clear rects sit one 0.5 ft parapet inside the slab.
  const extendSlabRectList = (list, tol) => (list || []).map((r) => {
    if (edgeAlignsOnSide(r, plotGeom.outerRect, zeroLotSide, tol) && canExtendStrip(r, zeroLotShiftFt)) {
      return { ...clampRectToPlot(extendRectOnSide(r, zeroLotSide, zeroLotShiftFt), plotGeom.plotRect), uv: r.uv ? { ...r.uv } : null };
    }
    return { ...r, uv: r.uv ? { ...r.uv } : null };
  });
  const upperFrontSlabOuterRects = frontCeilingSlab?.outerRects ? extendSlabRectList(frontCeilingSlab.outerRects, 0.18) : [];
  const upperFrontSlabClearRects = frontCeilingSlab?.clearTerraceRects ? extendSlabRectList(frontCeilingSlab.clearTerraceRects, 0.6) : [];

  // Keep the wider Vastu setback side clean and open (matching Ground Floor — no double-line cantilevered wall).
  return {
    zeroLotUvSide,
    zeroLotSide,
    zeroLotShiftFt,
    wideSetbackUvSide,
    wideSetbackSide,
    wideSetbackFt,
    upperOuterRect,
    upperInnerRect,
    stairNotchInUpperInner,
    upperWingOuterRect,
    upperWingInnerRect,
    wingExtended,
    upperFrontSlabOuterRects,
    upperFrontSlabClearRects,
    upperCompoundWalls: null,
  };
}

/**
 * Extend all eligible rooms on an upper floor (`floorIndex >= 1`) outward across the
 * constant ~2 ft setback side (`meta.zeroLotSide`) flush to the plot boundary.
 * Leaves Ground-floor rooms and the external staircase untouched.
 */
export function extendUpperFloorRoomsToZeroLot(floorPlan, meta, extStair = null) {
  if (!floorPlan || floorPlan.floorIndex < 1 || !meta) return floorPlan;
  const { zeroLotSide, zeroLotShiftFt, wideSetbackSide, wideSetbackFt } = meta;
  const stairRect = extStair?.rect || null;
  const innerRef = floorPlan.innerRect || null;

  floorPlan.zeroLotSide = zeroLotSide;
  floorPlan.zeroLotShiftFt = zeroLotShiftFt;
  floorPlan.wideSetbackSide = wideSetbackSide;
  floorPlan.wideSetbackFt = wideSetbackFt;

  for (const r of floorPlan.rooms) {
    if (r.type === 'staircase') continue;
    const refMatches = r.isFrontSlabTerrace
      ? edgeAlignsOnSide(r, meta._groundOuterRect || innerRef, zeroLotSide, 0.6)
      : (edgeAlignsOnSide(r, meta._groundInnerRect || innerRef, zeroLotSide, 0.12) ||
         (meta.wingExtended && edgeAlignsOnSide(r, meta._groundWingInnerRect, zeroLotSide, 0.12)));
    if (!refMatches) continue;
    const strip = getExtensionStrip(r, zeroLotSide, zeroLotShiftFt);
    if (!strip || (stairRect && rectsOverlapArea(strip, stairRect) > 0.02)) continue;
    const ext = extendRectOnSide(r, zeroLotSide, zeroLotShiftFt);
    if (
      ext.x < -0.02 || ext.y < -0.02 ||
      ext.x + ext.w > meta._plotW + 0.02 ||
      ext.y + ext.h > meta._plotH + 0.02
    ) continue;
    // Keep non-frontSlab rooms at least 0.0 ft from outer boundary after adding 0.75 ft external wall
    r.x = ext.x;
    r.y = ext.y;
    r.w = ext.w;
    r.h = ext.h;
    r.areaSqFt = roundFt(r.w * r.h, 2);
    r.extendedZeroLot = true;
  }
  return floorPlan;
}
