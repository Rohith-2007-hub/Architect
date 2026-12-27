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
  /\bCURRENT_PLAN_CONTEXT\b|\bCOST_ESTIMATE\b|\bUNTRUSTED_USER_MESSAGE\b|\bSTRICT SCOPE:\b/i,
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
  if (reply.length > 8000) reply = `${reply.slice(0, 7997)}...`;
  return reply;
}

export function buildStubCandidateFromContext(planContext) {
  const ctx = planContext && typeof planContext === 'object' ? planContext : {};
  const facing = ctx.input?.facing || 'east';
  const plotWidth = Number(ctx.input?.plotWidth) || 30;
  const plotLength = Number(ctx.input?.plotLength) || 50;
  const byFloor = new Map();
  for (const r of ctx.rooms || []) {
    const fIdx = Number.isFinite(r?.floor) ? r.floor : 0;
    if (!byFloor.has(fIdx)) byFloor.set(fIdx, []);
    const w = Number(r.wFt) || 8;
    const h = Number(r.hFt) || 8;
    byFloor.get(fIdx).push({
      id: r.id,
      name: r.name,
      type: r.type,
      floor: fIdx,
      zone: r.zone || '',
      ...(Number.isFinite(r.bedroomNumber) ? { bedroomNumber: r.bedroomNumber } : {}),
      frontageWidthFt: Number.isFinite(r.frontageWidthFt) ? r.frontageWidthFt : undefined,
      plotDepthFt: Number.isFinite(r.plotDepthFt) ? r.plotDepthFt : undefined,
      wFt: w,
      hFt: h,
      x: 1,
      y: 1,
      w,
      h,
      areaSqFt: Number.isFinite(r.areaSqFt) ? r.areaSqFt : w * h,
    });
  }
  const floors = [...byFloor.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([floorIndex, rooms]) => ({ floorIndex, rooms }));
  if (floors.length === 0) floors.push({ floorIndex: 0, rooms: [] });

  return {
    strategyId: ctx.strategyId || '',
    optionTag: ctx.optionTag || '',
    plotGeom: {
      facing,
      plotWidth,
      plotLength,
      setbacks: ctx.setbacks || { rear: 4 },
      innerRect: { x: 0, y: 0, w: plotWidth, h: plotLength },
    },
    floors,
  };
}

/**
 * Detect explicit requests for fine-grained geometric edits that the 2D engine does NOT
 * expose (doors, hinges/swings, individual windows, furniture placement, wall equalization).
 * Deliberately excludes informational questions ("where is the door?"), "back door" presets,
 * and ventilation requests ("improve ventilation").
 */
export function detectUnsupportedEditRequest(userMessage = '') {
  const s = String(userMessage || '').trim();
  if (!s) return null;
  if (/^\s*(?:where|which|what|why|how|is|does|are|can\s+you\s+explain|explain|show|tell|list)\b/i.test(s)) {
    return null;
  }
  const hasBackDoorPreset = /\b(?:back|rear)\s*door\b/i.test(s) && !/\b(?:hinge|swing|flip|opposite|other\s+side)\b/i.test(s);
  const editVerb = /\b(?:change|move|shift|flip|swap|switch|rotate|turn|relocate|reposition|put|place|open|make|reverse|mirror|align|equaliz\w*|match)\b/i.test(s);
  const addRemoveVerb = /\b(?:add|remove|delete|hide|close|block)\b/i.test(s);

  if (!hasBackDoorPreset && /\b(?:doors?|doorway|hinge|door\s*swing|swing\s*(?:direction|side|in|out))\b/i.test(s)) {
    if (editVerb || addRemoveVerb || /\b(?:other\s*side|opposite\s*(?:side|wall)|left\s*side|right\s*side|beside)\b/i.test(s)) {
      return {
        category: 'door',
        reason:
          'I cannot move, flip, or re-hang individual doors (or change door swing direction) in the current 2D engine. I will not substitute a room-zone change for a door edit. Supported alternatives include resizing rooms, toggling optional rooms (Pooja/Drawing/Utility), or switching layout options (Option 1–4).',
      };
    }
  }
  if (/\b(?:furniture|bed|sofa|couch|tv(?:\s*unit)?|wardrobe|cupboard|stove|hob|sink|fridge|refrigerator|dining\s*table|chair|table|commode|wc|shower|washbasin)\b/i.test(s)) {
    if (editVerb || addRemoveVerb) {
      return {
        category: 'furniture',
        reason:
          'I cannot directly move, rotate, add, or remove individual furniture items or fixtures (bed, sofa, TV unit, wardrobe, stove, sink, or table) inside a room — the 2D engine places them automatically based on room geometry and clearances.',
      };
    }
  }
  if (/\bwindows?\b/i.test(s) && (/\b(?:move|shift|flip|relocate|reposition|opposite|other\s*side|delete|remove|close|block|wall)\b/i.test(s))) {
    return {
      category: 'window',
      reason:
        'I cannot move, flip, or remove individual windows on specific walls. To increase natural light and window sizes automatically, ask to "improve ventilation" or adjust side/rear setbacks (2–9 ft).',
    };
  }
  if (/\b(?:equaliz\w*|same\s+(?:length|size|width|dimension)|exact\s+equal|make\s+.*\s+equal\s+(?:to|with)|match\s+(?:the\s+)?(?:length|wall|width)\s+(?:of|with))\b/i.test(s)) {
    return {
      category: 'equalize',
      reason:
        'The 2D engine does not have an exact wall-equalization constraint to lock two rooms to identical dimensions. You can ask to resize a specific room to a target dimension within valid bounds (for example, single bathrooms stay 4.0–8.5 ft and ≤ 52 sq ft).',
      };
  }
  return null;
}

const FAKE_PROMISE_RE =
  /\b(?:i\s*(?:will|'ll|have|'ve|am\s+going\s+to)\s+(?:now\s+|go\s+ahead\s+and\s+)?(?:adjust|move|flip|change|shift|relocate|modify|update|resize|widen|narrow|shrink|expand|swap|rotate|reposition|rearrange|re-?hang|reverse|equaliz\w*)|i\s+have\s+(?:updated|moved|flipped|changed|resized|adjusted)|the\s+(?:door|room|window|furniture|layout)\s+has\s+been\s+(?:moved|flipped|changed|updated|resized))\b/i;

function guardPlainTextReply(reply, userMessage) {
  const unsupported = detectUnsupportedEditRequest(userMessage);
  if (unsupported && FAKE_PROMISE_RE.test(reply)) {
    return { reply: unsupported.reason, intent: 'reject_constraint' };
  }
  if (FAKE_PROMISE_RE.test(reply) && !/\bno\s+(?:floor-?plan\s+)?edit\s+(?:was|has\s+been)\s+(?:queued|applied)/i.test(reply) && !/\bcannot|can't|unable|not\s+supported|don't\s+have|do\s+not\s+support/i.test(reply)) {
    return {
      reply: `${reply}\n\n*(Note: No floor-plan edit was queued or applied — only requests that show a "Confirm Changes" preview card modify the plan.)*`,
      intent: 'answer_question',
    };
  }
  return { reply, intent: 'answer_question' };
}

function validateModificationResult(rawMods, reply, explanation, planContext, env, userMessage = '') {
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

  const contextStubCandidate = buildStubCandidateFromContext(planContext);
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

  // Block substituting room-zone / layout / resize actions for unsupported edits (e.g., moving a door)
  const unsupported = detectUnsupportedEditRequest(userMessage);
  if (unsupported) {
    const allowedVentOnly = unsupported.category === 'window' && schemaRes.validated.every((m) => m.action === 'improve_ventilation' || m.action === 'adjust_setbacks');
    if (!allowedVentOnly) {
      return {
        ok: true,
        data: {
          intent: 'reject_constraint',
          reply: unsupported.reason,
          modifications: [],
          requires_clarification: false,
          clarification_question: null,
          explanation: '',
        },
      };
    }
  }

  // Also guard if the model's OWN reply promises a door/window/furniture/equalize edit while calling prefer_room_zone or resize_room
  const hasDoorOrFurnPromise = /\b(?:flip|move|re-?hang|relocate|rotate|opposite\s*side|other\s*side|swing)\b[\s\S]{0,40}\b(?:door|window|hinge|furniture|bed|sofa|tv|wardrobe|stove|sink)\b|\b(?:door|window|hinge|furniture|bed|sofa|tv|wardrobe|stove|sink)\b[\s\S]{0,40}\b(?:flip|move|re-?hang|relocate|rotate|opposite\s*side|other\s*side|swing)\b/i.test(reply);
  if (hasDoorOrFurnPromise && schemaRes.validated.some((m) => ['prefer_room_zone', 'resize_room', 'select_layout_variant'].includes(m.action))) {
    return {
      ok: true,
      data: {
        intent: 'reject_constraint',
        reply:
          'I cannot move or flip individual doors, windows, or furniture items in the current 2D engine, so I blocked substituting a room-zone or layout change. Use the preview options for supported edits like resizing rooms, toggling optional rooms, or switching layout options (Option 1–4).',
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
export function validateAiModelResponse(rawOrResult, { planContext, env = process.env, userMessage = '' } = {}) {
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
      return validateModificationResult(args.modifications, reply, args.explanation, planContext, env, userMessage);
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
      return validateModificationResult(parsed.modifications, reply, parsed.explanation, planContext, env, userMessage);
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

  const guarded = guardPlainTextReply(reply, userMessage);
  return {
    ok: true,
    data: {
      intent: guarded.intent,
      reply: guarded.reply,
      modifications: [],
      requires_clarification: false,
      clarification_question: null,
      explanation: '',
    },
  };
}
