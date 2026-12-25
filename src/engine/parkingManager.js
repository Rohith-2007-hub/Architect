/**
 * Parking Manager (§11).
 * Designs real, physically usable parking bays and vehicle footprints in the
 * front open area (or recessed porch outside the enclosed building walls),
 * ensuring clear road access and an unobstructed pedestrian path to the main entrance.
 */

import { PARKING_CONFIG } from './config/floorBhkConfig.js';
import { uvToWorldRect } from './directionMapper.js';
import { roundFt, rectsOverlapArea, EPS } from './config/units.js';

/**
 * Compute front parking layouts for the requested parking option.
 * Returns { ok, layout?, reason? }.
 *
 * @param {object} plotGeom Built by buildPlotGeometry
 * @param {string} parkingType 'bike' | 'single_car' | 'two_car'
 * @param {string} [preferSide='u0'] 'u0' | 'u1' | 'auto' — side of frontage for parking bay
 * @param {number} [entranceCenterU] Optional frontage u-coordinate of main entrance door
 */
export function buildParkingLayout(plotGeom, parkingType, preferSide = 'u0', entranceCenterU = null, avoidRectUv = null) {
  const spec = PARKING_CONFIG[parkingType];
  if (!spec) {
    return { ok: false, reason: `Unknown parking option: ${parkingType}` };
  }

  const { plotWidth, plotLength, facing, setbacks } = plotGeom;
  const frontDepth = setbacks.front;
  const wallMargin = 0.5; // inside compound wall
  const availFrontW = plotWidth - 2 * wallMargin;

  // Determine effective parking bay depth (if recessed porch is active, porch depth extends past front setback)
  const bayAvailDepth = plotGeom.porchNotchUv ? plotGeom.porchNotchUv.dv : frontDepth;

  if (bayAvailDepth < spec.bayMinDepth - 0.05) {
    return {
      ok: false,
      reason: `${spec.label} requires at least ${spec.bayMinDepth} ft depth, but available front depth is only ${roundFt(bayAvailDepth, 2)} ft.`,
      requiredDepth: spec.bayMinDepth,
      availableDepth: roundFt(bayAvailDepth, 2),
    };
  }

  if (availFrontW < spec.bayMinWidth - 0.05) {
    return {
      ok: false,
      reason: `${spec.label} requires at least ${spec.bayMinWidth} ft clear width, but available plot frontage (inside compound walls) is ${roundFt(availFrontW, 2)} ft.`,
      requiredWidth: spec.bayMinWidth,
      availableWidth: roundFt(availFrontW, 2),
    };
  }

  let bayW = Math.min(spec.bayPrefWidth, availFrontW);
  const bayD = Math.min(spec.bayPrefDepth, bayAvailDepth);

  // Pick bay u-offset so it avoids obstructing BOTH the external front staircase AND the main entrance door
  let bayU;
  if (plotGeom.porchNotchUv) {
    bayU = plotGeom.porchNotchUv.u;
  } else if (avoidRectUv) {
    // Check free horizontal span to the left (u0) and right (u1) of avoidRectUv
    const leftSpan = Math.max(0, avoidRectUv.u - wallMargin - 0.25);
    const rightStart = avoidRectUv.u + avoidRectUv.du + 0.25;
    const rightSpan = Math.max(0, (plotWidth - wallMargin) - rightStart);

    // Also allow parking directly IN FRONT of stair if remaining front depth >= spec.bayMinDepth
    const frontClearInFrontOfStair = avoidRectUv.v - 0.25;

    const opts = [];
    const pushSideOpts = (spanStart, spanLen, side) => {
      if (spanLen < spec.bayMinWidth - 0.05) return;
      const wPref = Math.min(bayW, spanLen);
      const uPref = side === 'left' ? wallMargin : roundFt(plotWidth - wallMargin - wPref, 3);
      opts.push({ u: uPref, w: wPref, d: bayD, spanStart, spanLen, side });
      if (entranceCenterU !== null && wPref > spec.bayMinWidth + 0.1) {
        // Also try compacting toward bayMinWidth on the side away from the main entrance!
        const entMargin = 2.25;
        const maxNoEntW = side === 'left'
          ? Math.max(spec.bayMinWidth, Math.min(wPref, (entranceCenterU - entMargin) - wallMargin))
          : Math.max(spec.bayMinWidth, Math.min(wPref, (plotWidth - wallMargin) - (entranceCenterU + entMargin)));
        for (const wCand of [roundFt(maxNoEntW, 3), spec.bayMinWidth]) {
          if (wCand >= spec.bayMinWidth - 0.05 && wCand < wPref - 0.1) {
            const uCand = side === 'left' ? wallMargin : roundFt(plotWidth - wallMargin - wCand, 3);
            opts.push({ u: uCand, w: wCand, d: bayD, spanStart, spanLen, side });
          }
        }
        // Also try pinning bay away from entrance inside the free span when spanLen > wPref
        if (side === 'left' && entranceCenterU < spanStart + wPref / 2 && spanLen > spec.bayMinWidth + 0.25) {
          const uFar = roundFt(spanStart + spanLen - spec.bayMinWidth, 3);
          opts.push({ u: uFar, w: spec.bayMinWidth, d: bayD, spanStart, spanLen, side });
        } else if (side === 'right' && entranceCenterU > spanStart + spanLen - wPref / 2 && spanLen > spec.bayMinWidth + 0.25) {
          opts.push({ u: roundFt(spanStart, 3), w: spec.bayMinWidth, d: bayD, spanStart, spanLen, side });
        }
      }
    };
    pushSideOpts(wallMargin, leftSpan, 'left');
    pushSideOpts(rightStart, rightSpan, 'right');

    if (opts.length === 0 && frontClearInFrontOfStair >= spec.bayMinDepth - 0.05) {
      // Bike bay fits cleanly between road gate and front face of external stair!
      const wUse = Math.min(bayW, availFrontW);
      opts.push({ u: avoidRectUv.u, w: Math.min(wUse, avoidRectUv.du), d: Math.min(bayD, frontClearInFrontOfStair), score: 1 });
    }
    if (opts.length === 0) {
      return {
        ok: false,
        reason: `Front area cannot fit both ${spec.label} (min ${spec.bayMinWidth}'×${spec.bayMinDepth}') and the external staircase without overlap.`,
      };
    }
    if (entranceCenterU !== null) {
      const entLo = entranceCenterU - 2.1;
      const entHi = entranceCenterU + 2.1;
      const entPenalty = (o) => {
        const ov = Math.max(0, Math.min(o.u + o.w, entHi) - Math.max(o.u, entLo));
        // If bay spans past entrance, check whether compacting/shifting vehicles inside o can clear entLo..entHi
        const freeW = o.w - (parkingType === 'two_car' ? 2 * spec.vehicleWidth : parkingType === 'single_car' ? spec.vehicleWidth : 5.6);
        const shiftPad = Math.max(0.8, freeW - 2.05);
        const canShiftClear = (
          (entranceCenterU < o.u + o.w / 2 && o.u + shiftPad >= entHi) ||
          (entranceCenterU >= o.u + o.w / 2 && o.u + o.w - shiftPad <= entLo)
        );
        const canSplitClear = parkingType === 'two_car'
          && o.u + 0.55 + spec.vehicleWidth <= entLo
          && o.u + o.w - 0.55 - spec.vehicleWidth >= entHi;
        if (ov <= 0.05) return 0;
        return (canShiftClear || canSplitClear) ? 1 + ov * 0.1 : 100 + ov * 10;
      };
      opts.sort((a, b) => entPenalty(a) - entPenalty(b) || b.w - a.w);
    } else {
      opts.sort((a, b) => b.w - a.w);
    }
    bayU = opts[0].u;
    bayW = opts[0].w;
  } else {
    const u0Opt = wallMargin;
    const u1Opt = plotWidth - wallMargin - bayW;
    if (entranceCenterU !== null) {
      const distIfU0 = Math.abs(entranceCenterU - (u0Opt + bayW / 2));
      const distIfU1 = Math.abs(entranceCenterU - (u1Opt + bayW / 2));
      bayU = distIfU0 >= distIfU1 ? u0Opt : u1Opt;
    } else if (preferSide === 'u1') {
      bayU = u1Opt;
    } else {
      bayU = u0Opt;
    }
  }

  const effectiveBayW = plotGeom.porchNotchUv
    ? Math.min(bayW, plotGeom.porchNotchUv.du)
    : bayW;

  const vStart = (avoidRectUv && bayU < avoidRectUv.u + avoidRectUv.du && bayU + effectiveBayW > avoidRectUv.u)
    ? 0
    : bayAvailDepth <= spec.bayMinDepth + 0.35 ? 0 : 0.25;
  const maxDHere = (avoidRectUv && bayU < avoidRectUv.u + avoidRectUv.du - 0.05 && bayU + effectiveBayW > avoidRectUv.u + 0.05)
    ? Math.max(0, avoidRectUv.v - 0.25)
    : bayAvailDepth - vStart;
  const bayUv = {
    u: roundFt(bayU, 3),
    v: vStart,
    du: roundFt(effectiveBayW, 3),
    dv: roundFt(Math.min(bayD, maxDHere), 3),
  };

  if (bayUv.du < spec.bayMinWidth - 0.05) {
    return {
      ok: false,
      reason: `Porch width (${roundFt(bayUv.du, 2)} ft) is narrower than required ${spec.bayMinWidth} ft for ${spec.label}.`,
    };
  }

  // Place individual vehicle footprints inside bay, shifting away from main entrance when needed
  const entLo = entranceCenterU !== null ? entranceCenterU - 2.05 : null;
  const entHi = entranceCenterU !== null ? entranceCenterU + 2.05 : null;
  const entOverlap1D = (u0, u1) => (entLo === null ? 0 : Math.max(0, Math.min(u1, entHi) - Math.max(u0, entLo)));

  const vehiclesUv = [];
  if (parkingType === 'bike') {
    const bikeLen = spec.vehicleLength; // 6.5 ft
    const bikeWid = spec.vehicleWidth;  // 2.3 ft
    if (bayUv.dv >= bikeLen + 0.5) {
      // Park perpendicularly side-by-side; shift away from main entrance if needed
      const gap = 1.0;
      const pairW = 2 * bikeWid + gap;
      const centerStart = bayUv.u + Math.max(0.5, (bayUv.du - pairW) / 2);
      const minStart = bayUv.u + 0.4;
      const maxStart = Math.max(minStart, bayUv.u + bayUv.du - pairW - 0.4);
      const candidates = [centerStart, minStart, maxStart];
      candidates.sort((a, b) => entOverlap1D(a, a + pairW) - entOverlap1D(b, b + pairW));
      const startU = candidates[0];
      vehiclesUv.push({ kind: 'bike', u: roundFt(startU, 3), v: bayUv.v + 0.4, du: bikeWid, dv: bikeLen });
      vehiclesUv.push({ kind: 'bike', u: roundFt(startU + bikeWid + gap, 3), v: bayUv.v + 0.4, du: bikeWid, dv: bikeLen });
    } else {
      // Park parallel to compound wall inside 4.5–6 ft shallow front strip; shift slightly toward
      // the outer edge away from entranceCenterU so bikes don't clip tight main-door approaches.
      const shiftRight = entranceCenterU !== null && entranceCenterU < bayUv.u + bayUv.du / 2;
      const startU = shiftRight
        ? bayUv.u + Math.max(0.5, bayUv.du - bikeLen - 0.5)
        : bayUv.u + 0.5;
      vehiclesUv.push({ kind: 'bike', u: roundFt(startU, 3), v: bayUv.v + 0.5, du: bikeLen, dv: bikeWid });
      if (bayUv.dv >= 2 * bikeWid + 0.8) {
        vehiclesUv.push({ kind: 'bike', u: roundFt(startU, 3), v: bayUv.v + bikeWid + 1.0, du: bikeLen, dv: bikeWid });
      } else if (bayUv.du >= 2 * bikeLen + 1.5) {
        vehiclesUv.push({ kind: 'bike', u: roundFt(bayUv.u + 0.5, 3), v: bayUv.v + 0.75, du: bikeLen, dv: bikeWid });
        vehiclesUv.push({ kind: 'bike', u: roundFt(bayUv.u + bikeLen + 1.25, 3), v: bayUv.v + 0.75, du: bikeLen, dv: bikeWid });
      }
    }
  } else if (parkingType === 'single_car') {
    const centerU = bayUv.u + (bayUv.du - spec.vehicleWidth) / 2;
    const minPad = Math.min(1.0, (bayUv.du - spec.vehicleWidth) / 2);
    const leftU = bayUv.u + minPad;
    const rightU = bayUv.u + bayUv.du - spec.vehicleWidth - minPad;
    const carV = bayUv.v + Math.max(0.5, (bayUv.dv - spec.vehicleLength) / 2);
    let carU = centerU;
    if (entranceCenterU !== null && entOverlap1D(centerU, centerU + spec.vehicleWidth) > 0.05) {
      const choices = [centerU, leftU, rightU];
      choices.sort((a, b) => entOverlap1D(a, a + spec.vehicleWidth) - entOverlap1D(b, b + spec.vehicleWidth)
        || Math.abs((b + spec.vehicleWidth / 2) - entranceCenterU) - Math.abs((a + spec.vehicleWidth / 2) - entranceCenterU));
      carU = choices[0];
    }
    vehiclesUv.push({
      kind: 'car',
      u: roundFt(carU, 3),
      v: roundFt(carV, 3),
      du: spec.vehicleWidth,
      dv: spec.vehicleLength,
    });
  } else if (parkingType === 'two_car') {
    // Strictly side-by-side so each car enters/exits independently (§11.3, §11.7)
    const carW = spec.vehicleWidth;
    const totalCarsW = 2 * carW;
    const freeW = bayUv.du - totalCarsW;
    if (freeW < 3.5) {
      // Need door-opening clearance between & around both vehicles
      return {
        ok: false,
        reason: `Two-car bay (${roundFt(bayUv.du, 2)} ft) lacks door-opening clearance for two ${carW} ft wide cars.`,
      };
    }
    const sideGap = freeW / 3;
    let c0U = bayUv.u + sideGap;
    let c1U = bayUv.u + sideGap * 2 + carW;
    if (entranceCenterU !== null) {
      const c0Ov = entOverlap1D(c0U, c0U + carW);
      const c1Ov = entOverlap1D(c1U, c1U + carW);
      if (c0Ov > 0.05 || c1Ov > 0.05) {
        const makeShifted = (edgeCap, midCap) => {
          const edgeGap = Math.min(sideGap, edgeCap);
          const midGap = Math.min(midCap, Math.max(Math.min(1.4, midCap), (freeW - edgeGap) * 0.35));
          const shiftRightC1 = bayUv.u + bayUv.du - edgeGap - carW;
          const shiftRightC0 = shiftRightC1 - midGap - carW;
          const shiftLeftC0 = bayUv.u + edgeGap;
          const shiftLeftC1 = shiftLeftC0 + carW + midGap;
          return [
            [shiftRightC0, shiftRightC1],
            [shiftLeftC0, shiftLeftC1],
          ];
        };
        const splitMargin = Math.min(sideGap, 0.85);
        const layouts = [
          [c0U, c1U],
          ...makeShifted(0.9, 1.65),
          ...makeShifted(0.65, 1.4),
          [bayUv.u + splitMargin, bayUv.u + bayUv.du - splitMargin - carW],
          [bayUv.u + 0.55, bayUv.u + bayUv.du - 0.55 - carW],
        ].filter(([a, b]) => a >= bayUv.u + 0.3 - 1e-4 && b + carW <= bayUv.u + bayUv.du - 0.3 + 1e-4 && b - (a + carW) >= 1.35);
        layouts.sort((a, b) => {
          const ovA = entOverlap1D(a[0], a[0] + carW) + entOverlap1D(a[1], a[1] + carW);
          const ovB = entOverlap1D(b[0], b[0] + carW) + entOverlap1D(b[1], b[1] + carW);
          return ovA - ovB;
        });
        if (layouts.length > 0) [c0U, c1U] = layouts[0];
      }
    }
    const carV = bayUv.v + Math.max(0.5, (bayUv.dv - spec.vehicleLength) / 2);
    vehiclesUv.push({
      kind: 'car',
      u: roundFt(c0U, 3),
      v: roundFt(carV, 3),
      du: carW,
      dv: spec.vehicleLength,
    });
    vehiclesUv.push({
      kind: 'car',
      u: roundFt(c1U, 3),
      v: roundFt(carV, 3),
      du: carW,
      dv: spec.vehicleLength,
    });
  }

  // Verify pedestrian clearance along front frontage beside the parking bay,
  // choosing the clear span aligned with entranceCenterU (NEVER running under the external staircase!).
  const freeSpans = [];
  const leftEnd = bayUv.u;
  const rightStart = bayUv.u + bayUv.du;
  if (leftEnd - wallMargin >= spec.pedestrianMinWidth - 0.05) {
    freeSpans.push({ u0: wallMargin, u1: leftEnd });
  }
  if ((plotWidth - wallMargin) - rightStart >= spec.pedestrianMinWidth - 0.05) {
    freeSpans.push({ u0: rightStart, u1: plotWidth - wallMargin });
  }
  if (parkingType === 'two_car' && vehiclesUv.length === 2) {
    const midGap = vehiclesUv[1].u - (vehiclesUv[0].u + vehiclesUv[0].du);
    if (midGap >= spec.pedestrianMinWidth + 0.45) {
      freeSpans.push({
        u0: vehiclesUv[0].u + vehiclesUv[0].du + 0.25,
        u1: vehiclesUv[1].u - 0.25,
      });
    }
  }
  // Subtract avoidRectUv (external front stair) footprint if it sits in the front yard
  const clearSpans = [];
  for (const sp of freeSpans) {
    if (avoidRectUv && avoidRectUv.v < frontDepth - 0.2) {
      if (avoidRectUv.u > sp.u0 + 0.1 && avoidRectUv.u < sp.u1) {
        clearSpans.push({ u0: sp.u0, u1: avoidRectUv.u });
      }
      if (avoidRectUv.u + avoidRectUv.du > sp.u0 && avoidRectUv.u + avoidRectUv.du < sp.u1 - 0.1) {
        clearSpans.push({ u0: avoidRectUv.u + avoidRectUv.du, u1: sp.u1 });
      }
      if (avoidRectUv.u + avoidRectUv.du <= sp.u0 + 0.1 || avoidRectUv.u >= sp.u1 - 0.1) {
        clearSpans.push(sp);
      }
    } else {
      clearSpans.push(sp);
    }
  }
  const usablePed = (clearSpans.length > 0 ? clearSpans : freeSpans)
    .filter((sp) => (sp.u1 - sp.u0) >= spec.pedestrianMinWidth - 0.05);
  usablePed.sort((a, b) => {
    if (entranceCenterU !== null) {
      const da = Math.abs((a.u0 + a.u1) / 2 - entranceCenterU);
      const db = Math.abs((b.u0 + b.u1) / 2 - entranceCenterU);
      if (Math.abs(da - db) > 0.2) return da - db;
    }
    return (b.u1 - b.u0) - (a.u1 - a.u0);
  });
  const chosenPed = usablePed[0] || null;
  const bestPedW = chosenPed ? chosenPed.u1 - chosenPed.u0 : 0;
  let pedPathUv = null;
  if (chosenPed) {
    const du = roundFt(Math.min(bestPedW, 5.0), 3);
    const rawU = entranceCenterU !== null ? entranceCenterU - du / 2 : chosenPed.u0 + (bestPedW - du) / 2;
    const u = roundFt(Math.max(chosenPed.u0, Math.min(chosenPed.u1 - du, rawU)), 3);
    pedPathUv = {
      u,
      v: 0,
      du,
      dv: roundFt(Math.max(frontDepth, 3.0), 3),
    };
  }

  // Main gate position along road boundary (v = 0)
  const bayRect = uvToWorldRect(bayUv.u, bayUv.v, bayUv.du, bayUv.dv, plotWidth, plotLength, facing);
  const vehicles = vehiclesUv.map((v) => ({
    kind: v.kind,
    ...uvToWorldRect(v.u, v.v, v.du, v.dv, plotWidth, plotLength, facing),
  }));
  const pedestrianPath = pedPathUv
    ? uvToWorldRect(pedPathUv.u, pedPathUv.v, pedPathUv.du, pedPathUv.dv, plotWidth, plotLength, facing)
    : null;

  const gateUv = { u: bayUv.u, v: 0, du: Math.min(bayUv.du, parkingType === 'two_car' ? 18 : parkingType === 'single_car' ? 10 : 8), dv: 0.5 };
  const gateRect = uvToWorldRect(gateUv.u, gateUv.v, gateUv.du, gateUv.dv, plotWidth, plotLength, facing);

  const pedGateUv = pedPathUv ? { u: pedPathUv.u, v: 0, du: Math.min(pedPathUv.du, 4.0), dv: 0.5 } : null;
  const pedGateRect = pedGateUv
    ? uvToWorldRect(pedGateUv.u, pedGateUv.v, pedGateUv.du, pedGateUv.dv, plotWidth, plotLength, facing)
    : null;

  // Ensure bay does not overlap enclosed building outerRect
  const buildingOverlap = rectsOverlapArea(bayRect, plotGeom.outerRect);
  if (buildingOverlap > 0.05) {
    return {
      ok: false,
      reason: `Parking bay overlaps the enclosed building envelope by ${roundFt(buildingOverlap, 2)} sq ft.`,
    };
  }

  return {
    ok: true,
    layout: {
      type: parkingType,
      label: spec.label,
      isRecessedPorch: Boolean(plotGeom.porchNotchUv),
      bayUv,
      bayRect,
      vehicles,
      pedestrianPath,
      pedestrianWidthFt: roundFt(bestPedW, 2),
      hasSeparatePedestrianPath: Boolean(pedestrianPath),
      gateRect,
      pedGateRect,
    },
  };
}

/**
 * Validate parking against main entrance door position and building footprint.
 */
export function validateParkingLayout(parking, plotGeom, mainEntranceDoor) {
  const issues = [];
  if (!parking || !parking.bayRect) {
    return { passed: false, issues: [{ code: 'PARKING_MISSING', message: 'Parking layout is missing.' }] };
  }

  // Bay must stay within plot boundary
  const pr = plotGeom.plotRect;
  const b = parking.bayRect;
  if (b.x < -EPS || b.y < -EPS || b.x + b.w > pr.w + EPS || b.y + b.h > pr.h + EPS) {
    issues.push({ code: 'PARKING_OUT_OF_PLOT', message: 'Parking bay extends outside the plot boundary.' });
  }

  // Bay must not overlap building envelope
  if (rectsOverlapArea(b, plotGeom.outerRect) > 0.05) {
    issues.push({ code: 'PARKING_OVERLAPS_BUILDING', message: 'Parking bay overlaps the enclosed building envelope.' });
  }

  // Minimum dimensions check
  const spec = PARKING_CONFIG[parking.type];
  if (parking.bayUv.du < spec.bayMinWidth - 0.05 || parking.bayUv.dv < spec.bayMinDepth - 0.05) {
    issues.push({
      code: 'PARKING_TOO_SMALL',
      message: `${spec.label} bay (${parking.bayUv.du}'×${parking.bayUv.dv}') is smaller than minimum (${spec.bayMinWidth}'×${spec.bayMinDepth}').`,
    });
  }

  // Vehicle count check
  if (parking.type === 'two_car' && parking.vehicles.length < 2) {
    issues.push({ code: 'TWO_CAR_FIT_FAILED', message: 'Two-car porch does not fit two vehicles with door clearance.' });
  }

  // Main entrance door must NOT be directly blocked by a parked vehicle
  if (mainEntranceDoor) {
    const swing = mainEntranceDoor.exteriorApproachRect || mainEntranceDoor.swingRect;
    if (swing) {
      for (const v of parking.vehicles) {
        if (rectsOverlapArea(swing, v) > 0.25) {
          issues.push({
            code: 'PARKING_BLOCKS_ENTRANCE',
            message: 'A parked vehicle obstructs the main entrance door approach.',
          });
          break;
        }
      }
    }
  }

  return {
    passed: issues.length === 0,
    issues,
  };
}
