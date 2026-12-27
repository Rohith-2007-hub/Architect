/**
 * Unit conversion and precision helpers.
 * Internal canonical unit: feet (ft), stored as IEEE-754 numbers rounded cleanly
 * to avoid floating-point boundary drift.
 */

export const EPS = 1e-4; // ~0.0012 inches
export const FT_PER_METER = 3.280839895013123;
export const FT_PER_YARD = 3;
export const IN_PER_FT = 12;

export const SUPPORTED_UNITS = Object.freeze({
  ft: { id: 'ft', label: 'Feet (ft)', toFeet: 1, fromFeet: 1 },
  m: { id: 'm', label: 'Meters (m)', toFeet: FT_PER_METER, fromFeet: 1 / FT_PER_METER },
  yd: { id: 'yd', label: 'Yards (yd)', toFeet: FT_PER_YARD, fromFeet: 1 / FT_PER_YARD },
});

/** Round a foot value to nearest 1/16 inch? Use 0.001 ft for exactness, 1/8 ft (1.5") or 0.0625 ft for layout grid. */
export function roundFt(val, decimals = 3) {
  const f = Math.pow(10, decimals);
  return Math.round(val * f) / f;
}

/** Snap to clean architectural increment (default 0.125 ft = 1.5 inches, keeps 0.375 & 0.75 exact). */
export function snapFt(val, step = 0.125) {
  return roundFt(Math.round(val / step) * step, 3);
}

/** Convert user value in `unit` to internal feet. */
export function toFeet(value, unit = 'ft') {
  const def = SUPPORTED_UNITS[unit];
  if (!def) throw new Error(`Unsupported unit: ${unit}`);
  return Number(value) * def.toFeet;
}

/** Convert internal feet back to `unit`. */
export function fromFeet(feet, unit = 'ft') {
  const def = SUPPORTED_UNITS[unit];
  if (!def) throw new Error(`Unsupported unit: ${unit}`);
  return Number(feet) * def.fromFeet;
}

/** Format a length in feet for display in the selected unit. */
export function formatLength(feet, unit = 'ft', compact = false) {
  if (!Number.isFinite(feet)) return '—';
  if (unit === 'm') {
    const m = fromFeet(feet, 'm');
    return `${m.toFixed(compact ? 1 : 2)} m`;
  }
  if (unit === 'yd') {
    const yd = fromFeet(feet, 'yd');
    return `${yd.toFixed(compact ? 1 : 2)} yd`;
  }
  // Feet & inches format for realistic architectural readability
  const totalInches = Math.round(feet * 12);
  const ft = Math.floor(totalInches / 12);
  const inches = totalInches % 12;
  if (inches === 0) return `${ft}'`;
  return `${ft}'-${inches}"`;
}

/** Format room dimensions "W × H" in selected unit. */
export function formatDims(wFt, hFt, unit = 'ft') {
  if (unit === 'm') {
    return `${fromFeet(wFt, 'm').toFixed(2)} × ${fromFeet(hFt, 'm').toFixed(2)} m`;
  }
  if (unit === 'yd') {
    return `${fromFeet(wFt, 'yd').toFixed(2)} × ${fromFeet(hFt, 'yd').toFixed(2)} yd`;
  }
  return `${formatLength(wFt, 'ft')} × ${formatLength(hFt, 'ft')}`;
}

/** Land area in cents (1 cent = 1/100 acre = 435.6 sq ft), as quoted on South Indian sale deeds. */
export const SQFT_PER_CENT = 435.6;

export function toCents(sqFt) {
  return Number(sqFt) / SQFT_PER_CENT;
}

export function formatCents(sqFt) {
  return `${toCents(sqFt).toFixed(2)} cents`;
}

/** Format area in sq ft or sq m / sq yd. */
export function formatArea(sqFt, unit = 'ft') {
  if (unit === 'm') {
    return `${(sqFt / (FT_PER_METER * FT_PER_METER)).toFixed(1)} sq m`;
  }
  if (unit === 'yd') {
    return `${(sqFt / 9).toFixed(1)} sq yd`;
  }
  return `${Math.round(sqFt)} sq ft`;
}

export function approxEq(a, b, tol = EPS) {
  return Math.abs(a - b) <= tol;
}

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function intervalOverlap(a0, a1, b0, b1) {
  const lo = Math.max(a0, b0);
  const hi = Math.min(a1, b1);
  return hi > lo ? [lo, hi] : null;
}

export function rectsOverlapArea(a, b) {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (ox <= EPS || oy <= EPS) return 0;
  return ox * oy;
}

export function rectContains(outer, inner, tol = EPS) {
  return (
    inner.x >= outer.x - tol &&
    inner.y >= outer.y - tol &&
    inner.x + inner.w <= outer.x + outer.w + tol &&
    inner.y + inner.h <= outer.y + outer.h + tol
  );
}
