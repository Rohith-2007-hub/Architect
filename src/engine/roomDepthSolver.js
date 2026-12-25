/**
 * Independent Room Depth Solver (Stage F, §13).
 *
 * Solves room depths along the plot-depth axis independently from width profiles,
 * using functional furniture/clearance ranges from config/depthConfig.js.
 * On deep rectangular plots, excess depth is capped so extra plot length becomes
 * usable open garden/setback/utility space instead of elongated tunnel rooms.
 */

import { computeFunctionalDepthRange } from './config/depthConfig.js';
import { WALL_CONFIG } from './config/widthProfiles.js';
import { resolveRoomSizeBias } from './roomWidthManager.js';
import { clamp, snapFt, roundFt } from './config/units.js';

/**
 * Given a column (or band sequence) of rooms along the depth axis, compute
 * feasible aggregate depth bounds { min, preferred, max }.
 */
export function computeChainDepthBounds(slots, wallThickness = WALL_CONFIG.internal) {
  const wallTotal = wallThickness * Math.max(0, slots.length - 1);
  let min = wallTotal;
  let preferred = wallTotal;
  let max = wallTotal;
  const ranges = slots.map((s) => {
    const base = s.depthRange || computeFunctionalDepthRange(s.type, s.width || 10, s.options || {});
    const bias = resolveRoomSizeBias(s.type, s.options?.aiPreferences, s.roomId || null, s.floorIdx ?? 0);
    const r = { ...base };
    if (bias) {
      if (Number.isFinite(bias.targetDepthFt)) {
        r.preferred = clamp(roundFt(bias.targetDepthFt, 3), r.min, r.max);
      } else if (Number.isFinite(bias.depthDelta)) {
        r.preferred = clamp(roundFt(r.preferred + bias.depthDelta, 3), r.min, r.max);
      }
    }
    min += r.min;
    preferred += r.preferred;
    max += r.max;
    return r;
  });
  return { min: roundFt(min, 3), preferred: roundFt(preferred, 3), max: roundFt(max, 3), ranges };
}

/**
 * Allocate depths across an ordered sequence of rooms spanning `availableDepth`
 * (excluding outer walls, INCLUDING internal walls between rooms).
 */
export function allocateChainDepths(slots, availableDepth, wallThickness = WALL_CONFIG.internal) {
  if (!slots || slots.length === 0) {
    return { ok: true, depths: [], deficit: 0, surplus: availableDepth };
  }

  const wallTotal = wallThickness * Math.max(0, slots.length - 1);
  const target = availableDepth - wallTotal;
  const { ranges } = computeChainDepthBounds(slots, 0);

  let sumMin = 0;
  let sumPref = 0;
  let sumMax = 0;
  for (const r of ranges) {
    sumMin += r.min;
    sumPref += r.preferred;
    sumMax += r.max;
  }

  if (target < sumMin - 0.02) {
    return {
      ok: false,
      depths: ranges.map((r) => r.min),
      deficit: roundFt(sumMin - target, 3),
      surplus: 0,
      reason: `Depth chain requires at least ${roundFt(sumMin + wallTotal, 2)} ft, available is ${roundFt(availableDepth, 2)} ft.`,
    };
  }

  const depths = ranges.map((r) => r.preferred);

  if (target < sumPref) {
    const need = sumPref - target;
    const slack = ranges.map((r) => Math.max(0, r.preferred - r.min));
    const totalSlack = slack.reduce((a, b) => a + b, 0);
    if (totalSlack > 1e-6) {
      for (let i = 0; i < slots.length; i++) {
        depths[i] = ranges[i].preferred - need * (slack[i] / totalSlack);
      }
    }
  } else if (target > sumPref) {
    const extra = Math.min(target - sumPref, sumMax - sumPref);
    const room = ranges.map((r, i) => Math.max(0, r.max - r.preferred) * (slots[i].flex ?? 1));
    const totalRoom = room.reduce((a, b) => a + b, 0);
    if (totalRoom > 1e-6 && extra > 0) {
      for (let i = 0; i < slots.length; i++) {
        depths[i] = clamp(ranges[i].preferred + extra * (room[i] / totalRoom), ranges[i].min, ranges[i].max);
      }
    }
  }

  for (let i = 0; i < slots.length; i++) {
    depths[i] = clamp(snapFt(depths[i], 0.125), ranges[i].min, ranges[i].max);
  }

  let currentSum = depths.reduce((a, b) => a + b, 0);
  let residual = roundFt(target - currentSum, 3);
  let guard = 0;
  while (Math.abs(residual) >= 0.005 && guard < 200) {
    guard++;
    const step = residual > 0 ? Math.min(residual, 0.125) : Math.max(residual, -0.125);
    let moved = false;
    for (let i = 0; i < slots.length && Math.abs(residual) >= 0.005; i++) {
      const next = roundFt(depths[i] + step, 3);
      if (next >= ranges[i].min - 1e-4 && next <= ranges[i].max + 1e-4) {
        depths[i] = next;
        residual = roundFt(residual - step, 3);
        moved = true;
      }
    }
    if (!moved) break;
  }

  currentSum = depths.reduce((a, b) => a + b, 0);
  const surplus = roundFt(target - currentSum, 3);

  return {
    ok: surplus >= -0.05,
    depths,
    deficit: surplus < -0.05 ? -surplus : 0,
    surplus: Math.max(0, surplus),
  };
}
