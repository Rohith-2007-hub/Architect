/** Request and response helpers shared by the account and project routes. */

import { Readable } from 'node:stream';

export const PAGE_HEADERS = Object.freeze({
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self' blob: data:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
});

export function sendJson(res, status, data, headers = {}) {
  if (res.headersSent || res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'same-origin',
    ...headers,
  });
  res.end(body);
}

export function redirect(res, to) {
  res.writeHead(303, { Location: to, 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin' });
  res.end();
}

export function readBytes(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > max) {
        reject(Object.assign(new Error('That file is too large.'), { statusCode: 413 }));
        req.pause();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => reject(Object.assign(new Error('Upload interrupted.'), { statusCode: 400 })));
  });
}

export async function readJson(req, max = 32 * 1024) {
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
    throw Object.assign(new Error('Send this as JSON.'), { statusCode: 415 });
  }
  const raw = (await readBytes(req, max)).toString('utf8');
  try {
    const v = raw.trim() ? JSON.parse(raw) : {};
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch { /* handled below */ }
  throw Object.assign(new Error('That request could not be read.'), { statusCode: 400 });
}

/** Pass a stored file through to its owner. */
export function pipeFile(res, upstream, { mime, download = null } = {}) {
  const len = upstream.headers.get('content-length');
  res.writeHead(200, {
    'Content-Type': mime,
    ...(len ? { 'Content-Length': len } : {}),
    ...(download ? { 'Content-Disposition': `attachment; filename="${download}"` } : {}),
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  const stream = Readable.fromWeb(upstream.body);
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
