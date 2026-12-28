/**
 * A small in-memory stand-in for Supabase, for tests on this computer only. It mimics the
 * replies of the real login, database and storage interfaces that this project uses,
 * including the rule that everybody can reach only their own rows and files.
 * The real rules are tested separately by supabase/tests/isolation.sql.
 */

import http from 'node:http';
import crypto from 'node:crypto';

const DEFAULTS = {
  profiles: () => ({ full_name: '', email: '', avatar_path: null }),
  projects: () => ({
    project_type: 'individual', plot_width_ft: null, plot_length_ft: null, plot_unit: 'ft', facing_direction: null,
    floors: null, bhk: null, project_status: 'draft', latest_version: 0,
  }),
  floor_plans: () => ({ selected_option: 0, selected_floor: 0, plan_image_path: null }),
  generated_models: () => ({ model_format: 'glb', model_path: null, preview_path: null, generation_status: 'generating', error_message: null, floor_plan_version: null }),
  project_assets: () => ({}),
};

export async function startFakeSupabase({ port = 0, tokenSeconds = 3600, verifyEmail = true, google = false } = {}) {
  const state = {
    users: [], tables: { profiles: [], projects: [], floor_plans: [], generated_models: [], project_assets: [] },
    files: new Map(), access: new Map(), refresh: new Map(), codes: new Map(), links: new Map(), outbox: [], requests: [], down: false,
    tokenSeconds,
  };
  const now = () => new Date().toISOString();

  class Refuse extends Error {
    constructor(status, error_code, extra = {}) {
      super(error_code);
      Object.assign(this, { status, body: { error_code, code: error_code, msg: error_code, ...extra } });
    }
  }

  function issue(user, session_id = crypto.randomUUID()) {
    const exp = Math.floor(Date.now() / 1000) + state.tokenSeconds;
    const body = Buffer.from(JSON.stringify({ sub: user.id, role: 'authenticated', exp, n: crypto.randomUUID(), session_id })).toString('base64url');
    const access_token = `h.${body}.sig`;
    const refresh_token = crypto.randomBytes(9).toString('base64url');
    const s = { user, access_token, session_id };
    state.access.set(access_token, s);
    state.refresh.set(refresh_token, s);
    s.refresh_token = refresh_token;
    return { access_token, refresh_token, token_type: 'bearer', expires_in: state.tokenSeconds, user: view(user) };
  }
  const view = (u) => ({
    id: u.id, email: u.email, email_confirmed_at: u.confirmed ? now() : null,
    app_metadata: { providers: ['email'] }, user_metadata: { full_name: u.full_name },
  });
  function endSessions(user, keep = null) {
    for (const [t, s] of state.access) if (s.user === user && s !== keep) state.access.delete(t);
    for (const [t, s] of state.refresh) if (s.user === user && s !== keep) state.refresh.delete(t);
  }
  function mail(user, type, redirectTo, body) {
    const token = crypto.randomUUID();
    state.links.set(token, { user, redirectTo, challenge: body.code_challenge });
    state.outbox.push({ to: user.email, type, link: `${api.url}/auth/v1/verify?token=${token}&type=${type}` });
  }

  function auth(path, method, q, body, session, res) {
    const need = () => {
      if (!session) throw new Refuse(401, 'bad_jwt');
      return session;
    };
    if (path === '/settings') return { external: { google, email: true } };
    if (path === '/signup') {
      let user = state.users.find((u) => u.email === body.email);
      if (user?.confirmed) return { id: crypto.randomUUID(), email: body.email, identities: [] };
      if (!user) {
        user = { id: crypto.randomUUID(), email: body.email, password: body.password, full_name: body.data?.full_name || '', confirmed: !verifyEmail };
        state.users.push(user);
        state.tables.profiles.push({ id: user.id, ...DEFAULTS.profiles(), full_name: user.full_name, email: user.email, created_at: now(), updated_at: now() });
      }
      if (!verifyEmail) return issue(user);
      mail(user, 'signup', q.get('redirect_to'), body);
      return view(user);
    }
    if (path === '/resend' || path === '/recover') {
      const user = state.users.find((u) => u.email === body.email);
      if (user) mail(user, path === '/recover' ? 'recovery' : 'signup', q.get('redirect_to'), body);
      return {};
    }
    if (path === '/verify') {
      const link = state.links.get(q.get('token'));
      state.links.delete(q.get('token'));
      if (!link) {
        res.writeHead(303, { Location: 'about:blank' }).end();
        return undefined;
      }
      link.user.confirmed = true;
      const code = crypto.randomUUID();
      state.codes.set(code, link);
      res.writeHead(303, { Location: `${link.redirectTo}&code=${code}` }).end();
      return undefined;
    }
    if (path === '/token') {
      const kind = q.get('grant_type');
      if (kind === 'password') {
        const user = state.users.find((u) => u.email === body.email && u.password === body.password);
        if (!user) throw new Refuse(400, 'invalid_credentials');
        if (!user.confirmed) throw new Refuse(400, 'email_not_confirmed');
        return issue(user);
      }
      if (kind === 'refresh_token') {
        const s = state.refresh.get(body.refresh_token);
        if (!s) throw new Refuse(400, 'refresh_token_not_found');
        state.refresh.delete(body.refresh_token);
        return issue(s.user, s.session_id);
      }
      const link = state.codes.get(body.auth_code);
      state.codes.delete(body.auth_code);
      const challenge = crypto.createHash('sha256').update(body.code_verifier || '').digest('base64url');
      if (!link || link.challenge !== challenge) throw new Refuse(400, 'bad_code_verifier');
      return issue(link.user);
    }
    if (path === '/user' && method === 'GET') return view(need().user);
    if (path === '/user' && method === 'PUT') {
      if (need().user.password === body.password) throw new Refuse(422, 'same_password');
      session.user.password = body.password;
      return view(session.user);
    }
    if (path === '/logout') {
      need();
      if (q.get('scope') === 'others') endSessions(session.user, session);
      else {
        state.access.delete(session.access_token);
        state.refresh.delete(session.refresh_token);
      }
      return null;
    }
    throw new Refuse(404, 'not_found');
  }

  const owner = (table, row) => (table === 'profiles' ? row.id : row.user_id);
  const TEST = {
    'eq.': (v, want) => String(v) === want,
    'not.is.null': (v) => v !== null && v !== undefined,
  };
  function matches(row, q) {
    for (const [k, want] of q) {
      if (['select', 'order', 'limit'].includes(k)) continue;
      const rule = want === 'not.is.null' ? want : 'eq.';
      if (!TEST[rule](row[k], want.slice(3))) return false;
    }
    return true;
  }
  function pick(row, select) {
    if (!select) return { ...row };
    const out = {};
    for (const [, name, , inner] of select.matchAll(/(\w+)(\(([^)]*)\))?/g)) {
      if (inner === undefined) out[name] = row[name];
      else out[name] = state.tables[name].filter((r) => r.project_id === row.id).map((r) => pick(r, inner));
    }
    return out;
  }

  function rest(path, method, q, body, session, prefer) {
    if (!session) throw new Refuse(401, '42501');
    const uid = session.user.id;
    if (path === '/rpc/save_floor_plan') {
      const p = state.tables.projects.find((r) => r.id === body.p_project_id && r.user_id === uid);
      if (!p) throw new Refuse(400, 'P0002');
      p.latest_version += 1;
      Object.assign(p, body.p_summary, { project_status: 'planned', updated_at: now() });
      state.tables.floor_plans.push({
        id: crypto.randomUUID(), project_id: p.id, user_id: uid, version: p.latest_version, ...DEFAULTS.floor_plans(),
        plan_data: body.p_plan_data, selected_option: body.p_option, selected_floor: body.p_floor, created_at: now(), updated_at: now(),
      });
      return { version: p.latest_version, dropped_images: [] };
    }
    const table = path.slice(1);
    const rows = state.tables[table];
    if (!rows) throw new Refuse(404, 'PGRST205');
    if (method === 'POST') {
      if ('user_id' in body || (table === 'projects' && 'id' in body)) throw new Refuse(403, '42501');
      if (body.project_id && !state.tables.projects.some((p) => p.id === body.project_id && p.user_id === uid)) throw new Refuse(409, '23503');
      const row = { id: crypto.randomUUID(), ...DEFAULTS[table](), ...body, user_id: uid, created_at: now(), updated_at: now() };
      rows.push(row);
      return prefer.includes('representation') ? [pick(row, q.get('select'))] : null;
    }
    let found = rows.filter((r) => owner(table, r) === uid && matches(r, q));
    if (method === 'PATCH') for (const r of found) Object.assign(r, body, { updated_at: now() });
    if (method === 'DELETE') {
      state.tables[table] = rows.filter((r) => !found.includes(r));
      if (table === 'projects') {
        for (const t of ['floor_plans', 'generated_models', 'project_assets']) {
          state.tables[t] = state.tables[t].filter((r) => !found.some((p) => p.id === r.project_id));
        }
      }
    }
    if (method !== 'GET' && !prefer.includes('representation')) return null;
    const [col, dir] = (q.get('order') || '').split('.');
    if (col) found = [...found].sort((a, b) => String(a[col]).localeCompare(String(b[col])) * (dir === 'desc' ? -1 : 1));
    if (q.get('limit')) found = found.slice(0, Number(q.get('limit')));
    return structuredClone(found.map((r) => pick(r, q.get('select'))));
  }

  function storage(path, method, raw, body, session, req, res) {
    if (!session) throw new Refuse(400, 'Unauthorized');
    const uid = session.user.id;
    const m = /^\/object\/(?:authenticated\/)?([\w-]+)(?:\/(.+))?$/.exec(path);
    const mayUse = (name) => {
      const [who, project] = name.split('/');
      return who === uid && (m[1] === 'avatars' || state.tables.projects.some((p) => p.id === project && p.user_id === uid));
    };
    if (method === 'POST') {
      if (!mayUse(m[2])) throw new Refuse(400, '403');
      state.files.set(`${m[1]}/${m[2]}`, { bytes: raw, mime: req.headers['content-type'] });
      return { Key: m[2] };
    }
    if (method === 'DELETE') {
      for (const name of body.prefixes) if (name.startsWith(`${uid}/`)) state.files.delete(`${m[1]}/${name}`);
      return [];
    }
    const file = m[2].startsWith(`${uid}/`) && state.files.get(`${m[1]}/${m[2]}`);
    if (!file) throw new Refuse(400, 'not_found');
    res.writeHead(200, { 'Content-Type': file.mime, 'Content-Length': file.bytes.length }).end(file.bytes);
    return undefined;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    state.requests.push({ method: req.method, path: url.pathname, apikey: req.headers.apikey, token });
    try {
      if (state.down) throw new Refuse(503, 'down');
      const s = state.access.get(token);
      const session = s && JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).exp > Date.now() / 1000 ? s : null;
      const body = /json/.test(req.headers['content-type'] || '') && raw.length ? JSON.parse(raw) : {};
      const path = decodeURIComponent(url.pathname);
      let out;
      if (path.startsWith('/auth/v1')) out = auth(path.slice(8), req.method, url.searchParams, body, session, res);
      else if (path.startsWith('/rest/v1')) out = rest(path.slice(8), req.method, url.searchParams, body, session, req.headers.prefer || '');
      else if (path.startsWith('/storage/v1')) out = storage(path.slice(11), req.method, raw, body, session, req, res);
      else if (path === '/functions/v1/delete-account' && session) {
        const uid = session.user.id;
        endSessions(session.user);
        state.users = state.users.filter((u) => u.id !== uid);
        for (const t of Object.keys(state.tables)) state.tables[t] = state.tables[t].filter((r) => owner(t, r) !== uid);
        for (const k of state.files.keys()) if (k.split('/')[1] === uid) state.files.delete(k);
        out = { ok: true };
      } else throw new Refuse(404, 'not_found');
      if (out === undefined) return;
      res.writeHead(out === null ? 204 : 200, { 'Content-Type': 'application/json' }).end(out === null ? undefined : JSON.stringify(out));
    } catch (err) {
      res.writeHead(err.status || 500, { 'Content-Type': 'application/json' }).end(JSON.stringify(err.body || { message: err.stack }));
    }
  });
  const api = { state, server, url: '', close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  api.url = `http://127.0.0.1:${server.address().port}`;
  return api;
}
