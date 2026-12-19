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
    if (leftSpan >= spec.bayMinWidth - 0.05) {
      const wUse = Math.min(bayW, leftSpan);
      opts.push({ u: wallMargin, w: wUse, d: bayD, score: wUse });
    }
    if (rightSpan >= spec.bayMinWidth - 0.05) {
      const wUse = Math.min(bayW, rightSpan);
      opts.push({ u: roundFt(plotWidth - wallMargin - wUse, 3), w: wUse, d: bayD, score: wUse });
    }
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
      opts.sort((a, b) => Math.abs(entranceCenterU - (b.u + b.w / 2)) - Math.abs(entranceCenterU - (a.u + a.w / 2)));
    } else {
      opts.sort((a, b) => b.score - a.score);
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

  // Place individual vehicle footprints inside bay
  const vehiclesUv = [];
  if (parkingType === 'bike') {
    const bikeLen = spec.vehicleLength; // 6.5 ft
    const bikeWid = spec.vehicleWidth;  // 2.3 ft
    if (bayUv.dv >= bikeLen + 0.5) {
      // Park perpendicularly side-by-side
      const gap = 1.0;
      const startU = bayUv.u + Math.max(0.5, (bayUv.du - (2 * bikeWid + gap)) / 2);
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
    const carU = bayUv.u + (bayUv.du - spec.vehicleWidth) / 2;
    const carV = bayUv.v + Math.max(0.5, (bayUv.dv - spec.vehicleLength) / 2);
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
    const carV = bayUv.v + Math.max(0.5, (bayUv.dv - spec.vehicleLength) / 2);
    vehiclesUv.push({
      kind: 'car',
      u: roundFt(bayUv.u + sideGap, 3),
      v: roundFt(carV, 3),
      du: carW,
      dv: spec.vehicleLength,
    });
    vehiclesUv.push({
      kind: 'car',
      u: roundFt(bayUv.u + sideGap * 2 + carW, 3),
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
