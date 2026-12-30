/**
 * GeometryValidator3D — verifies the normalized 3D scene data contract BEFORE
 * rendering anything in Three.js (§14).
 *
 * Ensures zero missing rooms, zero invalid wall/opening bounds, consistent
 * multi-floor alignment, and preserved cardinal orientation.
 */

function boundsInsideAny(child, parents, tol = 0.06) {
  return (parents || []).some((p) =>
    p &&
    child.minXM >= p.minXM - tol &&
    child.maxXM <= p.maxXM + tol &&
    child.minZM >= p.minZM - tol &&
    child.maxZM <= p.maxZM + tol
  );
}

function boxesOverlap2D(a, b, tol = 0.01) {
  return (
    Math.min(a.maxXM, b.maxXM) - Math.max(a.minXM, b.minXM) > tol &&
    Math.min(a.maxZM, b.maxZM) - Math.max(a.minZM, b.minZM) > tol
  );
}

function boundsInsideBuildingInner(b, innerB, wingB, tol = 0.08) {
  if (!wingB) return boundsInsideAny(b, [innerB], tol);
  if (boundsInsideAny(b, [innerB, wingB], tol)) return true;
  const seamX = b.minXM < innerB.minXM - tol && b.maxXM > innerB.minXM + tol ? innerB.minXM
    : (b.minXM < innerB.maxXM - tol && b.maxXM > innerB.maxXM + tol ? innerB.maxXM : null);
  if (seamX !== null) {
    return boundsInsideAny({ ...b, maxXM: seamX }, [innerB, wingB], tol)
      && boundsInsideAny({ ...b, minXM: seamX }, [innerB, wingB], tol);
  }
  const seamZ = b.minZM < innerB.minZM - tol && b.maxZM > innerB.minZM + tol ? innerB.minZM
    : (b.minZM < innerB.maxZM - tol && b.maxZM > innerB.maxZM + tol ? innerB.maxZM : null);
  if (seamZ !== null) {
    return boundsInsideAny({ ...b, maxZM: seamZ }, [innerB, wingB], tol)
      && boundsInsideAny({ ...b, minZM: seamZ }, [innerB, wingB], tol);
  }
  return false;
}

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

  // Validate extended Ground Floor ceiling slab & porch columns (1 ft back of front compound wall)
  const frontSlab = sceneData.envelope?.frontCeilingSlab || null;
  if (frontSlab && sceneData.plot?.bounds) {
    const pb = sceneData.plot.bounds;
    const minOffsetM = (frontSlab.slabFrontOffsetFt ?? 1.0) * (sceneData.ftToM || 0.3048) - 0.03;
    const facing = sceneData.facing;
    for (const ob of frontSlab.outerBoundsList || []) {
      if (ob.wM <= 0 || ob.dM <= 0) {
        errors.push('Ground ceiling slab segment has non-positive dimensions.');
      }
      if (!boundsInsideAny(ob, [pb], 0.03)) {
        errors.push('Ground ceiling slab extends outside plot boundary.');
      }
      if (facing === 'north' && ob.minZM < pb.minZM + minOffsetM) {
        errors.push('Ground ceiling slab encroaches within 1 ft of North compound wall.');
      } else if (facing === 'south' && ob.maxZM > pb.maxZM - minOffsetM) {
        errors.push('Ground ceiling slab encroaches within 1 ft of South compound wall.');
      } else if (facing === 'west' && ob.minXM < pb.minXM + minOffsetM) {
        errors.push('Ground ceiling slab encroaches within 1 ft of West compound wall.');
      } else if (facing === 'east' && ob.maxXM > pb.maxXM - minOffsetM) {
        errors.push('Ground ceiling slab encroaches within 1 ft of East compound wall.');
      }
    }
    for (const col of frontSlab.columns || []) {
      if (!col.bounds || col.bounds.wM <= 0 || col.bounds.dM <= 0) {
        errors.push(`Portico column ${col.id || ''} has invalid dimensions.`);
        continue;
      }
      if (!boundsInsideAny(col.bounds, [pb], 0.03)) {
        errors.push(`Portico column ${col.id || ''} extends outside plot boundary.`);
      }
      for (const v of sceneData.parking?.vehicles || []) {
        if (boxesOverlap2D(col.bounds, v.bounds, 0.015)) {
          errors.push(`Portico column ${col.id || ''} collides with parked ${v.kind}.`);
        }
      }
    }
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

    const floorInnerB = (fl.floorIndex >= 1 && sceneData.envelope.upperInnerBounds)
      ? sceneData.envelope.upperInnerBounds
      : sceneData.envelope.innerBounds;
    const floorWingB = (fl.floorIndex >= 1 && sceneData.envelope.upperInnerBounds)
      ? (sceneData.envelope.upperWingInnerBounds || null)
      : sceneData.envelope.frontWingInnerBounds;
    const validFrontClears = frontSlab?.upperClearTerraceBoundsList?.length
      ? frontSlab.upperClearTerraceBoundsList
      : (frontSlab?.clearTerraceBoundsList || []);
    const validFrontOuters = frontSlab?.upperOuterBoundsList?.length
      ? frontSlab.upperOuterBoundsList
      : (frontSlab?.outerBoundsList || []);

    for (const p of fl.parts || []) {
      if (p.isFrontSlabTerrace) {
        if (fl.floorIndex < 1) {
          errors.push(`Front slab terrace part ${p.id} is only valid on upper floors.`);
        } else if (!frontSlab || (!boundsInsideAny(p.bounds, validFrontClears, 0.06) && !boundsInsideAny(p.bounds, validFrontOuters, 0.06))) {
          errors.push(`Front Open Terrace part ${p.id} falls outside Ground ceiling slab bounds.`);
        }
      } else {
        if (!boundsInsideBuildingInner(p.bounds, floorInnerB, floorWingB, 0.08)) {
          errors.push(`Room part ${p.id} on floor ${i} falls outside building inner envelope.`);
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

  // External staircase check
  if (sceneData.isWithoutStairs) {
    warnings.push('The drawing shows no stairs between the floors.');
  } else if (sceneData.floorCount > 1 && !sceneData.externalStair) {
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
