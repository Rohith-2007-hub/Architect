/**
 * The few Python behaviours houseRules.js relies on (that file is converted from the scripts
 * in blender/ by scripts/house_to_web.py): empty lists count as false, lists compare by
 * content, negative indexes count from the end, and so on.
 */

export const $TAU = Math.PI * 2;

/** Python truth. */
export function $t(v) {
  if (!v) return false;
  if (typeof v !== 'object') return true;
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof Set) return v.size > 0;
  if (Object.getPrototypeOf(v) !== Object.prototype) return true;
  for (const _ in v) return true;
  return false;
}
export const $and = (a, rest) => ($t(a) ? rest() : a);
export const $or = (a, rest) => ($t(a) ? a : rest());

/** What a `for` loop walks over: list items, set members, or dictionary keys. */
export const $it = (v) => (Array.isArray(v) || v instanceof Set || typeof v === 'string' ? v : Object.keys(v));
export const $arr = (v) => (Array.isArray(v) ? v : [...$it(v)]);

export const $add = (a, b) => (Array.isArray(a) ? a.concat(b) : a + b);
export function $iadd(a, b) {
  if (!Array.isArray(a)) return a + b;
  for (const x of $it(b)) a.push(x);
  return a;
}
export const $extend = $iadd;
export const $union = (a, b) => new Set([...a, ...b]);
export function $rep(list, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(...list);
  return out;
}

export function $eq(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return a == b;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => $eq(x, b[i]));
  return false;
}
export function $in(x, box) {
  if (Array.isArray(box)) return box.some((y) => $eq(x, y));
  if (box instanceof Set) return box.has(x);
  if (typeof box === 'string') return box.includes(x);
  return Object.hasOwn(box, x);
}

export function $ix(v, k) {
  if (typeof k === 'boolean') return v[Number(k)];
  return typeof k === 'number' && k < 0 && Array.isArray(v) ? v[v.length + k] : v[k];
}
export function $slice(v, from, to, step) {
  if (step === -1 && from == null && to == null) return [...v].reverse();
  const part = v.slice(from ?? 0, to ?? undefined);
  if (step == null || step === 1) return part;
  if (step < 1) throw new Error('unsupported step');
  return [...part].filter((_, i) => i % step === 0);
}
export const $get = (d, k, other = null) => (d[k] === undefined ? other : d[k]);
export function $setdefault(d, k, v) {
  if (d[k] === undefined) d[k] = v;
  return d[k];
}
export const $values = (d) => Object.values(d);
export const $items = (d) => Object.entries(d);
export const $dict = (d) => ({ ...d });
export const $join = (s, list) => $arr(list).join(s);

export const $len = (v) => (Array.isArray(v) || typeof v === 'string' ? v.length : v instanceof Set ? v.size : Object.keys(v).length);
export function $range(a, b, step = 1) {
  const [from, to] = b === undefined ? [0, a] : [a, b];
  const out = [];
  if (step > 0) for (let i = from; i < to; i += step) out.push(i);
  else for (let i = from; i > to; i += step) out.push(i);
  return out;
}
export const $enumerate = (v, from = 0) => $arr(v).map((x, i) => [i + from, x]);
export function $zip(...lists) {
  const all = lists.map($arr);
  return $range(Math.min(...all.map((l) => l.length))).map((i) => all.map((l) => l[i]));
}
export const $map = (f, v) => $arr(v).map((x) => f(x));
export const $list = (v = []) => [...$it(v)];
export const $tuple = $list;
export const $set = (v = []) => new Set($it(v));
export const $reversed = (v) => [...$it(v)].reverse();
export const $next = (list, other = null) => (list.length ? list[0] : other);
export const $any = (v) => $arr(v).some($t);
export const $all = (v) => $arr(v).every($t);
export const $sum = (v) => $arr(v).reduce((a, b) => a + b, 0);

export function $cmp(a, b) {
  if (Array.isArray(a)) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const c = $cmp(a[i], b[i]);
      if (c) return c;
    }
    return a.length - b.length;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}
export function $sorted(v, key = null, reverse = false) {
  const rows = $arr(v).map((x) => [key ? key(x) : x, x]);
  rows.sort((a, b) => (reverse ? $cmp(b[0], a[0]) : $cmp(a[0], b[0])));
  return rows.map((r) => r[1]);
}
export function $sort(v, key = null) {
  const s = $sorted(v, key);
  for (let i = 0; i < s.length; i++) v[i] = s[i];
}
function best(v, key, other, sign) {
  let out;
  let top;
  let found = false;
  for (const x of $it(v)) {
    const k = key ? key(x) : x;
    if (!found || $cmp(k, top) * sign > 0) [out, top, found] = [x, k, true];
  }
  if (!found && other === undefined) throw new Error('empty list');
  return found ? out : other;
}
export const $max = (v, key = null, other) => best(v, key, other, 1);
export const $min = (v, key = null, other) => best(v, key, other, -1);

export const $float = Number;
export const $int = (v) => Math.trunc(Number(v));
export const $str = String;
export const $ord = (c) => c.codePointAt(0);
export const $mod = (a, b) => ((a % b) + b) % b;
export const $copysign = (a, b) => (b < 0 || Object.is(b, -0) ? -Math.abs(a) : Math.abs(a));
export const $fix = (v, n) => Number(v).toFixed(n);
export function $round(v, n = 0) {
  if (n) return Number(Number(v).toFixed(n));
  const r = Math.round(v);
  return Math.abs(v % 1) === 0.5 && r % 2 ? r - 1 : r;
}
export const $vec = ([x, y, z]) => ({ x, y, z });
