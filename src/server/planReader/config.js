/** Settings for reading uploaded drawings. Kept apart from the chat assistant's settings. */

import { isConfiguredSecret } from '../envLoader.js';

const whole = (raw, fallback, min, max) => {
  const n = Number.parseInt(String(raw ?? ''), 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};
const name = (raw, fallback) => {
  const s = String(raw || '').trim();
  return /^[\w./:-]{3,80}$/.test(s) ? s : fallback;
};
const key = (raw) => (isConfiguredSecret(raw) ? String(raw).trim() : '');

export function getVisionConfig(env = process.env) {
  const isOn = String(env.VISION_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
  return Object.freeze({
    // Tried in this order, each one once.
    readers: Object.freeze([
      { name: 'gemini', model: name(env.VISION_GEMINI_MODEL, 'gemini-3-flash-preview'), key: key(env.GEMINI_API_KEY) },
      { name: 'groq', model: name(env.VISION_GROQ_MODEL, 'qwen/qwen3.8-27b'), key: key(env.GROQ_API_KEY) },
    ].filter((r) => isOn && r.key)),
    timeoutMs: whole(env.VISION_TIMEOUT_MS, 60000, 5000, 120000),
    perPerson: whole(env.VISION_USER_DAILY_LIMIT, 3, 1, 100),
    perSite: whole(env.VISION_SITE_DAILY_LIMIT, 60, 1, 10000),
    maxBytes: 3 * 1024 * 1024,
  });
}
