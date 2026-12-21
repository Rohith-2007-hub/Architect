/**
 * Individual Residential House Generation Strategy (§10, §16 Stages B–I).
 * Runs the full constraint-based pipeline:
 *   Room Requirements -> Spatial Solver -> Connectivity & Doors ->
 *   Ventilation & Windows -> Furniture Placement -> Vastu Validation ->
 *   Geometry Validation -> Multi-Floor Validation -> Ranking & Diversity Selection.
 */

import { buildIndividualRoomRequirements } from '../roomRequirements.js';
import { generateRawCandidates } from '../spatialLayoutSolver.js';
import { buildFloorConnectivity, validateFloorConnectivity } from '../connectivityEngine.js';
import { populateFloorVentilation, validateFloorVentilation } from '../ventilationManager.js';
import { populateFloorFurniture } from '../furnitureManager.js';
import { evaluateFloorVastu } from '../vastuRuleEngine.js';
import { validatePlanGeometry } from '../geometryValidator.js';
import { validateMultiFloor } from '../multiFloorValidator.js';
import { scoreCandidate, selectTopCandidates } from '../candidateRanker.js';
import { buildParkingLayout } from '../parkingManager.js';
import { worldToUvRect, uvToWorldRect } from '../directionMapper.js';
import { buildPlotGeometry } from '../plotGeometry.js';
import { buildExternalStaircase } from '../staircaseManager.js';
import { WALL_CONFIG } from '../config/widthProfiles.js';
import { roundFt, clamp } from '../config/units.js';
import { buildInfeasibilityReport } from '../infeasibilityAnalyzer.js';

function makeCompactRoomUv(plotGeom, u, v, du, dv, meta) {
  const r = uvToWorldRect(
    roundFt(u, 3),
    roundFt(v, 3),
    roundFt(du, 3),
    roundFt(dv, 3),
    plotGeom.plotWidth,
    plotGeom.plotLength,
    plotGeom.facing
  );
  return {
    id: meta.id,
    name: meta.name,
    type: meta.type,
    isBedroom: Boolean(meta.isBedroom),
    x: roundFt(r.x, 3),
    y: roundFt(r.y, 3),
    w: roundFt(r.w, 3),
    h: roundFt(r.h, 3),
  };
}

/**
 * Compact single-bedroom-per-floor candidate builder for Individual House
 * (G 1BHK, G+1 2BHK [1,1], G+2 3BHK [1,1,1]). Keeps the 2BHK+ solver untouched.
 */
function buildCompact1BedPerFloorCandidates(input) {
  const T = WALL_CONFIG.internal;
  const candidates = [];
  const frontSetbacks = [
    { id: 'COMPACT_1BHK_BAL', label: 'Compact 1BHK/Floor · Balanced', optionTag: 'Balanced', front: input.parking === 'bike' ? 9.5 : 14.75, side: 2.0, rear: 2.5 },
    { id: 'COMPACT_1BHK_OPEN', label: 'Compact 1BHK/Floor · Spacious', optionTag: 'Spacious', front: input.parking === 'bike' ? 10.0 : 15.25, side: 2.5, rear: 3.0 },
  ];

  // For North/South/East/West, place NE/SE/SW/NW zones using true North-up world coords!
  for (const preset of frontSetbacks) {
    const plotGeom = buildPlotGeometry(input, {
      front: preset.front,
      rear: preset.rear,
      sideU0: preset.side,
      sideU1: preset.side,
    });
    if (!plotGeom.envelopeValid) continue;

    const stairDepth = input.plotLength < 60 ? 7.5 : 9.0;
    const stairWidth = clamp(plotGeom.outerUv.du - 1.0, 11.0, 12.0);
    if (preset.front < stairDepth + 2.0) continue;

    // Place external stair at the opposite end of the front wall so Living Hall's road-facing wall is unobstructed!
    const stairU = input.facing === 'east' || input.facing === 'north'
      ? roundFt(plotGeom.outerUv.u + plotGeom.outerUv.du - stairWidth, 2)
      : roundFt(plotGeom.outerUv.u, 2);
    const stairUv = {
      u: stairU,
      v: roundFt(plotGeom.outerUv.v - stairDepth, 2),
      du: stairWidth,
      dv: stairDepth,
    };
    const stairWorld = uvToWorldRect(stairUv.u, stairUv.v, stairUv.du, stairUv.dv, input.plotWidth, input.plotLength, input.facing);
    const startAlong = (input.facing === 'north' || input.facing === 'south') ? stairWorld.x : stairWorld.y;
    const externalStair = buildExternalStaircase(plotGeom, input.facing, startAlong, stairWidth, stairDepth, 'front');
    const pkRes = buildParkingLayout(plotGeom, input.parking, 'auto', plotGeom.innerUv.u + plotGeom.innerUv.du / 2, stairUv);
    if (!pkRes.ok) continue;

    // Build Ground Floor in TRUE North-up world coordinates (+x East, +y South)
    // so Pooja is always NE, Kitchen is always SE, Master Bed is always SW, Living is NE/E/N!
    const inn = plotGeom.innerRect;
    const mkW = (x, y, w, h, meta) => ({
      id: meta.id,
      name: meta.name,
      type: meta.type,
      isBedroom: Boolean(meta.isBedroom),
      ...(meta.attachedTo ? { attachedTo: meta.attachedTo } : {}),
      x: roundFt(x, 3),
      y: roundFt(y, 3),
      w: roundFt(w, 3),
      h: roundFt(h, 3),
    });

    const isEW = input.facing === 'east' || input.facing === 'west';
    const westW = roundFt(inn.w * 0.50, 3);
    const eastW = roundFt(inn.w - westW - T, 3);
    const northH = roundFt(inn.h * 0.54, 3);
    const southH = roundFt(inn.h - northH - T, 3);
    const ex = roundFt(inn.x + westW + T, 3);
    const sy = roundFt(inn.y + northH + T, 3);

    const gfRooms = [];
    // NE: Pooja strictly in the NE corner; Living Hall touches the East road-facing wall AND connects to Dining & Pooja!
    if (input.hasPooja) {
      const pW = roundFt(clamp(4.5, 4.0, eastW * 0.34), 3);
      const pH = roundFt(clamp(4.5, 4.0, northH * 0.30), 3);
      gfRooms.push(mkW(ex + eastW - pW, inn.y, pW, pH, { id: 'f0_pooja', name: 'Pooja Room', type: 'pooja' }));
      gfRooms.push(mkW(ex, inn.y, eastW - pW - T, pH, { id: 'f0_pass_ne', name: 'Passage', type: 'passage' }));
      gfRooms.push(mkW(ex, inn.y + pH + T, eastW, northH - pH - T, { id: 'f0_living', name: 'Living Hall', type: 'living' }));
    } else {
      gfRooms.push(mkW(ex, inn.y, eastW, northH, { id: 'f0_living', name: 'Living Hall', type: 'living' }));
    }

    // NW quadrant: Drawing (if enabled) + Common Bath + Passage
    const cbW = roundFt(clamp(westW * 0.36, 4.5, 5.5), 3);
    const cbH = roundFt(clamp(5.5, 4.5, Math.min(7.5, cbW * 1.45)), 3);
    if (southH < 10.0) continue;

    if (input.hasDrawing) {
      const drwH = roundFt(clamp(northH * 0.50, 7.5, 9.0), 3);
      const remH = roundFt(northH - drwH - T, 3);
      if (remH < 4.5) continue;
      gfRooms.push(mkW(inn.x, inn.y, westW, drwH, { id: 'f0_drawing', name: 'Drawing Room', type: 'drawing' }));
      gfRooms.push(mkW(inn.x, inn.y + drwH + T, cbW, remH, { id: 'f0_bath_common', name: 'Common Bath', type: 'common_bath' }));
      gfRooms.push(mkW(inn.x + cbW + T, inn.y + drwH + T, westW - cbW - T, remH, { id: 'f0_pass_nw', name: 'Passage', type: 'passage' }));
    } else {
      gfRooms.push(mkW(inn.x, inn.y, westW, northH - cbH - T, { id: 'f0_pass_nw_top', name: 'Passage', type: 'passage' }));
      gfRooms.push(mkW(inn.x, inn.y + northH - cbH, cbW, cbH, { id: 'f0_bath_common', name: 'Common Bath', type: 'common_bath' }));
      gfRooms.push(mkW(inn.x + cbW + T, inn.y + northH - cbH, westW - cbW - T, cbH, { id: 'f0_pass_nw', name: 'Passage', type: 'passage' }));
    }

    // SE quadrant: Dining Area (adjacent to Living & Kitchen!) + Kitchen (strictly in SE corner, <= 7.4 ft along plot-depth axis!)
    const kitMaxPlotDepth = 7.4;
    const kitW = isEW ? Math.min(eastW - 6.5 - T, kitMaxPlotDepth) : roundFt(clamp(eastW, 7.5, 11.5), 3);
    const kitH = isEW ? roundFt(clamp(southH * 0.62, 7.0, 10.5), 3) : Math.min(southH - 6.5 - T, kitMaxPlotDepth);
    if (isEW && kitW < 6.0) continue;
    if (isEW) {
      gfRooms.push(mkW(ex, sy, eastW - kitW - T, southH, { id: 'f0_dining', name: 'Dining Area', type: 'dining' }));
      gfRooms.push(mkW(ex + eastW - kitW, sy + southH - kitH, kitW, kitH, { id: 'f0_kitchen', name: 'Kitchen', type: 'kitchen' }));
      if (southH - kitH > T + 3.0) {
        gfRooms.push(mkW(ex + eastW - kitW, sy, kitW, southH - kitH - T, { id: 'f0_utility', name: 'Utility Area', type: 'utility' }));
      }
    } else {
      gfRooms.push(mkW(ex, sy, eastW, southH - kitH - T, { id: 'f0_dining', name: 'Dining Area', type: 'dining' }));
      gfRooms.push(mkW(ex, sy + southH - kitH, eastW, kitH, { id: 'f0_kitchen', name: 'Kitchen', type: 'kitchen' }));
    }

    // SW quadrant: Master Bedroom + Attached Bath (Master)
    const abW = roundFt(clamp(westW * 0.36, 4.5, 5.5), 3);
    const abH = roundFt(clamp(southH * 0.48, 5.0, Math.min(7.5, abW * 1.5)), 3);
    const mBedW = roundFt(westW - abW - T, 3);
    if (mBedW < 9.0) continue;
    gfRooms.push(mkW(inn.x, sy, mBedW, southH, { id: 'f0_bed_master', name: 'Master Bedroom', type: 'master_bedroom', isBedroom: true }));
    gfRooms.push(mkW(inn.x + mBedW + T, sy + southH - abH, abW, abH, { id: 'f0_bath_master', name: 'Attached Bath (Master)', type: 'attached_bath', attachedTo: 'f0_bed_master' }));
    if (southH - abH > T + 3.0) {
      gfRooms.push(mkW(inn.x + mBedW + T, sy, abW, southH - abH - T, { id: 'f0_pass_sw', name: 'Passage', type: 'passage' }));
    }

    const floors = [{ floorIndex: 0, floorName: 'Ground Floor', rooms: gfRooms }];

    for (let fi = 1; fi < input.bedroomDistribution.length; fi++) {
      const fName = input.floorNames[fi] || `Floor ${fi + 1}`;
      const upRooms = [
        mkW(inn.x, inn.y, westW, northH, { id: `f${fi}_lounge`, name: 'Family Lounge', type: 'family_lounge' }),
        mkW(ex, inn.y, eastW, northH, { id: `f${fi}_terrace`, name: 'Open Terrace', type: 'open_terrace' }),
        mkW(inn.x, sy, mBedW, southH, { id: `f${fi}_bed_${fi + 1}`, name: `Bedroom ${fi + 1}`, type: 'other_bedroom', isBedroom: true }),
        mkW(inn.x + mBedW + T, sy + southH - abH, abW, abH, { id: `f${fi}_bath_${fi + 1}`, name: `Attached Bath (Bed ${fi + 1})`, type: 'attached_bath', attachedTo: `f${fi}_bed_${fi + 1}` }),
        mkW(ex, sy, eastW, southH, { id: `f${fi}_terrace_2`, name: 'Open Terrace', type: 'open_terrace' }),
      ];
      if (southH - abH > T + 3.0) {
        upRooms.push(mkW(inn.x + mBedW + T, sy, abW, southH - abH - T, { id: `f${fi}_pass`, name: 'Passage', type: 'passage' }));
      }
      floors.push({ floorIndex: fi, floorName: fName, rooms: upRooms });
    }

    candidates.push({
      strategyId: preset.id,
      strategyLabel: preset.label,
      optionTag: preset.optionTag,
      plotGeom,
      externalStair,
      parking: pkRes.layout,
      preferredEntryRoomIds: [input.hasDrawing ? 'f0_drawing' : 'f0_living'],
      preferredEntrySide: input.facing,
      floors,
    });
  }

  return candidates;
}

export function runIndividualHouseStrategy(input) {
  const requirements = buildIndividualRoomRequirements(input);
  const rawCandidates = input.bedroomDistribution[0] < 2
    ? buildCompact1BedPerFloorCandidates(input)
    : generateRawCandidates(input, requirements);

  const validEvaluated = [];
  const rejected = [];

  for (const raw of rawCandidates) {
    const hardFailures = [];
    const deviations = [];
    const softIssues = [];

    // Per-floor enrichment: connectivity -> ventilation -> furniture -> vastu
    let vastuScoreSum = 0;
    let connScoreSum = 0;
    let privacyScoreSum = 0;
    let furnScoreSum = 0;
    let ventScoreSum = 0;
    const vastuDetails = [];

    for (const fp of raw.floors) {
      // 1. Walls, doors, main entrance, connectivity graph (respects external attached staircase!)
      fp.connectivity = buildFloorConnectivity(fp, raw.plotGeom, {
        preferredEntryRoomIds: fp.floorIndex === 0 ? raw.preferredEntryRoomIds : [],
        preferredEntrySide: fp.floorIndex === 0 ? raw.preferredEntrySide : null,
        externalStair: raw.externalStair,
        parking: raw.parking,
      });

      // Re-position front parking bay opposite the ground main entrance door (and clear of external stair!)
      if (fp.floorIndex === 0 && fp.connectivity.mainEntrance && !fp.connectivity.mainEntrance.isSideEntry) {
        const me = fp.connectivity.mainEntrance;
        const meUv = worldToUvRect(
          { x: me.x, y: me.y, w: Math.max(0.5, me.xEnd - me.x), h: Math.max(0.5, me.yEnd - me.y) },
          raw.plotGeom.plotWidth,
          raw.plotGeom.plotLength,
          raw.plotGeom.facing
        );
        const stairUv = raw.externalStair?.positionLabel === 'front'
          ? worldToUvRect(raw.externalStair.rect, raw.plotGeom.plotWidth, raw.plotGeom.plotLength, raw.plotGeom.facing)
          : null;
        const rePark = buildParkingLayout(raw.plotGeom, input.parking, 'auto', meUv.u + meUv.du / 2, stairUv);
        if (rePark.ok) raw.parking = rePark.layout;
      }

      // 2. Windows & ventilators strictly on real unobstructed external walls (no windows behind external stair!)
      fp.windows = populateFloorVentilation(fp, raw.plotGeom, raw.externalStair);

      // 3. Furniture & fixtures avoiding door swings & respecting windows
      const furnRes = populateFloorFurniture(fp);
      if (!furnRes.hardPassed) hardFailures.push(...furnRes.hardFailures);
      furnScoreSum += furnRes.furnitureScore;

      // 4. Connectivity validation
      const connRes = validateFloorConnectivity(fp, raw.plotGeom);
      if (!connRes.hardPassed) hardFailures.push(...connRes.hardFailures);
      softIssues.push(...connRes.softIssues);
      connScoreSum += connRes.connectivityScore;
      privacyScoreSum += connRes.privacyScore;

      // 5. Ventilation validation
      const ventRes = validateFloorVentilation(fp, raw.plotGeom);
      if (!ventRes.hardPassed) hardFailures.push(...ventRes.hardFailures);
      softIssues.push(...ventRes.softIssues);
      ventScoreSum += ventRes.ventilationScore;

      // 6. Vastu evaluation (against TRUE cardinal North-up coordinates + external stair!)
      const vastuRes = evaluateFloorVastu(fp, raw.plotGeom, fp.floorIndex === 0, raw.externalStair);
      if (!vastuRes.hardPassed) hardFailures.push(...vastuRes.hardFailures);
      deviations.push(...vastuRes.deviations);
      vastuDetails.push(...vastuRes.details);
      vastuScoreSum += vastuRes.softScore;

      // Store per-floor summary for renderer/UI inspection
      fp.validation = {
        vastu: vastuRes,
        connectivity: connRes,
        ventilation: ventRes,
        furniture: furnRes,
      };
    }

    // 7. Geometry validation (bounds, overlaps, gaps, setbacks, parking, stairs)
    const geoRes = validatePlanGeometry(raw);
    if (!geoRes.hardPassed) hardFailures.push(...geoRes.hardFailures);

    // 8. Multi-floor coordination validation
    const mfRes = validateMultiFloor(raw, input);
    if (!mfRes.hardPassed) hardFailures.push(...mfRes.hardFailures);
    softIssues.push(...mfRes.softIssues);

    // Verify requested optional rooms actually exist (§6.1, §6.7)
    if (input.hasPooja && !raw.floors[0].rooms.some((r) => r.type === 'pooja')) {
      hardFailures.push({ code: 'MISSING_POOJA', message: 'Selected pooja room is missing.' });
    }
    if (!input.hasPooja && raw.floors[0].rooms.some((r) => r.type === 'pooja')) {
      hardFailures.push({ code: 'UNWANTED_POOJA', message: 'Pooja room generated despite being disabled.' });
    }
    if (input.hasDrawing && !raw.floors[0].rooms.some((r) => r.type === 'drawing')) {
      hardFailures.push({ code: 'MISSING_DRAWING', message: 'Selected drawing room is missing.' });
    }
    if (!input.hasDrawing && raw.floors[0].rooms.some((r) => r.type === 'drawing')) {
      hardFailures.push({ code: 'UNWANTED_DRAWING', message: 'Drawing room generated despite being disabled.' });
    }

    if (hardFailures.length > 0) {
      rejected.push({ strategyId: raw.strategyId, failures: hardFailures });
      continue;
    }

    const nFloors = raw.floors.length;
    const evaluated = {
      ...raw,
      input,
      plotWidthCategory: requirements.plotWidthCategory,
      hardPassed: true,
      hardFailures: [],
      deviations,
      softIssues,
      warnings: geoRes.warnings,
      vastu: { softScore: Math.round(vastuScoreSum / nFloors), details: vastuDetails },
      connectivity: {
        connectivityScore: Math.round(connScoreSum / nFloors),
        privacyScore: Math.round(privacyScoreSum / nFloors),
      },
      furniture: { furnitureScore: Math.round(furnScoreSum / nFloors) },
      ventilation: { ventilationScore: Math.round(ventScoreSum / nFloors) },
      geometry: geoRes,
      multiFloor: mfRes,
    };

    evaluated.scores = scoreCandidate(evaluated, input);
    validEvaluated.push(evaluated);
  }

  if (validEvaluated.length === 0) {
    return {
      ok: false,
      feasible: false,
      candidates: [],
      totalEvaluated: rawCandidates.length,
      totalValid: 0,
      infeasibility: buildInfeasibilityReport(input, rejected),
    };
  }

  const topCandidates = selectTopCandidates(validEvaluated, 3);
  return {
    ok: true,
    feasible: true,
    candidates: topCandidates,
    totalEvaluated: rawCandidates.length,
    totalValid: validEvaluated.length,
    rejectedCount: rejected.length,
    infeasibility: null,
  };
}
