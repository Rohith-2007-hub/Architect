/** What a reader could answer for a simple 30 × 50 ft plan whose plot boundary fills 100..900 of the picture. */
const at = (x, y) => [Math.round(100 + (x / 30) * 800), Math.round(100 + (y / 50) * 800)];
const box = (x0, y0, x1, y1) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

export const PLOT = { plotWidth: 30, plotLength: 50, facing: 'south' };
export const sampleReading = () => ({
  road: 'bottom', north: 'top', facing: null,
  floors: [{ level: 0, box: null, plot: [100, 100, 900, 900] }],
  printed: { width: "30'", length: "50'" },
  rooms: [
    { type: 'bedroom', label: 'Bed Room 1', pts: box(3, 4, 14, 15), size: "11'0\" x 11'0\"", sure: true },
    { type: 'attached_bath', label: 'Toilet', pts: box(14.4, 4, 19, 11.5), size: null, sure: true },
    { type: 'kitchen', label: 'Kitchen', pts: box(19.4, 4, 27, 15), size: "7'6\" x 11'", sure: false },
    { type: 'living', label: 'Hall', pts: box(3, 15.4, 27, 30), size: "24' x 14'6\"", sure: true },
    { type: 'other', label: 'Study', pts: box(3, 30.4, 13, 39), size: "14' x 8'6\"", sure: true },
    { type: 'verandah', label: 'Sit out', pts: box(13.5, 30.4, 27, 34), size: null, sure: true },
    { type: 'car', label: 'Parking', pts: box(17, 34.5, 26, 49), size: null, sure: true },
  ],
  doors: [
    { from: at(18, 30.3), to: at(22, 30.3), kind: 'main' }, { from: at(9.5, 15.2), to: at(12.5, 15.2), kind: 'door' }, { from: at(14.2, 8), to: at(14.2, 10.5), kind: 'door' },
    { from: at(20, 15.2), to: at(24, 15.2), kind: 'open' }, { from: at(8.5, 30.2), to: at(11.5, 30.2), kind: 'door' }, { from: at(29.5, 47), to: at(29.5, 49.5), kind: 'door' },
  ],
  windows: [
    { from: at(5, 3.8), to: at(9, 3.8) }, { from: at(27.2, 7), to: at(27.2, 11) }, { from: at(2.8, 20), to: at(2.8, 25) }, { from: at(16, 3.8), to: at(17.5, 3.8) },
  ],
  skipped: 0,
  notes: ['The north arrow is faint.'],
});

/** The same picture turned to the right by quarter turns. */
export function turnedReading(reading, turns) {
  const sides = ['top', 'right', 'bottom', 'left'];
  let r = structuredClone(reading);
  for (let i = 0; i < turns; i++) {
    const p = ([x, y]) => [1000 - y, x];
    const b = (v) => v && [1000 - v[3], v[0], 1000 - v[1], v[2]];
    const s = (v) => v && sides[(sides.indexOf(v) + 1) % 4];
    r = {
      ...r, road: s(r.road), north: s(r.north), floors: r.floors.map((f) => ({ ...f, box: b(f.box), plot: b(f.plot) })),
      rooms: r.rooms.map((q) => ({ ...q, pts: q.pts.map(p) })), doors: r.doors.map((d) => ({ ...d, from: p(d.from), to: p(d.to) })), windows: r.windows.map((w) => ({ from: p(w.from), to: p(w.to) })),
    };
  }
  return r;
}

/** What is seen of it when the picture is cut to this part: x, y, width and height from 0 to 1. */
export function trimmedReading(reading, [x, y, w, h]) {
  const p = (q) => [Math.round((q[0] - x * 1000) / w), Math.round((q[1] - y * 1000) / h)];
  const b = (v) => v && [...p(v.slice(0, 2)), ...p(v.slice(2))];
  return {
    ...reading, floors: reading.floors.map((f) => ({ ...f, box: b(f.box), plot: b(f.plot) })),
    rooms: reading.rooms.map((q) => ({ ...q, pts: q.pts.map(p) })), doors: reading.doors.map((d) => ({ ...d, from: p(d.from), to: p(d.to) })), windows: reading.windows.map((q) => ({ from: p(q.from), to: p(q.to) })),
  };
}
