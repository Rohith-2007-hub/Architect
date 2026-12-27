/**
 * Secondary AI Provider: Groq OpenAI-Compatible REST Client (§2, §3).
 * Uses `Authorization: Bearer` strictly on the backend.
 * Supports native function/tool calling, SSE token streaming, and <think> stream suppression.
 */

const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';

function buildRequestBody({ model, systemPrompt, userPrompt, history = [], tools = [], maxResponseTokens = 900, stream = false }) {
  const messages = [
    { role: 'system', content: systemPrompt },
    ...history.map((h) => ({ role: h.role === 'assistant' ? 'assistant' : 'user', content: h.content })),
    { role: 'user', content: userPrompt },
  ];
  const body = {
    model,
    messages,
    temperature: 0.25,
    // Groq counts this against a small per-minute quota, so keep room for the prompt.
    max_tokens: Math.min(maxResponseTokens, 1800),
  };
  // The reasoning models otherwise spend the answer's tokens on thinking.
  if (/gpt-oss/i.test(model)) body.reasoning_effort = 'low';
  if (stream) body.stream = true;
  if (Array.isArray(tools) && tools.length > 0) {
    body.tools = tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
    body.tool_choice = 'auto';
  }
  return body;
}

function classifyHttpError(status, errText) {
  if (status === 429 || /rate_limit|quota/i.test(errText)) {
    return { ok: false, errorCode: 'QUOTA_EXCEEDED', status };
  }
  if (status === 401 || status === 403 || /invalid_api_key/i.test(errText)) {
    return { ok: false, errorCode: 'INVALID_KEY', status };
  }
  if (status === 404 || /model_not_found|decommissioned/i.test(errText)) {
    return { ok: false, errorCode: 'MODEL_UNAVAILABLE', status };
  }
  if (status === 400 && /json_validate_failed|tool_use_failed/i.test(errText)) {
    return { ok: false, errorCode: 'MALFORMED_RESPONSE', status };
  }
  return { ok: false, errorCode: 'PROVIDER_ERROR', status };
}

/**
 * Strips `<think>...</think>` blocks incrementally during SSE streaming so reasoning
 * chatter never flashes in the user's chat bubble.
 */
function createThinkStreamFilter(onVisibleText) {
  let pending = '';
  let insideThink = false;

  const push = (chunk) => {
    if (!chunk) return;
    pending += chunk;
    while (pending.length > 0) {
      const lower = pending.toLowerCase();
      if (insideThink) {
        const endIdx = lower.indexOf('</think>');
        if (endIdx < 0) {
          if (pending.length > 12) pending = pending.slice(-8);
          break;
        }
        pending = pending.slice(endIdx + 8);
        insideThink = false;
      } else {
        const startIdx = lower.indexOf('<think>');
        if (startIdx >= 0) {
          const before = pending.slice(0, startIdx);
          if (before) onVisibleText(before);
          pending = pending.slice(startIdx + 7);
          insideThink = true;
        } else {
          // Hold only up to 6 chars if buffer ends with a partial '<think' prefix
          const lastLt = lower.lastIndexOf('<');
          if (lastLt >= 0 && lastLt >= lower.length - 7 && '<think>'.startsWith(lower.slice(lastLt))) {
            const safe = pending.slice(0, lastLt);
            if (safe) onVisibleText(safe);
            pending = pending.slice(lastLt);
            break;
          }
          onVisibleText(pending);
          pending = '';
        }
      }
    }
  };

  const flush = () => {
    if (!insideThink && pending) {
      onVisibleText(pending);
    }
    pending = '';
  };

  return { push, flush };
}

export function createGroqProvider({ fetchImpl = fetch } = {}) {
  async function generateOnce({ apiKey, model, systemPrompt, userPrompt, history = [], tools = [], timeoutMs = 15000, maxResponseTokens = 900 }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const resp = await fetchImpl(`${GROQ_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(buildRequestBody({ model, systemPrompt, userPrompt, history, tools, maxResponseTokens, stream: false })),
        signal: controller.signal,
      });

      if (!resp.ok) {
        let errText = '';
        try { errText = await resp.text(); } catch { /* ignore */ }
        return classifyHttpError(resp.status, errText);
      }

      const payload = await resp.json();
      const msg = payload?.choices?.[0]?.message;
      const tcRaw = Array.isArray(msg?.tool_calls) ? msg.tool_calls[0] : null;
      let toolCall = null;
      if (tcRaw?.function?.name) {
        let args;
        try {
          args = JSON.parse(tcRaw.function.arguments || '{}');
        } catch {
          return { ok: false, errorCode: 'MALFORMED_RESPONSE' };
        }
        if (!args || typeof args !== 'object' || Array.isArray(args)) {
          return { ok: false, errorCode: 'MALFORMED_RESPONSE' };
        }
        toolCall = { name: String(tcRaw.function.name).trim(), args };
      }
      const text = String(msg?.content || '').trim();
      if (!toolCall && !text) {
        return { ok: false, errorCode: 'MALFORMED_RESPONSE' };
      }
      return { ok: true, text, toolCall };
    } catch (err) {
      if (err?.name === 'AbortError') return { ok: false, errorCode: 'TIMEOUT' };
      return { ok: false, errorCode: 'NETWORK_ERROR' };
    } finally {
      clearTimeout(timer);
    }
  }

  async function generateStreamOnce({ apiKey, model, systemPrompt, userPrompt, history = [], tools = [], timeoutMs = 15000, maxResponseTokens = 900, onDelta }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let emitted = false;

    try {
      const resp = await fetchImpl(`${GROQ_BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(buildRequestBody({ model, systemPrompt, userPrompt, history, tools, maxResponseTokens, stream: true })),
        signal: controller.signal,
      });

      if (!resp.ok) {
        let errText = '';
        try { errText = await resp.text(); } catch { /* ignore */ }
        return { ...classifyHttpError(resp.status, errText), emitted };
      }

      if (!resp.body || typeof resp.body.getReader !== 'function') {
        const payload = await resp.json();
        const msg = payload?.choices?.[0]?.message;
        const tcRaw = Array.isArray(msg?.tool_calls) ? msg.tool_calls[0] : null;
        let toolCall = null;
        if (tcRaw?.function?.name) {
          let args;
          try {
            args = JSON.parse(tcRaw.function.arguments || '{}');
          } catch {
            return { ok: false, errorCode: 'MALFORMED_RESPONSE', emitted };
          }
          if (!args || typeof args !== 'object' || Array.isArray(args)) {
            return { ok: false, errorCode: 'MALFORMED_RESPONSE', emitted };
          }
          toolCall = { name: String(tcRaw.function.name).trim(), args };
        }
        const text = String(msg?.content || '').trim();
        if (text && !toolCall && onDelta) {
          emitted = true;
          onDelta(text);
        }
        return toolCall || text
          ? { ok: true, text, toolCall, emitted }
          : { ok: false, errorCode: 'MALFORMED_RESPONSE', emitted };
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let visibleText = '';
      const toolAccum = new Map();

      const filter = createThinkStreamFilter((cleanChunk) => {
        if (toolAccum.size > 0) return;
        visibleText += cleanChunk;
        if (onDelta && cleanChunk) {
          emitted = true;
          onDelta(cleanChunk);
        }
      });

      const processLine = (rawLine) => {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) return;
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]') return;
        let evt;
        try { evt = JSON.parse(dataStr); } catch { return; }
        const delta = evt?.choices?.[0]?.delta;
        if (!delta) return;
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            const entry = toolAccum.get(idx) || { name: '', argsStr: '' };
            if (tc.function?.name) entry.name = tc.function.name;
            if (tc.function?.arguments) entry.argsStr += tc.function.arguments;
            toolAccum.set(idx, entry);
          }
        }
        if (typeof delta.content === 'string' && delta.content) {
          filter.push(delta.content);
        }
      };

      while (true) {
        const { value, done } = await reader.read();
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
      filter.flush();

      let toolCall = null;
      if (toolAccum.size > 0) {
        const first = toolAccum.values().next().value;
        if (first?.name) {
          let args;
          try {
            args = JSON.parse(first.argsStr || '{}');
          } catch {
            return { ok: false, errorCode: 'MALFORMED_RESPONSE', emitted };
          }
          if (!args || typeof args !== 'object' || Array.isArray(args)) {
            return { ok: false, errorCode: 'MALFORMED_RESPONSE', emitted };
          }
          toolCall = { name: String(first.name).trim(), args };
        }
      }

      if (!toolCall && !visibleText.trim()) {
        return { ok: false, errorCode: 'MALFORMED_RESPONSE', emitted };
      }
      return { ok: true, text: visibleText.trim(), toolCall, emitted };
    } catch (err) {
      if (err?.name === 'AbortError') return { ok: false, errorCode: 'TIMEOUT', emitted };
      return { ok: false, errorCode: 'NETWORK_ERROR', emitted };
    } finally {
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

  return {
    name: 'groq',
    generate: (opts) => runWithFallbacks(generateOnce, opts),
    generateStream: (opts) => runWithFallbacks(generateStreamOnce, opts),
    checkKey,
  };
}
