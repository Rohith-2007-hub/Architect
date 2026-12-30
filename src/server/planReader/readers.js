/** One question with one picture to each service. No retries and no tools; the key travels in a header only. */

import { PROMPT } from './prompt.js';

export class ReaderError extends Error {
  constructor(code, status = 0) {
    super(`${code}${status ? ` ${status}` : ''}`);
    this.code = code;
  }
}

async function post(fetchImpl, url, headers, body, timeoutMs) {
  const stop = AbortSignal.timeout(timeoutMs);
  try {
    const res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: stop });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new ReaderError(res.status === 429 ? 'QUOTA' : 'REFUSED', res.status);
    }
    return await res.json();
  } catch (err) {
    if (err instanceof ReaderError) throw err;
    throw new ReaderError(stop.aborted ? 'TIMEOUT' : err instanceof SyntaxError ? 'BAD_ANSWER' : 'NETWORK');
  }
}

async function gemini({ fetchImpl, key, model, image, mime, timeoutMs }) {
  const body = {
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: mime, data: image.toString('base64') } }, { text: PROMPT }] }],
    generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 16000, thinkingConfig: { thinkingLevel: 'low' } },
  };
  const data = await post(fetchImpl, `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': key }, body, timeoutMs);
  return (data?.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
}

async function groq({ fetchImpl, key, model, image, mime, timeoutMs }) {
  const body = {
    model,
    messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: `data:${mime};base64,${image.toString('base64')}` } }] }],
    response_format: { type: 'json_object' },
    temperature: 0,
    // Picture, question and answer together must stay under the free 8,000 tokens a minute.
    max_completion_tokens: 3500,
    ...(/qwen/i.test(model) ? { reasoning_effort: 'none' } : {}),
  };
  const data = await post(fetchImpl, 'https://api.groq.com/openai/v1/chat/completions', { Authorization: `Bearer ${key}` }, body, timeoutMs);
  return data?.choices?.[0]?.message?.content || '';
}

export const READERS = { gemini, groq };
