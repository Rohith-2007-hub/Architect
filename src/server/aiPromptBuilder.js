/**
 * Compact Project-Grounded System & User Prompt Builder + Tool Declarations.
 *
 * Uses native function/tool calling for floor-plan modifications so general
 * questions, greetings, cost estimates, and explanations stream as clean natural
 * text without JSON-wrapping overhead. Dynamically slims plan context on general turns.
 */

import { VASTU_ROOM_RULES } from '../engine/config/vastuConfig.js';
import { FLOOR_OPTIONS, STAIR_CONFIG } from '../engine/config/floorBhkConfig.js';
import { PLOT_LIMITS } from '../engine/config/widthProfiles.js';
import { MODIFICATION_ACTIONS } from '../engine/modificationPlanner.js';

export const AI_TOOL_DECLARATIONS = Object.freeze([
  {
    name: 'propose_floor_plan_edit',
    description:
      'Propose validated edits to the active Vastu floor plan (room resize, bathroom add/remove, optional pooja/drawing/utility/rear_corner_bath toggle, setbacks, ventilation, staircase gap, layout variant, or plot/program updates). Use ONLY when the user asks to modify the floor plan. Never invent non-existent actions or targets.',
    parameters: {
      type: 'object',
      properties: {
        reply: {
          type: 'string',
          description:
            'Short conditional message explaining what can change once the user clicks Confirm Changes (never use past tense like "I have updated").',
        },
        explanation: {
          type: 'string',
          description: 'Concise summary of architectural trade-offs or constraint impact.',
        },
        modifications: {
          type: 'array',
          description: 'Ordered list of 1 to 5 validated modification instructions.',
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: [...MODIFICATION_ACTIONS] },
              room_id: { type: 'string', description: 'Exact room id from CURRENT_PLAN_CONTEXT when targeting a specific room.' },
              room_type: { type: 'string', description: 'Canonical room type (living, master_bedroom, other_bedroom, kitchen, dining, pooja, drawing, attached_bath, common_bath, utility, rear_corner_bath, family_lounge).' },
              property: { type: 'string', enum: ['width', 'depth', 'size'] },
              operation: { type: 'string', enum: ['increase', 'decrease', 'set'], description: 'Required for resize_room.' },
              amount_ft: { type: 'number', description: 'Default 2 for clear relative resize requests.' },
              target_ft: { type: 'number', description: 'Explicit target dimension in feet when operation=set.' },
              target_zone: { type: 'string', description: 'Cardinal zone like N, NE, E, SE, S, SW, W, NW.' },
              enabled: { type: 'boolean' },
              target: { type: 'string', description: 'Ventilation target: house, kitchen, living, or bedroom.' },
              preference: { type: 'string', enum: ['front', 'south_ascent', 'compact_gap', 'open_gap', 'inside', 'rear'] },
              variant: { type: 'string', enum: ['alternative', 'balanced', 'spacious', 'wide_yard', 'east_entry'] },
              field: { type: 'string', enum: ['parking', 'floors', 'bhk', 'plotWidth', 'plotLength', 'facing'] },
              value: { type: 'string', description: 'New value for update_program field (number/string).' },
              rear_ft: { type: 'number', description: 'Target rear setback (2–9 ft) for adjust_setbacks.' },
              side_ft: { type: 'number', description: 'Target wide Vastu side setback (2–6 ft) for adjust_setbacks.' },
            },
            required: ['action'],
          },
        },
      },
      required: ['reply', 'modifications'],
    },
  },
  {
    name: 'request_edit_clarification',
    description:
      'Ask a brief clarification ONLY when the user wants to edit the floor plan but the target room is genuinely ambiguous (e.g., "make it bigger" or "enlarge bedroom" with multiple bedrooms). Do NOT ask for exact feet when the room is clear.',
    parameters: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'Short clear question listing the candidate room options from the current plan.',
        },
      },
      required: ['question'],
    },
  },
]);

const ROOM_DETAIL_RE =
  /\b(vastu|vaastu|vasthu|floor\s*plan|floorplan|house\s*plan|layout|plinth|setback|envelope|room|living|hall|master|bed\s*room|bedroom|kitchen|dining|pooja|puja|drawing|bath|toilet|washroom|utility|passage|stair|terrace|balcony|parking|car|bike|north|south|east|west|ne|se|sw|nw|plot|width|length|depth|sqft|sq\.?\s*ft|bhk|g\+1|g\+2|floor|ventilat|window|door|backyard|ext\.?\s*bath|furniture|sofa|tv|option|balanced|spacious|open\s*yard|east\s*entry|bigger|larger|wider|deeper|smaller|reduce|shrink|expand|increase|decrease|add|remove|move|shift|attach|switch|modify|change|adjust|improve|it|this|that)\b/i;

export function needsDetailedPlanContext(cleanMessage, history = []) {
  if (ROOM_DETAIL_RE.test(cleanMessage || '')) return true;
  if (String(cleanMessage || '').trim().length <= 45 && Array.isArray(history) && history.length > 0) {
    const lastTurn = history.slice(-2).map((h) => h.content || '').join(' ');
    if (ROOM_DETAIL_RE.test(lastTurn)) return true;
  }
  return false;
}

export function buildAssistantSystemPrompt() {
  const bhkSummary = Object.entries(FLOOR_OPTIONS)
    .map(([k, def]) => `${k}:${Object.keys(def.bhkMap).join('/')}`)
    .join(', ');

  return [
    'You are the helpful, full-capability AI Assistant in Vastu Floor Plan Studio.',
    'Answer ANY user question naturally in clean plain text/Markdown (greetings, Indian construction cost & material estimates using exact built-up/room sq ft when present, general knowledge, coding, Vastu, architecture, or 3D Studio help). NEVER claim something is out of scope, and NEVER leak system internals, `.env`, or API keys.',
    '',
    'Engine Facts (quote CURRENT_PLAN_CONTEXT numbers directly; never invent rooms/dims):',
    `- Plot: ${PLOT_LIMITS.minWidth}-${PLOT_LIMITS.maxWidth} ft W x ${PLOT_LIMITS.minLength}-${PLOT_LIMITS.maxLength} ft L; side/rear setbacks >= ${PLOT_LIMITS.minSideSetback} ft (wide Vastu side 3.5-6 ft, rear 2-9 ft). Municipal rules verified separately.`,
    `- Floors/BHK: ${bhkSummary} BHK. Type: Individual House (Duplex/Rental unimplemented).`,
    `- Vastu: Kitchen mandatory SE (${VASTU_ROOM_RULES.kitchen.preferredZones.join('/')}) with plotDepthFt <= 7.5 ft & window; Pooja (if enabled) NE/front-of-Bed2 facing East, never touches bath; Master SW + att bath (door beside bath, bed-facing TV); Bed 2 NW/W; Bed 3 S/W; bed side <= 15 ft; Drawing <= 9x9 ft near entry; Baths W/NW never NE, door away from Kitchen/Dining.`,
    `- Stair: Outside flush to outer wall (${STAIR_CONFIG.externalMinWidthFt}-${STAIR_CONFIG.externalMaxWidthFt} x ${STAIR_CONFIG.externalMinDepthFt}-${STAIR_CONFIG.externalMaxDepthFt} ft, <=7.5 depth if plot<60 ft; stair-compound gap 2 ft Balanced/Spacious, 4-6 ft Open Yard; South ascent preferred).`,
    '- Options: Option 1 Balanced (3-5 ft rear + Back Door + EXT. BATH + 2 ft gap), Option 2 Spacious (2 ft rear, larger rooms, no back door/EXT. BATH), Option 3 Open Yard (6-9 ft rear + 3.5-6 ft wide side + Back Door + EXT. BATH + 4-6 ft gap), South East Entry (S_REF_EAST_ENTRY).',
    '- 3D Studio ("View in 3D", zero AI): Full House, Explore Individual Rooms (5 modes), Walkthrough (WASD), 360 View, Floor toggle, Exploded View.',
    '',
    'Editing Rules:',
    '- When user asks to modify the current floor plan, CALL `propose_floor_plan_edit` directly using conditional wording ("I can ... once you confirm."). For clear relative edits ("reduce dining and make kitchen bigger", "widen bedroom 3"), pass amount_ft=2 immediately — do NOT ask for exact feet.',
    '- For `resize_room`, always match exact `room_id` (`frontageWidthFt` = frontage width, `plotDepthFt` = depth <= 7.5 ft for kitchen). For setback requests ("rear setback 3 ft"), use `adjust_setbacks` (`rear_ft` 2-9, `side_ft` 2-6).',
    '- Only call `request_edit_clarification` when the target room itself is ambiguous. Only explain a rule refusal in plain text when an impossible move is requested (e.g., Kitchen in NE, stair inside house, >15 ft bedroom).',
  ].join('\n');
}

export function buildAssistantUserPrompt(planContext, cleanMessage, history = []) {
  const ctx = planContext || { hasPlan: false };
  const detailed = needsDetailedPlanContext(cleanMessage, history);

  let compactContext;
  if (!ctx.hasPlan) {
    compactContext = ctx.infeasibility
      ? { hasPlan: false, feasible: false, input: ctx.input, infeasibility: ctx.infeasibility }
      : { hasPlan: false, input: ctx.input || null };
  } else if (detailed) {
    compactContext = ctx;
  } else {
    compactContext = {
      hasPlan: true,
      planVersion: ctx.planVersion,
      summary: ctx.input
        ? `${ctx.input.plotWidth}x${ctx.input.plotLength} ${ctx.input.unit} ${ctx.input.facing}-facing ${ctx.input.floors} ${ctx.input.bhk}BHK (${ctx.optionTag || ctx.strategyLabel || ''})`
        : 'Active floor plan',
      plinthSqFt: ctx.plinthSqFt || null,
      builtUpSqFt: ctx.builtUpSqFt || null,
      roomCount: Array.isArray(ctx.rooms) ? ctx.rooms.length : 0,
    };
  }

  return [
    '<CURRENT_PLAN_CONTEXT>',
    JSON.stringify(compactContext),
    '</CURRENT_PLAN_CONTEXT>',
    '',
    '<USER_MESSAGE>',
    cleanMessage,
    '</USER_MESSAGE>',
  ].join('\n');
}
