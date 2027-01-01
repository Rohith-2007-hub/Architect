/** Checks on everything a browser sends. Each returns clean data or throws a 400 with a plain message. */

import { cleanDesign } from '../../engine/custom/design.js';
import { cleanBrief } from '../../engine/planner/brief.js';
import { cleanTextInput } from '../securityGuard.js';

export class InputError extends Error {
  constructor(message, field = null) {
    super(message);
    this.statusCode = 400;
    this.field = field;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => UUID_RE.test(String(v || ''));

export function cleanEmail(v) {
  const email = String(v ?? '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[a-z]{2,}$/.test(email)) {
    throw new InputError('Enter a valid email address.', 'email');
  }
  return email;
}

export function cleanPassword(v, field = 'password') {
  const p = typeof v === 'string' ? v : '';
  if (p.length < 8) throw new InputError('Use at least 8 characters.', field);
  if (Buffer.byteLength(p) > 72) throw new InputError('Use 72 characters or fewer.', field);
  if (!/\p{L}/u.test(p) || !/\d/.test(p)) throw new InputError('Use at least one letter and one number.', field);
  return p;
}

export function cleanName(v, { field = 'fullName', what = 'your name', max = 80 } = {}) {
  const name = cleanTextInput(typeof v === 'string' ? v : '', max + 1).replace(/[<>]/g, '');
  if (!name) throw new InputError(`Enter ${what}.`, field);
  if (name.length > max) throw new InputError(`Use ${max} characters or fewer.`, field);
  return name;
}

/** Only a page on this site may be opened after signing in. */
export function safeNext(v, fallback = '/dashboard') {
  const s = String(v || '');
  return /^\/(?:dashboard|projects|plan-house|studio|design|account)(?:[?#][\w=&%.-]*)?$/.test(s) ? s : fallback;
}

const small = (v) => (Number.isInteger(v) && v >= 0 && v <= 9 ? v : 0);
export const cleanView = (b) => ({ selected_option: small(b?.option), selected_floor: small(b?.floor) });

const FT = { ft: 1, m: 3.280839895, yd: 3 };

/** A plan made by the designer: the answers it was drawn from and the drawn options. */
export function cleanPlan(plan) {
  const input = plan?.input;
  const result = plan?.result;
  const bad = () => new InputError('This plan could not be read, so it was not saved.');
  if (!input || typeof input !== 'object' || !result || typeof result !== 'object') throw bad();
  if (result.feasible !== true || !Array.isArray(result.candidates)) throw bad();
  if (result.candidates.length < 1 || result.candidates.length > 6) throw bad();
  if (!result.candidates.every((c) => c && Array.isArray(c.floors) && c.floors.length >= 1 && c.floors.length <= 3 && c.plotGeom)) throw bad();
  const pick = (v, list) => {
    if (!list.includes(v)) throw bad();
    return v;
  };
  const unit = pick(input.unit, ['ft', 'm', 'yd']);
  const feet = (v) => {
    const n = Math.round(Number(v) * FT[unit] * 100) / 100;
    if (!(n > 0 && n <= 1000)) throw bad();
    return n;
  };
  const width = feet(input.plotWidth);
  const length = feet(input.plotLength);
  // A house drawn by hand may have no bedroom yet.
  let own = {};
  if (input.design !== undefined) {
    const design = cleanDesign(input.design, width, length);
    if (!design || result.candidates.length !== 1) throw bad();
    own = { design };
    // The answers it was planned from: kept only when they still read as such.
    if (input.brief !== undefined) {
      const { brief, errors } = cleanBrief(input.brief);
      own.brief = errors.length ? undefined : brief;
    }
  }
  const bhk = own.design && !input.bhk ? null : Number(input.bhk);
  if (bhk !== null && (!Number.isInteger(bhk) || bhk < 1 || bhk > (own.design ? 80 : 20))) throw bad();
  return {
    plan: { format: 1, input: { ...input, ...own }, result },
    summary: {
      plot_width_ft: width,
      plot_length_ft: length,
      plot_unit: unit,
      facing_direction: pick(input.facing, ['north', 'east', 'south', 'west']),
      floors: pick(input.floors, ['G', 'G+1', 'G+2']),
      bhk: bhk && Math.min(bhk, 20),
    },
  };
}

/** The real type of an image, judged by its first bytes and not by what the browser claims. */
export function sniffImage(buf) {
  if (buf.length > 12) {
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
    if (buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { mime: 'image/png', ext: 'png' };
    if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}
