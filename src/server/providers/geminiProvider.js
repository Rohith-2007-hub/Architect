/**
 * Primary AI Provider: Google Gemini REST Client (§2, §3).
 * Uses `x-goog-api-key` HTTP header (never puts API keys in query URLs).
 * Supports both native function/tool calling and real SSE streaming.
 */

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

function buildRequestBody({ model, systemPrompt, userPrompt, history = [], tools = [], maxResponseTokens = 1400, thinkingLevel = 'low' }) {
  const contents = [
    ...history.map((h) => ({
      role: h.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: h.content }],
    })),
    { role: 'user', parts: [{ text: userPrompt }] },
  ];

  const generationConfig = {
    temperature: 0.25,
    maxOutputTokens: maxResponseTokens,
  };
  // Gemini 3.x: use low/medium thinking on constraint & tool-calling turns for stronger accuracy.
  if (/^gemini-3/i.test(model)) {
    const allowedLevels = new Set(['minimal', 'low', 'medium', 'high']);
    generationConfig.thinkingConfig = {
      thinkingLevel: allowedLevels.has(thinkingLevel) ? thinkingLevel : 'low',
    };
  }

  const body = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents,
    generationConfig,
  };
  if (Array.isArray(tools) && tools.length > 0) {
    body.tools = [{ functionDeclarations: tools }];
  }
  return body;
}

function classifyHttpError(status, errText) {
  if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(errText)) {
    return { ok: false, errorCode: 'QUOTA_EXCEEDED', status };
  }
  if (status === 401 || status === 403 || (status === 400 && /API_KEY_INVALID|key/i.test(errText))) {
    return { ok: false, errorCode: 'INVALID_KEY', status };
  }
  if (status === 404) {
    return { ok: false, errorCode: 'MODEL_UNAVAILABLE', status };
  }
  return { ok: false, errorCode: 'PROVIDER_ERROR', status };
}

function extractPartsOutcome(parts) {
  let text = '';
  let toolCall = null;
  for (const p of Array.isArray(parts) ? parts : []) {
    if (!p || p.thought) continue;
    if (p.functionCall && !toolCall) {
      toolCall = {
        name: String(p.functionCall.name || '').trim(),
        args: p.functionCall.args && typeof p.functionCall.args === 'object' ? p.functionCall.args : {},
      };
    } else if (typeof p.text === 'string' && p.text) {
      text += p.text;
    }
  }
  return { text, toolCall };
}

export function createGeminiProvider({ fetchImpl = fetch } = {}) {
  async function generateOnce({ apiKey, model, systemPrompt, userPrompt, history = [], tools = [], timeoutMs = 15000, maxResponseTokens = 1400, thinkingLevel = 'low' }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const endpoint = `${GEMINI_BASE_URL}/models/${encodeURIComponent(model)}:generateContent`;

    try {
      const resp = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(buildRequestBody({ model, systemPrompt, userPrompt, history, tools, maxResponseTokens, thinkingLevel })),
        signal: controller.signal,
      });

      if (!resp.ok) {
        let errText = '';
        try { errText = await resp.text(); } catch { /* ignore */ }
        return classifyHttpError(resp.status, errText);
      }

      const payload = await resp.json();
      const { text, toolCall } = extractPartsOutcome(payload?.candidates?.[0]?.content?.parts);
      if (!toolCall && !text.trim()) {
        return { ok: false, errorCode: 'MALFORMED_RESPONSE' };
      }
      return { ok: true, text: text.trim(), toolCall };
    } catch (err) {
      if (err?.name === 'AbortError') return { ok: false, errorCode: 'TIMEOUT' };
      return { ok: false, errorCode: 'NETWORK_ERROR' };
    } finally {
      clearTimeout(timer);
    }
  }

  async function generateStreamOnce({ apiKey, model, systemPrompt, userPrompt, history = [], tools = [], timeoutMs = 15000, maxResponseTokens = 1400, thinkingLevel = 'low', onDelta }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const endpoint = `${GEMINI_BASE_URL}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    let emitted = false;
    // An overloaded model can hang without a word; give up early so the next provider can answer.
    const silenceTimer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 12000));

    try {
      const resp = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(buildRequestBody({ model, systemPrompt, userPrompt, history, tools, maxResponseTokens, thinkingLevel })),
        signal: controller.signal,
      });

      if (!resp.ok) {
        let errText = '';
        try { errText = await resp.text(); } catch { /* ignore */ }
        return { ...classifyHttpError(resp.status, errText), emitted };
      }

      if (!resp.body || typeof resp.body.getReader !== 'function') {
        const payload = await resp.json();
        const { text, toolCall } = extractPartsOutcome(payload?.candidates?.[0]?.content?.parts);
        if (text && !toolCall && onDelta) {
          emitted = true;
          onDelta(text);
        }
        return toolCall || text.trim()
          ? { ok: true, text: text.trim(), toolCall, emitted }
          : { ok: false, errorCode: 'MALFORMED_RESPONSE', emitted };
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';
      let toolCall = null;

      const processLine = (rawLine) => {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) return;
        const jsonStr = line.slice(5).trim();
        if (!jsonStr || jsonStr === '[DONE]') return;
        let evt;
        try { evt = JSON.parse(jsonStr); } catch { return; }
        const parts = evt?.candidates?.[0]?.content?.parts;
        const out = extractPartsOutcome(parts);
        if (out.toolCall && !toolCall) {
          toolCall = out.toolCall;
        }
        if (out.text && !toolCall) {
          fullText += out.text;
          if (onDelta) {
            emitted = true;
            onDelta(out.text);
          }
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        clearTimeout(silenceTimer);
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nlIdx;
        while ((nlIdx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nlIdx);
          buffer = buffer.slice(nlIdx + 1);
          processLine(line);
        }
      }
      if (buffer.trim()) processLine(buffer);

      if (!toolCall && !fullText.trim()) {
        return { ok: false, errorCode: 'MALFORMED_RESPONSE', emitted };
      }
      return { ok: true, text: fullText.trim(), toolCall, emitted };
    } catch (err) {
      if (err?.name === 'AbortError') return { ok: false, errorCode: 'TIMEOUT', emitted };
      return { ok: false, errorCode: 'NETWORK_ERROR', emitted };
    } finally {
      clearTimeout(silenceTimer);
      clearTimeout(timer);
    }
  }

  async function runWithFallbacks(execFn, opts) {
    if (!opts.apiKey) return { ok: false, errorCode: 'NOT_CONFIGURED' };
    const candidates = [opts.model, ...(opts.fallbackModels || [])].filter((m, idx, arr) => m && arr.indexOf(m) === idx);
    let lastRes = { ok: false, errorCode: 'PROVIDER_ERROR' };
    const deadline = Date.now() + (opts.timeoutMs || 15000);

    for (let i = 0; i < candidates.length; i++) {
      const remaining = deadline - Date.now();
      if (remaining < 1200) break;
      lastRes = await execFn({ ...opts, model: candidates[i], timeoutMs: remaining });
      if (lastRes.ok || lastRes.emitted) return lastRes;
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

  return {
    name: 'gemini',
    generate: (opts) => runWithFallbacks(generateOnce, opts),
    generateStream: (opts) => runWithFallbacks(generateStreamOnce, opts),
    checkKey,
  };
}
