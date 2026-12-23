/**
 * Secondary AI Provider: Groq OpenAI-Compatible REST Client (§2, §3).
 * Uses `Authorization: Bearer` strictly on the backend.
 */

const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';

export function createGroqProvider({ fetchImpl = fetch } = {}) {
  async function generateOnce({ apiKey, model, systemPrompt, userPrompt, history = [], timeoutMs = 15000, maxResponseTokens = 900 }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const messages = [
      { role: 'system', content: systemPrompt },
      ...history.map((h) => ({ role: h.role === 'assistant' ? 'assistant' : 'user', content: h.content })),
      { role: 'user', content: userPrompt },
    ];

    try {
      const resp = await fetchImpl(`${GROQ_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages,
          response_format: { type: 'json_object' },
          temperature: 0.2,
          max_tokens: maxResponseTokens,
        }),
        signal: controller.signal,
      });

      if (!resp.ok) {
        let errText = '';
        try { errText = await resp.text(); } catch { /* ignore */ }
        if (resp.status === 429 || /rate_limit|quota/i.test(errText)) {
          return { ok: false, errorCode: 'QUOTA_EXCEEDED', status: resp.status };
        }
        if (resp.status === 401 || resp.status === 403 || /invalid_api_key/i.test(errText)) {
          return { ok: false, errorCode: 'INVALID_KEY', status: resp.status };
        }
        if (resp.status === 404 || /model_not_found|decommissioned/i.test(errText)) {
          return { ok: false, errorCode: 'MODEL_UNAVAILABLE', status: resp.status };
        }
        if (resp.status === 400 && /json_validate_failed/i.test(errText)) {
          return { ok: false, errorCode: 'MALFORMED_RESPONSE', status: resp.status };
        }
        return { ok: false, errorCode: 'PROVIDER_ERROR', status: resp.status };
      }

      const payload = await resp.json();
      const text = String(payload?.choices?.[0]?.message?.content || '').trim();
      if (!text) {
        return { ok: false, errorCode: 'MALFORMED_RESPONSE' };
      }
      return { ok: true, text };
    } catch (err) {
      if (err?.name === 'AbortError') {
        return { ok: false, errorCode: 'TIMEOUT' };
      }
      return { ok: false, errorCode: 'NETWORK_ERROR' };
    } finally {
      clearTimeout(timer);
    }
  }

  async function generate({ apiKey, model, fallbackModels = [], systemPrompt, userPrompt, history = [], timeoutMs = 15000, maxResponseTokens = 900 }) {
    if (!apiKey) {
      return { ok: false, errorCode: 'NOT_CONFIGURED' };
    }
    const candidates = [model, ...(fallbackModels || [])].filter((m, idx, arr) => m && arr.indexOf(m) === idx);
    let lastRes = { ok: false, errorCode: 'PROVIDER_ERROR' };
    const deadline = Date.now() + timeoutMs;

    for (let i = 0; i < candidates.length; i++) {
      const remaining = deadline - Date.now();
      if (remaining < 1200) break;
      lastRes = await generateOnce({
        apiKey,
        model: candidates[i],
        systemPrompt,
        userPrompt,
        history,
        timeoutMs: remaining,
        maxResponseTokens,
      });
      if (lastRes.ok) return lastRes;
      if (!['MODEL_UNAVAILABLE', 'QUOTA_EXCEEDED', 'MALFORMED_RESPONSE', 'PROVIDER_ERROR'].includes(lastRes.errorCode)) {
        return lastRes;
      }
    }
    return lastRes;
  }

  async function checkKey({ apiKey, timeoutMs = 6000 }) {
    if (!apiKey) return 'Not configured';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetchImpl(`${GROQ_BASE_URL}/models`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: controller.signal,
      });
      return resp.ok ? 'Connected' : 'Unavailable';
    } catch {
      return 'Unavailable';
    } finally {
      clearTimeout(timer);
    }
  }

  return { name: 'groq', generate, checkKey };
}
