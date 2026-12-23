/**
 * AI Provider Abstraction & Fallback Manager (§2, §12).
 *
 * - Executes primary provider first (configured via AI_PRIMARY_PROVIDER, default Gemini)
 * - Falls back once to secondary provider (default Groq) on key/quota/timeout/network/malformed failure
 * - Never retries in an infinite loop
 * - Never discloses internal provider errors, model IDs, or API keys to public callers
 */

import { getAiConfig } from './aiConfig.js';
import { createGeminiProvider } from './providers/geminiProvider.js';
import { createGroqProvider } from './providers/groqProvider.js';
import { validateAiModelResponse } from './aiResponseValidator.js';
import { PUBLIC_UNAVAILABLE_REPLY } from './securityGuard.js';

export function createProviderManager({
  getConfig = () => getAiConfig(process.env),
  fetchImpl = fetch,
  providersOverride = null,
} = {}) {
  const providers = providersOverride || {
    gemini: createGeminiProvider({ fetchImpl }),
    groq: createGroqProvider({ fetchImpl }),
  };

  const usage = {
    totalRequests: 0,
    blockedPolicy: 0,
    blockedRateLimit: 0,
    cacheHits: 0,
    primarySuccess: 0,
    fallbackSuccess: 0,
    providerFailures: 0,
  };

  async function completeWithFallback({ systemPrompt, userPrompt, history, planContext }) {
    const cfg = getConfig();
    const order = [cfg.primaryProvider, cfg.secondaryProvider].filter(
      (name, idx, arr) => name && providers[name] && arr.indexOf(name) === idx
    );

    let lastFailureCode = 'NOT_CONFIGURED';

    for (let i = 0; i < order.length; i++) {
      const name = order[i];
      const prov = providers[name];
      const apiKey = cfg.keys[name];
      const model = cfg.models[name];

      if (!apiKey) {
        lastFailureCode = 'NOT_CONFIGURED';
        continue;
      }

      const rawRes = await prov.generate({
        apiKey,
        model,
        fallbackModels: cfg.fallbackModels?.[name] || [],
        systemPrompt,
        userPrompt,
        history,
        timeoutMs: cfg.timeoutMs,
        maxResponseTokens: cfg.maxResponseTokens,
      });

      if (!rawRes.ok) {
        lastFailureCode = rawRes.errorCode || 'PROVIDER_ERROR';
        continue;
      }

      const validated = validateAiModelResponse(rawRes.text, { planContext, env: {
        GEMINI_API_KEY: cfg.keys.gemini,
        GROQ_API_KEY: cfg.keys.groq,
        ADMIN_STATUS_TOKEN: cfg.keys.adminToken,
      } });

      if (!validated.ok) {
        lastFailureCode = validated.errorCode || 'MALFORMED_RESPONSE';
        continue;
      }

      if (i === 0) usage.primarySuccess += 1;
      else usage.fallbackSuccess += 1;

      return {
        ok: true,
        data: validated.data,
        meta: { usedFallback: i > 0 },
      };
    }

    usage.providerFailures += 1;
    return {
      ok: false,
      errorCode: lastFailureCode,
      publicMessage: PUBLIC_UNAVAILABLE_REPLY,
    };
  }

  async function checkStatuses() {
    const cfg = getConfig();
    const [gemini, groq] = await Promise.all([
      providers.gemini.checkKey({ apiKey: cfg.keys.gemini, timeoutMs: Math.min(cfg.timeoutMs, 6000) }),
      providers.groq.checkKey({ apiKey: cfg.keys.groq, timeoutMs: Math.min(cfg.timeoutMs, 6000) }),
    ]);
    return { gemini, groq, usage: { ...usage } };
  }

  return {
    completeWithFallback,
    checkStatuses,
    usage,
  };
}
