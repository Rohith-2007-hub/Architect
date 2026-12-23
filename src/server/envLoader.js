/**
 * Zero-dependency server-side environment loader & secret scrubber (§3).
 * Ensures secrets live exclusively in backend environment variables and NEVER
 * appear in frontend responses, client bundles, or console logs.
 */

import fs from 'node:fs';
import path from 'node:path';

const PLACEHOLDER_VALUES = new Set([
  '',
  'your_gemini_api_key_here',
  'your_groq_api_key_here',
  'your_admin_status_token_here',
  'changeme',
  'replace_me',
  'placeholder',
]);

export function loadEnvFile(rootDir = process.cwd(), filename = '.env') {
  const envPath = path.join(rootDir, filename);
  if (!fs.existsSync(envPath)) return { loaded: false, keys: [] };

  const raw = fs.readFileSync(envPath, 'utf8');
  const loadedKeys = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    if (!/^[A-Z0-9_]+$/.test(key)) continue;
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env) || isPlaceholderSecret(process.env[key])) {
      process.env[key] = val;
      loadedKeys.push(key);
    }
  }
  return { loaded: true, keys: loadedKeys };
}

export function isPlaceholderSecret(value) {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  return PLACEHOLDER_VALUES.has(trimmed.toLowerCase());
}

export function isConfiguredSecret(value) {
  return !isPlaceholderSecret(value);
}

/**
 * Redact known secret values and common provider API-key patterns from logs or text.
 */
export function scrubSecrets(text, env = process.env) {
  let out = String(text ?? '');
  const candidateSecrets = [
    env?.GEMINI_API_KEY,
    env?.GROQ_API_KEY,
    env?.ADMIN_STATUS_TOKEN,
  ].filter((s) => typeof s === 'string' && s.trim().length >= 8 && !isPlaceholderSecret(s));

  for (const sec of candidateSecrets) {
    out = out.split(sec.trim()).join('[REDACTED]');
  }
  // Redact common Google / Groq key patterns and Bearer tokens defensively
  out = out.replace(/AIza[0-9A-Za-z_-]{16,}/g, '[REDACTED_KEY]');
  out = out.replace(/gsk_[0-9A-Za-z_-]{16,}/g, '[REDACTED_KEY]');
  out = out.replace(/Bearer\s+[A-Za-z0-9._-]{12,}/gi, 'Bearer [REDACTED]');
  out = out.replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]');
  return out;
}
