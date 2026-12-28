/** Settings for accounts and saved projects. Everything here comes from the environment. */

export const BRAND = 'PlanMyHome';

/** A key that ignores row level security must never be used by this website. */
function isPrivilegedKey(key) {
  if (/^sb_secret_/.test(key)) return true;
  const part = key.split('.')[1];
  if (!part) return false;
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')).role === 'service_role';
  } catch {
    return false;
  }
}

export function getPlatformConfig(env = process.env) {
  const url = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(env.SUPABASE_PUBLISHABLE_KEY || '').trim();
  if (key && isPrivilegedKey(key)) {
    throw new Error('SUPABASE_PUBLISHABLE_KEY holds a secret key. Use the publishable key instead.');
  }
  const num = (v, d) => (Number(v) > 0 ? Number(v) : d);
  return {
    url,
    key,
    ready: /^https?:\/\/[^/]+$/.test(url) && key.length > 10,
    siteUrl: String(env.SITE_URL || 'http://localhost:3000').trim().replace(/\/+$/, ''),
    contactEmail: String(env.CONTACT_EMAIL || 'claudproprojects@gmail.com').trim(),
    storeModelFiles: String(env.STORE_MODEL_FILES ?? 'true').toLowerCase() !== 'false',
    trustProxy: String(env.TRUST_PROXY ?? 'false').toLowerCase() === 'true',
    modelsPerHour: num(env.MODELS_PER_HOUR, 30),
  };
}
