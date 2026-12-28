/** The signed-in person's own profile, picture, password and account. */

import crypto from 'node:crypto';
import { sendJson, readJson, readBytes, pipeFile } from './http.js';
import { cleanName, cleanPassword, sniffImage, InputError } from './validate.js';

const AVATAR_MAX = 2 * 1024 * 1024;
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

export function createAccountRoutes({ api, sessions, limits }) {
  const profileOf = async ({ user, token }) =>
    (await api.rows('profiles', token, { query: { select: 'full_name,email,avatar_path,created_at', id: `eq.${user.id}` } }))[0] || {};

  const setAvatar = async (session, path) => {
    const before = (await profileOf(session)).avatar_path;
    await api.rows('profiles', session.token, { method: 'PATCH', query: { id: `eq.${session.user.id}` }, body: { avatar_path: path } });
    if (before && before !== path) await api.removeFiles('avatars', [before], session.token).catch(() => {});
  };

  return {
    'GET /api/account': async (req, res, { session }) => {
      const p = await profileOf(session);
      sendJson(res, 200, {
        ok: true,
        account: {
          fullName: p.full_name || '',
          email: session.user.email || '',
          avatarUrl: p.avatar_path ? `/api/account/avatar?v=${encodeURIComponent(p.avatar_path.split('/').pop())}` : null,
          memberSince: p.created_at || null,
          hasPassword: (session.user.app_metadata?.providers || []).includes('email'),
        },
      });
    },

    'PATCH /api/account': async (req, res, { session }) => {
      const fullName = cleanName((await readJson(req)).fullName);
      await api.rows('profiles', session.token, { method: 'PATCH', query: { id: `eq.${session.user.id}` }, body: { full_name: fullName } });
      sendJson(res, 200, { ok: true, fullName });
    },

    'GET /api/account/avatar': async (req, res, { session }) => {
      const path = (await profileOf(session)).avatar_path;
      if (!path) {
        sendJson(res, 404, { ok: false, message: 'No picture yet.' });
        return;
      }
      pipeFile(res, await api.download('avatars', path, session.token), { mime: MIME[path.split('.').pop()] || 'image/jpeg' });
    },

    'PUT /api/account/avatar': async (req, res, { session }) => {
      if (!limits.take(res, 'upload', session.user.id)) return;
      const bytes = await readBytes(req, AVATAR_MAX);
      const kind = sniffImage(bytes);
      if (!kind) throw new InputError('Choose a JPG, PNG or WebP picture.', 'avatar');
      const path = `${session.user.id}/${crypto.randomBytes(8).toString('hex')}.${kind.ext}`;
      await api.upload('avatars', path, session.token, bytes, kind.mime);
      await setAvatar(session, path);
      sendJson(res, 200, { ok: true, avatarUrl: `/api/account/avatar?v=${path.split('/').pop()}` });
    },

    'DELETE /api/account/avatar': async (req, res, { session }) => {
      await setAvatar(session, null);
      sendJson(res, 200, { ok: true });
    },

    'POST /api/account/password': async (req, res, { session, ip }) => {
      const b = await readJson(req);
      const password = cleanPassword(b.newPassword, 'newPassword');
      if (typeof b.currentPassword !== 'string' || !b.currentPassword) {
        throw new InputError('Enter your current password.', 'currentPassword');
      }
      if (!limits.take(res, 'loginPlace', ip) || !limits.take(res, 'login', session.user.email)) return;
      let check;
      try {
        check = await api.auth('/token?grant_type=password', { body: { email: session.user.email, password: b.currentPassword } });
      } catch (err) {
        if (err.code === 'invalid_credentials') throw new InputError('Your current password is not right.', 'currentPassword');
        throw err;
      }
      await api.auth('/logout?scope=local', { token: check.access_token }).catch(() => {});
      await api.auth('/user', { method: 'PUT', token: session.token, body: { password } });
      await api.auth('/logout?scope=others', { token: session.token }).catch(() => {});
      sendJson(res, 200, { ok: true });
    },

    'DELETE /api/account': async (req, res, { session }) => {
      const b = await readJson(req);
      if (String(b.confirmEmail || '').trim().toLowerCase() !== String(session.user.email || '').toLowerCase()) {
        throw new InputError('Type your email address exactly to confirm.', 'confirmEmail');
      }
      await api.invoke('delete-account', session.token);
      sessions.forget(session.token);
      sessions.clear(res);
      sendJson(res, 200, { ok: true });
    },
  };
}
