/** Reading uploaded drawings on the server, end to end with a stand-in for both AI services. No real quota is used. */

import test from 'node:test';
import assert from 'node:assert/strict';

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../server.js';
import { score } from '../scripts/plan_accuracy.js';
import { checkReading } from '../src/server/planReader/check.js';
import { getVisionConfig } from '../src/server/planReader/config.js';
import { startFakeSupabase } from './support/fakeSupabase.js';
import { sampleReading } from './support/sampleReading.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEYS = { GEMINI_API_KEY: 'made-up-gemini-key-000000', GROQ_API_KEY: 'made-up-groq-key-000000' };
const picture = (n) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, n)]);
const good = JSON.stringify(sampleReading());
const gemini = (text) => Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
const groq = (text) => Response.json({ choices: [{ message: { content: text } }] });

/** `answer(service, call)` plays both services. */
async function site(t, answer, env = {}) {
  const fake = await startFakeSupabase();
  const calls = [];
  const readerFetch = async (url, init) => {
    const service = url.includes('googleapis') ? 'gemini' : 'groq';
    const call = { service, url, headers: init.headers, body: JSON.parse(init.body), signal: init.signal };
    calls.push(call);
    return answer(service, call, calls.length);
  };
  const app = createAppServer({ rootDir: ROOT, withPlatform: true, platformOptions: { readerFetch, env: { SUPABASE_URL: fake.url, SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_local_test', SITE_URL: 'http://localhost:9', ...KEYS, ...env } } });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  t.after(async () => {
    app.closeAllConnections();
    await new Promise((r) => app.close(r));
    await fake.close();
  });
  function browser() {
    const jar = new Map();
    return async (url, { method = 'GET', body, headers = {} } = {}) => {
      const raw = Buffer.isBuffer(body);
      const res = await fetch(url.startsWith('http') ? url : base + url, { method, redirect: 'manual', headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(method === 'GET' ? {} : { origin: base }), ...(body && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: raw || !body ? body : JSON.stringify(body) });
      for (const c of res.headers.getSetCookie()) jar.set(...c.split('; ')[0].split(/=(.*)/s));
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a page */ }
      return { status: res.status, text, json };
    };
  }
  async function person(name) {
    const go = browser();
    const email = `${name}@example.test`;
    await go('/api/auth/register', { method: 'POST', body: { fullName: `${name} Test`, email, password: 'TestHouse2026', confirmPassword: 'TestHouse2026' } });
    const hop = await fetch(fake.state.outbox.findLast((m) => m.to === email).link, { redirect: 'manual' });
    const back = new URL(hop.headers.get('location'));
    await go(back.pathname + back.search);
    const send = (n) => go('/api/plans/read', { method: 'POST', body: Buffer.isBuffer(n) ? n : picture(n) });
    const wait = async (id) => {
      for (let i = 0; i < 100; i++) {
        const r = await go(`/api/plans/read/${id}`);
        if (r.json.status !== 'waiting' && r.json.status !== 'reading') return r.json;
        await new Promise((ok) => setTimeout(ok, 20));
      }
      throw new Error('never finished');
    };
    return { go, send, wait, read: async (n) => { const r = await send(n); assert.ok(r.json.ok, r.text); return wait(r.json.id); } };
  }
  return { calls, browser, person };
}

test('a member gets a reading; the same picture again costs nothing; no key leaves the server', async (t) => {
  const { calls, person } = await site(t, () => gemini(good));
  const p = await person('asha');
  assert.deepEqual((await p.go('/api/plans/read')).json, { ok: true, isOn: true, left: 3, perDay: 3 });
  const first = await p.read(1);
  assert.equal(first.status, 'ready');
  assert.equal(first.reading.rooms.length, 7);
  assert.equal((await p.go('/api/plans/read')).json.left, 2);
  assert.equal((await p.read(1)).status, 'ready');
  assert.equal((await p.go('/api/plans/read')).json.left, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].service, 'gemini');
  assert.equal(calls[0].headers['x-goog-api-key'], KEYS.GEMINI_API_KEY);
  assert.ok(!calls[0].url.includes(KEYS.GEMINI_API_KEY));
  assert.ok(!calls[0].body.tools);
  assert.doesNotMatch(JSON.stringify(first), /made-up|gemini|groq|qwen/i);
});

test('quota, faults and bad answers fall back once to the second service', async (t) => {
  const bad = [() => new Response('{}', { status: 429 }), () => new Response('no', { status: 500 }), () => gemini('sorry, no'), () => gemini('{"rooms":[{"type":"living","pts":[["a",1]]}]}'), () => { throw new TypeError('network'); }];
  for (const [n, fail] of bad.entries()) {
    const { calls, person } = await site(t, (service) => (service === 'gemini' ? fail() : groq(good)));
    const p = await person('ravi');
    assert.equal((await p.read(n)).status, 'ready', String(n));
    assert.deepEqual(calls.map((c) => c.service), ['gemini', 'groq']);
    assert.equal(calls[1].body.reasoning_effort, 'none');
    assert.ok(calls[1].body.max_completion_tokens <= 3500);
  }
});

test('a service that never answers is given up on', async (t) => {
  const { calls, person } = await site(t, (service, call) => (service === 'groq' ? groq(good) : new Promise((_, no) => call.signal.addEventListener('abort', () => no(call.signal.reason)))), { VISION_TIMEOUT_MS: '5000' });
  const p = await person('meena');
  const { json } = await p.send(4);
  assert.equal(json.status, 'reading');
  await new Promise((r) => setTimeout(r, 5200));
  assert.equal((await p.wait(json.id)).status, 'ready');
  assert.equal(calls.length, 2);
});

test('when both fail the person is told, is not charged, and cannot use up everyone’s readings', async (t) => {
  const { calls, person } = await site(t, () => new Response('secret detail', { status: 500 }));
  const p = await person('kiran');
  const r = await p.read(1);
  assert.equal(r.status, 'failed');
  assert.match(r.message, /by hand.*not counted/);
  assert.doesNotMatch(JSON.stringify(r), /secret detail/);
  assert.equal((await p.go('/api/plans/read')).json.left, 3);
  for (let n = 2; n <= 6; n++) await p.read(n);
  const stop = await p.send(7);
  assert.equal(stop.status, 429);
  assert.equal(stop.json.code, 'DAILY_LIMIT');
  assert.equal(calls.length, 12);
});

test('the daily limits hold for one person and for the whole website', async (t) => {
  const { person } = await site(t, () => gemini(good), { VISION_SITE_DAILY_LIMIT: '4' });
  const [a, b] = [await person('one'), await person('two')];
  for (const n of [1, 2, 3]) await a.read(n);
  assert.equal((await a.send(4)).json.code, 'DAILY_LIMIT');
  await b.read(1);
  assert.equal((await b.send(2)).json.code, 'SITE_LIMIT');
});

test('one drawing is read at a time and the others are told their place in line', async (t) => {
  let release = [];
  const { calls, person } = await site(t, () => new Promise((ok) => release.push(() => ok(gemini(good)))));
  const [a, b] = [await person('first'), await person('second')];
  const [x, y] = [(await a.send(1)).json, (await b.send(2)).json];
  assert.equal(x.status, 'reading');
  assert.deepEqual([y.status, y.ahead], ['waiting', 1]);
  assert.equal(calls.length, 1);
  release[0]();
  await a.wait(x.id);
  while (release.length < 2) await new Promise((r) => setTimeout(r, 10));
  release[1]();
  assert.equal((await b.wait(y.id)).status, 'ready');
});

test('strangers, other people, wrong files and large files are refused', async (t) => {
  const { calls, browser, person } = await site(t, () => gemini(good));
  const v = browser();
  assert.equal((await v('/api/plans/read')).status, 401);
  assert.equal((await v('/api/plans/read', { method: 'POST', body: picture(1) })).status, 401);
  const [a, b] = [await person('owner'), await person('other')];
  const { id } = (await a.send(1)).json;
  assert.equal((await a.wait(id)).status, 'ready');
  assert.equal((await b.go(`/api/plans/read/${id}`)).status, 404);
  assert.equal((await a.go('/api/plans/read/not-an-id')).status, 404);
  assert.equal((await a.go('/api/plans/read', { method: 'POST', body: picture(1), headers: { origin: 'https://other.example' } })).status, 403);
  assert.equal((await a.send(Buffer.from('AC1032 this is a DWG file, not a picture'))).status, 400);
  const large = await a.send(Buffer.concat([picture(1), Buffer.alloc(3 * 1024 * 1024)])).catch(() => ({ status: 413 }));
  assert.equal(large.status, 413);
  assert.equal(calls.length, 1);
});

test('without keys, or switched off, the website says so and nothing is sent', async (t) => {
  for (const env of [{ GEMINI_API_KEY: '', GROQ_API_KEY: 'your_groq_api_key_here' }, { VISION_ENABLED: 'false' }]) {
    const { calls, person } = await site(t, () => gemini(good), env);
    const p = await person('off');
    assert.equal((await p.go('/api/plans/read')).json.isOn, false);
    const r = await p.send(1);
    assert.equal(r.status, 503);
    assert.match(r.json.message, /by hand/);
    assert.equal(calls.length, 0);
  }
});

test('answers are checked field by field', () => {
  for (const s of ['', 'null', '[]', '{"rooms":5}', '{"rooms":[{"type":"living"}]}', '{"rooms":']) assert.equal(checkReading(s), null, s);
  assert.deepEqual(checkReading('```json\n{"rooms":[]}\n```').rooms, []);
  const box = [[10, 10], [300, 10], [300, 200], [10, 200]];
  const r = checkReading(JSON.stringify({
    plot: [0, 0, 1000, 1000], evil: 1, printed: { width: '<b>30</b>', length: {} },
    rooms: [{ type: 'Master Bedroom', label: 'A<script>\u202e\nB', pts: box, size: 12, sure: 'no', extra: 1 }, { type: 'x', pts: [[1, 1], [9999, 1], [1, 3]] }, 7],
    doors: [{ at: [5, 5] }, { at: [null, 5] }, { from: [1, 2], to: [30, 2], kind: 'open' }, { from: [1, 2], to: [30, 2], kind: 'gate' }], windows: 'none', notes: ['ok', 4, {}], road: 'up', north: 'left', facing: 'East',
  }));
  assert.deepEqual(r.rooms, [{ type: 'master_bedroom', label: 'A script B', pts: box, size: '12', sure: true }]);
  assert.equal(r.skipped, 3);
  assert.deepEqual([0.2, 0.9].map((sure) => checkReading(JSON.stringify({ rooms: [{ type: 'living', pts: box, sure }] })).rooms[0].sure), [false, true]);
  assert.deepEqual(r.doors, [{ at: [5, 5], kind: 'door' }, { from: [1, 2], to: [30, 2], kind: 'open' }, { from: [1, 2], to: [30, 2], kind: 'door' }]);
  assert.deepEqual([r.road, r.north, r.facing, r.floors], [null, 'left', null, [{ level: null, box: null, plot: [0, 0, 1000, 1000] }]]);
  assert.deepEqual(checkReading(JSON.stringify({ rooms: [], floors: [{ level: 1, box: [0, 0, 400, 900], plot: 'x' }, { level: 9 }, null] })).floors, [{ level: 1, box: [0, 0, 400, 900], plot: null }, { level: null, box: null, plot: null }, { level: null, box: null, plot: null }]);
  assert.deepEqual([r.windows, r.notes, r.evil], [[], ['ok', '4'], undefined]);
  assert.equal(r.printed.length, null);
  assert.equal(getVisionConfig({ ...KEYS, VISION_GEMINI_MODEL: '../x y' }).readers[0].model, 'gemini-3-flash-preview');
});

test('the accuracy script counts found rooms, their sizes and extras', () => {
  const reading = sampleReading();
  const expected = { plot: { width: 30, length: 50 }, mark: [100, 100, 900, 900], doors: 6, windows: 4, rooms: [{ type: 'bedroom', w: 11, h: 11 }, { type: 'kitchen', w: 7.6, h: 14 }, { type: 'pooja', w: 5, h: 5 }] };
  const s = score(expected, reading);
  assert.deepEqual([s.rooms, s.found, s.close, s.extra, s.doors, s.windows], [3, 2, 1, 5, [6, 6], [4, 4]]);
});
