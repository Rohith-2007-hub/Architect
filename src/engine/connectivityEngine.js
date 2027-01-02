/**
 * Connectivity Engine (Stage D & §12, §19).
 *
 * Extracts exact shared walls and external walls from room geometry,
 * places real doorways and open arches on valid wall segments,
 * builds the architectural connectivity graph, and verifies:
 *   - Every required room is reachable from the Main Entrance (ground) or Staircase (upper).
 *   - Attached bathrooms connect ONLY to their owning bedroom.
 *   - Common bathrooms are reachable from common areas without passing through a bedroom.
 *   - Pooja room is reachable from living/foyer/common area (not via kitchen/bath).
 *   - Kitchen connects to dining and is not used as a through-passage.
 *   - Bathroom doors do not directly face kitchen or dining openings.
 *   - Staircase connects to common circulation on every floor.
 */

import { intervalOverlap, roundFt, rectsOverlapArea, clamp, EPS } from './config/units.js';
import { WALL_CONFIG } from './config/widthProfiles.js';
import { ENTRANCE_CONFIG } from './config/vastuConfig.js';

const INT_WALL = WALL_CONFIG.internal;
const WALL_TOL = 0.08;
const groundMainByPlotGeom = new WeakMap();

function oppositeWallSide(side) {
  return { north: 'south', south: 'north', east: 'west', west: 'east' }[side] || side;
}

function subtractInterval(seg, cut) {
  if (cut[1] <= seg[0] + 0.02 || cut[0] >= seg[1] - 0.02) return [seg];
  const out = [];
  if (cut[0] > seg[0] + 0.02) out.push([seg[0], cut[0]]);
  if (cut[1] < seg[1] - 0.02) out.push([cut[1], seg[1]]);
  return out;
}

function buildExposedBoundarySegments(envBounds, wingBounds) {
  const rects = [envBounds];
  if (wingBounds) rects.push(wingBounds);

  const rawByKey = new Map();
  const addSeg = (side, orientation, pos, s0, s1) => {
    const key = `${side}|${orientation}|${roundFt(pos, 2)}`;
    if (!rawByKey.has(key)) rawByKey.set(key, { side, orientation, pos, intervals: [] });
    rawByKey.get(key).intervals.push([s0, s1]);
  };

  // Emit all 4 edges of each rectangle, subtracting the interior seam where envBounds meets wingBounds
  for (let i = 0; i < rects.length; i++) {
    const b = rects[i];
    const other = rects.length > 1 ? rects[1 - i] : null;
    const edges = [
      { side: 'north', orientation: 'h', pos: b.y, s0: b.x, s1: b.x + b.w },
      { side: 'south', orientation: 'h', pos: b.y + b.h, s0: b.x, s1: b.x + b.w },
      { side: 'west',  orientation: 'v', pos: b.x, s0: b.y, s1: b.y + b.h },
      { side: 'east',  orientation: 'v', pos: b.x + b.w, s0: b.y, s1: b.y + b.h },
    ];
    for (const e of edges) {
      let pieces = [[e.s0, e.s1]];
      if (other) {
        const oppPos = e.side === 'north' ? other.y + other.h
          : e.side === 'south' ? other.y
          : e.side === 'west' ? other.x + other.w
          : other.x;
        if (Math.abs(e.pos - oppPos) <= WALL_TOL) {
          const cut = e.orientation === 'h'
            ? [other.x, other.x + other.w]
            : [other.y, other.y + other.h];
          pieces = pieces.flatMap((p) => subtractInterval(p, cut));
        }
      }
      for (const [p0, p1] of pieces) {
        if (p1 - p0 >= 0.4) addSeg(e.side, e.orientation, e.pos, p0, p1);
      }
    }
  }

  // Merge collinear touching segments (e.g. shared South exterior edge across main body + wing)
  const merged = [];
  for (const entry of rawByKey.values()) {
    const sorted = entry.intervals.sort((a, b) => a[0] - b[0]);
    const cur = [[sorted[0][0], sorted[0][1]]];
    for (let k = 1; k < sorted.length; k++) {
      const prev = cur[cur.length - 1];
      if (sorted[k][0] <= prev[1] + 0.04) {
        prev[1] = Math.max(prev[1], sorted[k][1]);
      } else {
        cur.push([sorted[k][0], sorted[k][1]]);
      }
    }
    for (const [s0, s1] of cur) {
      merged.push({ side: entry.side, orientation: entry.orientation, pos: entry.pos, s0, s1 });
    }
  }
  return merged;
}

/**
 * Extract all external wall segments and internal shared wall segments for a floor.
 * Supports optional disjoint L-shaped `wingBounds` (`plotGeom.frontWingInnerRect`).
 */
export function extractFloorWalls(rooms, envBounds, wingBounds = null) {
  const internalWalls = [];
  const externalWalls = [];
  let wallSeq = 1;
  const frontSlabTerraces = rooms.filter((r) => r.isFrontSlabTerrace);

  // 1. External boundary wall segments (true perimeter of envBounds ∪ wingBounds).
  //    Front Open Terrace bays (`isFrontSlabTerrace`) sit outside envBounds with NO enclosed building walls.
  //    Where a front terrace abuts an enclosed room across the 0.75 ft front wall, tag `terraceRoomId`;
  //    where it abuts an inner `open_terrace` bay, bridge cleanly as a seamless `isTerraceBridge` seam!
  const boundarySegs = buildExposedBoundarySegments(envBounds, wingBounds);
  const pushExtSeg = (side, orientation, pos, s0, s1, roomId, terraceRoomId = null) => {
    const len = roundFt(s1 - s0, 3);
    if (orientation === 'h') {
      externalWalls.push({
        id: `ext_${wallSeq++}`,
        kind: 'external',
        orientation: 'h',
        side,
        roomId,
        ...(terraceRoomId ? { terraceRoomId } : {}),
        x0: roundFt(s0, 3),
        x1: roundFt(s1, 3),
        y0: pos,
        y1: pos,
        length: len,
        thickness: WALL_CONFIG.external,
      });
    } else {
      externalWalls.push({
        id: `ext_${wallSeq++}`,
        kind: 'external',
        orientation: 'v',
        side,
        roomId,
        ...(terraceRoomId ? { terraceRoomId } : {}),
        x0: pos,
        x1: pos,
        y0: roundFt(s0, 3),
        y1: roundFt(s1, 3),
        length: len,
        thickness: WALL_CONFIG.external,
      });
    }
  };
  const pushTerraceBridge = (side, orientation, pos, s0, s1, innerTerrace, frontTerrace) => {
    const len = roundFt(s1 - s0, 3);
    const extT = WALL_CONFIG.external;
    if (orientation === 'h') {
      const y0 = side === 'north' ? roundFt(pos - extT, 3) : pos;
      const y1 = side === 'north' ? pos : roundFt(pos + extT, 3);
      internalWalls.push({
        id: `int_${wallSeq++}`,
        kind: 'internal',
        isTerraceBridge: true,
        orientation: 'h',
        roomA: innerTerrace.id,
        roomB: frontTerrace.id,
        sideA: side,
        sideB: oppositeWallSide(side),
        x0: roundFt(s0, 3),
        x1: roundFt(s1, 3),
        y0,
        y1,
        length: len,
        thickness: extT,
      });
    } else {
      const x0 = side === 'west' ? roundFt(pos - extT, 3) : pos;
      const x1 = side === 'west' ? pos : roundFt(pos + extT, 3);
      internalWalls.push({
        id: `int_${wallSeq++}`,
        kind: 'internal',
        isTerraceBridge: true,
        orientation: 'v',
        roomA: innerTerrace.id,
        roomB: frontTerrace.id,
        sideA: side,
        sideB: oppositeWallSide(side),
        x0,
        x1,
        y0: roundFt(s0, 3),
        y1: roundFt(s1, 3),
        length: len,
        thickness: extT,
      });
    }
  };

  for (const r of rooms) {
    if (r.isFrontSlabTerrace) continue;
    const rEdges = [
      { side: 'north', orientation: 'h', pos: r.y, s0: r.x, s1: r.x + r.w },
      { side: 'south', orientation: 'h', pos: r.y + r.h, s0: r.x, s1: r.x + r.w },
      { side: 'west',  orientation: 'v', pos: r.x, s0: r.y, s1: r.y + r.h },
      { side: 'east',  orientation: 'v', pos: r.x + r.w, s0: r.y, s1: r.y + r.h },
    ];
    for (const re of rEdges) {
      for (const bs of boundarySegs) {
        if (bs.side !== re.side || Math.abs(re.pos - bs.pos) > WALL_TOL) continue;
        const ov = intervalOverlap(re.s0, re.s1, bs.s0, bs.s1);
        if (!ov || ov[1] - ov[0] < 0.4) continue;

        if (frontSlabTerraces.length === 0) {
          pushExtSeg(re.side, re.orientation, bs.pos, ov[0], ov[1], r.id);
          continue;
        }

        const outerPos = re.orientation === 'h'
          ? (re.side === 'north' ? bs.pos - WALL_CONFIG.external : bs.pos + WALL_CONFIG.external)
          : (re.side === 'west' ? bs.pos - WALL_CONFIG.external : bs.pos + WALL_CONFIG.external);
        const abuts = [];
        for (const ft of frontSlabTerraces) {
          const edgeMatch = re.side === 'north'
            ? Math.abs((ft.y + ft.h) - outerPos) <= 0.12
            : re.side === 'south'
              ? Math.abs(ft.y - outerPos) <= 0.12
              : re.side === 'west'
                ? Math.abs((ft.x + ft.w) - outerPos) <= 0.12
                : Math.abs(ft.x - outerPos) <= 0.12;
          if (!edgeMatch) continue;
          const ftOv = re.orientation === 'h'
            ? intervalOverlap(ov[0], ov[1], ft.x, ft.x + ft.w)
            : intervalOverlap(ov[0], ov[1], ft.y, ft.y + ft.h);
          if (ftOv && ftOv[1] - ftOv[0] >= 0.35) {
            abuts.push({ ft, s0: roundFt(ftOv[0], 3), s1: roundFt(ftOv[1], 3) });
          }
        }
        if (abuts.length === 0) {
          pushExtSeg(re.side, re.orientation, bs.pos, ov[0], ov[1], r.id);
          continue;
        }

        const pts = [roundFt(ov[0], 3), roundFt(ov[1], 3)];
        for (const ab of abuts) pts.push(ab.s0, ab.s1);
        pts.sort((a, b) => a - b);
        const uniq = [];
        for (const p of pts) {
          if (uniq.length === 0 || p - uniq[uniq.length - 1] > 1e-3) uniq.push(p);
        }
        for (let k = 0; k < uniq.length - 1; k++) {
          const p0 = uniq[k];
          const p1 = uniq[k + 1];
          if (p1 - p0 < 0.05) continue;
          const mid = (p0 + p1) / 2;
          const hit = abuts.find((ab) => mid >= ab.s0 - 1e-3 && mid <= ab.s1 + 1e-3);
          if (hit && p1 - p0 >= 0.35) {
            if (r.type === 'open_terrace') {
              pushTerraceBridge(re.side, re.orientation, bs.pos, p0, p1, r, hit.ft);
            } else {
              pushExtSeg(re.side, re.orientation, bs.pos, p0, p1, r.id, hit.ft.id);
            }
          } else if (!hit && p1 - p0 >= 0.15) {
            pushExtSeg(re.side, re.orientation, bs.pos, p0, p1, r.id);
          }
        }
      }
    }
  }

  // 2. Internal shared partition walls between adjacent rooms (including flush 0-gap open_terrace edges)
  const addPartitionWall = (orientation, room1, room2, wallPos, ov, zeroGapTerrace = false) => {
    if (zeroGapTerrace) {
      internalWalls.push(orientation === 'v' ? {
        id: `int_${wallSeq++}`,
        kind: 'internal',
        isZeroGap: true,
        orientation: 'v',
        roomA: room1.id,
        roomB: room2.id,
        sideA: 'east',
        sideB: 'west',
        x0: roundFt(wallPos, 3),
        x1: roundFt(wallPos, 3),
        y0: roundFt(ov[0], 3),
        y1: roundFt(ov[1], 3),
        length: roundFt(ov[1] - ov[0], 3),
        thickness: 0,
      } : {
        id: `int_${wallSeq++}`,
        kind: 'internal',
        isZeroGap: true,
        orientation: 'h',
        roomA: room1.id,
        roomB: room2.id,
        sideA: 'south',
        sideB: 'north',
        x0: roundFt(ov[0], 3),
        x1: roundFt(ov[1], 3),
        y0: roundFt(wallPos, 3),
        y1: roundFt(wallPos, 3),
        length: roundFt(ov[1] - ov[0], 3),
        thickness: 0,
      });
      return;
    }
    internalWalls.push(orientation === 'v' ? {
      id: `int_${wallSeq++}`,
      kind: 'internal',
      orientation: 'v',
      roomA: room1.id,
      roomB: room2.id,
      sideA: 'east',
      sideB: 'west',
      x0: roundFt(wallPos, 3),
      x1: roundFt(wallPos + INT_WALL, 3),
      y0: roundFt(ov[0], 3),
      y1: roundFt(ov[1], 3),
      length: roundFt(ov[1] - ov[0], 3),
      thickness: INT_WALL,
    } : {
      id: `int_${wallSeq++}`,
      kind: 'internal',
      orientation: 'h',
      roomA: room1.id,
      roomB: room2.id,
      sideA: 'south',
      sideB: 'north',
      x0: roundFt(ov[0], 3),
      x1: roundFt(ov[1], 3),
      y0: roundFt(wallPos, 3),
      y1: roundFt(wallPos + INT_WALL, 3),
      length: roundFt(ov[1] - ov[0], 3),
      thickness: INT_WALL,
    });
  };
  const matchGap = (gap, hasTerrace) =>
    Math.abs(gap - INT_WALL) <= WALL_TOL || (hasTerrace && gap >= -WALL_TOL && gap <= INT_WALL + WALL_TOL);
  const terraceFlushPos = (edge1, room1, room2, gap) => {
    if (Math.abs(gap - INT_WALL) <= WALL_TOL) return edge1;
    // Place boundary wall inside the open_terrace side so enclosed room interior stays clear
    if (room1.type === 'open_terrace' && room2.type !== 'open_terrace') return edge1 - INT_WALL;
    return edge1;
  };

  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      const a = rooms[i];
      const b = rooms[j];
      const hasTerrace = a.type === 'open_terrace' || b.type === 'open_terrace';
      const bothTerrace = a.type === 'open_terrace' && b.type === 'open_terrace';

      // Horizontal adjacency: a left of b, or b left of a
      const gapAB_x = b.x - (a.x + a.w);
      const gapBA_x = a.x - (b.x + b.w);
      if (matchGap(gapAB_x, hasTerrace) || matchGap(gapBA_x, hasTerrace)) {
        const ov = intervalOverlap(a.y, a.y + a.h, b.y, b.y + b.h);
        if (ov && ov[1] - ov[0] >= 0.4) {
          const aLeft = matchGap(gapAB_x, hasTerrace);
          const leftRoom = aLeft ? a : b;
          const rightRoom = aLeft ? b : a;
          const gap = aLeft ? gapAB_x : gapBA_x;
          const isZero = bothTerrace && Math.abs(gap) <= WALL_TOL;
          addPartitionWall('v', leftRoom, rightRoom, terraceFlushPos(leftRoom.x + leftRoom.w, leftRoom, rightRoom, gap), ov, isZero);
        }
      }

      // Vertical adjacency: a above b, or b above a
      const gapAB_y = b.y - (a.y + a.h);
      const gapBA_y = a.y - (b.y + b.h);
      if (matchGap(gapAB_y, hasTerrace) || matchGap(gapBA_y, hasTerrace)) {
        const ov = intervalOverlap(a.x, a.x + a.w, b.x, b.x + b.w);
        if (ov && ov[1] - ov[0] >= 0.4) {
          const aTop = matchGap(gapAB_y, hasTerrace);
          const topRoom = aTop ? a : b;
          const botRoom = aTop ? b : a;
          const gap = aTop ? gapAB_y : gapBA_y;
          const isZero = bothTerrace && Math.abs(gap) <= WALL_TOL;
          addPartitionWall('h', topRoom, botRoom, terraceFlushPos(topRoom.y + topRoom.h, topRoom, botRoom, gap), ov, isZero);
        }
      }
    }
  }

  // 3. Drop short open_terrace exterior wall stubs whose outward face is directly
  //    covered by another open_terrace bay or terrace bridge (e.g. concave L-corners inside a unified deck).
  const roomsById = new Map(rooms.map((r) => [r.id, r]));
  const terraceFaces = [
    ...rooms.filter((r) => r.type === 'open_terrace').map((r) => ({ x0: r.x, x1: r.x + r.w, y0: r.y, y1: r.y + r.h })),
    ...internalWalls.filter((w) => w.isTerraceBridge).map((w) => ({ x0: w.x0, x1: w.x1, y0: w.y0, y1: w.y1 })),
  ];
  const filteredExternalWalls = externalWalls.filter((ew) => {
    const rm = roomsById.get(ew.roomId);
    if (!rm || rm.type !== 'open_terrace' || ew.length > 1.25) return true;
    const extT = ew.thickness || WALL_CONFIG.external;
    const isH = ew.orientation === 'h';
    const outCoord = isH
      ? (ew.side === 'north' ? ew.y0 - extT : ew.y0 + extT)
      : (ew.side === 'west' ? ew.x0 - extT : ew.x0 + extT);
    let rem = [[isH ? ew.x0 : ew.y0, isH ? ew.x1 : ew.y1]];
    for (const tf of terraceFaces) {
      const touch = isH
        ? (ew.side === 'north' ? Math.abs(tf.y1 - outCoord) <= 0.12 : Math.abs(tf.y0 - outCoord) <= 0.12)
        : (ew.side === 'west' ? Math.abs(tf.x1 - outCoord) <= 0.12 : Math.abs(tf.x0 - outCoord) <= 0.12);
      if (!touch) continue;
      const cut = isH ? [tf.x0, tf.x1] : [tf.y0, tf.y1];
      rem = rem.flatMap((seg) => subtractInterval(seg, cut));
      if (rem.length === 0) return false;
    }
    return rem.some(([a, b]) => b - a >= 0.08);
  });

  return { externalWalls: filteredExternalWalls, internalWalls };
}

/**
 * Determine whether two room objects are allowed to share a door/opening,
 * and what opening type & width should be used.
 */
function classifyConnection(roomA, roomB, isUpperFloor = false) {
  const pair = [roomA.type, roomB.type];
  const has = (t) => pair.includes(t);

  // Allow seamless merging of same-room extension wings (e.g. Living Hall wrapping NE Pooja,
  // or Dining/Lounge extension bays) with zero partition wall visually!
  if (roomA.mergeGroup && roomB.mergeGroup && roomA.mergeGroup === roomB.mergeGroup) {
    return { kind: 'open_arch', width: Math.max(3.0, Math.min(roomA.w, roomB.w) - 0.25), swingInto: null, priority: 100 };
  }

  // Never connect open shaft to interior rooms as doorway
  if (has('shaft')) return null;

  // Attached bath connects ONLY to its designated bedroom
  if (has('attached_bath')) {
    const bath = roomA.type === 'attached_bath' ? roomA : roomB;
    const other = bath === roomA ? roomB : roomA;
    if (bath.attachedTo === other.id) {
      return { kind: 'door', width: ENTRANCE_CONFIG.bathDoorWidthFt, swingInto: bath.id, priority: 100 };
    }
    return null;
  }

  // Common bath: ONLY from common passage/foyer/living/family_lounge (NEVER bedroom, kitchen, dining, pooja!)
  if (has('common_bath')) {
    const other = roomA.type === 'common_bath' ? roomB : roomA;
    if (other.type === 'passage') {
      return { kind: 'door', width: ENTRANCE_CONFIG.bathDoorWidthFt, swingInto: roomA.type === 'common_bath' ? roomA.id : roomB.id, priority: 95 };
    }
    if (other.type === 'family_lounge' || other.type === 'foyer') {
      return { kind: 'door', width: ENTRANCE_CONFIG.bathDoorWidthFt, swingInto: roomA.type === 'common_bath' ? roomA.id : roomB.id, priority: 85 };
    }
    if (other.type === 'living') {
      // Last resort only if no passage exists adjacent to common bath
      return { kind: 'door', width: ENTRANCE_CONFIG.bathDoorWidthFt, swingInto: roomA.type === 'common_bath' ? roomA.id : roomB.id, priority: 40 };
    }
    return null;
  }

  // Pooja room: ONLY from living, foyer, passage, or dining-free common space (never kitchen/bath/bedroom)
  if (has('pooja')) {
    const pooja = roomA.type === 'pooja' ? roomA : roomB;
    const other = pooja === roomA ? roomB : roomA;
    if (['foyer', 'living', 'passage', 'family_lounge'].includes(other.type)) {
      return { kind: 'door', width: ENTRANCE_CONFIG.poojaDoorWidthFt, swingInto: pooja.id, priority: 90 };
    }
    if (other.type === 'drawing') {
      return { kind: 'door', width: ENTRANCE_CONFIG.poojaDoorWidthFt, swingInto: pooja.id, priority: 55 };
    }
    if (other.type === 'dining') {
      return { kind: 'door', width: ENTRANCE_CONFIG.poojaDoorWidthFt, swingInto: pooja.id, priority: 45 };
    }
    return null;
  }

  // Kitchen: primarily connects to dining (and utility if present)
  if (has('kitchen')) {
    const other = roomA.type === 'kitchen' ? roomB : roomA;
    if (other.type === 'dining') {
      return { kind: 'open_arch', width: Math.max(ENTRANCE_CONFIG.kitchenDoorWidthFt, 3.25), swingInto: null, priority: 98 };
    }
    if (other.type === 'utility') {
      return { kind: 'door', width: ENTRANCE_CONFIG.utilityDoorWidthFt, swingInto: other.id, priority: 92 };
    }
    if (other.type === 'living' && (roomA.openToHall || roomB.openToHall)) {
      return { kind: 'open_arch', width: Math.max(ENTRANCE_CONFIG.kitchenDoorWidthFt, 3.25), swingInto: null, priority: 98 };
    }
    if (other.type === 'passage' || other.type === 'living') {
      return { kind: 'door', width: ENTRANCE_CONFIG.kitchenDoorWidthFt, swingInto: roomA.type === 'kitchen' ? roomA.id : roomB.id, priority: 50 };
    }
    return null;
  }

  // Utility connects to kitchen, dining, or passage
  if (has('utility')) {
    const util = roomA.type === 'utility' ? roomA : roomB;
    const other = util === roomA ? roomB : roomA;
    if (other.type === 'passage' || other.type === 'dining') {
      return { kind: 'door', width: ENTRANCE_CONFIG.utilityDoorWidthFt, swingInto: util.id, priority: 60 };
    }
    // The hall is only used where a compact dining no longer reaches the utility.
    if (other.type === 'living' && /_wing_d\d$/.test(other.id)) {
      return { kind: 'door', width: ENTRANCE_CONFIG.utilityDoorWidthFt, swingInto: util.id, priority: 40 };
    }
    return null;
  }

  // Open terrace on upper floors connects seamlessly to adjacent terrace (open deck, zero wall!),
  // and connects via an honest balcony/terrace door (`isTerraceDoor: true`) to Family Lounge / Passage.
  if (has('open_terrace')) {
    if (roomA.type === 'open_terrace' && roomB.type === 'open_terrace') {
      return { kind: 'open_arch', width: 3.5, swingInto: null, priority: 100, isTerraceSeam: true };
    }
    const other = roomA.type === 'open_terrace' ? roomB : roomA;
    if (other.type === 'family_lounge' || other.type === 'passage') {
      return { kind: 'door', width: 3.25, swingInto: other.id, priority: 95, isTerraceDoor: true };
    }
    if (other.type === 'staircase') {
      return { kind: 'door', width: 3.0, swingInto: roomA.type === 'open_terrace' ? roomA.id : roomB.id, priority: 55, isTerraceDoor: true };
    }
    if (other.isBedroom) {
      return { kind: 'door', width: 2.75, swingInto: other.id, priority: 40, isTerraceDoor: true };
    }
    return null;
  }

  // Staircase connects to common circulation (foyer, living, passage, family_lounge, dining)
  if (has('staircase')) {
    const other = roomA.type === 'staircase' ? roomB : roomA;
    if (['foyer', 'family_lounge', 'passage', 'living'].includes(other.type)) {
      return { kind: 'open_arch', width: 3.25, swingInto: null, priority: isUpperFloor && other.type === 'family_lounge' ? 100 : 90 };
    }
    if (other.type === 'dining') {
      return { kind: 'open_arch', width: 3.0, swingInto: null, priority: 60 };
    }
    return null;
  }

  // Drawing room connects freely to living, passage, dining, and pooja (when it acts as entrance reception room)
  if (has('drawing')) {
    const draw = roomA.type === 'drawing' ? roomA : roomB;
    const other = draw === roomA ? roomB : roomA;
    if (other.type === 'living') {
      return { kind: 'open_arch', width: 4.0, swingInto: null, priority: 98 };
    }
    if (other.type === 'passage') {
      return { kind: 'open_arch', width: 3.25, swingInto: null, priority: 92 };
    }
    if (other.type === 'dining') {
      return { kind: 'open_arch', width: 3.5, swingInto: null, priority: 75 };
    }
    if (other.type === 'pooja') {
      return { kind: 'door', width: ENTRANCE_CONFIG.poojaDoorWidthFt, swingInto: other.id, priority: 80 };
    }
    return null;
  }

  // Public circulation links
  if (has('foyer') && has('living')) return { kind: 'open_arch', width: 4.5, swingInto: null, priority: 100 };
  if (has('foyer') && has('drawing')) return { kind: 'door', width: 3.0, swingInto: roomA.type === 'drawing' ? roomA.id : roomB.id, priority: 95 };
  if (has('foyer') && has('passage')) return { kind: 'open_arch', width: 3.0, swingInto: null, priority: 90 };
  if (has('foyer') && has('dining')) return { kind: 'open_arch', width: 3.5, swingInto: null, priority: 70 };
  if (has('living') && has('dining')) return { kind: 'open_arch', width: 7.5, swingInto: null, priority: 100 };
  if (has('living') && has('drawing')) return { kind: 'door', width: 3.25, swingInto: roomA.type === 'drawing' ? roomA.id : roomB.id, priority: 85 };
  if (has('living') && has('passage')) return { kind: 'open_arch', width: 3.0, swingInto: null, priority: 98 };
  if (has('dining') && has('passage')) return { kind: 'open_arch', width: 3.0, swingInto: null, priority: 92 };
  if (has('passage') && roomA.type === 'passage' && roomB.type === 'passage') {
    return { kind: 'open_arch', width: 3.0, swingInto: null, priority: 100 };
  }
  if (has('family_lounge') && has('passage')) return { kind: 'open_arch', width: 3.0, swingInto: null, priority: 98 };

  // Bedrooms (including seamless merged bedroom entry alcoves!) connect to passage, living, dining, family_lounge
  // (NEVER another bedroom or kitchen/bath)
  const isBedLike = (rm) => rm.isBedroom || (rm.isExtension && ['master_bedroom', 'other_bedroom'].includes(rm.type));
  if (isBedLike(roomA) || isBedLike(roomB)) {
    if (isBedLike(roomA) && isBedLike(roomB)) return null;
    const bed = isBedLike(roomA) ? roomA : roomB;
    const other = bed === roomA ? roomB : roomA;
    if (other.type === 'passage') {
      return { kind: 'door', width: ENTRANCE_CONFIG.internalDoorWidthFt, swingInto: bed.id, priority: 96 };
    }
    if (other.type === 'family_lounge') {
      return { kind: 'door', width: ENTRANCE_CONFIG.internalDoorWidthFt, swingInto: bed.id, priority: 94 };
    }
    if (other.type === 'living') {
      return { kind: 'door', width: ENTRANCE_CONFIG.internalDoorWidthFt, swingInto: bed.id, priority: bed.isExtension ? 86 : 72 };
    }
    if (other.type === 'dining') {
      if (bed.isExtension) return null; // never use a bedroom entry alcove as a pass-through to Dining!
      return { kind: 'door', width: ENTRANCE_CONFIG.internalDoorWidthFt, swingInto: bed.id, priority: 62 };
    }
    return null;
  }

  return null;
}

/**
 * Create a door/open_arch opening object anchored on a wall segment.
 */
export function buildOpeningOnWall(id, wall, kind, desiredWidth, swingIntoId, roomsById, offsetPref = 'center', minOpenArchWidth = 2.4, targetCoord = null) {
  let minMargin = kind === 'open_arch' ? 0.125 : ENTRANCE_CONFIG.doorHingeMarginFt;
  let maxWidth = wall.length - 2 * minMargin;
  const minRequired = kind === 'open_arch' ? minOpenArchWidth : 2.1;
  if (kind !== 'open_arch' && maxWidth < minRequired && wall.length >= 2.3) {
    minMargin = 0.15;
    maxWidth = wall.length - 2 * minMargin;
  }
  if (maxWidth < (kind === 'open_arch' ? minOpenArchWidth : 2.0)) {
    return null;
  }
  const width = roundFt(Math.min(desiredWidth, maxWidth), 3);
  let pos;
  if (offsetPref === 'aligned' && Number.isFinite(targetCoord)) {
    const startCoord = wall.orientation === 'h' ? wall.x0 : wall.y0;
    pos = clamp(targetCoord - startCoord - width / 2, minMargin, Math.max(minMargin, wall.length - width - minMargin));
  } else if (offsetPref === 'start') {
    pos = minMargin;
  } else if (offsetPref === 'end') {
    pos = wall.length - width - minMargin;
  } else {
    pos = (wall.length - width) / 2;
  }

  if (wall.orientation === 'v') {
    const yStart = roundFt(wall.y0 + pos, 3);
    const yEnd = roundFt(yStart + width, 3);
    const swingRoom = swingIntoId ? roomsById.get(swingIntoId) : null;
    let swingDir = null;
    let swingRect = null;
    if (kind === 'door' && swingRoom) {
      const intoEast = swingRoom.x >= wall.x1 - 0.1;
      swingDir = intoEast ? 'east' : 'west';
      const swDepth = Math.min(width, swingRoom.w - 0.2);
      swingRect = intoEast
        ? { x: wall.x1, y: yStart, w: swDepth, h: width }
        : { x: wall.x0 - swDepth, y: yStart, w: swDepth, h: width };
    }
    return {
      id,
      wallId: wall.id,
      kind,
      orientation: 'v',
      roomA: wall.roomA,
      roomB: wall.roomB,
      x: wall.x0,
      y: yStart,
      xEnd: wall.x1,
      yEnd,
      width,
      swingInto: swingIntoId,
      swingDir,
      swingRect,
      hinge: 'start',
    };
  }

  // Horizontal wall
  const xStart = roundFt(wall.x0 + pos, 3);
  const xEnd = roundFt(xStart + width, 3);
  const swingRoom = swingIntoId ? roomsById.get(swingIntoId) : null;
  let swingDir = null;
  let swingRect = null;
  if (kind === 'door' && swingRoom) {
    const intoSouth = swingRoom.y >= wall.y1 - 0.1;
    swingDir = intoSouth ? 'south' : 'north';
    const swDepth = Math.min(width, swingRoom.h - 0.2);
    swingRect = intoSouth
      ? { x: xStart, y: wall.y1, w: width, h: swDepth }
      : { x: xStart, y: wall.y0 - swDepth, w: width, h: swDepth };
  }
  return {
    id,
    wallId: wall.id,
    kind,
    orientation: 'h',
    roomA: wall.roomA,
    roomB: wall.roomB,
    x: xStart,
    y: wall.y0,
    xEnd,
    yEnd: wall.y1,
    width,
    swingInto: swingIntoId,
    swingDir,
    swingRect,
    hinge: 'start',
  };
}

/**
 * Place the main entrance door on the road-facing external wall of the entry room.
 */
export function placeMainEntranceDoor(rooms, externalWalls, plotGeom, preferredRoomIds = [], externalStair = null, parking = null, preferredEntrySide = null) {
  const entrySide = preferredEntrySide || plotGeom.facing;
  const isSideEntry = entrySide !== plotGeom.facing;
  const roomsById = new Map(rooms.map((r) => [r.id, r]));
  const blocked = externalStair?.sharedEdge?.side === entrySide ? externalStair.sharedEdge : null;
  const vehicles = parking?.vehicles || [];

  // Clip front external walls to exclude the span occluded by the external staircase
  function freeSubwall(w) {
    if (!blocked) return w;
    const w0 = w.orientation === 'h' ? w.x0 : w.y0;
    const w1 = w.orientation === 'h' ? w.x1 : w.y1;
    const b0 = blocked.start - 0.15;
    const b1 = blocked.end + 0.15;
    if (b1 <= w0 || b0 >= w1) return w;
    const leftLen = b0 - w0;
    const rightLen = w1 - b1;
    if (Math.max(leftLen, rightLen) < 3.15) return null;
    if (leftLen >= rightLen) {
      return w.orientation === 'h'
        ? { ...w, x1: roundFt(b0, 3), length: roundFt(leftLen, 3) }
        : { ...w, y1: roundFt(b0, 3), length: roundFt(leftLen, 3) };
    }
    return w.orientation === 'h'
      ? { ...w, x0: roundFt(b1, 3), length: roundFt(rightLen, 3) }
      : { ...w, y0: roundFt(b1, 3), length: roundFt(rightLen, 3) };
  }

  // Candidate external walls strictly on the designated entry side, unobstructed by external stair
  const frontWalls = externalWalls
    .filter((w) => w.side === entrySide && w.length >= 3.0)
    .map(freeSubwall)
    .filter((w) => w && w.length >= 3.15);
  const allowedEntryTypes = ['drawing', 'living', 'foyer'];

  // Score candidate front walls: prefer designated room (Drawing when enabled, else Living!)
  const hasDrawingRoom = rooms.some((r) => r.type === 'drawing');
  const scored = frontWalls
    .map((w) => {
      const r = roomsById.get(w.roomId);
      if (!r || !allowedEntryTypes.includes(r.type)) return null;
      let score = 0;
      if (preferredRoomIds.includes(r.id)) score += 100;
      if (hasDrawingRoom && r.type === 'drawing') score += 60;
      else if (r.type === 'living') score += 50;
      else if (r.type === 'foyer') score += 35;
      else if (r.type === 'drawing') score += 20;
      score += Math.min(w.length, 15);
      return { wall: w, room: r, score };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return null;

  const chosen = scored[0];
  const w = chosen.wall;
  const edgeMargin = w.length < 3.25 ? 0.15 : 0.25;
  const doorW = roundFt(Math.min(ENTRANCE_CONFIG.mainDoorWidthFt, Math.max(2.75, w.length - 2 * edgeMargin)), 3);
  const maxPos = Math.max(edgeMargin, w.length - doorW - edgeMargin);
  const span = Math.max(0, w.length - doorW);
  const candidatePositions = [
    chosen.room.entryAtStart ? edgeMargin : span / 2,
    edgeMargin,
    maxPos,
    clamp(span * 0.25, edgeMargin, maxPos),
    clamp(span * 0.75, edgeMargin, maxPos),
    clamp(span * 0.125, edgeMargin, maxPos),
    clamp(span * 0.875, edgeMargin, maxPos),
  ];

  // Pick door offset along wall that does NOT collide with parked vehicles!
  const buildMainAtPos = (pos) => {
    if (w.orientation === 'h') {
      const xStart = roundFt(w.x0 + pos, 3);
      const intoSouth = entrySide === 'north';
      const yWallOuter = intoSouth ? w.y0 - WALL_CONFIG.external : w.y0;
      const yWallInner = w.y0;
      const swingRect = intoSouth
        ? { x: xStart, y: yWallInner, w: doorW, h: Math.min(doorW, chosen.room.h - 0.2) }
        : { x: xStart, y: yWallInner - Math.min(doorW, chosen.room.h - 0.2), w: doorW, h: Math.min(doorW, chosen.room.h - 0.2) };
      const exteriorApproachRect = intoSouth
        ? { x: xStart - 0.25, y: yWallOuter - 2.5, w: doorW + 0.5, h: 2.5 }
        : { x: xStart - 0.25, y: yWallOuter + WALL_CONFIG.external, w: doorW + 0.5, h: 2.5 };
      return {
        id: 'door_main', isMainEntrance: true, isSideEntry, wallId: w.id, kind: 'main_door', side: entrySide,
        orientation: 'h', roomA: chosen.room.id, roomB: null,
        x: xStart, y: yWallOuter, xEnd: roundFt(xStart + doorW, 3), yEnd: roundFt(yWallOuter + WALL_CONFIG.external, 3),
        width: doorW, swingInto: chosen.room.id, swingDir: intoSouth ? 'south' : 'north',
        swingRect, exteriorApproachRect, hinge: 'start',
      };
    }
    const yStart = roundFt(w.y0 + pos, 3);
    const intoEast = entrySide === 'west';
    const xWallOuter = intoEast ? w.x0 - WALL_CONFIG.external : w.x0;
    const xWallInner = w.x0;
    const swingRect = intoEast
      ? { x: xWallInner, y: yStart, w: Math.min(doorW, chosen.room.w - 0.2), h: doorW }
      : { x: xWallInner - Math.min(doorW, chosen.room.w - 0.2), y: yStart, w: Math.min(doorW, chosen.room.w - 0.2), h: doorW };
    const exteriorApproachRect = intoEast
      ? { x: xWallOuter - 2.5, y: yStart - 0.25, w: 2.5, h: doorW + 0.5 }
      : { x: xWallOuter + WALL_CONFIG.external, y: yStart - 0.25, w: 2.5, h: doorW + 0.5 };
    return {
      id: 'door_main', isMainEntrance: true, isSideEntry, wallId: w.id, kind: 'main_door', side: entrySide,
      orientation: 'v', roomA: chosen.room.id, roomB: null,
      x: xWallOuter, y: yStart, xEnd: roundFt(xWallOuter + WALL_CONFIG.external, 3), yEnd: roundFt(yStart + doorW, 3),
      width: doorW, swingInto: chosen.room.id, swingDir: intoEast ? 'east' : 'west',
      swingRect, exteriorApproachRect, hinge: 'start',
    };
  };

  let bestCand = null;
  let bestOv = Infinity;
  for (const pos of candidatePositions) {
    const d = buildMainAtPos(pos);
    const maxOv = vehicles.reduce((mx, v) => Math.max(mx, rectsOverlapArea(d.exteriorApproachRect, v)), 0);
    if (maxOv <= 0.2) return d;
    if (maxOv < bestOv) {
      bestOv = maxOv;
      bestCand = d;
    }
  }
  return bestCand || buildMainAtPos(candidatePositions[0]);
}

/**
 * Generate walls, doors/openings, main entrance, and connectivity graph for one floor.
 */
export function buildFloorConnectivity(floorPlan, plotGeom, options = {}) {
  const isUpperFloor = floorPlan.floorIndex > 0;
  const externalStair = options.externalStair || null;
  const rooms = floorPlan.rooms;
  const roomsById = new Map(rooms.map((r) => [r.id, r]));

  const upperMeta = isUpperFloor ? (plotGeom.upperFloorMeta || null) : null;
  const envInner = upperMeta?.upperInnerRect || plotGeom.innerRect;
  const wingInner = upperMeta ? (upperMeta.upperWingInnerRect || null) : (plotGeom.frontWingInnerRect || null);
  const { externalWalls, internalWalls } = extractFloorWalls(rooms, envInner, wingInner);

  // If an upper floor room extended on zeroLotSide next to an unextended corner/stair, seal the exposed short step wall!
  if (upperMeta?.zeroLotSide && upperMeta.zeroLotShiftFt > 0.05) {
    const zSide = upperMeta.zeroLotSide;
    const zShift = upperMeta.zeroLotShiftFt;
    const isH = zSide === 'north' || zSide === 'south';
    const perpSides = isH ? ['west', 'east'] : ['north', 'south'];
    const coveredByWall = (orient, pos, s0, s1) => {
      for (const ew of externalWalls) {
        if (ew.orientation !== orient) continue;
        const ewPos = orient === 'h' ? ew.y0 : ew.x0;
        if (Math.abs(ewPos - pos) > 0.15) continue;
        const ov = intervalOverlap(s0, s1, orient === 'h' ? ew.x0 : ew.y0, orient === 'h' ? ew.x1 : ew.y1);
        if (ov && ov[1] - ov[0] >= (s1 - s0) * 0.65) return true;
      }
      for (const iw of internalWalls) {
        if (iw.orientation !== orient) continue;
        const iwMin = orient === 'h' ? iw.y0 : iw.x0;
        const iwMax = orient === 'h' ? iw.y1 : iw.x1;
        if (pos < iwMin - 0.15 || pos > iwMax + 0.15) continue;
        const ov = intervalOverlap(s0, s1, orient === 'h' ? iw.x0 : iw.y0, orient === 'h' ? iw.x1 : iw.y1);
        if (ov && ov[1] - ov[0] >= (s1 - s0) * 0.65) return true;
      }
      return false;
    };
    let stepSeq = 1;
    for (const r of rooms) {
      if (!r.extendedZeroLot || r.isFrontSlabTerrace) continue;
      for (const ps of perpSides) {
        const orient = isH ? 'v' : 'h';
        const pos = ps === 'west' ? r.x : ps === 'east' ? r.x + r.w : ps === 'north' ? r.y : r.y + r.h;
        const s0 = zSide === 'south' ? roundFt(r.y + r.h - zShift, 3)
          : zSide === 'north' ? r.y
          : zSide === 'east' ? roundFt(r.x + r.w - zShift, 3)
          : r.x;
        const s1 = roundFt(s0 + zShift, 3);
        if (coveredByWall(orient, pos, s0, s1)) continue;
        externalWalls.push({
          id: `ext_step_${stepSeq++}`,
          kind: 'external',
          orientation: orient,
          side: ps,
          roomId: r.id,
          x0: orient === 'h' ? s0 : pos,
          x1: orient === 'h' ? s1 : pos,
          y0: orient === 'h' ? pos : s0,
          y1: orient === 'h' ? pos : s1,
          length: zShift,
          thickness: WALL_CONFIG.external,
        });
      }
    }
  }
  const doors = [];
  let doorSeq = 1;

  // Main entrance on ground floor; upper-floor exterior door connecting directly to External Staircase!
  let mainEntrance = null;
  let upperStairDoor = null;
  let frontEntryDoor = null;
  let rearDoor = null;
  const groundMain = isUpperFloor
    ? (options.groundMainEntrance || groundMainByPlotGeom.get(plotGeom) || null)
    : null;
  const groundMid = groundMain
    ? (groundMain.orientation === 'h' ? (groundMain.x + groundMain.xEnd) / 2 : (groundMain.y + groundMain.yEnd) / 2)
    : null;
  if (!isUpperFloor) {
    mainEntrance = placeMainEntranceDoor(rooms, externalWalls, plotGeom, options.preferredEntryRoomIds || [], externalStair, options.parking || null, options.preferredEntrySide || null);
    if (mainEntrance) {
      doors.push(mainEntrance);
      if (plotGeom && typeof plotGeom === 'object') {
        groundMainByPlotGeom.set(plotGeom, mainEntrance);
      }
    }
    // Option 1 (3–5 ft) & Option 3 (<= 9 ft): real Back Door to rear yard (NEVER from Kitchen, Bath, or Pooja!)
    if (plotGeom.setbacks.rear >= 2.95) {
      rearDoor = placeRearBackDoor(rooms, externalWalls, plotGeom, externalStair);
      if (rearDoor) doors.push(rearDoor);
    }
  } else if (externalStair?.sharedEdge) {
    upperStairDoor = placeUpperStairAccessDoor(rooms, externalWalls, externalStair);
    if (upperStairDoor) {
      doors.push(upperStairDoor);
    }
  }

function buildTerraceComponentMap(rooms, internalWalls) {
  const tIds = rooms.filter((r) => r.type === 'open_terrace').map((r) => r.id);
  const tSet = new Set(tIds);
  const parent = new Map(tIds.map((id) => [id, id]));
  const find = (x) => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  for (const w of internalWalls) {
    // Two terraces that only touch at a corner are not one: nobody can walk through so narrow a gap.
    if (tSet.has(w.roomA) && tSet.has(w.roomB) && w.length >= 2) {
      const ra = find(w.roomA);
      const rb = find(w.roomB);
      if (ra !== rb) parent.set(rb, ra);
    }
  }
  const compMap = new Map();
  for (const id of tIds) compMap.set(id, find(id));
  return compMap;
}

  const isHub = (t) => ['foyer', 'living', 'dining', 'passage', 'family_lounge', 'staircase'].includes(t);
  const wallNearOwnBath = (wall, bedRoom) => {
    if (!bedRoom || !bedRoom.isBedroom || wall.length < 2.95) return false;
    const ab = rooms.find((rm) => rm.type === 'attached_bath' && rm.attachedTo === bedRoom.id);
    if (!ab) return false;
    const gx = Math.max(ab.x - wall.x1, wall.x0 - (ab.x + ab.w), 0);
    const gy = Math.max(ab.y - wall.y1, wall.y0 - (ab.y + ab.h), 0);
    return Math.hypot(gx, gy) <= 0.65;
  };

  // Group candidate internal connections sorted by architectural priority
  const terraceCompMap = buildTerraceComponentMap(rooms, internalWalls);
  const connectedTerraceComps = new Set();

  // First pass: track public entrance degree separately from attached-bath degree
  // so a bedroom with an attached bath ALWAYS still gets its main entrance door!
  const placedRoomDegree = new Map(rooms.map((r) => [r.id, 0]));
  const placedPublicDegree = new Map(rooms.map((r) => [r.id, 0]));
  const doorPairs = new Set();
  const roomPrimaryConnected = new Set();

  // On F1 when EXT. STAIR arrives onto Front Open Terrace, place aligned F1 ENTRY across the
  // 0.75 ft front external wall between Front Open Terrace and Family Lounge / Passage!
  if (isUpperFloor && upperStairDoor && roomsById.get(upperStairDoor.roomA)?.type === 'open_terrace') {
    frontEntryDoor = placeFrontTerraceHouseEntryDoor(
      externalWalls,
      roomsById,
      groundMain,
      terraceCompMap,
      upperStairDoor
    );
    if (frontEntryDoor) {
      doors.push(frontEntryDoor);
      const pairKey = [frontEntryDoor.roomA, frontEntryDoor.roomB].sort().join('|');
      doorPairs.add(pairKey);
      placedRoomDegree.set(frontEntryDoor.roomA, (placedRoomDegree.get(frontEntryDoor.roomA) || 0) + 1);
      placedRoomDegree.set(frontEntryDoor.roomB, (placedRoomDegree.get(frontEntryDoor.roomB) || 0) + 1);
      placedPublicDegree.set(frontEntryDoor.roomA, (placedPublicDegree.get(frontEntryDoor.roomA) || 0) + 1);
      placedPublicDegree.set(frontEntryDoor.roomB, (placedPublicDegree.get(frontEntryDoor.roomB) || 0) + 1);
      roomPrimaryConnected.add(frontEntryDoor.roomA);
      roomPrimaryConnected.add(frontEntryDoor.roomB);
      const compId = terraceCompMap.get(frontEntryDoor.roomB);
      if (compId) connectedTerraceComps.add(compId);
    }
  }

  const candidates = [];
  for (const wall of internalWalls) {
    const a = roomsById.get(wall.roomA);
    const b = roomsById.get(wall.roomB);
    if (!a || !b) continue;
    const cls = classifyConnection(a, b, isUpperFloor);
    if (!cls) continue;
    const isBedHub = (a.isBedroom && isHub(b.type)) || (b.isBedroom && isHub(a.type));
    const nearBathBonus = (isBedHub && (wallNearOwnBath(wall, a) || wallNearOwnBath(wall, b))) ? 25 : 0;
    candidates.push({ wall, a, b, ...cls, priority: cls.priority + nearBathBonus });
  }
  candidates.sort((c1, c2) => c2.priority - c1.priority);

  // Prefer connecting contiguous terrace decks from primary rooms/lounges (and aligned with Ground ENTRY!)
  // before smaller wings/strips
  const terAlignDist = (cand) => {
    if (!groundMain || !Number.isFinite(groundMid)) return 0;
    const w = cand.wall;
    if (w.orientation !== groundMain.orientation) return 1000;
    const s0 = w.orientation === 'h' ? w.x0 : w.y0;
    const s1 = w.orientation === 'h' ? w.x1 : w.y1;
    return groundMid < s0 ? s0 - groundMid : groundMid > s1 ? groundMid - s1 : 0;
  };
  candidates.sort((c1, c2) => {
    if (c2.priority !== c1.priority) return c2.priority - c1.priority;
    const c1Ter = (c1.a.type === 'open_terrace') !== (c1.b.type === 'open_terrace');
    const c2Ter = (c2.a.type === 'open_terrace') !== (c2.b.type === 'open_terrace');
    if (c1Ter && c2Ter) {
      if (groundMain && Number.isFinite(groundMid)) {
        const d1 = terAlignDist(c1);
        const d2 = terAlignDist(c2);
        if (Math.abs(d1 - d2) > 0.5) return d1 - d2;
      }
      const c1Main = (!c1.a.isExtension && c1.a.type !== 'open_terrace') || (!c1.b.isExtension && c1.b.type !== 'open_terrace') ? 1 : 0;
      const c2Main = (!c2.a.isExtension && c2.a.type !== 'open_terrace') || (!c2.b.isExtension && c2.b.type !== 'open_terrace') ? 1 : 0;
      if (c2Main !== c1Main) return c2Main - c1Main;
      return c2.wall.length - c1.wall.length;
    }
    return 0;
  });

  for (const cand of candidates) {
    const pairKey = [cand.a.id, cand.b.id].sort().join('|');
    if (doorPairs.has(pairKey)) continue;

    const aDeg = placedRoomDegree.get(cand.a.id) || 0;
    const bDeg = placedRoomDegree.get(cand.b.id) || 0;
    const aPubDeg = placedPublicDegree.get(cand.a.id) || 0;
    const bPubDeg = placedPublicDegree.get(cand.b.id) || 0;
    const isAttPair = cand.a.type === 'attached_bath' || cand.b.type === 'attached_bath';

    // Avoid giving private rooms unnecessary extra doors (while keeping attached bath + 1 main door for bedrooms!)
    // Drawing is NOT a strict leaf when it acts as the main entrance reception room!
    const aIsStrictLeaf = ['attached_bath', 'common_bath', 'pooja'].includes(cand.a.type);
    const bIsStrictLeaf = ['attached_bath', 'common_bath', 'pooja'].includes(cand.b.type);
    const aIsBed = Boolean(cand.a.isBedroom);
    const bIsBed = Boolean(cand.b.isBedroom);

    if (aIsStrictLeaf && aDeg >= 1) continue;
    if (bIsStrictLeaf && bDeg >= 1) continue;
    if (!isAttPair && ((aIsBed && aPubDeg >= 1) || (bIsBed && bPubDeg >= 1))) continue;
    if (cand.priority < 70 && !isAttPair && ((aIsBed && aPubDeg >= 1) || (bIsBed && bPubDeg >= 1))) continue;

    // Avoid putting a redundant bedroom-to-dining door when bedroom already accesses passage
    if (cand.a.type === 'kitchen' && cand.b.type === 'living' || cand.a.type === 'living' && cand.b.type === 'kitchen') {
      if (hasKitchenDining(doors, roomsById)) continue;
    }
    if (cand.a.type === 'kitchen' && cand.b.type === 'passage' || cand.a.type === 'passage' && cand.b.type === 'kitchen') {
      if (hasKitchenDining(doors, roomsById)) continue;
    }
    // Avoid connecting bath to living if bath already connected to passage
    if ((cand.a.type === 'common_bath' || cand.b.type === 'common_bath') && cand.priority < 60 && (aDeg >= 1 || bDeg >= 1)) continue;

    // Emit strictly ONE door per contiguous Open Terrace component (no 3 redundant back doors to same deck!)
    const preATer = cand.a.type === 'open_terrace';
    const preBTer = cand.b.type === 'open_terrace';
    const preIsTerDoor = (preATer !== preBTer) && cand.kind === 'door';
    const preTerComp = preIsTerDoor ? terraceCompMap.get(preATer ? cand.a.id : cand.b.id) : null;
    if (preTerComp && connectedTerraceComps.has(preTerComp)) continue;

    // Avoid placing bath door directly aligned with opposite kitchen/dining opening;
    // align upper-floor Open Terrace -> Family Lounge door with Ground ENTRY when on matching axis!
    const isUpperTerraceLounge = isUpperFloor && preIsTerDoor
      && (cand.a.type === 'family_lounge' || cand.b.type === 'family_lounge')
      && groundMain && cand.wall.orientation === groundMain.orientation;
    const offsetPref = isUpperTerraceLounge ? 'aligned' : pickOffsetPreference(cand, doors, roomsById);

    const isLivDin = (cand.a.type === 'living' && cand.b.type === 'dining') || (cand.a.type === 'dining' && cand.b.type === 'living');
    const isTerSeam = preATer && preBTer;
    const minArch = isTerSeam ? 0.35 : isLivDin ? 1.9 : 2.4;

    let chosenOpening = buildOpeningOnWall(
      `door_${doorSeq++}`,
      cand.wall,
      cand.kind,
      cand.width,
      cand.swingInto,
      roomsById,
      offsetPref,
      minArch,
      isUpperTerraceLounge ? groundMid : null
    );
    if (!chosenOpening) continue;

    // Check against already-placed doors for overlap/swing clash
    if (doorConflictsWithExisting(chosenOpening, doors)) {
      const altOffsets = ['start', 'end', 'center'].filter((o) => o !== offsetPref);
      const aTer = cand.a.type === 'open_terrace';
      const bTer = cand.b.type === 'open_terrace';
      const terRm = (aTer !== bTer && cand.kind === 'door') ? (aTer ? cand.a : cand.b) : null;
      const swingChoices = terRm && Math.min(terRm.w, terRm.h) >= 2.8
        ? [cand.swingInto, terRm.id]
        : [cand.swingInto];
      let alt = null;
      for (const swId of swingChoices) {
        const tryOffs = swId === cand.swingInto ? altOffsets : [offsetPref, ...altOffsets];
        for (const off of tryOffs) {
          const tryOp = buildOpeningOnWall(chosenOpening.id, cand.wall, cand.kind, cand.width, swId, roomsById, off, minArch);
          if (tryOp && !doorConflictsWithExisting(tryOp, doors)) {
            alt = tryOp;
            break;
          }
        }
        if (alt) break;
      }
      if (!alt) continue;
      chosenOpening = alt;
    }

    // Tag enclosed-to-terrace doors honestly and record component as connected.
    const aIsTerrace = cand.a.type === 'open_terrace';
    const bIsTerrace = cand.b.type === 'open_terrace';
    const isTerraceToEnclosed = (aIsTerrace !== bIsTerrace) && cand.kind === 'door';
    if (isTerraceToEnclosed) {
      chosenOpening.isTerraceDoor = true;
      if (preTerComp) connectedTerraceComps.add(preTerComp);
    }
    if (aIsTerrace && bIsTerrace) {
      chosenOpening.isTerraceSeam = true;
    }

    doors.push(chosenOpening);
    doorPairs.add(pairKey);
    placedRoomDegree.set(cand.a.id, aDeg + 1);
    placedRoomDegree.set(cand.b.id, bDeg + 1);
    if (!isAttPair) {
      placedPublicDegree.set(cand.a.id, aPubDeg + 1);
      placedPublicDegree.set(cand.b.id, bPubDeg + 1);
    }
    if (isHub(cand.a.type) || isHub(cand.b.type)) {
      roomPrimaryConnected.add(cand.a.id);
      roomPrimaryConnected.add(cand.b.id);
    }
  }

  // Second pass: salvage any still-disconnected room using any valid remaining wall candidate
  const graph = buildGraph(rooms, doors);
  const rootId = !isUpperFloor
    ? mainEntrance?.roomA
    : (upperStairDoor?.roomA || rooms.find((r) => r.type === 'staircase')?.id || rooms.find((r) => r.type === 'family_lounge')?.id);
  let reachable = bfsReachable(graph, rootId);

  let bridged = true;
  while (bridged) {
    bridged = false;
    for (const cand of candidates) {
      const pairKey = [cand.a.id, cand.b.id].sort().join('|');
      if (doorPairs.has(pairKey)) continue;
      const aReach = reachable.has(cand.a.id);
      const bReach = reachable.has(cand.b.id);
      if (aReach === bReach) continue; // only bridge unreachable rooms!
      const aDegNow = (graph.get(cand.a.id) || new Set()).size;
      const bDegNow = (graph.get(cand.b.id) || new Set()).size;
      const aIsStrictLeaf = ['attached_bath', 'common_bath', 'pooja'].includes(cand.a.type);
      const bIsStrictLeaf = ['attached_bath', 'common_bath', 'pooja'].includes(cand.b.type);
      if (aIsStrictLeaf && aDegNow >= 1) continue;
      if (bIsStrictLeaf && bDegNow >= 1) continue;
      const isAttBridge = cand.a.type === 'attached_bath' || cand.b.type === 'attached_bath';
      const isTerraceLeafBridge = cand.kind === 'door' && (
        (cand.a.type === 'open_terrace' && !aReach && cand.b.isBedroom) ||
        (cand.b.type === 'open_terrace' && !bReach && cand.a.isBedroom)
      );
      if (!isAttBridge && !isTerraceLeafBridge) {
        if (cand.a.isBedroom && aReach) continue;
        if (cand.b.isBedroom && bReach) continue;
      }

      const isLivDin = (cand.a.type === 'living' && cand.b.type === 'dining') || (cand.a.type === 'dining' && cand.b.type === 'living');
      const isTerSeam = cand.a.type === 'open_terrace' && cand.b.type === 'open_terrace';
      const minArch = isTerSeam ? 0.35 : isLivDin ? 1.9 : 2.4;
      const aTer = cand.a.type === 'open_terrace';
      const bTer = cand.b.type === 'open_terrace';
      const terRm = (aTer !== bTer && cand.kind === 'door') ? (aTer ? cand.a : cand.b) : null;
      const swingChoices = terRm && Math.min(terRm.w, terRm.h) >= 2.8
        ? [cand.swingInto, terRm.id]
        : [cand.swingInto];
      let opening = null;
      for (const swId of swingChoices) {
        for (const off of ['center', 'start', 'end']) {
          const tryOp = buildOpeningOnWall(`door_${doorSeq}`, cand.wall, cand.kind, cand.width, swId, roomsById, off, minArch);
          if (tryOp && !doorConflictsWithExisting(tryOp, doors)) {
            opening = tryOp;
            break;
          }
        }
        if (opening) break;
      }
      if (!opening) continue;
      if ((cand.a.type === 'open_terrace') !== (cand.b.type === 'open_terrace') && opening.kind === 'door') {
        opening.isTerraceDoor = true;
      } else if (cand.a.type === 'open_terrace' && cand.b.type === 'open_terrace') {
        opening.isTerraceSeam = true;
      }
      doorSeq++;
      doors.push(opening);
      doorPairs.add(pairKey);
      graph.get(cand.a.id).add(cand.b.id);
      graph.get(cand.b.id).add(cand.a.id);
      reachable = bfsReachable(graph, rootId);
      bridged = true;
    }
  }

  // Mark ONE crisp enclosed-house upper entry door (`isMainUpperEntry: true`):
  //   - If `frontEntryDoor` was placed between Front Open Terrace and Family Lounge -> mark it.
  //   - Else if `upperStairDoor` opens directly into Family Lounge / Passage -> mark it.
  //   - Else (`upperStairDoor` opens onto Open Terrace / Entry Balcony) -> mark the single best
  //     terrace door entering Family Lounge / Passage (avoiding duplicate badges!).
  let upperHouseEntryDoor = null;
  const resolveRoomToTerraceSide = (enclosedRm, terraceRm, orient, fallbackSide = null) => {
    if (enclosedRm && terraceRm) {
      if (orient === 'h') {
        return (terraceRm.y + terraceRm.h / 2) < (enclosedRm.y + enclosedRm.h / 2) ? 'north' : 'south';
      }
      return (terraceRm.x + terraceRm.w / 2) < (enclosedRm.x + enclosedRm.w / 2) ? 'west' : 'east';
    }
    return fallbackSide || null;
  };
  if (isUpperFloor && frontEntryDoor) {
    frontEntryDoor.isMainUpperEntry = true;
    upperHouseEntryDoor = frontEntryDoor;
  } else if (isUpperFloor && upperStairDoor) {
    const entryRm = roomsById.get(upperStairDoor.roomA);
    if (entryRm && (entryRm.type === 'family_lounge' || entryRm.type === 'passage')) {
      upperStairDoor.isMainUpperEntry = true;
      upperHouseEntryDoor = upperStairDoor;
    } else {
      const stairComp = terraceCompMap.get(upperStairDoor.roomA) || null;
      const loungeDoors = doors.filter((d) => {
        if (!d.isTerraceDoor || d.isStairAccess) return false;
        const ra = roomsById.get(d.roomA);
        const rb = roomsById.get(d.roomB);
        return (ra?.type === 'family_lounge' || rb?.type === 'family_lounge');
      });
      // Prefer door connecting from the stair's entry terrace component directly into Family Lounge
      const fromEntryTerrace = loungeDoors.find((d) =>
        d.roomA === upperStairDoor.roomA || d.roomB === upperStairDoor.roomA
        || (stairComp && (terraceCompMap.get(d.roomA) === stairComp || terraceCompMap.get(d.roomB) === stairComp))
      );
      const picked = fromEntryTerrace || loungeDoors[0] || doors.find((d) => d.isTerraceDoor && !d.isStairAccess && (roomsById.get(d.roomA)?.type === 'passage' || roomsById.get(d.roomB)?.type === 'passage')) || upperStairDoor;
      const ra = roomsById.get(picked.roomA);
      const rb = roomsById.get(picked.roomB);
      if (ra && rb && ra.type === 'open_terrace' && rb.type !== 'open_terrace') {
        picked.roomA = rb.id;
        picked.roomB = ra.id;
      }
      const encRm = roomsById.get(picked.roomA);
      const terRm = roomsById.get(picked.roomB);
      if (!picked.side) {
        picked.side = resolveRoomToTerraceSide(encRm, terRm, picked.orientation, picked.swingDir ? oppositeWallSide(picked.swingDir) : null);
      }
      picked.isMainUpperEntry = true;
      upperHouseEntryDoor = picked;
    }
  }

  return {
    externalWalls,
    internalWalls,
    doors,
    mainEntrance,
    upperStairDoor,
    upperHouseEntryDoor,
    rearDoor,
    graph,
    rootId,
    reachable,
  };
}

/**
 * Place an exterior BACK DOOR on the rear wall when rear setback >= 3 ft (Option 1 & Option 3).
 * STRICTLY picks Living, Passage, Dining, Utility, or a Bedroom — NEVER Kitchen, Bathroom, or Pooja!
 */
function placeRearBackDoor(rooms, externalWalls, plotGeom, externalStair) {
  const rearSide = plotGeom.sides.rear;
  const blocked = externalStair?.sharedEdge?.side === rearSide ? externalStair.sharedEdge : null;
  const roomsById = new Map(rooms.map((r) => [r.id, r]));
  const prioByType = {
    passage: 100,
    living: 95,
    dining: 90,
    utility: 82,
    other_bedroom: 60,
    master_bedroom: 55,
  };
  const candidates = [];
  for (const w of externalWalls) {
    if (w.side !== rearSide || w.length < 2.9) continue;
    const rm = roomsById.get(w.roomId);
    if (!rm || !prioByType[rm.type]) continue;
    let wallUse = w;
    if (blocked) {
      const w0 = w.orientation === 'h' ? w.x0 : w.y0;
      const w1 = w.orientation === 'h' ? w.x1 : w.y1;
      const leftLen = blocked.start - 0.15 - w0;
      const rightLen = w1 - (blocked.end + 0.15);
      if (blocked.end + 0.15 > w0 && blocked.start - 0.15 < w1) {
        if (Math.max(leftLen, rightLen) < 2.9) continue;
        wallUse = leftLen >= rightLen
          ? (w.orientation === 'h' ? { ...w, x1: roundFt(blocked.start - 0.15, 3), length: roundFt(leftLen, 3) } : { ...w, y1: roundFt(blocked.start - 0.15, 3), length: roundFt(leftLen, 3) })
          : (w.orientation === 'h' ? { ...w, x0: roundFt(blocked.end + 0.15, 3), length: roundFt(rightLen, 3) } : { ...w, y0: roundFt(blocked.end + 0.15, 3), length: roundFt(rightLen, 3) });
      }
    }
    candidates.push({ wall: wallUse, room: rm, prio: prioByType[rm.type] });
  }
  candidates.sort((a, b) => b.prio - a.prio || b.wall.length - a.wall.length);
  if (candidates.length === 0) return null;

  const ch = candidates[0];
  const w = ch.wall;
  const doorW = roundFt(Math.min(3.0, w.length - 0.5), 3);
  const pos = (w.length - doorW) / 2;
  const extT = WALL_CONFIG.external;
  if (w.orientation === 'h') {
    const xStart = roundFt(w.x0 + pos, 3);
    const intoSouth = rearSide === 'north';
    const yOuter = intoSouth ? w.y0 - extT : w.y0;
    const swH = Math.min(doorW, ch.room.h - 0.2);
    return {
      id: 'door_rear', isRearDoor: true, wallId: w.id, kind: 'rear_door', side: rearSide,
      orientation: 'h', roomA: ch.room.id, roomB: null,
      x: xStart, y: yOuter, xEnd: roundFt(xStart + doorW, 3), yEnd: roundFt(yOuter + extT, 3),
      width: doorW, swingInto: ch.room.id, swingDir: intoSouth ? 'south' : 'north',
      swingRect: intoSouth ? { x: xStart, y: w.y0, w: doorW, h: swH } : { x: xStart, y: w.y0 - swH, w: doorW, h: swH },
      hinge: 'start',
    };
  }
  const yStart = roundFt(w.y0 + pos, 3);
  const intoEast = rearSide === 'west';
  const xOuter = intoEast ? w.x0 - extT : w.x0;
  const swW = Math.min(doorW, ch.room.w - 0.2);
  return {
    id: 'door_rear', isRearDoor: true, wallId: w.id, kind: 'rear_door', side: rearSide,
    orientation: 'v', roomA: ch.room.id, roomB: null,
    x: xOuter, y: yStart, xEnd: roundFt(xOuter + extT, 3), yEnd: roundFt(yStart + doorW, 3),
    width: doorW, swingInto: ch.room.id, swingDir: intoEast ? 'east' : 'west',
    swingRect: intoEast ? { x: w.x0, y: yStart, w: swW, h: doorW } : { x: w.x0 - swW, y: yStart, w: swW, h: doorW },
    hinge: 'start',
  };
}

/**
 * Place F1 ENTRY across the 0.75 ft front external wall separating Front Open Terrace
 * from Family Lounge (or Passage), aligned with Ground Floor's mainEntrance center coordinate.
 */
function placeFrontTerraceHouseEntryDoor(externalWalls, roomsById, groundMain, terraceCompMap, upperStairDoor) {
  const stairComp = upperStairDoor ? (terraceCompMap.get(upperStairDoor.roomA) || null) : null;
  const groundMid = groundMain
    ? (groundMain.orientation === 'h' ? (groundMain.x + groundMain.xEnd) / 2 : (groundMain.y + groundMain.yEnd) / 2)
    : null;

  const candidates = [];
  for (const w of externalWalls) {
    if (!w.terraceRoomId || w.length < 2.3) continue;
    const rm = roomsById.get(w.roomId);
    if (!rm || (rm.type !== 'family_lounge' && rm.type !== 'passage')) continue;

    let score = rm.type === 'family_lounge' ? 100 : 70;
    if (stairComp && terraceCompMap.get(w.terraceRoomId) === stairComp) score += 80;
    if (groundMain && w.side === groundMain.side) score += 50;
    if (groundMid !== null) {
      const s0 = w.orientation === 'h' ? w.x0 : w.y0;
      const s1 = w.orientation === 'h' ? w.x1 : w.y1;
      const dist = groundMid < s0 ? s0 - groundMid : groundMid > s1 ? groundMid - s1 : 0;
      score += Math.max(0, 60 - dist * 4);
    }
    if (w.length >= 3.25) score += 15;
    score += Math.min(w.length, 12);
    candidates.push({ wall: w, room: rm, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  if (candidates.length === 0) return null;

  const ch = candidates[0];
  const w = ch.wall;
  const edgeMargin = w.length < 2.6 ? 0.125 : w.length < 3.25 ? 0.15 : 0.25;
  const maxDoorW = Math.max(2.0, roundFt(w.length - 2 * edgeMargin, 3));
  const doorW = roundFt(Math.min(ENTRANCE_CONFIG.mainDoorWidthFt, maxDoorW), 3);
  const maxPos = Math.max(edgeMargin, w.length - doorW - edgeMargin);
  let pos = (w.length - doorW) / 2;
  if (groundMid !== null && (!groundMain || w.orientation === groundMain.orientation)) {
    const w0 = w.orientation === 'h' ? w.x0 : w.y0;
    pos = clamp(groundMid - w0 - doorW / 2, edgeMargin, maxPos);
  }

  const terraceRm = roomsById.get(w.terraceRoomId);
  const derivedSide = (() => {
    if (ch.room && terraceRm) {
      if (w.orientation === 'h') {
        return (terraceRm.y + terraceRm.h / 2) < (ch.room.y + ch.room.h / 2) ? 'north' : 'south';
      }
      return (terraceRm.x + terraceRm.w / 2) < (ch.room.x + ch.room.w / 2) ? 'west' : 'east';
    }
    return w.side;
  })();

  const extT = WALL_CONFIG.external;
  if (w.orientation === 'h') {
    const xStart = roundFt(w.x0 + pos, 3);
    const intoSouth = derivedSide === 'north';
    const yOuter = intoSouth ? w.y0 - extT : w.y0;
    const swH = Math.min(doorW, ch.room.h - 0.2);
    return {
      id: 'door_f1_entry',
      wallId: w.id,
      kind: 'door',
      side: derivedSide,
      orientation: 'h',
      roomA: ch.room.id,
      roomB: w.terraceRoomId,
      x: xStart,
      y: roundFt(yOuter, 3),
      xEnd: roundFt(xStart + doorW, 3),
      yEnd: roundFt(yOuter + extT, 3),
      width: doorW,
      swingInto: ch.room.id,
      swingDir: intoSouth ? 'south' : 'north',
      swingRect: intoSouth ? { x: xStart, y: w.y0, w: doorW, h: swH } : { x: xStart, y: w.y0 - swH, w: doorW, h: swH },
      hinge: 'start',
      isTerraceDoor: true,
      isMainUpperEntry: true,
    };
  }

  const yStart = roundFt(w.y0 + pos, 3);
  const intoEast = derivedSide === 'west';
  const xOuter = intoEast ? w.x0 - extT : w.x0;
  const swW = Math.min(doorW, ch.room.w - 0.2);
  return {
    id: 'door_f1_entry',
    wallId: w.id,
    kind: 'door',
    side: derivedSide,
    orientation: 'v',
    roomA: ch.room.id,
    roomB: w.terraceRoomId,
    x: roundFt(xOuter, 3),
    y: yStart,
    xEnd: roundFt(xOuter + extT, 3),
    yEnd: roundFt(yStart + doorW, 3),
    width: doorW,
    swingInto: ch.room.id,
    swingDir: intoEast ? 'east' : 'west',
    swingRect: intoEast ? { x: w.x0, y: yStart, w: swW, h: doorW } : { x: w.x0 - swW, y: yStart, w: swW, h: doorW },
    hinge: 'start',
    isTerraceDoor: true,
    isMainUpperEntry: true,
  };
}

/**
 * Place exterior access door connecting the upper-floor common area (Family Lounge / Passage / Open Terrace)
 * directly to the flat upper landing slab (`externalStair.stairInfo.upperLandingRect`) — NEVER onto raw steps!
 * On F1 with Front Open Terrace (`isFrontSlabTerrace`), connects directly via `upperTerraceEdge` onto Front Open Terrace.
 */
function placeUpperStairAccessDoor(rooms, externalWalls, externalStair) {
  const frontSlabTerraces = rooms.filter((r) => r.isFrontSlabTerrace);
  if (frontSlabTerraces.length > 0 && externalStair.positionLabel === 'front') {
    const pad = externalStair.wallThickness ?? 0.5;
    const ul = externalStair.stairInfo?.upperLandingRect || null;
    const ute = externalStair.stairInfo?.upperTerraceEdge || null;

    const matchTerraceOnEdge = (edgeSide, edgeOrient, edgePos, s0, s1, minOv) => {
      let best = null;
      for (const ft of frontSlabTerraces) {
        const touch = edgeSide === 'north'
          ? Math.abs((ft.y + ft.h) - edgePos) <= 0.15
          : edgeSide === 'south'
            ? Math.abs(ft.y - edgePos) <= 0.15
            : edgeSide === 'west'
              ? Math.abs((ft.x + ft.w) - edgePos) <= 0.15
              : Math.abs(ft.x - edgePos) <= 0.15;
        if (!touch) continue;
        const ov = edgeOrient === 'h'
          ? intervalOverlap(s0, s1, ft.x, ft.x + ft.w)
          : intervalOverlap(s0, s1, ft.y, ft.y + ft.h);
        if (!ov || ov[1] - ov[0] < minOv) continue;
        const len = ov[1] - ov[0];
        if (!best || len > best.len) best = { ft, side: edgeSide, orientation: edgeOrient, wallPos: edgePos, ov, len };
      }
      return best;
    };

    let gate = ute
      ? matchTerraceOnEdge(ute.side, ute.orientation, ute.wallPos, ute.start, ute.end, 1.8)
      : null;

    if (!gate && !ute && externalStair.rect) {
      const sr = externalStair.rect;
      const seSide = externalStair.sharedEdge?.side;
      const edges = [
        { side: 'north', orientation: 'h', pos: sr.y, s0: sr.x, s1: sr.x + sr.w },
        { side: 'south', orientation: 'h', pos: sr.y + sr.h, s0: sr.x, s1: sr.x + sr.w },
        { side: 'west', orientation: 'v', pos: sr.x, s0: sr.y, s1: sr.y + sr.h },
        { side: 'east', orientation: 'v', pos: sr.x + sr.w, s0: sr.y, s1: sr.y + sr.h },
      ];
      for (const e of edges) {
        if (e.side === seSide) continue;
        const cand = matchTerraceOnEdge(e.side, e.orientation, e.pos, e.s0, e.s1, 2.2);
        if (cand && (!gate || cand.len > gate.len)) gate = cand;
      }
    }

    if (gate) {
      let useSpan = gate.ov;
      if (ul) {
        const ul0 = gate.orientation === 'h' ? ul.x : ul.y;
        const ul1 = gate.orientation === 'h' ? ul.x + ul.w : ul.y + ul.h;
        const ulOv = intervalOverlap(gate.ov[0], gate.ov[1], ul0, ul1);
        if (ulOv && ulOv[1] - ulOv[0] >= 2.1) {
          useSpan = ulOv;
        }
      }
      const spanLen = useSpan[1] - useSpan[0];
      const doorW = roundFt(Math.min(3.5, Math.max(1.9, spanLen - 0.2)), 3);
      const startPos = roundFt(useSpan[0] + (spanLen - doorW) / 2, 3);
      const meta = {
        usesUpperLanding: Boolean(ul),
        isEntryFromLanding: Boolean(ul),
        entryRoomType: gate.ft.type,
        isTerraceDoor: true,
        isTerraceGate: true,
      };
      if (gate.orientation === 'h') {
        const y0 = gate.side === 'north' ? gate.wallPos : roundFt(gate.wallPos - pad, 3);
        const swH = Math.min(doorW, gate.ft.h - 0.2);
        return {
          id: 'door_stair_access',
          isStairAccess: true,
          wallId: 'stair_terrace_gate',
          kind: 'open_arch',
          side: gate.side,
          orientation: 'h',
          roomA: gate.ft.id,
          roomB: null,
          x: startPos,
          y: y0,
          xEnd: roundFt(startPos + doorW, 3),
          yEnd: roundFt(y0 + pad, 3),
          width: doorW,
          swingInto: gate.ft.id,
          swingDir: gate.side,
          swingRect: gate.side === 'north'
            ? { x: startPos, y: roundFt(gate.wallPos - swH, 3), w: doorW, h: swH }
            : { x: startPos, y: gate.wallPos, w: doorW, h: swH },
          hinge: 'start',
          ...meta,
        };
      }
      const x0 = gate.side === 'west' ? gate.wallPos : roundFt(gate.wallPos - pad, 3);
      const swW = Math.min(doorW, gate.ft.w - 0.2);
      return {
        id: 'door_stair_access',
        isStairAccess: true,
        wallId: 'stair_terrace_gate',
        kind: 'open_arch',
        side: gate.side,
        orientation: 'v',
        roomA: gate.ft.id,
        roomB: null,
        x: x0,
        y: startPos,
        xEnd: roundFt(x0 + pad, 3),
        yEnd: roundFt(startPos + doorW, 3),
        width: doorW,
        swingInto: gate.ft.id,
        swingDir: gate.side,
        swingRect: gate.side === 'west'
          ? { x: roundFt(gate.wallPos - swW, 3), y: startPos, w: swW, h: doorW }
          : { x: gate.wallPos, y: startPos, w: swW, h: doorW },
        hinge: 'start',
        ...meta,
      };
    }
  }

  const se = externalStair.sharedEdge;
  const landing = externalStair.stairInfo?.upperLandingRect || null;
  const landingEdge = externalStair.stairInfo?.upperLandingEdge || null;
  const lStart = landingEdge
    ? landingEdge.start
    : (landing ? (se.orientation === 'h' ? landing.x : landing.y) : se.start);
  const lEnd = landingEdge
    ? landingEdge.end
    : (landing ? (se.orientation === 'h' ? landing.x + landing.w : landing.y + landing.h) : se.end);

  const roomsById = new Map(rooms.map((r) => [r.id, r]));
  const allowed = ['family_lounge', 'passage', 'open_terrace'];

  const candidates = [];
  for (const w of externalWalls) {
    if (w.side !== se.side) continue;
    const rm = roomsById.get(w.roomId);
    if (!rm || !allowed.includes(rm.type)) continue;
    const w0 = w.orientation === 'h' ? w.x0 : w.y0;
    const w1 = w.orientation === 'h' ? w.x1 : w.y1;
    // Prefer intersection with the flat upper landing span; fall back to sharedEdge only if landing absent.
    const ovLanding = landing ? intervalOverlap(w0, w1, lStart, lEnd) : null;
    const ov = (ovLanding && ovLanding[1] - ovLanding[0] >= 2.2)
      ? ovLanding
      : (!landing ? intervalOverlap(w0, w1, se.start, se.end) : null);
    if (!ov || ov[1] - ov[0] < 2.2) continue;
    const prio = rm.type === 'family_lounge' ? 100 : rm.type === 'passage' ? 85 : 65;
    candidates.push({ wall: w, room: rm, ov, prio });
  }
  candidates.sort((a, b) => b.prio - a.prio || (b.ov[1] - b.ov[0]) - (a.ov[1] - a.ov[0]));
  if (candidates.length === 0) return null;

  const ch = candidates[0];
  const w = ch.wall;
  const ovSpan = ch.ov[1] - ch.ov[0];
  const doorW = roundFt(Math.min(3.25, Math.max(1.95, ovSpan - 0.25)), 3);
  const startPos = roundFt(ch.ov[0] + (ovSpan - doorW) / 2, 3);
  const extT = WALL_CONFIG.external;
  const isTerraceArrival = ch.room.type === 'open_terrace';
  const landingMeta = {
    usesUpperLanding: Boolean(landing),
    isEntryFromLanding: Boolean(landing),
    entryRoomType: ch.room.type,
    isTerraceDoor: isTerraceArrival,
    isTerraceGate: isTerraceArrival,
  };
  const doorKind = isTerraceArrival ? 'open_arch' : 'door';

  if (w.orientation === 'h') {
    const intoSouth = se.side === 'north';
    const yOuter = intoSouth ? w.y0 - extT : w.y0;
    const swH = Math.min(doorW, ch.room.h - 0.2);
    return {
      id: 'door_stair_access',
      isStairAccess: true,
      wallId: w.id,
      kind: doorKind,
      side: se.side,
      orientation: 'h',
      roomA: ch.room.id,
      roomB: null,
      x: startPos,
      y: yOuter,
      xEnd: roundFt(startPos + doorW, 3),
      yEnd: roundFt(yOuter + extT, 3),
      width: doorW,
      swingInto: ch.room.id,
      swingDir: intoSouth ? 'south' : 'north',
      swingRect: intoSouth ? { x: startPos, y: w.y0, w: doorW, h: swH } : { x: startPos, y: w.y0 - swH, w: doorW, h: swH },
      hinge: 'start',
      ...landingMeta,
    };
  }

  const intoEast = se.side === 'west';
  const xOuter = intoEast ? w.x0 - extT : w.x0;
  const swW = Math.min(doorW, ch.room.w - 0.2);
  return {
    id: 'door_stair_access',
    isStairAccess: true,
    wallId: w.id,
    kind: doorKind,
    side: se.side,
    orientation: 'v',
    roomA: ch.room.id,
    roomB: null,
    x: xOuter,
    y: startPos,
    xEnd: roundFt(xOuter + extT, 3),
    yEnd: roundFt(startPos + doorW, 3),
    width: doorW,
    swingInto: ch.room.id,
    swingDir: intoEast ? 'east' : 'west',
    swingRect: intoEast ? { x: w.x0, y: startPos, w: swW, h: doorW } : { x: w.x0 - swW, y: startPos, w: swW, h: doorW },
    hinge: 'start',
    ...landingMeta,
  };
}

function hasPendingAttached(room, other) {
  return other.type === 'attached_bath' && other.attachedTo === room.id;
}

function hasKitchenDining(doors, roomsById) {
  return doors.some((d) => {
    const a = roomsById.get(d.roomA);
    const b = roomsById.get(d.roomB);
    return a && b && ((a.type === 'kitchen' && b.type === 'dining') || (a.type === 'dining' && b.type === 'kitchen'));
  });
}

function pickOffsetPreference(cand, existingDoors, roomsById) {
  // Prefer tucking any bedroom's door right next to its Attached Bathroom corner so the rest
  // of the opposite wall stays clear for a bed-facing TV unit & unbroken wardrobe wall!
  const bed = cand.a.isBedroom ? cand.a : (cand.b.isBedroom ? cand.b : null);
  const other = bed === cand.a ? cand.b : cand.a;
  if (bed && other && ['living', 'family_lounge', 'passage', 'dining'].includes(other.type)) {
    let ab = null;
    for (const rm of roomsById.values()) {
      if (rm.type === 'attached_bath' && rm.attachedTo === bed.id) {
        ab = rm;
        break;
      }
    }
    if (ab && cand.wall) {
      const abCx = ab.x + ab.w / 2;
      const abCy = ab.y + ab.h / 2;
      const dStart = Math.hypot(cand.wall.x0 - abCx, cand.wall.y0 - abCy);
      const dEnd = Math.hypot(cand.wall.x1 - abCx, cand.wall.y1 - abCy);
      if (Math.abs(dStart - dEnd) > 0.75) {
        return dStart < dEnd ? 'start' : 'end';
      }
    }
  }
  // Keep Master Bedroom door away from main entrance (place toward the interior/rear end of wall!)
  const isMasterLiving = (cand.a.type === 'master_bedroom' && cand.b.type === 'living')
    || (cand.b.type === 'master_bedroom' && cand.a.type === 'living');
  if (isMasterLiving) {
    return 'end';
  }
  // If bedroom or bath, prefer corner-side offset for better wall space for beds/fixtures
  if (cand.a.isBedroom || cand.b.isBedroom || cand.a.type === 'pooja' || cand.b.type === 'pooja') {
    return 'start';
  }
  if (cand.a.type === 'common_bath' || cand.b.type === 'common_bath') {
    // Check opposite doors in shared space to avoid facing kitchen/dining
    const hasKD = existingDoors.some((d) => {
      const ra = roomsById.get(d.roomA);
      const rb = roomsById.get(d.roomB);
      return Boolean((ra && ['kitchen', 'dining'].includes(ra.type)) || (rb && ['kitchen', 'dining'].includes(rb.type)));
    });
    return hasKD ? 'end' : 'start';
  }
  return 'center';
}

function doorConflictsWithExisting(opening, existingDoors) {
  for (const d of existingDoors) {
    if (d.swingRect && opening.swingRect && rectsOverlapArea(d.swingRect, opening.swingRect) > 0.35) {
      return true;
    }
    // Check proximity along same wall
    if (d.wallId && opening.wallId && d.wallId === opening.wallId) {
      if (opening.orientation === 'v') {
        if (Math.min(d.yEnd, opening.yEnd) - Math.max(d.y, opening.y) > -0.25) return true;
      } else {
        if (Math.min(d.xEnd, opening.xEnd) - Math.max(d.x, opening.x) > -0.25) return true;
      }
    }
  }
  return false;
}

function buildGraph(rooms, doors) {
  const graph = new Map(rooms.map((r) => [r.id, new Set()]));
  for (const d of doors) {
    if (d.roomA && d.roomB && graph.has(d.roomA) && graph.has(d.roomB)) {
      graph.get(d.roomA).add(d.roomB);
      graph.get(d.roomB).add(d.roomA);
    }
  }
  return graph;
}

function bfsReachable(graph, startId) {
  const visited = new Set();
  if (!startId || !graph.has(startId)) return visited;
  const q = [startId];
  visited.add(startId);
  while (q.length > 0) {
    const cur = q.shift();
    for (const nxt of graph.get(cur) || []) {
      if (!visited.has(nxt)) {
        visited.add(nxt);
        q.push(nxt);
      }
    }
  }
  return visited;
}

/**
 * Full connectivity & privacy validation for a floor (§12, §19).
 */
export function validateFloorConnectivity(floorPlan, plotGeom) {
  const isUpper = floorPlan.floorIndex > 0;
  const rooms = floorPlan.rooms;
  const roomsById = new Map(rooms.map((r) => [r.id, r]));
  const { doors, mainEntrance, graph, rootId, reachable } = floorPlan.connectivity;

  const hardFailures = [];
  const softIssues = [];
  let privacyScore = 100;

  if (!isUpper) {
    if (!mainEntrance) {
      hardFailures.push({ code: 'NO_MAIN_ENTRANCE', message: 'Missing main entrance door on the road-facing wall.' });
    } else if (mainEntrance.side !== plotGeom.facing) {
      const allowedSouthEastSideEntry = plotGeom.facing === 'south' && mainEntrance.isSideEntry && mainEntrance.side === 'east';
      if (!allowedSouthEastSideEntry) {
        hardFailures.push({ code: 'WRONG_ENTRANCE_SIDE', message: `Main entrance is on ${mainEntrance.side} wall instead of road-facing ${plotGeom.facing} wall.` });
      } else {
        softIssues.push({
          code: 'SOUTH_EAST_SIDE_ENTRY',
          message: 'East-side main entrance (South Reference Template), accessed directly from the South road along the East setback.',
        });
      }
    }
  } else {
    const stair = rooms.find((r) => r.type === 'staircase');
    if (!stair && !floorPlan.connectivity.upperStairDoor) {
      hardFailures.push({ code: 'UPPER_NO_STAIR', message: `Floor ${floorPlan.floorIndex} lacks a direct door to the external staircase.` });
    } else if (floorPlan.connectivity.upperStairDoor && roomsById.get(floorPlan.connectivity.upperStairDoor.roomA)?.type === 'open_terrace') {
      const uhed = floorPlan.connectivity.upperHouseEntryDoor;
      const entryTargets = [uhed?.roomA, uhed?.roomB].map((id) => roomsById.get(id)).filter(Boolean);
      const enclosedEntry = entryTargets.find((rm) => rm.type === 'family_lounge' || rm.type === 'passage');
      if (!uhed || !enclosedEntry || !reachable.has(enclosedEntry.id)) {
        hardFailures.push({
          code: 'UPPER_ENTRY_MISSING',
          floor: floorPlan.floorIndex,
          message: `Floor ${floorPlan.floorIndex} terrace arrival lacks a connected entry door into Family Lounge / Passage.`,
        });
      }
    }
  }

  // 1. Every required / functional room must be reachable from root
  for (const r of rooms) {
    if (r.type === 'shaft') continue;
    if (!reachable.has(r.id)) {
      hardFailures.push({
        code: 'ISOLATED_ROOM',
        roomId: r.id,
        floor: floorPlan.floorIndex,
        message: `${r.name} is isolated and cannot be reached from the ${isUpper ? 'staircase' : 'main entrance'}.`,
      });
    }
  }

  // 2. Attached bathroom must connect directly to its own bedroom
  for (const r of rooms) {
    if (r.type === 'attached_bath') {
      const neighbors = [...(graph.get(r.id) || [])];
      if (!r.attachedTo || !neighbors.includes(r.attachedTo)) {
        hardFailures.push({
          code: 'ATTACHED_BATH_NOT_CONNECTED',
          roomId: r.id,
          floor: floorPlan.floorIndex,
          message: `${r.name} is not directly connected to its assigned bedroom.`,
        });
      }
      if (neighbors.length > 1) {
        hardFailures.push({
          code: 'ATTACHED_BATH_SHARED',
          roomId: r.id,
          floor: floorPlan.floorIndex,
          message: `${r.name} connects to extra rooms beyond its assigned bedroom.`,
        });
      }
    }
  }

  // 3. Common bathroom must be reachable WITHOUT entering any bedroom
  const noBedroomGraph = new Map();
  for (const r of rooms) {
    if (r.isBedroom) continue;
    const nbrs = [...(graph.get(r.id) || [])].filter((nid) => !roomsById.get(nid)?.isBedroom);
    noBedroomGraph.set(r.id, new Set(nbrs));
  }
  const commonReach = bfsReachable(noBedroomGraph, rootId);
  for (const r of rooms) {
    if (r.type === 'common_bath') {
      if (!commonReach.has(r.id)) {
        hardFailures.push({
          code: 'COMMON_BATH_VIA_BEDROOM',
          roomId: r.id,
          floor: floorPlan.floorIndex,
          message: `${r.name} cannot be reached without passing through a bedroom.`,
        });
      }
      // Must NOT directly connect to kitchen or dining
      for (const nid of graph.get(r.id) || []) {
        const nbr = roomsById.get(nid);
        if (nbr && (nbr.type === 'kitchen' || nbr.type === 'dining')) {
          hardFailures.push({
            code: 'BATH_DOOR_TO_KITCHEN_DINING',
            roomId: r.id,
            floor: floorPlan.floorIndex,
            message: `${r.name} opens directly into ${nbr.name}.`,
          });
        }
      }
    }
  }

  // 4. Pooja room reachable without passing through kitchen, bath, or bedroom
  if (!isUpper) {
    const pooja = rooms.find((r) => r.type === 'pooja');
    if (pooja) {
      const cleanGraph = new Map();
      for (const r of rooms) {
        if (['kitchen', 'attached_bath', 'common_bath'].includes(r.type) || r.isBedroom) continue;
        const nbrs = [...(graph.get(r.id) || [])].filter((nid) => {
          const nb = roomsById.get(nid);
          return nb && !['kitchen', 'attached_bath', 'common_bath'].includes(nb.type) && !nb.isBedroom;
        });
        cleanGraph.set(r.id, new Set(nbrs));
      }
      const poojaReach = bfsReachable(cleanGraph, rootId);
      if (!poojaReach.has(pooja.id)) {
        hardFailures.push({
          code: 'POOJA_BAD_ACCESS',
          roomId: pooja.id,
          floor: floorPlan.floorIndex,
          message: 'Pooja room cannot be accessed without passing through the kitchen, a bathroom, or a bedroom.',
        });
      }
    }

    // 5. Kitchen must open to the dining, or to the hall or passage when the dining sits elsewhere
    const kitchen = rooms.find((r) => r.type === 'kitchen');
    const diningRooms = rooms.filter((r) => r.type === 'dining');
    if (kitchen && diningRooms.length > 0) {
      const kNbrs = [...(graph.get(kitchen.id) || [])];
      const opensToCommonArea = kNbrs.some((nid) => ['dining', 'living', 'passage'].includes(roomsById.get(nid)?.type));
      if (!opensToCommonArea) {
        hardFailures.push({
          code: 'KITCHEN_NOT_CONNECTED_TO_DINING',
          roomId: kitchen.id,
          floor: floorPlan.floorIndex,
          message: 'Kitchen does not open to the dining, hall or passage.',
        });
      }
      // Kitchen must NOT act as a required through-passage to reach unrelated rooms
      const noKitchenGraph = new Map();
      for (const r of rooms) {
        if (r.type === 'kitchen' || r.type === 'utility') continue;
        const nbrs = [...(graph.get(r.id) || [])].filter((nid) => {
          const t = roomsById.get(nid)?.type;
          return t !== 'kitchen' && t !== 'utility';
        });
        noKitchenGraph.set(r.id, new Set(nbrs));
      }
      const reachWithoutK = bfsReachable(noKitchenGraph, rootId);
      for (const r of rooms) {
        if (r.type === 'kitchen' || r.type === 'utility' || r.type === 'shaft') continue;
        if (reachable.has(r.id) && !reachWithoutK.has(r.id)) {
          hardFailures.push({
            code: 'KITCHEN_IS_PASSAGE',
            roomId: r.id,
            floor: floorPlan.floorIndex,
            message: `${r.name} can only be reached by walking through the kitchen.`,
          });
        }
      }
    }

    // 6. Dining (merged group) must connect directly to kitchen or living
    if (diningRooms.length > 0) {
      const ok = diningRooms.some((dr) => {
        const dNbrs = [...(graph.get(dr.id) || [])];
        return dNbrs.some((nid) => {
          const t = roomsById.get(nid)?.type;
          return t === 'kitchen' || t === 'living';
        });
      });
      if (!ok) {
        hardFailures.push({
          code: 'DINING_DISCONNECTED',
          roomId: diningRooms[0].id,
          floor: floorPlan.floorIndex,
          message: 'Dining area is not directly connected to either kitchen or living room.',
        });
      }
    }

    // 7. Staircase accessible from common area (not through bedroom/kitchen/bath)
    const stair = rooms.find((r) => r.type === 'staircase');
    if (stair) {
      const sNbrs = [...(graph.get(stair.id) || [])].map((id) => roomsById.get(id)?.type);
      if (!sNbrs.some((t) => ['foyer', 'living', 'passage', 'dining'].includes(t))) {
        hardFailures.push({
          code: 'STAIR_NOT_COMMON_ACCESS',
          roomId: stair.id,
          floor: floorPlan.floorIndex,
          message: 'Staircase is not accessible from a common area.',
        });
      }
    }
  }

  // 8. Check bathroom door facing kitchen/dining across a narrow passage (soft/hard privacy check)
  for (const d of doors) {
    const a = roomsById.get(d.roomA);
    const b = roomsById.get(d.roomB);
    if (!a || !b) continue;
    const isBathDoor = a.type === 'common_bath' || b.type === 'common_bath';
    if (!isBathDoor) continue;
    const midX = (d.x + d.xEnd) / 2;
    const midY = (d.y + d.yEnd) / 2;
    const dir = d.swingDir === 'east' ? [-1, 0] : d.swingDir === 'west' ? [1, 0] : d.swingDir === 'south' ? [0, -1] : [0, 1];
    // Trace out into corridor up to 6 ft
    for (const od of doors) {
      if (od.id === d.id) continue;
      const oa = roomsById.get(od.roomA);
      const ob = roomsById.get(od.roomB);
      const involvesKD = [oa?.type, ob?.type].some((t) => t === 'kitchen' || t === 'dining');
      if (!involvesKD) continue;
      const ox = (od.x + od.xEnd) / 2;
      const oy = (od.y + od.yEnd) / 2;
      const dx = ox - midX;
      const dy = oy - midY;
      const proj = dx * dir[0] + dy * dir[1];
      const perp = Math.abs(dx * -dir[1] + dy * dir[0]);
      if (proj > 0.5 && proj <= 6.0 && perp <= 2.2) {
        softIssues.push({
          code: 'BATH_DOOR_FACES_KD',
          message: `Bathroom door loosely aligns across passage with ${oa?.type}/${ob?.type} opening.`,
        });
        privacyScore -= 15;
      }
    }
  }

  // 9. Bedroom privacy: penalize if a bedroom opens directly into foyer or directly faces main entrance
  if (!isUpper && mainEntrance) {
    const entryRoomId = mainEntrance.roomA;
    for (const r of rooms) {
      if (!r.isBedroom) continue;
      if ((graph.get(r.id) || new Set()).has(entryRoomId) && roomsById.get(entryRoomId)?.type === 'foyer') {
        softIssues.push({
          code: 'BEDROOM_EXPOSED_TO_ENTRANCE',
          roomId: r.id,
          message: `${r.name} opens directly into the entry foyer.`,
        });
        privacyScore -= 20;
      } else if ((graph.get(r.id) || new Set()).has(entryRoomId) && roomsById.get(entryRoomId)?.type === 'living') {
        softIssues.push({
          code: 'BEDROOM_OFF_LIVING',
          roomId: r.id,
          message: `${r.name} opens directly from the living room rather than a private passage.`,
        });
        privacyScore -= 8;
      }
    }
  }

  // Connectivity score
  const requiredCount = rooms.filter((r) => r.type !== 'shaft').length;
  const reachedCount = [...reachable].filter((id) => roomsById.get(id)?.type !== 'shaft').length;
  const connectivityScore = requiredCount > 0 ? Math.round((reachedCount / requiredCount) * 100) : 100;

  return {
    hardPassed: hardFailures.length === 0,
    hardFailures,
    softIssues,
    connectivityScore,
    privacyScore: Math.max(0, Math.min(100, privacyScore)),
    reachableIds: [...reachable],
  };
}
