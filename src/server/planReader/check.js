/** The model's answer is not trusted: only known fields with sensible values are kept. */

const text = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);

/** A place on the picture. A little outside is pulled in; anything else is refused. */
function point(p) {
  if (!Array.isArray(p) || p.length !== 2 || !p.every((n) => typeof n === 'number' && n >= -30 && n <= 1030)) return null;
  return p.map((n) => Math.max(0, Math.min(1000, Math.round(n * 10) / 10)));
}

const oneOf = (v, words) => (words.includes(v) ? v : null);

/** Two opposite corners as [left, top, right, bottom], or null. */
function rectangle(v) {
  const [a, b] = Array.isArray(v) && v.length === 4 ? [point(v.slice(0, 2)), point(v.slice(2))] : [];
  return a && b && b[0] - a[0] > 50 && b[1] - a[1] > 50 ? [...a, ...b] : null;
}

/** A clean reading, or null when the answer cannot be used at all. */
export function checkReading(raw) {
  let data;
  try {
    const s = String(raw);
    data = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.rooms)) return null;
  let skipped = Math.max(0, data.rooms.length - 60);
  const keep = (v, max, read) => list(v, max).map((o) => {
    const ok = o && typeof o === 'object' ? read(o) : null;
    if (!ok) skipped += 1;
    return ok;
  }).filter(Boolean);

  const rooms = keep(data.rooms, 60, (r) => {
    const pts = list(r.pts, 40).map(point);
    if (pts.length < 3 || pts.includes(null)) return null;
    const [xs, ys] = [0, 1].map((k) => pts.map((p) => p[k]));
    if (Math.max(...xs) - Math.min(...xs) < 5 || Math.max(...ys) - Math.min(...ys) < 5) return null;
    return { type: text(r.type, 30).toLowerCase().replace(/[^a-z]+/g, '_') || 'other', label: text(r.label, 40), pts, size: text(r.size, 40) || null, sure: typeof r.sure === 'number' ? r.sure >= 0.6 : r.sure !== false };
  });
  if (data.rooms.length && !rooms.length) return null;
  const doors = keep(data.doors, 80, (d) => {
    const kind = d.main === true ? 'main' : oneOf(d.kind, ['main', 'open']) || 'door';
    const [from, to, at] = [point(d.from), point(d.to), point(d.at)];
    return from && to ? { from, to, kind } : at && { at, kind };
  });
  const windows = keep(data.windows, 80, (w) => {
    const [from, to] = [point(w.from), point(w.to)];
    return from && to && { from, to };
  });
  const floors = list(data.floors, 4).map((f) => ({ level: [0, 1, 2].includes(f?.level) ? f.level : null, box: rectangle(f?.box), plot: rectangle(f?.plot) }));
  if (!floors.length && rectangle(data.plot)) floors.push({ level: null, box: null, plot: rectangle(data.plot) });
  const sides = ['top', 'right', 'bottom', 'left'];
  return {
    road: oneOf(data.road, sides), north: oneOf(data.north, sides), facing: oneOf(data.facing, ['north', 'south', 'east', 'west']), floors,
    printed: { width: text(data.printed?.width, 20) || null, length: text(data.printed?.length, 20) || null },
    rooms, doors, windows, skipped,
    notes: list(data.notes, 5).map((n) => text(n, 160)).filter(Boolean),
  };
}
