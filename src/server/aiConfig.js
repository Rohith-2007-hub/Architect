/**
 * Centralized AI provider, model, timeout, and rate-limit configuration (§2, §12).
 * Changing model identifiers or swapping primary/secondary providers only touches config/.env.
 */

import { isConfiguredSecret } from './envLoader.js';

export const DEFAULT_MODELS = Object.freeze({
  gemini: 'gemini-3-flash-preview',
  groq: 'openai/gpt-oss-120b',
});

export const DEFAULT_FALLBACK_MODELS = Object.freeze({
  gemini: Object.freeze(['gemini-3.5-flash-lite', 'gemini-flash-lite-latest']),
  groq: Object.freeze(['openai/gpt-oss-20b', 'qwen/qwen3.8-27b']),
});

function parseModelList(raw, fallbackList) {
  if (typeof raw !== 'string' || !raw.trim()) return [...fallbackList];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseBoundedInt(raw, fallback, min, max) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeProviderName(raw, fallback) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'gemini' || s === 'groq') return s;
  return fallback;
}

export function getAiConfig(env = process.env) {
  const primaryProvider = normalizeProviderName(env.AI_PRIMARY_PROVIDER, 'gemini');
  const rawSecondary = normalizeProviderName(
    env.AI_SECONDARY_PROVIDER,
    primaryProvider === 'gemini' ? 'groq' : 'gemini'
  );
  const secondaryProvider = rawSecondary === primaryProvider ? null : rawSecondary;

  return Object.freeze({
    port: parseBoundedInt(env.PORT, 8765, 1, 65535),
    host: String(env.HOST || '127.0.0.1').trim() || '127.0.0.1',
    primaryProvider,
    secondaryProvider,
    models: Object.freeze({
      gemini: String(env.GEMINI_MODEL || DEFAULT_MODELS.gemini).trim() || DEFAULT_MODELS.gemini,
      groq: String(env.GROQ_MODEL || DEFAULT_MODELS.groq).trim() || DEFAULT_MODELS.groq,
    }),
    fallbackModels: Object.freeze({
      gemini: Object.freeze(parseModelList(env.GEMINI_FALLBACK_MODELS, DEFAULT_FALLBACK_MODELS.gemini)),
      groq: Object.freeze(parseModelList(env.GROQ_FALLBACK_MODELS, DEFAULT_FALLBACK_MODELS.groq)),
    }),
    keys: Object.freeze({
      gemini: isConfiguredSecret(env.GEMINI_API_KEY) ? String(env.GEMINI_API_KEY).trim() : '',
      groq: isConfiguredSecret(env.GROQ_API_KEY) ? String(env.GROQ_API_KEY).trim() : '',
      adminToken: isConfiguredSecret(env.ADMIN_STATUS_TOKEN) ? String(env.ADMIN_STATUS_TOKEN).trim() : '',
    }),
    timeoutMs: parseBoundedInt(env.AI_REQUEST_TIMEOUT_MS, 25000, 1500, 45000),
    maxInputChars: parseBoundedInt(env.AI_MAX_INPUT_CHARS, 1200, 200, 3000),
    maxResponseTokens: parseBoundedInt(env.AI_MAX_RESPONSE_TOKENS, 3000, 200, 6000),
    rateLimitWindowMs: parseBoundedInt(env.AI_RATE_LIMIT_WINDOW_MS, 60000, 5000, 300000),
    rateLimitMaxRequests: parseBoundedInt(env.AI_RATE_LIMIT_MAX_REQUESTS, 20, 3, 120),
    maxHistoryTurns: 8,
    maxBodyBytes: 64 * 1024,
  });
}
