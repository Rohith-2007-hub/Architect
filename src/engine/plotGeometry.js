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

import { roundFt } from './config/units.js';
import { PLOT_LIMITS, WALL_CONFIG } from './config/widthProfiles.js';
import {
  getWorldPlotDimensions,
  getCardinalSides,
  uvToWorldRect,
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
    envelopeValid,
  };
}
