/**
 * A plan inside a web address. Only what the plan is drawn from travels, never a name or an account,
 * and it sits after the "#", which browsers do not send to any server. The page that opens it draws
 * the plan again with the same rules.
 */
import { cleanDesign } from '../engine/custom/design.js';
import { toFeet } from '../engine/config/units.js';

const LONGEST = 24000; // letters in an address
const MOST_BYTES = 200000; // once unpacked, so that a tiny address cannot grow without end
const FIELDS = ['unit', 'plotWidth', 'plotLength', 'facing', 'buildingType', 'floors', 'bhk', 'parking', 'hasPooja', 'hasDrawing', 'aiPreferences'];
const ONE_OF = { unit: ['ft', 'm', 'yd'], facing: ['north', 'east', 'south', 'west'], floors: ['G', 'G+1', 'G+2'] };

const through = (bytes, stream) => new Blob([bytes]).stream().pipeThrough(stream).getReader();

async function readAll(reader, limit) {
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      reader.cancel().catch(() => {});
      throw new Error('Too long');
    }
    parts.push(value);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

export async function packPlan({ input, option = 0 }) {
  const kept = Object.fromEntries([...FIELDS, 'design'].filter((k) => input[k] !== undefined && input[k] !== null).map((k) => [k, input[k]]));
  const bytes = await readAll(through(new TextEncoder().encode(JSON.stringify({ v: 1, input: kept, option })), new CompressionStream('deflate-raw')), LONGEST);
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  const code = btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (code.length > LONGEST) throw new Error('Too long');
  return code;
}

/** The plan in an address, checked piece by piece, or null when it is not one. */
export async function unpackPlan(code) {
  try {
    if (!/^[\w-]{8,}$/.test(code) || code.length > LONGEST) return null;
    const packed = Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const data = JSON.parse(new TextDecoder().decode(await readAll(through(packed, new DecompressionStream('deflate-raw')), MOST_BYTES)));
    const from = data?.input;
    if (data?.v !== 1 || !from || typeof from !== 'object') return null;
    for (const [k, list] of Object.entries(ONE_OF)) if (!list.includes(from[k])) return null;
    const width = toFeet(Number(from.plotWidth), from.unit);
    const length = toFeet(Number(from.plotLength), from.unit);
    if (!(width >= 10 && width <= 110 && length >= 10 && length <= 110)) return null;
    const input = Object.fromEntries(FIELDS.filter((k) => from[k] !== undefined).map((k) => [k, from[k]]));
    if (from.design !== undefined) {
      const design = cleanDesign(from.design, width, length);
      if (!design || !design.rooms.length) return null;
      return { input: { unit: from.unit, plotWidth: width, plotLength: length, facing: from.facing, floors: from.floors, buildingType: 'individual', bhk: Number.isInteger(from.bhk) ? from.bhk : null, design }, option: 0 };
    }
    return { input, option: Number.isInteger(data.option) && data.option >= 0 && data.option <= 5 ? data.option : 0 };
  } catch {
    return null;
  }
}
