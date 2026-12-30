/**
 * How well are uploaded plans read? Tries each AI service on its own and compares the answers with
 * what a person wrote down.
 *
 *   node scripts/plan_accuracy.js <folder>          shows what would be sent, sends nothing
 *   node scripts/plan_accuracy.js <folder> --yes    sends the pictures; uses the real daily free quota
 *
 * For every picture (jpg, png or webp; one floor, cropped, road at the bottom) the folder holds a
 * file of the same name ending in .json:
 *   { "plot": { "width": 30, "length": 50 }, "mark": [100, 100, 900, 900], "doors": 7, "windows": 9,
 *     "rooms": [ { "type": "kitchen", "w": 8, "h": 10 }, ... ] }
 * Sizes are in feet, w along the road. `mark` is the plot boundary on the picture, 0 to 1000.
 * Room types are the words in src/server/planReader/prompt.js.
 */

import fs from 'node:fs';
import path from 'node:path';

import { boxOf } from '../src/engine/custom/shapes.js';
import { toPlot } from '../src/engine/custom/fromReading.js';
import { loadEnvFile, scrubSecrets } from '../src/server/envLoader.js';
import { checkReading } from '../src/server/planReader/check.js';
import { getVisionConfig } from '../src/server/planReader/config.js';
import { READERS } from '../src/server/planReader/readers.js';
import { sniffImage } from '../src/server/platform/validate.js';

const WAIT_MS = 65000; // the free limit of 8,000 tokens a minute allows one picture a minute
const SAME = { hall: 'living', other_bedroom: 'bedroom', toilet: 'common_bath', bath: 'common_bath', sitout: 'verandah', porch: 'verandah', open_terrace: 'balcony' };
const kind = (t) => SAME[t] || t;

/** Pairs each expected room with the read room of the same kind whose size is closest. */
export function score(expected, reading) {
  const m = expected.mark;
  const put = toPlot({ x: m[0], y: m[1], w: m[2] - m[0], h: m[3] - m[1] }, { x: 0, y: 0, w: expected.plot.width, h: expected.plot.length });
  const seen = reading.rooms.map((r) => ({ kind: kind(r.type), ...boxOf(r.pts.map(put)) }));
  const off = (a, b) => Math.max(Math.abs(a.w - b.w) / b.w, Math.abs(a.h - b.h) / b.h);
  const pairs = expected.rooms.flatMap((e, i) => seen.map((s, k) => ({ i, k, off: off(s, e), ok: s.kind === kind(e.type) }))).filter((p) => p.ok).sort((a, b) => a.off - b.off);
  const [used, taken, errors] = [new Set(), new Set(), []];
  for (const p of pairs) {
    if (used.has(p.i) || taken.has(p.k)) continue;
    used.add(p.i);
    taken.add(p.k);
    errors.push(p.off);
  }
  return {
    rooms: expected.rooms.length, found: used.size, extra: seen.length - taken.size, close: errors.filter((e) => e <= 0.1).length, errors,
    doors: [reading.doors.length, expected.doors ?? null], windows: [reading.windows.length, expected.windows ?? null],
  };
}

const percent = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : 'none');

async function main() {
  const [folder, ...flags] = process.argv.slice(2);
  if (!folder || !fs.existsSync(folder)) {
    console.log('Give a folder with pictures and their expected answers. See the top of this file.');
    return;
  }
  loadEnvFile(process.cwd());
  const { readers, timeoutMs } = getVisionConfig();
  const plans = fs.readdirSync(folder).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort().map((f) => {
    const file = path.join(folder, f.replace(/\.\w+$/, '.json'));
    return { f, image: fs.readFileSync(path.join(folder, f)), expected: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null };
  });
  const ready = plans.filter((p) => p.expected && sniffImage(p.image));
  for (const p of plans.filter((q) => !ready.includes(q))) console.log(`Skipped ${p.f}: ${p.expected ? 'not a picture' : 'no expected answer'}`);
  console.log(`${ready.length} plans, ${readers.map((r) => `${r.name} (${r.model})`).join(' and ') || 'no AI key set'}: ${ready.length * readers.length} requests of your free quota.`);
  if (ready.length < 10) console.log('Fewer than 10 plans: read the result as a first impression only.');
  if (!flags.includes('--yes')) {
    console.log('Nothing was sent. Add --yes to run.');
    return;
  }
  for (const r of readers) {
    const total = { rooms: 0, found: 0, extra: 0, close: 0, failed: 0 };
    console.log(`\n${r.name}`);
    for (const [i, p] of ready.entries()) {
      if (i && r.name === 'groq') await new Promise((ok) => setTimeout(ok, WAIT_MS));
      const from = Date.now();
      let reading = null;
      let why = 'answer could not be used';
      try {
        reading = checkReading(await READERS[r.name]({ ...r, fetchImpl: fetch, image: p.image, mime: sniffImage(p.image).mime, timeoutMs }));
      } catch (err) {
        why = scrubSecrets(err.message);
      }
      total.rooms += p.expected.rooms.length; // a plan that was not read counts as not found
      if (!reading) {
        total.failed += 1;
        console.log(`  ${p.f}: not read (${why})`);
        continue;
      }
      const s = score(p.expected, reading);
      for (const k of ['found', 'extra', 'close']) total[k] += s[k];
      console.log(`  ${p.f}: ${s.found} of ${s.rooms} rooms, ${s.close} within 10% in size, ${s.extra} extra, doors ${s.doors.join('/')}, windows ${s.windows.join('/')}, ${Math.round((Date.now() - from) / 1000)} s`);
    }
    console.log(`  Total: ${percent(total.found, total.rooms)} of rooms found with the right kind, ${percent(total.close, total.found)} of those within 10% in size, ${total.extra} extra, ${total.failed} plans not read. Goal: 90% found, sides within 10%.`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) await main();
