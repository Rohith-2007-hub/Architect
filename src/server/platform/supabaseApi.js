/**
 * Thin client for Supabase's own HTTP interfaces (auth, database, storage, functions).
 * Every database and storage call carries the signed-in person's token, so the database's
 * row level security decides what they may touch. No secret key exists on this server.
 */

export class SupabaseError extends Error {
  constructor(status, body) {
    super(body?.msg || body?.message || body?.error_description || body?.error || `Supabase request failed (${status})`);
    this.status = status;
    this.code = body?.error_code || body?.code || '';
    this.hint = body?.hint || '';
  }
}

const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');

export function createSupabaseApi({ url, key, fetchImpl = (...a) => fetch(...a), timeoutMs = 20000 }) {
  async function send(path, { method = 'GET', token, body, headers = {}, timeout = timeoutMs } = {}) {
    const isBytes = Buffer.isBuffer(body) || body instanceof Blob;
    let res;
    try {
      res = await fetchImpl(`${url}${path}`, {
        method,
        headers: {
          apikey: key,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined && !isBytes ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : isBytes ? body : JSON.stringify(body),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      throw new SupabaseError(503, { message: 'The account service could not be reached.' });
    }
    return res;
  }

  async function json(path, opts) {
    const res = await send(path, opts);
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { message: 'Unexpected reply from the account service.' };
    }
    if (!res.ok) throw new SupabaseError(res.status, data);
    return data;
  }

  return {
    auth: (path, opts) => json(`/auth/v1${path}`, { method: 'POST', ...opts }),
    authUrl: (path) => `${url}/auth/v1${path}`,

    /** Database rows. `query` holds PostgREST filters; values are always encoded. */
    rows: (table, token, { method = 'GET', query = {}, body, returning = method !== 'GET' } = {}) =>
      json(`/rest/v1/${table}?${new URLSearchParams(query)}`, {
        method,
        token,
        body,
        headers: returning ? { Prefer: 'return=representation' } : method === 'GET' ? {} : { Prefer: 'return=minimal' },
      }),
    rpc: (name, token, args) => json(`/rest/v1/rpc/${name}`, { method: 'POST', token, body: args }),

    upload: (bucket, path, token, bytes, mime) =>
      json(`/storage/v1/object/${bucket}/${encodePath(path)}`, {
        method: 'POST',
        token,
        body: bytes,
        headers: { 'Content-Type': mime, 'x-upsert': 'true', 'Cache-Control': 'max-age=3600' },
        timeout: 300000,
      }),
    download: async (bucket, path, token) => {
      const res = await send(`/storage/v1/object/authenticated/${bucket}/${encodePath(path)}`, { token, timeout: 300000 });
      if (!res.ok) {
        res.body?.cancel?.();
        throw new SupabaseError(res.status === 400 ? 404 : res.status, { message: 'File not found.' });
      }
      return res;
    },
    removeFiles: (bucket, paths, token) =>
      paths.length ? json(`/storage/v1/object/${bucket}`, { method: 'DELETE', token, body: { prefixes: paths } }) : null,

    invoke: (fn, token) => json(`/functions/v1/${fn}`, { method: 'POST', token, body: {}, timeout: 60000 }),
  };
}
