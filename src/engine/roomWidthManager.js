/**
 * Room Width Manager (Stage E, §8).
 * Allocates clear internal room widths along the plot-frontage axis jointly
 * across rooms sharing a horizontal row/strip, strictly honoring the
 * configured [min, preferred, max] ranges in config/widthProfiles.js.
 */

import { snapFt, clamp, roundFt } from './config/units.js';
import { getWidthProfileForPlot, WALL_CONFIG } from './config/widthProfiles.js';

/**
 * Resolve width range { min, preferred, max } for a room type and plot frontage.
 * For dog-leg staircases, two clear flights + rail gap occupy the bay width.
 */
export function getRoomWidthRange(roomType, plotWidthFt, extra = {}) {
  const { ranges } = getWidthProfileForPlot(plotWidthFt);
  const base = ranges[roomType];
  if (!base) {
    return { min: 4, preferred: 6, max: 12 };
  }
  if (roomType === 'staircase' && extra.stairType === 'dogleg') {
    const gap = 0.5;
    return {
      min: roundFt(base.min * 2 + gap, 3),
      preferred: roundFt(base.preferred * 2 + gap, 3),
      max: roundFt(base.max * 2 + gap, 3),
    };
  }
  return applyWidthBias({ ...base }, roomType, extra.aiPreferences, extra.roomId || null);
}

const GROUND_TYPE_TO_ID = Object.freeze({
  living: 'f0_living',
  drawing: 'f0_drawing',
  dining: 'f0_dining',
  kitchen: 'f0_kitchen',
  pooja: 'f0_pooja',
  utility: 'f0_utility',
  master_bedroom: 'f0_bed_master',
  other_bedroom: 'f0_bed_2',
  attached_bath: 'f0_bath_master',
  common_bath: 'f0_bath_common',
});

/**
 * Resolve an optional roomSizeBias entry for a room slot without leaking across floors.
 */
export function resolveRoomSizeBias(roomType, aiPreferences, roomId = null, floorIdx = 0) {
  if (!aiPreferences?.roomSizeBias) return null;
  const biasMap = aiPreferences.roomSizeBias;
  if (roomId && biasMap[roomId]) return biasMap[roomId];
  if (floorIdx === 0) {
    const groundId = GROUND_TYPE_TO_ID[roomType];
    if (groundId && biasMap[groundId]) return biasMap[groundId];
    if (biasMap[roomType]) return biasMap[roomType];
  }
  return null;
}

/**
 * Safely shift preferred width and flex within configured [min, max] bounds
 * based on optional AI modification preferences. Never breaches configured profile limits.
 */
export function applyWidthBias(range, roomType, aiPreferences, roomId = null, floorIdx = 0) {
  const bias = resolveRoomSizeBias(roomType, aiPreferences, roomId, floorIdx);
  if (!bias) return range;

  const out = { ...range };
  if (Number.isFinite(bias.targetWidthFt)) {
    out.preferred = clamp(roundFt(bias.targetWidthFt, 3), out.min, out.max);
  } else if (Number.isFinite(bias.widthDelta)) {
    out.preferred = clamp(roundFt(out.preferred + bias.widthDelta, 3), out.min, out.max);
  }
  if (Number.isFinite(bias.flex)) {
    out.flex = clamp(bias.flex, 0.25, 3.5);
  }
  return out;
}

/**
 * Allocate widths for an ordered list of adjacent rooms spanning `availableWidth`
 * (excluding outer walls, INCLUDING internal walls between items).
 *
 * Strategy:
 *   1. Compute each slot's [min, preferred, max].
 *   2. Check feasibility: sum(min) + walls <= availableWidth <= sum(max) + walls (with small elastic flag if > max).
 *   3. Start from preferred widths, proportionally compress toward min OR expand toward max
 *      so no single room is starved to min or bloated unnecessarily.
 *
 * @param {Array<{ type: string, min?: number, preferred?: number, max?: number, flex?: number }>} slots
 * @param {number} availableWidth Clear interior span across the strip (feet)
 * @param {number} [wallThickness] Default internal wall thickness (0.375 ft)
 * @returns {{ ok: boolean, widths: number[], deficit: number, surplus: number, reason?: string }}
 */
export function allocateStripWidths(slots, availableWidth, wallThickness = WALL_CONFIG.internal) {
  if (!slots || slots.length === 0) {
    return { ok: true, widths: [], deficit: 0, surplus: availableWidth };
  }

  const wallTotal = wallThickness * Math.max(0, slots.length - 1);
  const target = availableWidth - wallTotal;

  let sumMin = 0;
  let sumPref = 0;
  let sumMax = 0;
  for (const s of slots) {
    sumMin += s.min;
    sumPref += s.preferred;
    sumMax += s.max;
  }

  if (target < sumMin - 0.02) {
    return {
      ok: false,
      widths: slots.map((s) => s.min),
      deficit: roundFt(sumMin - target, 3),
      surplus: 0,
      reason: `Strip requires at least ${roundFt(sumMin + wallTotal, 2)} ft, available is ${roundFt(availableWidth, 2)} ft.`,
    };
  }

  const widths = slots.map((s) => s.preferred);

  if (target < sumPref) {
    // Compress proportionally from preferred down toward min (never below min)
    const need = sumPref - target;
    const slack = slots.map((s) => Math.max(0, s.preferred - s.min));
    const totalSlack = slack.reduce((a, b) => a + b, 0);
    if (totalSlack > 1e-6) {
      for (let i = 0; i < slots.length; i++) {
        widths[i] = slots[i].preferred - need * (slack[i] / totalSlack);
      }
    }
  } else if (target > sumPref) {
    // Expand proportionally from preferred up toward max
    const extra = Math.min(target - sumPref, sumMax - sumPref);
    const room = slots.map((s) => Math.max(0, s.max - s.preferred) * (s.flex ?? 1));
    const totalRoom = room.reduce((a, b) => a + b, 0);
    if (totalRoom > 1e-6 && extra > 0) {
      for (let i = 0; i < slots.length; i++) {
        widths[i] = clamp(slots[i].preferred + extra * (room[i] / totalRoom), slots[i].min, slots[i].max);
      }
    }
  }

  // Snap to clean 0.125 ft (1.5") increments and absorb rounding residue safely within [min, max]
  for (let i = 0; i < slots.length; i++) {
    widths[i] = clamp(snapFt(widths[i], 0.125), slots[i].min, slots[i].max);
  }

  let currentSum = widths.reduce((a, b) => a + b, 0);
  let residual = roundFt(target - currentSum, 3);

  // Distribute residual in small steps respecting bounds
  let guard = 0;
  while (Math.abs(residual) >= 0.005 && guard < 200) {
    guard++;
    const step = residual > 0 ? Math.min(residual, 0.125) : Math.max(residual, -0.125);
    let moved = false;
    for (let i = 0; i < slots.length && Math.abs(residual) >= 0.005; i++) {
      const next = roundFt(widths[i] + step, 3);
      if (next >= slots[i].min - 1e-4 && next <= slots[i].max + 1e-4) {
        widths[i] = next;
        residual = roundFt(residual - step, 3);
        moved = true;
      }
    }
    if (!moved) break;
  }

  currentSum = widths.reduce((a, b) => a + b, 0);
  const surplus = roundFt(target - currentSum, 3);

  return {
    ok: Math.abs(surplus) <= 0.05 || surplus > 0, // if surplus > 0, strip exceeds sumMax and needs filler/larger setback
    widths,
    deficit: surplus < -0.05 ? -surplus : 0,
    surplus: Math.max(0, surplus),
  };
}
