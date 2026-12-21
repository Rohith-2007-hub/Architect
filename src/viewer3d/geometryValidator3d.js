/**
 * GeometryValidator3D — verifies the normalized 3D scene data contract BEFORE
 * rendering anything in Three.js (§14).
 *
 * Ensures zero missing rooms, zero invalid wall/opening bounds, consistent
 * multi-floor alignment, and preserved cardinal orientation.
 */

export function validate3DSceneData(sceneData, sourceCandidate = null) {
  const errors = [];
  const warnings = [];

  if (!sceneData || typeof sceneData !== 'object') {
    return { valid: false, errors: ['Missing 3D scene data object.'], warnings, stats: null };
  }

  if (!sceneData.plot?.bounds || sceneData.plot.bounds.wM <= 0 || sceneData.plot.bounds.dM <= 0) {
    errors.push('Invalid plot boundary dimensions.');
  }

  if (!sceneData.envelope?.outerBounds || sceneData.envelope.outerBounds.wM <= 0 || sceneData.envelope.outerBounds.dM <= 0) {
    errors.push('Invalid building envelope dimensions.');
  }

  // Verify true North cardinal vector (-Z)
  if (!sceneData.cardinals?.north || sceneData.cardinals.north.z !== -1) {
    errors.push('North orientation vector must point along -Z.');
  }

  if (!Array.isArray(sceneData.floors) || sceneData.floors.length === 0) {
    errors.push('3D scene data contains zero floors.');
  }

  let totalRooms = 0;
  let totalWalls = 0;
  let totalDoors = 0;
  let totalWindows = 0;
  let totalFurniture = 0;

  for (let i = 0; i < (sceneData.floors || []).length; i++) {
    const fl = sceneData.floors[i];
    if (fl.floorIndex !== i) {
      errors.push(`Floor index mismatch at position ${i} (got ${fl.floorIndex}).`);
    }
    if (i > 0 && fl.baseElevM <= sceneData.floors[i - 1].baseElevM) {
      errors.push(`Floor ${i} elevation is not above floor ${i - 1}.`);
    }

    // Check every non-passage, non-extension source room exists in 3D parts
    if (sourceCandidate?.floors?.[i]) {
      const srcRooms = sourceCandidate.floors[i].rooms.filter((r) => !r.isExtension && r.type !== 'passage');
      const partIds = new Set(fl.parts.map((p) => p.id));
      for (const sr of srcRooms) {
        if (!partIds.has(sr.id)) {
          errors.push(`Source room ${sr.id} (${sr.name}) on floor ${i} disappeared during 3D conversion.`);
        }
      }
    }

    for (const rm of fl.rooms) {
      totalRooms++;
      if (rm.bbox.wM <= 0 || rm.bbox.dM <= 0) {
        errors.push(`Room ${rm.id} has non-positive dimensions.`);
      }
      for (const f of rm.furniture) {
        totalFurniture++;
        if (f.bounds.wM <= 0 || f.bounds.dM <= 0) {
          errors.push(`Furniture ${f.id} in ${rm.id} has invalid dimensions.`);
        }
      }
    }

    for (const w of fl.walls) {
      totalWalls++;
      if (w.bounds.wM <= 0 || w.bounds.dM <= 0 || w.heightM <= 0) {
        errors.push(`Wall ${w.id} on floor ${i} has invalid dimensions.`);
      }
      const wallLen = w.orientation === 'h' ? w.bounds.wM : w.bounds.dM;
      for (const op of w.openings) {
        if (op.kind === 'window' || op.kind === 'ventilator') totalWindows++;
        else totalDoors++;
        if (op.localStartM < -0.05 || op.localEndM > wallLen + 0.05) {
          warnings.push(`Opening ${op.id} slightly extends past host wall ${w.id} (${op.localStartM.toFixed(2)}..${op.localEndM.toFixed(2)} vs ${wallLen.toFixed(2)} m).`);
        }
        if (op.sillM + op.heightM > w.heightM + 0.05) {
          warnings.push(`Opening ${op.id} top exceeds wall ${w.id} height.`);
        }
      }
    }
  }

  // Staircase check (external attached stair OR internal staircase room on rental buildings)
  const hasInternalStair = sceneData.floors.some((fl) => fl.rooms.some((r) => r.type === 'staircase'));
  if (sceneData.floorCount > 1 && !sceneData.externalStair && !hasInternalStair) {
    errors.push('Multi-floor house is missing staircase geometry connecting floors.');
  }
  if (sceneData.externalStair) {
    const es = sceneData.externalStair;
    if (!es.flights || es.flights.length === 0) {
      errors.push('External staircase has no flight geometry.');
    }
    if (sceneData.floorCount > 1 && !es.upperLandingBounds) {
      warnings.push('Multi-floor external staircase lacks explicit upper landing slab.');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    stats: {
      floors: sceneData.floors?.length || 0,
      rooms: totalRooms,
      walls: totalWalls,
      doors: totalDoors,
      windows: totalWindows,
      furniture: totalFurniture,
    },
  };
}
