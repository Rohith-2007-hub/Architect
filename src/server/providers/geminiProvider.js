/**
 * Primary AI Provider: Google Gemini REST Client (§2, §3).
 * Uses `x-goog-api-key` HTTP header (never puts API keys in query URLs).
 */

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

export function createGeminiProvider({ fetchImpl = fetch } = {}) {
  async function generateOnce({ apiKey, model, systemPrompt, userPrompt, history = [], timeoutMs = 15000, maxResponseTokens = 900 }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const endpoint = `${GEMINI_BASE_URL}/models/${encodeURIComponent(model)}:generateContent`;

    const contents = [
      ...history.map((h) => ({
        role: h.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: h.content }],
      })),
      { role: 'user', parts: [{ text: userPrompt }] },
    ];

    const generationConfig = {
      responseMimeType: 'application/json',
      temperature: 0.2,
      maxOutputTokens: maxResponseTokens,
    };
    // Gemini 3.x uses dynamic thinking by default; minimal thinking avoids multi-second timeouts on compact JSON replies.
    if (/^gemini-3/i.test(model)) {
      generationConfig.thinkingConfig = { thinkingLevel: 'minimal' };
    }

    try {
      const resp = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents,
          generationConfig,
        }),
        signal: controller.signal,
      });

      if (!resp.ok) {
        let errText = '';
        try { errText = await resp.text(); } catch { /* ignore */ }
        if (resp.status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(errText)) {
          return { ok: false, errorCode: 'QUOTA_EXCEEDED', status: resp.status };
        }
        if (resp.status === 401 || resp.status === 403 || (resp.status === 400 && /API_KEY_INVALID|key/i.test(errText))) {
          return { ok: false, errorCode: 'INVALID_KEY', status: resp.status };
        }
        if (resp.status === 404) {
          return { ok: false, errorCode: 'MODEL_UNAVAILABLE', status: resp.status };
        }
        return { ok: false, errorCode: 'PROVIDER_ERROR', status: resp.status };
      }

      const payload = await resp.json();
      const parts = payload?.candidates?.[0]?.content?.parts;
      const text = Array.isArray(parts) ? parts.map((p) => p?.text || '').join('').trim() : '';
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
      // Fall back to alternate configured Gemini Flash model on 404/503/quota before escalating to Groq.
      if (!['MODEL_UNAVAILABLE', 'PROVIDER_ERROR', 'QUOTA_EXCEEDED'].includes(lastRes.errorCode)) {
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
      const resp = await fetchImpl(`${GEMINI_BASE_URL}/models?pageSize=1`, {
        method: 'GET',
        headers: { 'x-goog-api-key': apiKey },
        signal: controller.signal,
      });
      return resp.ok ? 'Connected' : 'Unavailable';
    } catch {
      return 'Unavailable';
    } finally {
      clearTimeout(timer);
    }
  }

  return { name: 'gemini', generate, checkKey };
}
