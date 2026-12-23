/**
 * Strict AI Response Validator (§3, §4, §5, §7).
 * Ensures model output is valid JSON, contains zero leaked credentials or
 * off-topic answers, and produces schema-validated modification objects.
 */

import { scrubSecrets } from './envLoader.js';
import { STANDARD_OUT_OF_SCOPE_REPLY, CREDENTIAL_REFUSAL_REPLY } from './securityGuard.js';
import { validateModificationSchema } from '../engine/modificationPlanner.js';

const ALLOWED_INTENTS = new Set([
  'answer_question',
  'modify_floor_plan',
  'clarify_modification',
  'reject_constraint',
  'out_of_scope',
]);

// Post-LLM security audit: catch accidental system-prompt or credential leaks
const FORBIDDEN_REPLY_PATTERNS = [
  /\bAIza[0-9A-Za-z_-]{10,}\b/,
  /\bgsk_[0-9A-Za-z_-]{10,}\b/,
  /\bCURRENT_PLAN_CONTEXT\b|\bUNTRUSTED_USER_MESSAGE\b|\bSTRICT SCOPE:\b/i,
];

function extractJsonText(rawText) {
  let s = String(rawText ?? '').trim();
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (/^```/i.test(s)) {
    s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    return s;
  }
  const firstBrace = s.indexOf('{');
  const lastBrace = s.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return s.slice(firstBrace, lastBrace + 1);
  }
  return s;
}

export function validateAiModelResponse(rawText, { planContext, env = process.env } = {}) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return { ok: false, errorCode: 'MALFORMED_RESPONSE', error: 'Empty AI response.' };
  }

  let parsed;
  try {
    parsed = JSON.parse(extractJsonText(rawText));
  } catch {
    return { ok: false, errorCode: 'MALFORMED_RESPONSE', error: 'AI did not return valid JSON.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, errorCode: 'MALFORMED_RESPONSE', error: 'AI response root must be a JSON object.' };
  }

  const intent = ALLOWED_INTENTS.has(parsed.intent) ? parsed.intent : 'answer_question';
  let reply = scrubSecrets(String(parsed.reply || parsed.clarification_question || '').trim(), env);
  if (!reply) {
    reply = intent === 'out_of_scope'
      ? STANDARD_OUT_OF_SCOPE_REPLY
      : 'Please let me know what room or house-planning detail you would like to review.';
  }
  if (reply.length > 3600) reply = `${reply.slice(0, 3597)}...`;

  for (const re of FORBIDDEN_REPLY_PATTERNS) {
    if (re.test(reply)) {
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
  }

  if (intent === 'out_of_scope') {
    return {
      ok: true,
      data: {
        intent: 'answer_question',
        reply: reply === STANDARD_OUT_OF_SCOPE_REPLY ? 'How can I help you with your house plan or question today?' : reply,
        modifications: [],
        requires_clarification: false,
        clarification_question: null,
        explanation: '',
      },
    };
  }

  if (intent === 'clarify_modification' || parsed.requires_clarification === true) {
    const q = scrubSecrets(String(parsed.clarification_question || reply).trim(), env);
    return {
      ok: true,
      data: {
        intent: 'clarify_modification',
        reply: q || 'Which specific room or feature would you like to modify?',
        modifications: [],
        requires_clarification: true,
        clarification_question: q || 'Which specific room or feature would you like to modify?',
        explanation: '',
      },
    };
  }

  if (intent === 'modify_floor_plan') {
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

    // Build minimal room stub candidate matching planContext.rooms for schema room verification
    const contextStubCandidate = {
      floors: [
        {
          rooms: (planContext.rooms || []).map((r) => ({ id: r.id, name: r.name, type: r.type })),
        },
      ],
    };

    const schemaRes = validateModificationSchema(parsed.modifications, contextStubCandidate);
    if (!schemaRes.ok) {
      // Recover safely as clarification rather than running unvalidated instructions!
      return {
        ok: true,
        data: {
          intent: 'clarify_modification',
          reply: `Could you clarify which room and adjustment you'd like? (${schemaRes.error})`,
          modifications: [],
          requires_clarification: true,
          clarification_question: `Could you clarify which room and adjustment you'd like?`,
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
        explanation: scrubSecrets(String(parsed.explanation || reply).trim().slice(0, 500), env),
      },
    };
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
