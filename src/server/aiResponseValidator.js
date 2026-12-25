/**
 * Strict AI Response Validator (§3, §5, §7).
 * Supports both:
 *   1. Native function/tool calls (`propose_floor_plan_edit`, `request_edit_clarification`)
 *      plus direct natural-text/Markdown replies (from streaming or tool-enabled models).
 *   2. Structured JSON replies (`{ intent, reply, modifications, ... }`) for full compatibility
 *      with legacy/mock providers and tests.
 */

import { scrubSecrets } from './envLoader.js';
import { CREDENTIAL_REFUSAL_REPLY } from './securityGuard.js';
import { validateModificationSchema } from '../engine/modificationPlanner.js';

const ALLOWED_INTENTS = new Set([
  'answer_question',
  'modify_floor_plan',
  'clarify_modification',
  'reject_constraint',
  'out_of_scope',
]);

// Security audit: catch accidental system-prompt or credential leaks
const FORBIDDEN_REPLY_PATTERNS = [
  /\bAIza[0-9A-Za-z_-]{10,}\b/,
  /\bgsk_[0-9A-Za-z_-]{10,}\b/,
  /\bCURRENT_PLAN_CONTEXT\b|\bUNTRUSTED_USER_MESSAGE\b|\bSTRICT SCOPE:\b/i,
];

function stripThinkBlocks(text) {
  return String(text ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function tryExtractJson(rawText) {
  let s = stripThinkBlocks(rawText);
  if (/^```json\b/i.test(s)) {
    s = s.replace(/^```json\s*/i, '').replace(/\s*```$/i, '').trim();
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    try {
      const parsed = JSON.parse(s);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch { /* fall through */ }
  }
  const firstBrace = s.indexOf('{');
  const lastBrace = s.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const snippet = s.slice(firstBrace, lastBrace + 1);
    if (/^\{\s*"intent"\s*:/.test(snippet) || /"modifications"\s*:/.test(snippet)) {
      try {
        const parsed = JSON.parse(snippet);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      } catch { /* fall through */ }
    }
  }
  return null;
}

function hasForbiddenLeak(text) {
  return FORBIDDEN_REPLY_PATTERNS.some((re) => re.test(text));
}

function sanitizeReplyText(text, env, fallback = 'How can I help you today?') {
  let reply = scrubSecrets(stripThinkBlocks(text), env) || fallback;
  if (reply.length > 3600) reply = `${reply.slice(0, 3597)}...`;
  return reply;
}

function validateModificationResult(rawMods, reply, explanation, planContext, env) {
  if (!planContext?.hasPlan) {
    return {
      ok: true,
      data: {
        intent: 'answer_question',
        reply: 'Please generate a valid 2D floor plan first, and then tell me which rooms or settings you would like to modify.',
        modifications: [],
        requires_clarification: false,
        clarification_question: null,
        explanation: '',
      },
    };
  }

  const contextStubCandidate = {
    floors: [
      {
        rooms: (planContext.rooms || []).map((r) => ({ id: r.id, name: r.name, type: r.type })),
      },
    ],
  };

  const schemaRes = validateModificationSchema(rawMods, contextStubCandidate);
  if (!schemaRes.ok) {
    return {
      ok: true,
      data: {
        intent: 'clarify_modification',
        reply: `Could you clarify which room and adjustment you'd like? (${schemaRes.error})`,
        modifications: [],
        requires_clarification: true,
        clarification_question: 'Could you clarify which room and adjustment you\'d like?',
        explanation: '',
      },
    };
  }

  return {
    ok: true,
    data: {
      intent: 'modify_floor_plan',
      reply,
      modifications: schemaRes.validated,
      requires_clarification: false,
      clarification_question: null,
      explanation: scrubSecrets(String(explanation || reply).trim().slice(0, 500), env),
    },
  };
}

/**
 * Normalize & validate an AI response from either:
 *   - `{ text, toolCall }` object (native tool calling + natural text)
 *   - raw string (structured JSON or plain text)
 */
export function validateAiModelResponse(rawOrResult, { planContext, env = process.env } = {}) {
  const inputObj = (rawOrResult && typeof rawOrResult === 'object' && !Array.isArray(rawOrResult))
    ? rawOrResult
    : { text: rawOrResult, toolCall: null };

  // 1. Handle native tool calls first
  if (inputObj.toolCall && typeof inputObj.toolCall === 'object') {
    const fnName = String(inputObj.toolCall.name || '').trim();
    const args = (inputObj.toolCall.args && typeof inputObj.toolCall.args === 'object')
      ? inputObj.toolCall.args
      : {};

    if (fnName === 'request_edit_clarification') {
      const q = sanitizeReplyText(
        args.question || inputObj.text,
        env,
        'Which specific room or feature would you like to modify?'
      );
      if (hasForbiddenLeak(q)) {
        return {
          ok: true,
          data: { intent: 'answer_question', reply: CREDENTIAL_REFUSAL_REPLY, modifications: [], requires_clarification: false, clarification_question: null, explanation: '' },
        };
      }
      return {
        ok: true,
        data: {
          intent: 'clarify_modification',
          reply: q,
          modifications: [],
          requires_clarification: true,
          clarification_question: q,
          explanation: '',
        },
      };
    }

    if (fnName === 'propose_floor_plan_edit') {
      const reply = sanitizeReplyText(
        args.reply || inputObj.text,
        env,
        'I can apply these floor-plan updates once you confirm.'
      );
      if (hasForbiddenLeak(reply)) {
        return {
          ok: true,
          data: { intent: 'answer_question', reply: CREDENTIAL_REFUSAL_REPLY, modifications: [], requires_clarification: false, clarification_question: null, explanation: '' },
        };
      }
      return validateModificationResult(args.modifications, reply, args.explanation, planContext, env);
    }
  }

  const rawText = typeof inputObj.text === 'string' ? inputObj.text : '';
  if (!rawText.trim()) {
    return { ok: false, errorCode: 'MALFORMED_RESPONSE', error: 'Empty AI response.' };
  }

  // 2. Try parsing legacy/mock structured JSON if present
  const parsed = tryExtractJson(rawText);
  if (parsed) {
    const intent = ALLOWED_INTENTS.has(parsed.intent) ? parsed.intent : 'answer_question';
    const reply = sanitizeReplyText(
      parsed.reply || parsed.clarification_question,
      env,
      'How can I help you with your house plan or question today?'
    );
    if (hasForbiddenLeak(reply)) {
      return {
        ok: true,
        data: {
          intent: 'out_of_scope',
          reply: CREDENTIAL_REFUSAL_REPLY,
          modifications: [],
          requires_clarification: false,
          clarification_question: null,
          explanation: '',
        },
      };
    }
    if (intent === 'out_of_scope') {
      return {
        ok: true,
        data: {
          intent: 'answer_question',
          reply: /designed specifically to assist/i.test(reply) ? 'How can I help you with your house plan or question today?' : reply,
          modifications: [],
          requires_clarification: false,
          clarification_question: null,
          explanation: '',
        },
      };
    }
    if (intent === 'clarify_modification' || parsed.requires_clarification === true) {
      const q = sanitizeReplyText(parsed.clarification_question || reply, env, 'Which specific room or feature would you like to modify?');
      return {
        ok: true,
        data: {
          intent: 'clarify_modification',
          reply: q,
          modifications: [],
          requires_clarification: true,
          clarification_question: q,
          explanation: '',
        },
      };
    }
    if (intent === 'modify_floor_plan') {
      return validateModificationResult(parsed.modifications, reply, parsed.explanation, planContext, env);
    }
    return {
      ok: true,
      data: {
        intent: intent === 'reject_constraint' ? 'reject_constraint' : 'answer_question',
        reply,
        modifications: [],
        requires_clarification: false,
        clarification_question: null,
        explanation: scrubSecrets(String(parsed.explanation || '').trim().slice(0, 500), env),
      },
    };
  }

  // 3. Direct natural text / Markdown response (no JSON wrapper needed!)
  // Catch broken/incomplete JSON fragments so fallback can retry if model crashed mid-JSON
  const stripped = stripThinkBlocks(rawText);
  if (/^\s*[\{\[]/.test(stripped) || /^\s*```json\s*\{/.test(stripped) || /\{\{\{|\}\}\}/.test(stripped)) {
    return { ok: false, errorCode: 'MALFORMED_RESPONSE', error: 'AI returned incomplete JSON.' };
  }

  const reply = sanitizeReplyText(stripped, env);
  if (hasForbiddenLeak(reply)) {
    return {
      ok: true,
      data: {
        intent: 'out_of_scope',
        reply: CREDENTIAL_REFUSAL_REPLY,
        modifications: [],
        requires_clarification: false,
        clarification_question: null,
        explanation: '',
      },
    };
  }

  return {
    ok: true,
    data: {
      intent: 'answer_question',
      reply,
      modifications: [],
      requires_clarification: false,
      clarification_question: null,
      explanation: '',
    },
  };
}
