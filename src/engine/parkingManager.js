/**
 * Parking Manager (§11).
 * Designs real, physically usable parking bays and vehicle footprints in the
 * front open area (or recessed porch outside the enclosed building walls),
 * ensuring clear road access and an unobstructed pedestrian path to the main entrance.
 */

import { PARKING_CONFIG } from './config/floorBhkConfig.js';
import { uvToWorldRect, worldToUvRect } from './directionMapper.js';
import { roundFt, rectsOverlapArea, EPS } from './config/units.js';

/**
 * Compute front parking layouts for the requested parking option.
 * Returns { ok, layout?, reason? }.
 *
 * @param {object} plotGeom Built by buildPlotGeometry
 * @param {string} parkingType 'bike' | 'single_car'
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
        const freeW = o.w - (parkingType === 'single_car' ? spec.vehicleWidth : 5.6);
        const shiftPad = Math.max(0.8, freeW - 2.05);
        const canShiftClear = (
          (entranceCenterU < o.u + o.w / 2 && o.u + shiftPad >= entHi) ||
          (entranceCenterU >= o.u + o.w / 2 && o.u + o.w - shiftPad <= entLo)
        );
        if (ov <= 0.05) return 0;
        return canShiftClear ? 1 + ov * 0.1 : 100 + ov * 10;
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

  // Place individual vehicle footprints inside bay, avoiding porch columns and main entrance
  const columnsUv = (plotGeom.frontCeilingSlab?.columns || []).map((c) =>
    c.uv || worldToUvRect(c, plotWidth, plotLength, facing)
  );
  const colOverlapArea1D = (u0, u1, v0, v1, includeDriveway = true) => {
    if (columnsUv.length === 0) return 0;
    const checkV0 = includeDriveway ? 0 : Math.max(0, v0 - 0.1);
    const checkV1 = v1 + 0.1;
    let ov = 0;
    for (const c of columnsUv) {
      const ou = Math.min(u1 + 0.1, c.u + c.du) - Math.max(u0 - 0.1, c.u);
      const ovV = Math.min(checkV1, c.v + c.dv) - Math.max(checkV0, c.v);
      if (ou > 0.01 && ovV > 0.01) ov += ou * ovV;
    }
    return ov;
  };

  const entLo = entranceCenterU !== null ? entranceCenterU - 2.05 : null;
  const entHi = entranceCenterU !== null ? entranceCenterU + 2.05 : null;
  const entOverlap1D = (u0, u1) => (entLo === null ? 0 : Math.max(0, Math.min(u1, entHi) - Math.max(u0, entLo)));

  const vehiclesUv = [];
  if (parkingType === 'bike') {
    const bikeLen = spec.vehicleLength; // 6.5 ft
    const bikeWid = spec.vehicleWidth;  // 2.3 ft
    if (bayUv.dv >= bikeLen + 0.5) {
      // Park perpendicularly side-by-side; avoid columns & shift away from main entrance if needed
      const gap = 1.0;
      const pairW = 2 * bikeWid + gap;
      const centerStart = bayUv.u + Math.max(0.5, (bayUv.du - pairW) / 2);
      const minStart = bayUv.u + 0.4;
      const maxStart = Math.max(minStart, bayUv.u + bayUv.du - pairW - 0.4);
      const vBike = bayUv.v + 0.4;
      const candidates = [centerStart, minStart, maxStart];
      for (const c of columnsUv) {
        for (const shift of [c.u + c.du + 0.15, c.u - pairW - 0.15]) {
          if (shift >= bayUv.u + 0.25 && shift + pairW <= bayUv.u + bayUv.du - 0.25) candidates.push(shift);
        }
      }
      candidates.sort((a, b) =>
        (colOverlapArea1D(a, a + pairW, vBike, vBike + bikeLen) - colOverlapArea1D(b, b + pairW, vBike, vBike + bikeLen))
        || (entOverlap1D(a, a + pairW) - entOverlap1D(b, b + pairW))
      );
      const startU = candidates[0];
      vehiclesUv.push({ kind: 'bike', u: roundFt(startU, 3), v: vBike, du: bikeWid, dv: bikeLen });
      vehiclesUv.push({ kind: 'bike', u: roundFt(startU + bikeWid + gap, 3), v: vBike, du: bikeWid, dv: bikeLen });
    } else {
      // Park parallel to compound wall inside 4.5–6 ft shallow front strip; avoid columns & entrance
      const shiftRight = entranceCenterU !== null && entranceCenterU < bayUv.u + bayUv.du / 2;
      const leftStart = bayUv.u + 0.5;
      const rightStart = bayUv.u + Math.max(0.5, bayUv.du - bikeLen - 0.5);
      const vPar = bayUv.v + 0.5;
      const parChoices = shiftRight ? [rightStart, leftStart] : [leftStart, rightStart];
      for (const c of columnsUv) {
        for (const shift of [c.u + c.du + 0.15, c.u - bikeLen - 0.15]) {
          if (shift >= bayUv.u + 0.25 && shift + bikeLen <= bayUv.u + bayUv.du - 0.25) parChoices.push(shift);
        }
      }
      parChoices.sort((a, b) =>
        (colOverlapArea1D(a, a + bikeLen, vPar, vPar + bikeWid, false) - colOverlapArea1D(b, b + bikeLen, vPar, vPar + bikeWid, false))
        || (entOverlap1D(a, a + bikeLen) - entOverlap1D(b, b + bikeLen))
      );
      const startU = parChoices[0];
      vehiclesUv.push({ kind: 'bike', u: roundFt(startU, 3), v: vPar, du: bikeLen, dv: bikeWid });
      if (bayUv.dv >= 2 * bikeWid + 0.8 && colOverlapArea1D(startU, startU + bikeLen, bayUv.v + bikeWid + 1.0, bayUv.v + 2 * bikeWid + 1.0, false) <= 0.01) {
        vehiclesUv.push({ kind: 'bike', u: roundFt(startU, 3), v: bayUv.v + bikeWid + 1.0, du: bikeLen, dv: bikeWid });
      } else if (bayUv.du >= 2 * bikeLen + 1.5) {
        const b1U = roundFt(bayUv.u + 0.5, 3);
        const b2U = roundFt(bayUv.u + bikeLen + 1.25, 3);
        if (colOverlapArea1D(b2U, b2U + bikeLen, bayUv.v + 0.75, bayUv.v + 0.75 + bikeWid, false) <= 0.01) {
          vehiclesUv.pop();
          vehiclesUv.push({ kind: 'bike', u: b1U, v: bayUv.v + 0.75, du: bikeLen, dv: bikeWid });
          vehiclesUv.push({ kind: 'bike', u: b2U, v: bayUv.v + 0.75, du: bikeLen, dv: bikeWid });
        }
      }
    }
  } else if (parkingType === 'single_car') {
    const centerU = bayUv.u + (bayUv.du - spec.vehicleWidth) / 2;
    const minPad = Math.min(1.0, (bayUv.du - spec.vehicleWidth) / 2);
    const leftU = bayUv.u + minPad;
    const rightU = bayUv.u + bayUv.du - spec.vehicleWidth - minPad;
    const carV = bayUv.v + Math.max(0.5, (bayUv.dv - spec.vehicleLength) / 2);
    const choices = [centerU, leftU, rightU];
    for (const c of columnsUv) {
      for (const shift of [c.u + c.du + 0.15, c.u - spec.vehicleWidth - 0.15]) {
        if (shift >= bayUv.u + 0.25 && shift + spec.vehicleWidth <= bayUv.u + bayUv.du - 0.25) {
          choices.push(shift);
        }
      }
    }
    const needSearch = columnsUv.length > 0
      || (entranceCenterU !== null && entOverlap1D(centerU, centerU + spec.vehicleWidth) > 0.05);
    let carU = centerU;
    if (needSearch) {
      choices.sort((a, b) => {
        const colDiff = colOverlapArea1D(a, a + spec.vehicleWidth, carV, carV + spec.vehicleLength)
          - colOverlapArea1D(b, b + spec.vehicleWidth, carV, carV + spec.vehicleLength);
        if (Math.abs(colDiff) > 0.01) return colDiff;
        const entDiff = entOverlap1D(a, a + spec.vehicleWidth) - entOverlap1D(b, b + spec.vehicleWidth);
        if (Math.abs(entDiff) > 0.05) return entDiff;
        if (entranceCenterU !== null) {
          return Math.abs((b + spec.vehicleWidth / 2) - entranceCenterU) - Math.abs((a + spec.vehicleWidth / 2) - entranceCenterU);
        }
        return 0;
      });
      carU = choices[0];
    }
    vehiclesUv.push({
      kind: 'car',
      u: roundFt(carU, 3),
      v: roundFt(carV, 3),
      du: spec.vehicleWidth,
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
  // Subtract avoidRectUv (external front stair) and porch columns so pedestrian path stays unobstructed
  const subtractSpanObs = (spans, obsList) => {
    let cur = spans;
    for (const obs of obsList) {
      const next = [];
      for (const sp of cur) {
        if (obs.u + obs.du <= sp.u0 + 0.05 || obs.u >= sp.u1 - 0.05) {
          next.push(sp);
        } else {
          if (obs.u > sp.u0 + 0.1) next.push({ u0: sp.u0, u1: roundFt(obs.u, 3) });
          if (obs.u + obs.du < sp.u1 - 0.1) next.push({ u0: roundFt(obs.u + obs.du, 3), u1: sp.u1 });
        }
      }
      cur = next;
    }
    return cur;
  };
  const pedObstacles = [];
  if (avoidRectUv && avoidRectUv.v < frontDepth - 0.2) pedObstacles.push(avoidRectUv);
  for (const c of columnsUv) {
    if (c.v < frontDepth - 0.2) {
      pedObstacles.push({ u: c.u - 0.05, du: c.du + 0.1 });
    }
  }
  const clearSpans = subtractSpanObs(freeSpans, pedObstacles);
  const usablePed = clearSpans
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

  // Main gate position along road boundary (v = 0), framing actual parked vehicles cleanly
  const bayRect = uvToWorldRect(bayUv.u, bayUv.v, bayUv.du, bayUv.dv, plotWidth, plotLength, facing);
  const vehicles = vehiclesUv.map((v) => ({
    kind: v.kind,
    ...uvToWorldRect(v.u, v.v, v.du, v.dv, plotWidth, plotLength, facing),
  }));
  const pedestrianPath = pedPathUv
    ? uvToWorldRect(pedPathUv.u, pedPathUv.v, pedPathUv.du, pedPathUv.dv, plotWidth, plotLength, facing)
    : null;

  const baseGateW = parkingType === 'single_car' ? 10 : 8;
  let gateU = bayUv.u;
  let gateDu = Math.min(bayUv.du, baseGateW);
  if (vehiclesUv.length > 0) {
    const vMinU = Math.min(...vehiclesUv.map((v) => v.u));
    const vMaxU = Math.max(...vehiclesUv.map((v) => v.u + v.du));
    gateDu = Math.min(bayUv.du, Math.max(gateDu, roundFt(vMaxU - vMinU + 0.5, 3)));
    gateU = Math.max(bayUv.u, Math.min(bayUv.u + bayUv.du - gateDu, roundFt((vMinU + vMaxU - gateDu) / 2, 3)));
  }
  const gateUv = { u: roundFt(gateU, 3), v: 0, du: roundFt(gateDu, 3), dv: 0.5 };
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

  // Porch ceiling columns must NOT collide with vehicles, driveways, pedestrian gate/walkway, or main entrance
  const slabCols = plotGeom.frontCeilingSlab?.columns || [];
  const { plotWidth, plotLength, facing, setbacks } = plotGeom;
  for (const col of slabCols) {
    const cUv = col.uv || worldToUvRect(col, plotWidth, plotLength, facing);
    for (const v of parking.vehicles || []) {
      if (rectsOverlapArea(col, v) > 0.02) {
        issues.push({
          code: 'PARKING_COLUMN_COLLISION',
          message: `Porch column ${col.id || ''} collides with a parked vehicle.`,
        });
        break;
      }
      const vUv = worldToUvRect(v, plotWidth, plotLength, facing);
      const isPerp = parking.type !== 'bike' || vUv.dv > vUv.du + 0.5;
      if (isPerp) {
        const ovU = Math.min(cUv.u + cUv.du, vUv.u + vUv.du) - Math.max(cUv.u, vUv.u);
        if (ovU > 0.02 && cUv.v < vUv.v + vUv.dv) {
          issues.push({
            code: 'PARKING_COLUMN_COLLISION',
            message: `Porch column ${col.id || ''} blocks a vehicle driveway lane.`,
          });
          break;
        }
      }
    }
    if (parking.pedestrianPath && rectsOverlapArea(col, parking.pedestrianPath) > 0.05) {
      issues.push({
        code: 'PARKING_COLUMN_COLLISION',
        message: `Porch column ${col.id || ''} collides with the pedestrian entry path.`,
      });
    }
    if (parking.pedGateRect) {
      const pgUv = worldToUvRect(parking.pedGateRect, plotWidth, plotLength, facing);
      const ovU = Math.min(cUv.u + cUv.du, pgUv.u + pgUv.du) - Math.max(cUv.u, pgUv.u);
      if (ovU > 0.02 && cUv.v < setbacks.front) {
        issues.push({
          code: 'PARKING_COLUMN_COLLISION',
          message: `Porch column ${col.id || ''} obstructs the pedestrian gate opening.`,
        });
      }
    }
    if (mainEntranceDoor) {
      const app = mainEntranceDoor.exteriorApproachRect;
      const sw = mainEntranceDoor.swingRect;
      if ((app && rectsOverlapArea(col, app) > 0.02) || (sw && rectsOverlapArea(col, sw) > 0.02)) {
        issues.push({
          code: 'ENTRANCE_COLUMN_COLLISION',
          message: `Porch column ${col.id || ''} obstructs the main entrance approach/swing.`,
        });
      }
    }
  }

  return {
    passed: issues.length === 0,
    issues,
  };
}
