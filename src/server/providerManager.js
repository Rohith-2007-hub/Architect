/**
 * AI Provider Abstraction & Fallback Manager (§2, §12).
 *
 * - Executes primary provider first (configured via AI_PRIMARY_PROVIDER, default Gemini)
 * - Falls back once to secondary provider (default Groq) on key/quota/timeout/network/malformed failure
 * - Supports both standard single-shot completion and SSE token streaming (when no tool call occurs)
 * - Never retries in an infinite loop
 * - Never discloses internal provider errors, model IDs, or API keys to public callers
 */

import { getAiConfig } from './aiConfig.js';
import { createGeminiProvider } from './providers/geminiProvider.js';
import { createGroqProvider } from './providers/groqProvider.js';
import { validateAiModelResponse } from './aiResponseValidator.js';
import { AI_TOOL_DECLARATIONS } from './aiPromptBuilder.js';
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
    fastPathHits: 0,
    blockedPolicy: 0,
    blockedRateLimit: 0,
    cacheHits: 0,
    primarySuccess: 0,
    fallbackSuccess: 0,
    providerFailures: 0,
  };

  async function completeWithFallback({ systemPrompt, userPrompt, userMessage = '', history, planContext, tools = AI_TOOL_DECLARATIONS, thinkingLevel = 'low', onDelta = null }) {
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

      const useStream = Boolean(onDelta && typeof prov.generateStream === 'function');
      let streamedChunks = false;
      const safeOnDelta = useStream
        ? (chunk) => {
            if (!chunk) return;
            streamedChunks = true;
            onDelta(chunk);
          }
        : null;

      const rawRes = useStream
        ? await prov.generateStream({
            apiKey,
            model,
            fallbackModels: cfg.fallbackModels?.[name] || [],
            systemPrompt,
            userPrompt,
            history,
            tools,
            timeoutMs: cfg.timeoutMs,
            maxResponseTokens: cfg.maxResponseTokens,
            thinkingLevel,
            onDelta: safeOnDelta,
          })
        : await prov.generate({
            apiKey,
            model,
            fallbackModels: cfg.fallbackModels?.[name] || [],
            systemPrompt,
            userPrompt,
            history,
            tools,
            timeoutMs: cfg.timeoutMs,
            maxResponseTokens: cfg.maxResponseTokens,
            thinkingLevel,
          });

      if (!rawRes.ok) {
        lastFailureCode = rawRes.errorCode || 'PROVIDER_ERROR';
        if (streamedChunks) break; // Never mix partial primary text with secondary output
        continue;
      }

      const validated = validateAiModelResponse(
        { text: rawRes.text, toolCall: rawRes.toolCall || null },
        {
          planContext,
          userMessage,
          env: {
            GEMINI_API_KEY: cfg.keys.gemini,
            GROQ_API_KEY: cfg.keys.groq,
            ADMIN_STATUS_TOKEN: cfg.keys.adminToken,
          },
        }
      );

      if (!validated.ok) {
        lastFailureCode = validated.errorCode || 'MALFORMED_RESPONSE';
        if (streamedChunks) break;
        continue;
      }

      if (i === 0) usage.primarySuccess += 1;
      else usage.fallbackSuccess += 1;

      return {
        ok: true,
        data: validated.data,
        meta: { usedFallback: i > 0, streamed: streamedChunks },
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
