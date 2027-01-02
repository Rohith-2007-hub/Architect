/**
 * Accounts, saved projects and page protection, placed in front of the existing designer
 * and 3D service. Every private page and interface is refused here, on the server, unless
 * Supabase confirms who is asking.
 */

import { RateLimiter, safeLogError } from '../securityGuard.js';
import { getPlatformConfig } from './config.js';
import { createSupabaseApi, SupabaseError } from './supabaseApi.js';
import { createSessions } from './session.js';
import { createAuthRoutes } from './authRoutes.js';
import { createAccountRoutes } from './accountRoutes.js';
import { createProjectRoutes } from './projectRoutes.js';
import { createModelTracker } from './modelTracker.js';
import { createPages, PAGES } from './pages.js';
import { PAGE_HEADERS, sendJson, redirect } from './http.js';
import { isUuid, safeNext } from './validate.js';
import { createPlanReader } from '../planReader/index.js';

const MIN = 60000;
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

function createLimits(config) {
  const rules = {
    // Strict for one email address, loose for one network address: a mobile network can
    // put hundreds of people behind the same one.
    login: [15 * MIN, 12],
    mail: [60 * MIN, 5],
    loginPlace: [15 * MIN, 150],
    registerPlace: [60 * MIN, 60],
    mailPlace: [60 * MIN, 60],
    create: [60 * MIN, 40],
    save: [10 * MIN, 150],
    upload: [10 * MIN, 150],
    model: [60 * MIN, config.modelsPerHour],
    api: [MIN, 3000],
  };
  const limiters = Object.fromEntries(
    Object.entries(rules).map(([k, [windowMs, maxRequests]]) => [k, new RateLimiter({ windowMs, maxRequests })])
  );
  return {
    /** Counts one use. When the limit is reached it answers the request itself and returns false. */
    take(res, rule, who) {
      const r = limiters[rule].check(String(who));
      if (r.allowed) return true;
      sendJson(res, 429, { ok: false, code: 'SLOW_DOWN', message: 'Too many tries in a short time. Please wait a little and try again.' }, { 'Retry-After': String(r.retryAfterSec) });
      return false;
    },
    prune: () => Object.values(limiters).forEach((l) => l.prune()),
  };
}

/** '/api/projects/:id/plans/:version' style routes, matched exactly. */
function compile(routes) {
  return Object.entries(routes).map(([key, run]) => {
    const [method, pattern] = key.split(' ');
    const names = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; })}$`);
    return { method, re, names, run };
  });
}

export function createPlatform({ rootDir, env = process.env, jobs, fetchImpl, readerFetch }) {
  const config = getPlatformConfig(env);
  const origin = new URL(config.siteUrl).origin;
  const api = createSupabaseApi({ url: config.url, key: config.key, fetchImpl });
  const sessions = createSessions({ api, secure: origin.startsWith('https:') });
  const limits = createLimits(config);
  const pages = createPages({ rootDir, contactEmail: config.contactEmail });
  const models = createModelTracker({ api, jobs, storeFiles: config.storeModelFiles });
  const auth = createAuthRoutes({ api, sessions, config, limits });
  const projects = createProjectRoutes({ api, limits, models });
  models.useFiles(projects);

  const reader = createPlanReader({ env, limits, fetchImpl: readerFetch });

  const openRoutes = compile(auth.routes);
  const memberRoutes = compile({ ...createAccountRoutes({ api, sessions, limits }), ...projects.routes, ...reader.routes });

  const ipOf = (req) =>
    (config.trustProxy && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim()) || req.socket?.remoteAddress || 'unknown';

  function sendPage(res, status, html, isHead) {
    const body = Buffer.from(html, 'utf8');
    res.writeHead(status, { ...PAGE_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(isHead ? undefined : body);
  }

  /** Requests that change something must come from this website's own pages. */
  function fromOurPages(req) {
    if (SAFE.has(req.method)) return true;
    const from = req.headers.origin;
    if (from) {
      try {
        const u = new URL(from);
        return u.origin === origin || u.host === req.headers.host;
      } catch {
        return false;
      }
    }
    const site = req.headers['sec-fetch-site'];
    return !site || site === 'same-origin';
  }

  function sendError(res, err) {
    if (err.statusCode === 413) res.setHeader('Connection', 'close');
    if (err.statusCode) {
      sendJson(res, err.statusCode, { ok: false, code: 'CHECK_INPUT', field: err.field || null, message: err.message });
    } else if (err instanceof SupabaseError) {
      if (err.status === 404 || err.code === 'P0002') sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'We could not find that in your account.' });
      else if (err.hint === 'PROJECT_LIMIT') sendJson(res, 409, { ok: false, code: 'PROJECT_LIMIT', message: 'You have too many older plans. Delete one in My plan first.' });
      else {
        if (err.status >= 500) safeLogError('Supabase', err);
        const [status, message, code] = auth.explain(err);
        sendJson(res, status, { ok: false, code, message });
      }
    } else {
      safeLogError('Platform', err);
      sendJson(res, 500, { ok: false, code: 'FAILED', message: 'Something went wrong on our side. Please try again.' });
    }
  }

  async function runRoute(list, req, res, ctx) {
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    for (const r of list) {
      const m = r.method === method && r.re.exec(ctx.pathname);
      if (!m) continue;
      const params = Object.fromEntries(r.names.map((n, i) => [n, m[i + 1]]));
      if (('id' in params && !isUuid(params.id)) || ('version' in params && !/^[1-9]\d{0,8}$/.test(params.version))) {
        sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'We could not find that in your account.' });
        return true;
      }
      await r.run(req, res, { ...ctx, ...params });
      return true;
    }
    return false;
  }

  /**
   * Answers the request, or returns { session } to let the existing designer code answer it.
   */
  async function handle(req, res, { pathname, query }) {
    const isHead = req.method === 'HEAD';
    const isPage = Object.hasOwn(PAGES, pathname);
    const isApi = pathname.startsWith('/api/');
    const isAuthLink = pathname.startsWith('/auth/');
    if (pathname === '/api/health') return { session: null };
    if (pathname === '/index.html') {
      redirect(res, '/');
      return { done: true };
    }
    if (pathname === '/projects') {
      redirect(res, '/my-plan'); // its address when an account had many
      return { done: true };
    }
    if (!isPage && !isApi && !isAuthLink) {
      const looksLikePage = !/\.[a-z0-9]+$/i.test(pathname) && !pathname.startsWith('/src') && !pathname.startsWith('/.');
      if (looksLikePage && (req.method === 'GET' || isHead)) {
        sendPage(res, 404, pages.message({ title: 'That page does not exist', text: 'The link may be old or mistyped.', action: { href: '/', text: 'Go to the homepage' } }), isHead);
        return { done: true };
      }
      return { session: null };
    }

    try {
      const ip = ipOf(req);
      if (isApi && !fromOurPages(req)) {
        sendJson(res, 403, { ok: false, code: 'WRONG_SITE', message: 'This request did not come from our website.' });
        return { done: true };
      }
      // The key-status interface has its own administrator token.
      if (pathname === '/api/ai/admin/status') return { session: null };
      if (isApi && !limits.take(res, 'api', ip)) return { done: true };

      const needsAccounts = isApi || isAuthLink || PAGES[pathname].access !== 'open' || pathname === '/forgot-password';
      if (!config.ready) {
        if (!needsAccounts) sendPage(res, 200, pages.render(pathname, { member: false, query }), isHead);
        else if (isPage) sendPage(res, 503, pages.message({ title: 'Accounts are not set up yet', text: 'This website still needs its Supabase address and publishable key.', action: { href: '/', text: 'Go to the homepage' } }), isHead);
        else sendJson(res, 503, { ok: false, code: 'NOT_SET_UP', message: 'Accounts are not set up yet.' });
        return { done: true };
      }

      let session = null;
      try {
        session = await sessions.read(req, res);
      } catch (err) {
        // An open page still opens, and logging out still works, while accounts are unreachable.
        if (needsAccounts && pathname !== '/api/auth/logout') throw err;
      }

      if (isPage) {
        if (req.method !== 'GET' && !isHead) {
          res.writeHead(405).end();
          return { done: true };
        }
        const { access } = PAGES[pathname];
        if (access === 'member' && !session) {
          const q = query.toString();
          redirect(res, pathname === '/reset-password' ? '/forgot-password?notice=link-expired' : `/login?${new URLSearchParams({ next: safeNext(q ? `${pathname}?${q}` : pathname, pathname) })}`);
        } else if (access === 'guest' && session) redirect(res, safeNext(query.get('next')));
        else if (pathname === '/reset-password' && !auth.mayReset(session.token)) redirect(res, '/account#password');
        else sendPage(res, 200, pages.render(pathname, { member: Boolean(session), query }), isHead);
        return { done: true };
      }

      const ctx = { pathname, query, session, ip };
      if (await runRoute(openRoutes, req, res, ctx)) return { done: true };
      if (!session) {
        sendJson(res, 401, { ok: false, code: 'SIGN_IN', message: 'Your session has ended. Please log in again.', error: 'Please log in again.', reply: 'Please log in again.' });
        return { done: true };
      }
      if (await runRoute(memberRoutes, req, res, ctx)) return { done: true };

      // The 3D service: only the person a house was built for may follow or open it.
      const file = /^\/api\/3d\/models\/([^/]+)\//.exec(pathname);
      if (file && !(await models.mayOpen(session, file[1]))) {
        sendJson(res, 404, { ok: false, error: '3D model not found.' });
        return { done: true };
      }
      if (pathname.startsWith('/api/3d/jobs/')) {
        const job = jobs.getJob(pathname.slice('/api/3d/jobs/'.length).trim());
        if (!job || !(await models.mayOpen(session, job.hash))) {
          sendJson(res, 404, { ok: false, error: '3D generation job not found.' });
          return { done: true };
        }
      }
      if (pathname === '/api/3d/generate' && req.method === 'POST' && !limits.take(res, 'model', session.user.id)) return { done: true };
      return { session };
    } catch (err) {
      if (res.headersSent) {
        safeLogError('Platform', err);
        res.destroy();
      } else if (isPage || isAuthLink) {
        safeLogError('Platform page', err);
        sendPage(res, 503, pages.message({ title: 'Please try again shortly', text: 'We could not reach the account service.', action: { href: '/', text: 'Go to the homepage' } }), isHead);
      } else sendError(res, err);
      return { done: true };
    }
  }

  /** Runs a 3D build for a signed-in person and keeps their project's status up to date. */
  async function submitModel(session, body, res) {
    try {
      const projectId = body?.projectId ?? null;
      if (projectId !== null && !isUuid(projectId)) throw new SupabaseError(404, {});
      const project = projectId ? await models.checkProject(session, projectId) : null;
      const result = await jobs.submit(body?.sceneData);
      if (result.ok) await models.started(session, project, result);
      return result;
    } catch (err) {
      sendError(res, err);
      return null;
    }
  }

  return { config, handle, submitModel, prune: () => { limits.prune(); reader.prune(); } };
}
