/**
 * Accounts, saved projects and who may reach what, checked end to end over HTTP against
 * the stand-in Supabase. Everything runs on this computer with made-up people.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../server.js';
import { generateFloorPlans } from '../src/engine/floorPlanEngine.js';
import { FEATURES } from '../src/web/features.js';
import { READY_PLANS } from '../src/web/readyPlans.js';
import { getPlatformConfig } from '../src/server/platform/config.js';
import { safeNext } from '../src/server/platform/validate.js';
import { startFakeSupabase } from './support/fakeSupabase.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASSWORD = 'TestHouse2026';
const input = { unit: 'ft', plotWidth: 30, plotLength: 50, facing: 'east', buildingType: 'individual', floors: 'G', bhk: 2, parking: 'single_car', hasPooja: true, hasDrawing: false };
const plan = JSON.parse(JSON.stringify({ input, result: generateFloorPlans(input) }));
const JOB = 'job_00000000-0000-4000-8000-000000000001';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60)]);

/** Stands in for Blender: a "house" is ready when the test says so. */
function fakeJobs() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmh-'));
  const jobs = new Map();
  return {
    dir, jobs, config: { enabled: true },
    async submit(scene) {
      const [id, hash] = scene?.second ? [`${JOB}b`, 'def456def456def456def456'] : [JOB, 'abc123abc123abc123abc123'];
      const job = jobs.get(id) || { ok: true, jobId: id, hash, status: 'running', stage: 'building' };
      jobs.set(id, job);
      return { ...job };
    },
    getJob: (id) => jobs.get(id) || null,
    resolveModelFilePath: (hash, name) => path.join(dir, `${hash}-${name}`),
    finish(id = JOB) {
      const job = jobs.get(id);
      for (const [name, body] of [['house.glb', 'glTF-bytes'], ['preview.png', 'png-bytes'], ['manifest.json', '{}']]) {
        fs.writeFileSync(path.join(dir, `${job.hash}-${name}`), body);
      }
      job.status = 'ready';
    },
  };
}

async function site(t, { env = {}, fakeOptions = {} } = {}) {
  const fake = await startFakeSupabase(fakeOptions);
  const jobs = fakeJobs();
  const app = createAppServer({
    rootDir: ROOT, withPlatform: true, blenderJobManager: jobs,
    platformOptions: { env: { SUPABASE_URL: fake.url, SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_local_test', SITE_URL: 'http://localhost:9', ...env } },
  });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  t.after(async () => {
    app.closeAllConnections();
    await new Promise((r) => app.close(r));
    await fake.close();
    fs.rmSync(jobs.dir, { recursive: true, force: true });
  });

  /** A browser with its own cookies. */
  function browser() {
    const jar = new Map();
    const go = async (url, { method = 'GET', body, headers = {} } = {}) => {
      const raw = Buffer.isBuffer(body);
      const res = await fetch(url.startsWith('http') ? url : base + url, {
        method,
        redirect: 'manual',
        headers: {
          cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
          ...(method !== 'GET' ? { origin: base } : {}),
          ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        body: body === undefined || raw ? body : JSON.stringify(body),
      });
      for (const c of res.headers.getSetCookie()) {
        const [pair, ...rest] = c.split('; ');
        const [k, v] = pair.split(/=(.*)/s);
        if (!v || rest.includes('Max-Age=0')) jar.delete(k);
        else jar.set(k, v);
      }
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch { /* a page or a file */ }
      return { status: res.status, headers: res.headers, text, json, location: res.headers.get('location') };
    };
    return { go, jar };
  }

  /** Register and open the link from the email, as a person would. */
  async function person(name) {
    const b = browser();
    const email = `${name}@example.test`;
    const r = await b.go('/api/auth/register', { method: 'POST', body: { fullName: `${name} Test`, email, password: PASSWORD, confirmPassword: PASSWORD } });
    assert.equal(r.status, 200, r.text);
    await openMail(b, email);
    return { ...b, email, id: fake.state.users.find((u) => u.email === email).id };
  }
  async function openMail(b, email) {
    const mail = fake.state.outbox.findLast((m) => m.to === email);
    const hop = await fetch(mail.link, { redirect: 'manual' });
    const back = new URL(hop.headers.get('location'));
    return b.go(back.pathname + back.search);
  }
  return { fake, jobs, base, browser, person, openMail };
}

test('a visitor reaches public pages only; private pages and interfaces are refused by the server', async (t) => {
  const { browser, fake } = await site(t);
  const v = browser();
  for (const p of ['/', '/pricing', '/about', '/contact', '/support', '/privacy', '/terms', '/login', '/register', '/forgot-password']) {
    const r = await v.go(p);
    assert.equal(r.status, 200, p);
    assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
    assert.doesNotMatch(r.text, /\{\{/, `${p} has an unfilled placeholder`);
  }
  for (const p of ['/dashboard', '/my-plan', '/studio', '/design', '/account']) {
    const r = await v.go(p);
    assert.equal(r.status, 303, p);
    assert.equal(r.location, `/login?next=${encodeURIComponent(p)}`);
  }
  assert.equal((await v.go('/index.html')).location, '/');
  const id = '11111111-1111-4111-8111-111111111111';
  for (const [method, p] of [
    ['GET', '/api/account'], ['DELETE', '/api/account'], ['GET', '/api/projects'], ['POST', '/api/projects'], ['GET', `/api/projects/${id}`],
    ['GET', `/api/projects/${id}/model/file`], ['GET', '/api/3d/status'], ['POST', '/api/3d/generate'], ['GET', '/api/3d/jobs/j1'],
    ['GET', '/api/3d/models/abc123abc123abc123abc123/house.glb'], ['POST', '/api/ai/chat'], ['POST', '/api/ai/apply'],
  ]) {
    assert.equal((await v.go(p, { method, body: method === 'GET' ? undefined : {} })).status, 401, `${method} ${p}`);
  }
  assert.equal(fake.state.requests.length, 0, 'nothing was even asked of the database');
  for (const p of ['/.env', '/server.js', '/supabase/tests/isolation.sql', '/pages/home.html', '/src/server/platform/index.js', '/tests/support/fakeSupabase.js']) {
    assert.ok([403, 404].includes((await v.go(p)).status), `${p} must not be served`);
  }
  assert.equal((await v.go('/no-such-page')).status, 404);
});

test('register, verify, log in, stay logged in, log out', async (t) => {
  const { browser, openMail, fake } = await site(t);
  const b = browser();
  const reg = (body) => b.go('/api/auth/register', { method: 'POST', body: { fullName: 'Asha Rao', email: 'asha@example.test', password: PASSWORD, confirmPassword: PASSWORD, ...body } });
  for (const [bad, field] of [[{ fullName: ' ' }, 'fullName'], [{ email: 'asha@' }, 'email'], [{ password: 'short1' }, 'password'], [{ password: 'onlyletters' }, 'password'], [{ confirmPassword: 'Other12345' }, 'confirmPassword']]) {
    const r = await reg(bad);
    assert.equal(r.status, 400);
    assert.equal(r.json.field, field);
  }
  assert.equal((await reg({})).json.signedIn, false);
  const login = (who, extra = {}) => who.go('/api/auth/login', { method: 'POST', body: { email: 'Asha@Example.test', password: PASSWORD, ...extra } });
  assert.equal((await login(b)).json.code, 'NOT_VERIFIED');

  // Opened in another browser the email counts as verified, but that browser is not logged in.
  const other = browser();
  assert.equal((await openMail(other, 'asha@example.test')).location, '/login?notice=verified');
  assert.equal((await other.go('/dashboard')).status, 303);

  // Registering a known address says nothing about it being known.
  assert.deepEqual((await reg({})).json, { ok: true, signedIn: false });

  assert.equal((await login(b, { password: 'Wrong12345' })).status, 401);
  const ok = await login(b, { next: '/my-plan' });
  assert.equal(ok.json.next, '/my-plan');
  const cookies = ok.headers.getSetCookie();
  assert.ok(cookies.length >= 2);
  for (const c of cookies) assert.match(c, /HttpOnly; SameSite=Lax/);
  assert.ok(cookies.every((c) => /Max-Age=2592000/.test(c)), 'kept after the browser closes');
  assert.ok((await login(browser(), { remember: false })).headers.getSetCookie().every((c) => !/Max-Age/.test(c)), 'gone when the browser closes');
  assert.doesNotMatch(ok.text, /token/i, 'tokens never reach the page');

  assert.equal((await b.go('/dashboard')).status, 200);
  assert.equal((await b.go('/login')).status, 303);
  assert.equal((await b.go('/api/account')).json.account.fullName, 'Asha Rao');

  const old = new Map(b.jar);
  assert.equal((await b.go('/api/auth/logout', { method: 'POST', body: {} })).status, 200);
  assert.equal((await b.go('/dashboard')).status, 303);
  // Even a copy of the old cookies is useless now.
  for (const [k, v] of old) b.jar.set(k, v);
  assert.equal((await b.go('/api/projects')).status, 401);
  assert.ok(fake.state.requests.filter((r) => r.path !== '/auth/v1/verify').every((r) => r.apikey === 'sb_publishable_local_test'), 'only the publishable key is ever used');
});

test('an expired session renews itself once, and a revoked one asks to log in', async (t) => {
  const { person, fake } = await site(t);
  const a = await person('asha');
  fake.state.tokenSeconds = 1; // the login token is already as good as expired
  await a.go('/api/auth/login', { method: 'POST', body: { email: a.email, password: PASSWORD } });
  fake.state.tokenSeconds = 3600;
  fake.state.requests.length = 0;
  const all = await Promise.all(Array.from({ length: 6 }, () => a.go('/api/projects')));
  assert.deepEqual(all.map((r) => r.status), Array(6).fill(200));
  assert.equal(fake.state.requests.filter((r) => r.path === '/auth/v1/token').length, 1, 'six requests share one renewal');

  fake.state.access.clear();
  fake.state.refresh.clear();
  await new Promise((r) => setTimeout(r, 5));
  for (const k of a.jar.keys()) a.jar.set(k, `${a.jar.get(k)}x`);
  const r = await a.go('/api/projects');
  assert.equal(r.status, 401);
  assert.equal(r.json.code, 'SIGN_IN');
  assert.equal(a.jar.size, 0, 'dead cookies are cleared');
});

test('forgotten and changed passwords', async (t) => {
  const { person, browser, openMail, fake } = await site(t);
  const a = await person('asha');
  assert.equal((await a.go('/reset-password')).location, '/account#password', 'an ordinary login cannot skip the old password');
  assert.equal((await a.go('/api/auth/reset', { method: 'POST', body: { password: 'Sneaky12345' } })).status, 403);

  const b = browser();
  const sent = fake.state.outbox.length;
  assert.equal((await b.go('/api/auth/forgot', { method: 'POST', body: { email: 'nobody@example.test' } })).status, 200, 'does not reveal who has an account');
  assert.equal(fake.state.outbox.length, sent);
  await b.go('/api/auth/forgot', { method: 'POST', body: { email: a.email } });
  assert.equal((await openMail(b, a.email)).location, '/reset-password');
  assert.equal((await b.go('/reset-password')).status, 200);
  assert.equal((await a.go('/api/auth/reset', { method: 'POST', body: { password: 'Sneaky12345' } })).status, 403, 'the link helps only the login it created');
  assert.equal((await b.go('/api/auth/reset', { method: 'POST', body: { password: 'NewHouse2027' } })).status, 200);
  assert.equal((await b.go('/api/auth/reset', { method: 'POST', body: { password: 'Again12345' } })).status, 403, 'one link, one change');

  const change = (body) => b.go('/api/account/password', { method: 'POST', body });
  assert.equal((await change({ currentPassword: 'Wrong12345', newPassword: 'Third12345' })).json.field, 'currentPassword');
  assert.equal((await change({ currentPassword: 'NewHouse2027', newPassword: 'Third12345' })).status, 200);
  assert.equal((await b.go('/dashboard')).status, 200, 'this device stays logged in');
});

test('a reset link works wherever it is opened, and an older link does not spoil the newer one', async (t) => {
  const { person, browser, openMail, fake } = await site(t);
  const a = await person('asha');
  const ask = async (b) => {
    assert.equal((await b.go('/api/auth/forgot', { method: 'POST', body: { email: a.email } })).status, 200);
    return fake.state.outbox.at(-1);
  };

  // Another browser, or 127.0.0.1 against localhost: the asking browser's cookies are not there.
  await ask(browser());
  const other = browser();
  assert.equal((await openMail(other, a.email)).location, '/reset-password');
  assert.equal((await other.go('/api/auth/reset', { method: 'POST', body: { password: 'NewHouse2027' } })).status, 200);

  // Asked twice: both emails work, in either order, and a used-up link does not break the next.
  const b = browser();
  const open = async (mail) => {
    const back = new URL((await fetch(mail.link, { redirect: 'manual' })).headers.get('location'));
    return { path: back.pathname + back.search, ...(await b.go(back.pathname + back.search)) };
  };
  const [first, second] = [await ask(b), await ask(b)];
  const opened = await open(first);
  assert.equal(opened.location, '/reset-password');
  assert.equal((await b.go(opened.path)).location, '/forgot-password?notice=link-expired', 'a link works once');
  assert.equal((await b.go('/auth/callback?flow=recovery&error_code=otp_expired')).location, '/forgot-password?notice=link-expired');
  assert.equal((await open(second)).location, '/reset-password');
});

test('a project is saved, versioned, reopened exactly, renamed and deleted', async (t) => {
  const { person, browser, fake } = await site(t);
  const a = await person('asha');
  const made = await a.go('/api/projects', { method: 'POST', body: { name: 'Amma <b>house</b>' } });
  assert.equal(made.status, 201);
  assert.doesNotMatch(made.json.project.name, /[<>]/);
  const { id } = made.json.project;
  const save = (body) => a.go(`/api/projects/${id}/plans`, { method: 'POST', body });
  assert.equal((await save({ plan, option: 1, floor: 0 })).json.version, 1);
  assert.equal((await save({ plan, option: 0, floor: 0 })).json.version, 2);
  assert.equal((await a.go(`/api/projects/${id}/plans/2`, { method: 'PATCH', body: { option: 2, floor: 0 } })).status, 200);
  assert.equal((await a.go(`/api/projects/${id}/plans/2/image`, { method: 'PUT', body: JPEG })).status, 200);
  assert.equal((await a.go(`/api/projects/${id}/plans/2/image`)).headers.get('content-type'), 'image/jpeg');

  // An account has one plan: drawing again adds to it.
  const again = await a.go('/api/projects', { method: 'POST', body: { name: 'Another house' } });
  assert.deepEqual([again.status, again.json.project.id, again.json.project.version], [200, id, 2]);

  // Another device.
  const phone = browser();
  await phone.go('/api/auth/login', { method: 'POST', body: { email: a.email, password: PASSWORD } });
  const list = (await phone.go('/api/projects')).json.projects;
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].plotWidthFt, list[0].plotLengthFt, list[0].facing, list[0].bhk, list[0].status], [30, 50, 'east', 2, 'planned']);
  const back = (await phone.go(`/api/projects/${id}`)).json.plan;
  assert.deepEqual({ input: back.input, result: back.result }, plan, 'the plan comes back exactly');
  assert.equal(back.option, 2);
  assert.equal((await phone.go(`/api/projects/${id}?version=1`)).json.plan.option, 1);

  for (const bad of [{}, { plan: { input } }, { plan: { input, result: { ...plan.result, candidates: [] } } }, { plan: { input: { ...input, bhk: 'lots' }, result: plan.result } }, { plan: { input: { ...input, facing: 'up' }, result: plan.result } }]) {
    assert.equal((await save(bad)).status, 400);
  }
  assert.equal((await save({ plan: { input, result: { ...plan.result, pad: 'x'.repeat(2.1e6) } } })).status, 413);
  assert.equal((await a.go(`/api/projects/${id}/plans/2/image`, { method: 'PUT', body: Buffer.from('<svg onload=alert(1)>') })).status, 400);

  assert.equal((await a.go(`/api/projects/${id}`, { method: 'PATCH', body: { name: 'Site 14' } })).status, 200);
  assert.equal((await a.go(`/api/projects/${id}`, { method: 'DELETE', body: {} })).status, 200);
  assert.equal((await a.go(`/api/projects/${id}`)).status, 404);
  assert.equal(fake.state.files.size, 0, 'its files are gone too');
});

test('User A cannot read, change or delete anything of User B, even knowing every id', async (t) => {
  const { person, fake, jobs } = await site(t);
  const [a, b] = [await person('asha'), await person('bala')];
  const { id } = (await b.go('/api/projects', { method: 'POST', body: { name: 'Bala house' } })).json.project;
  await b.go(`/api/projects/${id}/plans`, { method: 'POST', body: { plan } });
  await b.go(`/api/projects/${id}/plans/1/image`, { method: 'PUT', body: JPEG });
  const job = (await b.go('/api/3d/generate', { method: 'POST', body: { sceneData: {}, projectId: id } })).json;
  jobs.finish();
  await new Promise((r) => setTimeout(r, 1900));
  const own = (await b.go('/api/projects')).json.projects[0];
  assert.equal(own.status, 'model_ready');
  for (const p of [own.planImageUrl, own.model.previewUrl, own.model.fileUrl, `/api/3d/jobs/${job.jobId}`, `/api/3d/models/${job.hash}/house.glb`]) {
    assert.equal((await b.go(p)).status, 200, `B opens ${p}`);
  }
  const before = JSON.stringify([fake.state.tables, [...fake.state.files.keys()]]);

  assert.deepEqual((await a.go('/api/projects')).json.projects, []);
  for (const [method, p, body] of [
    ['GET', `/api/projects/${id}`], ['GET', `/api/projects/${id}?version=1`], ['GET', `/api/projects/${id}/plans`], ['GET', own.planImageUrl],
    ['GET', own.model.previewUrl], ['GET', own.model.fileUrl], ['GET', `/api/3d/jobs/${job.jobId}`], ['GET', `/api/3d/jobs/%20${job.jobId}`], ['GET', `/api/3d/models/${job.hash}/house.glb`],
    ['PATCH', `/api/projects/${id}`, { name: 'stolen' }], ['DELETE', `/api/projects/${id}`, {}], ['POST', `/api/projects/${id}/plans`, { plan }],
    ['PATCH', `/api/projects/${id}/plans/1`, { option: 2 }], ['PUT', `/api/projects/${id}/plans/1/image`, JPEG],
    ['POST', '/api/3d/generate', { sceneData: {}, projectId: id }],
  ]) {
    assert.equal((await a.go(p, { method, body })).status, 404, `A must not ${method} ${p}`);
  }
  // Ids and owners slipped into the request are ignored or refused.
  for (const bad of ['1 or 1=1', '../../etc', `${id},${id}`, `${id}&user_id=eq.${b.id}`]) assert.ok([400, 404].includes((await a.go(`/api/projects/${encodeURIComponent(bad)}`)).status), bad);
  const forged = (await a.go('/api/projects', { method: 'POST', body: { name: 'mine', user_id: b.id, id } })).json.project;
  assert.equal(fake.state.tables.projects.find((p) => p.id === forged.id).user_id, a.id);
  await a.go(`/api/projects/${forged.id}`, { method: 'DELETE', body: {} });
  assert.equal(JSON.stringify([fake.state.tables, [...fake.state.files.keys()]]), before, 'B’s data is untouched');
});

test('3D progress is kept while nobody is looking, and an interrupted build says so', async (t) => {
  const { person, jobs, fake } = await site(t);
  const a = await person('asha');
  const { id } = (await a.go('/api/projects', { method: 'POST', body: { name: 'House' } })).json.project;
  await a.go(`/api/projects/${id}/plans`, { method: 'POST', body: { plan } });
  await a.go('/api/3d/generate', { method: 'POST', body: { sceneData: {}, projectId: id } });
  assert.equal((await a.go('/api/projects')).json.projects[0].status, 'generating');
  jobs.finish();
  await new Promise((r) => setTimeout(r, 1900));
  const p = (await a.go('/api/projects')).json.projects[0];
  assert.equal(p.model.status, 'ready');
  assert.equal((await a.go(p.model.fileUrl)).text, 'glTF-bytes');

  // As after a restart in the middle of a build: the row says "generating" but nothing is being built.
  const row = fake.state.tables.generated_models[0];
  Object.assign(row, { generation_status: 'generating', model_hash: 'feedfeedfeedfeedfeedfeed', updated_at: new Date(Date.now() - 60000).toISOString() });
  const q = (await a.go('/api/projects')).json.projects[0];
  assert.equal(q.status, 'model_failed');
  assert.match(q.model.error, /interrupted/);
});

test('an older build that finishes last does not replace the newer house', async (t) => {
  const { person, jobs, fake } = await site(t);
  const a = await person('asha');
  const { id } = (await a.go('/api/projects', { method: 'POST', body: { name: 'House' } })).json.project;
  await a.go(`/api/projects/${id}/plans`, { method: 'POST', body: { plan } });
  const build = (sceneData) => a.go('/api/3d/generate', { method: 'POST', body: { sceneData, projectId: id } });
  await build({});
  await build({ second: true });
  jobs.finish(`${JOB}b`);
  await new Promise((r) => setTimeout(r, 1900));
  jobs.finish();
  await new Promise((r) => setTimeout(r, 1900));
  assert.deepEqual(fake.state.tables.generated_models.map((m) => [m.model_hash, m.generation_status]), [['def456def456def456def456', 'ready']]);
  const p = (await a.go('/api/projects')).json.projects[0];
  assert.equal(p.status, 'model_ready');
  assert.equal((await a.go(p.model.fileUrl)).status, 200);
});

test('many people behind one mobile network can still log in', async (t) => {
  const { person, browser } = await site(t);
  const people = [];
  for (let i = 0; i < 16; i++) people.push(await person(`p${i}`));
  for (const p of people) assert.equal((await browser().go('/api/auth/login', { method: 'POST', body: { email: p.email, password: PASSWORD } })).status, 200);
});

test('requests from other websites, guessing and overuse are stopped', async (t) => {
  const { person, browser, base } = await site(t, { env: { MODELS_PER_HOUR: '2' } });
  const a = await person('asha');
  for (const headers of [{ origin: 'https://evil.example' }, { origin: 'null' }]) {
    assert.equal((await a.go('/api/projects', { method: 'POST', body: { name: 'x' }, headers })).status, 403);
  }
  assert.equal((await a.go('/api/projects', { method: 'POST', body: Buffer.from('{"name":"x"}'), headers: { 'Content-Type': 'text/plain' } })).status, 415);
  for (const next of ['https://evil.example', '//evil.example', '/\\evil.example', '/api/account', 'javascript:alert(1)']) assert.equal(safeNext(next), '/dashboard');
  assert.equal(safeNext('/studio?project=abc'), '/studio?project=abc');
  assert.equal(safeNext('/design?project=abc'), '/design?project=abc');

  const built = [];
  for (let i = 0; i < 3; i++) built.push((await a.go('/api/3d/generate', { method: 'POST', body: { sceneData: {} } })).status);
  assert.deepEqual(built.map((s) => s === 429), [false, false, true]);
  const guess = browser();
  let last;
  for (let i = 0; i < 14; i++) last = await guess.go('/api/auth/login', { method: 'POST', body: { email: a.email, password: `Guess${i}xxxx` } });
  assert.equal(last.status, 429);
  assert.ok(base);
});

test('profile, picture and account deletion', async (t) => {
  const { person, fake } = await site(t);
  const [a, b] = [await person('asha'), await person('bala')];
  await b.go('/api/projects', { method: 'POST', body: { name: 'stays' } });
  assert.equal((await a.go('/api/account', { method: 'PATCH', body: { fullName: 'Asha R', email: 'x@example.test' } })).status, 200);
  assert.equal((await a.go('/api/account/avatar', { method: 'PUT', body: Buffer.from('not a picture at all') })).status, 400);
  assert.equal((await a.go('/api/account/avatar', { method: 'PUT', body: Buffer.concat([JPEG, Buffer.alloc(2.1e6)]) })).status, 413);
  const { avatarUrl } = (await a.go('/api/account/avatar', { method: 'PUT', body: JPEG })).json;
  assert.equal((await a.go(avatarUrl)).status, 200);
  const acc = (await a.go('/api/account')).json.account;
  assert.deepEqual([acc.fullName, acc.email], ['Asha R', a.email]);

  assert.equal((await a.go('/api/account', { method: 'DELETE', body: { confirmEmail: 'wrong@example.test' } })).status, 400);
  assert.equal((await a.go('/api/account', { method: 'DELETE', body: { confirmEmail: a.email } })).status, 200);
  assert.equal((await a.go('/dashboard')).status, 303);
  assert.equal(fake.state.files.size, 0);
  assert.equal(fake.state.tables.projects.length, 1);
});

test('it fails closed: no settings, a secret key, or Supabase being down', async (t) => {
  assert.throws(() => getPlatformConfig({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_secret_abcdefgh' }), /secret key/);
  const jwt = `x.${Buffer.from('{"role":"service_role"}').toString('base64url')}.y`;
  assert.throws(() => getPlatformConfig({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_PUBLISHABLE_KEY: jwt }), /secret key/);

  const empty = await site(t, { env: { SUPABASE_URL: '', SUPABASE_PUBLISHABLE_KEY: '' } });
  const v = empty.browser();
  assert.equal((await v.go('/')).status, 200);
  for (const p of ['/studio', '/design', '/dashboard', '/login', '/api/projects', '/api/3d/status']) assert.equal((await v.go(p)).status, 503, p);

  const s = await site(t);
  const a = await s.person('asha');
  s.fake.state.down = true;
  s.fake.state.access.clear();
  const jar = new Map(a.jar);
  await new Promise((r) => setTimeout(r, 10));
  const r = await a.go('/api/projects');
  assert.equal(r.status, 503);
  assert.deepEqual(a.jar, jar, 'a short outage does not log people out');
  assert.equal((await a.go('/')).status, 200);
  assert.equal((await a.go('/api/auth/logout', { method: 'POST', body: {} })).status, 200);
  assert.equal(a.jar.size, 0, 'logging out works during an outage too');
});

test('every way to start is a button on the homepage and in the menu of every page', async (t) => {
  const { browser, person } = await site(t);
  const home = (await browser().go('/')).text;
  const inMenu = (html, f) => html.includes(`<a href="${f.route}">${f.title}</a>`) || html.includes(`<a href="${f.route}" aria-current="page">${f.title}</a>`);
  for (const f of FEATURES) {
    assert.ok(home.includes(`<h3>${f.title}</h3>`) && home.includes(`<span class="key-go">${f.action}</span>`), f.title);
    assert.ok(inMenu(home, f), f.title);
  }
  assert.doesNotMatch(home, /Coming soon|Future Feature|₹|lakh|\.jpg/, 'no empty promises and no made-up bill');
  assert.doesNotMatch(home, /id="pricing"/, 'pricing has its own page');
  assert.match((await browser().go('/pricing')).text, /<a href="\/pricing" aria-current="page">/);
  const a = await person('asha');
  // Exactly one menu item is marked, and it is the page you are on.
  for (const p of ['/dashboard', '/my-plan', '/account', '/studio', '/design', '/design?upload=1', '/plans', '/pricing', '/']) {
    const html = (await a.go(p)).text;
    for (const f of FEATURES) assert.ok(inMenu(html, f), `${p} ${f.title}`);
    assert.match(html, /<a href="\/"[^>]*>Home</, p);
    if (p === '/pricing') continue; // not in the menu of members
    assert.deepEqual([...html.matchAll(/href="([^"]*)" aria-current="page"/g)].map((m) => m[1]), [p], p);
  }
  for (const p of ['/login', '/register', '/forgot-password']) assert.match((await browser().go(p)).text, /href="\/">Back to home</, p);
  assert.doesNotMatch((await a.go('/dashboard')).text, /Future Feature/);
});

test('ready plans and shared plans open without an account, and a ready plan opens in the studio after login', async (t) => {
  const { browser, person } = await site(t);
  const v = browser();
  const plans = await v.go('/plans');
  assert.equal(plans.status, 200);
  assert.equal(READY_PLANS.length, 9);
  for (const p of READY_PLANS) {
    assert.ok(plans.text.includes(`/studio?ready=${p.id}`), p.id);
    const picture = await v.go(`/assets/site/plans/${p.id}.svg`);
    assert.equal(picture.status, 200, p.id);
    assert.match(picture.headers.get('content-type'), /svg/);
  }
  const view = await v.go('/view');
  assert.equal(view.status, 200);
  assert.match(view.text, /noindex/, 'shared plans stay out of search engines');
  const ask = await v.go('/studio?ready=30x50-east');
  assert.ok([302, 303].includes(ask.status), `${ask.status}`);
  assert.equal(new URL(ask.headers.get('location'), 'http://x').searchParams.get('next'), '/studio?ready=30x50-east');
  assert.equal((await (await person('asha')).go('/studio?ready=30x50-east')).status, 200);
});

test('page files go out compressed and are not sent twice', async (t) => {
  const { browser } = await site(t);
  const v = browser();
  const first = await v.go('/assets/site/house.json', { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(first.headers.get('content-encoding'), 'gzip');
  assert.equal(first.json.boxes.length % 13, 0);
  assert.equal(first.json.edges.length % 15, 0);
  const again = await v.go('/assets/site/house.json', { headers: { 'accept-encoding': 'gzip', 'if-none-match': first.headers.get('etag') } });
  assert.equal(again.status, 304);
  const plain = await v.go('/assets/site/house.json', { headers: { 'accept-encoding': 'identity' } });
  assert.equal(plain.headers.get('content-encoding'), null);
  assert.equal(plain.text, first.text);
  assert.equal((await v.go('/assets/site/fonts/Inter.woff2')).headers.get('content-type'), 'font/woff2');
});

test('page scripts keep no login details and load nothing from other websites', () => {
  for (const dir of ['src/web', 'src/ui', 'pages']) {
    for (const f of fs.readdirSync(path.join(ROOT, dir), { recursive: true }).filter((n) => /\.\w+$/.test(n))) {
      const s = fs.readFileSync(path.join(ROOT, dir, f), 'utf8');
      assert.doesNotMatch(s, /localStorage|sessionStorage|document\.cookie|supabase\.co|sb_publishable|service_role|sb_secret/, `${dir}/${f}`);
      assert.doesNotMatch(s, /<script|(?:src|href)="https?:/i, `${dir}/${f}`);
    }
  }
});
