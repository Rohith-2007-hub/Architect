/** Register, sign in, sign out, email links, Google and password reset. */

import crypto from 'node:crypto';
import { sendJson, redirect, readJson } from './http.js';
import { loginOf } from './session.js';
import { cleanEmail, cleanName, cleanPassword, safeNext, InputError } from './validate.js';

/** Plain messages for the few things a person can act on. Everything else stays general. */
function explain(err) {
  switch (err.code) {
    case 'invalid_credentials':
      return [401, 'That email and password do not match.', 'WRONG_LOGIN'];
    case 'email_not_confirmed':
      return [403, 'Verify your email first. Open the link we sent you, or ask for a new one.', 'NOT_VERIFIED'];
    case 'weak_password':
      return [400, 'That password is too easy to guess. Try a longer one.', 'WEAK_PASSWORD'];
    case 'same_password':
      return [400, 'Choose a password you have not used here before.', 'SAME_PASSWORD'];
    case 'email_address_not_authorized':
      return [503, 'We cannot send email to that address yet. Please contact support.', 'EMAIL_NOT_READY'];
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit':
      return [429, 'Too many emails or attempts just now. Please wait a few minutes and try again.', 'SLOW_DOWN'];
    case 'email_address_invalid':
      return [400, 'That email address cannot receive mail.', 'BAD_EMAIL'];
    case 'signup_disabled':
      return [403, 'New accounts are closed right now.', 'CLOSED'];
    default:
      return err.status >= 500
        ? [503, 'Accounts are not reachable right now. Please try again shortly.', 'UNAVAILABLE']
        : [400, 'That did not work. Please check the details and try again.', 'FAILED'];
  }
}

export function createAuthRoutes({ api, sessions, config, limits }) {
  const recovery = new Map(); // login id -> time until which that login may set a password without the old one
  const mayReset = (token) => (recovery.get(loginOf(token)) || 0) > Date.now();
  let google = { on: false, until: 0 };

  const callback = (flow, extra = {}) => `${config.siteUrl}/auth/callback?${new URLSearchParams({ flow, ...extra })}`;

  async function googleReady() {
    if (google.until < Date.now()) {
      try {
        const s = await api.auth('/settings', { method: 'GET' });
        google = { on: Boolean(s?.external?.google), until: Date.now() + 5 * 60000 };
      } catch {
        google = { on: false, until: Date.now() + 30000 };
      }
    }
    return google.on;
  }

  const routes = {
    'GET /api/auth/options': async (req, res) => sendJson(res, 200, { ok: true, google: await googleReady() }),

    'POST /api/auth/register': async (req, res, { ip }) => {
      const b = await readJson(req);
      const fullName = cleanName(b.fullName);
      const email = cleanEmail(b.email);
      const password = cleanPassword(b.password);
      if (b.confirmPassword !== undefined && b.confirmPassword !== b.password) {
        throw new InputError('The two passwords do not match.', 'confirmPassword');
      }
      if (!limits.take(res, 'registerPlace', ip) || !limits.take(res, 'mail', email)) return;
      const out = await api.auth(`/signup?${new URLSearchParams({ redirect_to: callback('signup') })}`, {
        body: { email, password, data: { full_name: fullName }, ...sessions.newVerifier(res) },
      });
      if (out?.access_token) {
        sessions.start(res, out, true);
        sendJson(res, 200, { ok: true, signedIn: true });
        return;
      }
      // The same reply whether or not the address already has an account.
      sendJson(res, 200, { ok: true, signedIn: false });
    },

    'POST /api/auth/resend': async (req, res, { ip }) => {
      const email = cleanEmail((await readJson(req)).email);
      if (!limits.take(res, 'mailPlace', ip) || !limits.take(res, 'mail', email)) return;
      await api
        .auth(`/resend?${new URLSearchParams({ redirect_to: callback('signup') })}`, {
          body: { type: 'signup', email, ...sessions.newVerifier(res) },
        })
        .catch((err) => {
          if (err.status === 429 || err.status >= 500) throw err;
        });
      sendJson(res, 200, { ok: true });
    },

    'POST /api/auth/login': async (req, res, { ip }) => {
      const b = await readJson(req);
      const email = cleanEmail(b.email);
      if (typeof b.password !== 'string' || !b.password || b.password.length > 200) {
        throw new InputError('Enter your password.', 'password');
      }
      if (!limits.take(res, 'loginPlace', ip) || !limits.take(res, 'login', email)) return;
      const tokens = await api.auth('/token?grant_type=password', { body: { email, password: b.password } });
      sessions.start(res, tokens, b.remember !== false);
      sendJson(res, 200, { ok: true, next: safeNext(b.next) });
    },

    'POST /api/auth/logout': async (req, res, { session }) => {
      if (session) {
        sessions.forget(session.token);
        await api.auth('/logout?scope=local', { token: session.token }).catch(() => {});
      }
      sessions.clear(res);
      sendJson(res, 200, { ok: true });
    },

    'POST /api/auth/forgot': async (req, res, { ip }) => {
      const email = cleanEmail((await readJson(req)).email);
      if (!limits.take(res, 'mailPlace', ip) || !limits.take(res, 'mail', email)) return;
      const link = crypto.randomBytes(24).toString('base64url');
      await api
        .auth(`/recover?${new URLSearchParams({ redirect_to: callback('recovery', { link }) })}`, {
          body: { email, ...sessions.newVerifier(res, link) },
        })
        .catch((err) => {
          if (err.status === 429 || err.status >= 500) throw err;
        });
      sendJson(res, 200, { ok: true });
    },

    'POST /api/auth/reset': async (req, res, { session }) => {
      if (!session || !mayReset(session.token)) {
        sendJson(res, 403, { ok: false, code: 'LINK_EXPIRED', message: 'This reset link has expired. Ask for a new one.' });
        return;
      }
      const password = cleanPassword((await readJson(req)).password);
      await api.auth('/user', { method: 'PUT', token: session.token, body: { password } });
      recovery.delete(loginOf(session.token));
      // Anyone else who was signed in with the old password is signed out.
      await api.auth('/logout?scope=others', { token: session.token }).catch(() => {});
      sendJson(res, 200, { ok: true });
    },

    'GET /auth/google': async (req, res, { query }) => {
      if (!(await googleReady())) {
        redirect(res, '/login?notice=google-off');
        return;
      }
      const params = new URLSearchParams({
        provider: 'google',
        redirect_to: callback('google', { next: safeNext(query.get('next')) }),
        ...sessions.newVerifier(res),
      });
      redirect(res, api.authUrl(`/authorize?${params}`));
    },

    'GET /auth/callback': async (req, res, { query }) => {
      const flow = query.get('flow');
      const code = String(query.get('code') || '');
      if (!code) {
        redirect(res, flow === 'recovery' ? '/forgot-password?notice=link-expired' : '/login?notice=link-expired');
        return;
      }
      const verifier = sessions.takeVerifier(req, res, flow === 'recovery' ? query.get('link') : null);
      try {
        if (!verifier) throw new Error('opened in another browser');
        const tokens = await api.auth('/token?grant_type=pkce', { body: { auth_code: code, code_verifier: verifier } });
        sessions.start(res, tokens, true);
        if (flow === 'recovery') {
          for (const [k, until] of recovery) if (until < Date.now()) recovery.delete(k);
          const login = loginOf(tokens.access_token);
          if (login) recovery.set(login, Date.now() + 15 * 60000);
          redirect(res, '/reset-password');
          return;
        }
        redirect(res, safeNext(query.get('next')));
      } catch {
        // The email itself is verified by now; only this browser could not be signed in.
        redirect(res, flow === 'signup' ? '/login?notice=verified' : flow === 'recovery' ? '/forgot-password?notice=link-expired' : '/login?notice=link-expired');
      }
    },
  };

  return { routes, explain, mayReset };
}
