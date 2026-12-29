/**
 * Sign-in sessions. The tokens live only in cookies that page scripts cannot read,
 * and who the visitor is always comes from Supabase, never from the page.
 */

import crypto from 'node:crypto';
import { SupabaseError } from './supabaseApi.js';

const ACCESS = 'pmh_at';
const REFRESH = 'pmh_rt';
const KEEP = 'pmh_keep';
const VERIFIER = 'pmh_pkce';
const THIRTY_DAYS = 30 * 24 * 3600;
const LINK_TTL_MS = 24 * 3600 * 1000;
const VERIFY_TTL_MS = 30000;
const REFRESH_REUSE_MS = 20000;

const digest = (s) => crypto.createHash('sha256').update(s).digest('base64url');

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function expiryOf(token) {
  try {
    return Number(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).exp) || 0;
  } catch {
    return 0;
  }
}

/** Which login a token belongs to. It stays the same when the token is renewed. Only read from verified tokens. */
export function loginOf(token) {
  try {
    return String(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).session_id || '');
  } catch {
    return '';
  }
}

export function createSessions({ api, secure }) {
  const verified = new Map(); // token digest -> { user, until }
  const refreshing = new Map(); // refresh token digest -> promise of new tokens
  const links = new Map(); // reset link id -> { verifier, until }

  function addCookie(res, name, value, { maxAge, path = '/' } = {}) {
    const bits = [`${name}=${value}`, `Path=${path}`, 'HttpOnly', 'SameSite=Lax'];
    if (secure) bits.push('Secure');
    if (maxAge !== undefined) bits.push(`Max-Age=${maxAge}`);
    const before = [].concat(res.getHeader('Set-Cookie') || []).filter((c) => !String(c).startsWith(`${name}=`));
    res.setHeader('Set-Cookie', [...before, bits.join('; ')]);
  }

  function start(res, tokens, keep) {
    const age = keep ? { maxAge: THIRTY_DAYS } : {};
    addCookie(res, ACCESS, tokens.access_token, age);
    addCookie(res, REFRESH, tokens.refresh_token, age);
    addCookie(res, KEEP, keep ? '1' : '0', age);
  }

  function clear(res) {
    for (const name of [ACCESS, REFRESH, KEEP]) addCookie(res, name, '', { maxAge: 0 });
  }

  async function verify(token) {
    const id = digest(token);
    const hit = verified.get(id);
    if (hit && hit.until > Date.now()) return hit.user;
    const user = await api.auth('/user', { method: 'GET', token });
    if (!user?.id) throw new SupabaseError(401, {});
    if (verified.size > 5000) verified.clear();
    verified.set(id, { user, until: Date.now() + VERIFY_TTL_MS });
    return user;
  }

  /** Several requests can arrive with the same old token: they all share one renewal. */
  function renew(refreshToken) {
    const id = digest(refreshToken);
    let job = refreshing.get(id);
    if (!job) {
      job = api.auth('/token?grant_type=refresh_token', { body: { refresh_token: refreshToken } });
      refreshing.set(id, job);
      const forget = () => refreshing.delete(id);
      job.then(() => setTimeout(forget, REFRESH_REUSE_MS).unref?.(), forget);
    }
    return job;
  }

  /** The signed-in person for this request, or null. Throws only when Supabase is unreachable. */
  async function read(req, res) {
    const c = parseCookies(req);
    if (!c[ACCESS] && !c[REFRESH]) return null;
    try {
      if (c[ACCESS] && expiryOf(c[ACCESS]) * 1000 > Date.now() + 30000) {
        try {
          return { user: await verify(c[ACCESS]), token: c[ACCESS] };
        } catch (err) {
          if (err.status >= 500 || !c[REFRESH]) throw err;
        }
      }
      if (!c[REFRESH]) throw new SupabaseError(401, {});
      const tokens = await renew(c[REFRESH]);
      const user = await verify(tokens.access_token);
      start(res, tokens, c[KEEP] === '1');
      return { user, token: tokens.access_token };
    } catch (err) {
      if (err.status >= 500 || err.status === 429) throw err;
      clear(res);
      return null;
    }
  }

  return {
    read,
    start,
    clear,
    forget: (token) => verified.delete(digest(token)),

    /**
     * PKCE: a sign-up or Google link only signs in the browser that asked for it.
     * A reset link also passes its own `linkId`, so it works in any browser: people ask on
     * one and open the email in another. The cookie still serves if this server restarted.
     */
    newVerifier(res, linkId) {
      const verifier = crypto.randomBytes(48).toString('base64url');
      if (linkId) {
        for (const [id, link] of links) if (link.until < Date.now() || links.size >= 5000) links.delete(id);
        links.set(linkId, { verifier, until: Date.now() + LINK_TTL_MS });
      }
      addCookie(res, VERIFIER, verifier, { maxAge: 24 * 3600, path: '/auth' });
      return { code_challenge: digest(verifier), code_challenge_method: 's256' };
    },
    takeVerifier(req, res, linkId) {
      const link = links.get(linkId);
      if (link) {
        links.delete(linkId);
        if (link.until > Date.now()) return link.verifier;
      }
      const v = parseCookies(req)[VERIFIER] || '';
      addCookie(res, VERIFIER, '', { maxAge: 0, path: '/auth' });
      return v;
    },
  };
}
