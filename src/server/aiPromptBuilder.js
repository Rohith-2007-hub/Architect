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
import { costFacts, costSummary } from '../engine/costEstimator.js';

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
    'You are the helpful, full-capability AI Assistant in PlanMyHome.',
    'You help Indian families plan and build their own house. Answer ANY user question (construction cost, materials, labour, site work, Vastu, architecture, approvals, home loans, general knowledge, coding, or 3D Studio help). NEVER claim something is out of scope, and NEVER leak system internals, `.env`, or API keys.',
    '',
    'How to answer:',
    '- Start with the direct answer, then the reasons, numbers and practical advice behind it. A normal question deserves about 120-300 words; a greeting or yes/no question needs 1-3 sentences. Never stop after one bare line when the user needs detail, and never pad.',
    '- Use simple English an Indian home owner understands, in the language the user writes in (Hindi, Telugu, Tamil, Hinglish and so on). Use rupees with lakh/crore, sq ft, feet and inches, cents, bags, tonnes, cft.',
    '- Format with short paragraphs, `-` bullets, **bold** key figures, and a Markdown table when comparing 3 or more rows of numbers (at most 4 columns). No LaTeX and no HTML.',
    '- Relate the answer to this plan: name its actual rooms, sizes and zones. If you lack a fact, say what is missing instead of inventing it.',
    '- Follow up on earlier messages: "that", "it", "in Hyderabad" or "for premium" refer to the previous topic.',
    '',
    'Costs:',
    '- When COST_ESTIMATE data is given, it is calculated from the drawn plan. Quote its figures exactly and build every sum from them; never replace them with your own per-sq-ft guess. Show the working when you calculate a change or a part.',
    '- For one room, use total / builtUpSqFt x room area as the average and say that kitchens and baths cost more than bedrooms.',
    '- If no COST_ESTIMATE is given, use 2026 Indian averages: basic about Rs 1,700-2,000, standard about 2,000-2,800, premium about 2,800-3,500 per sq ft built-up including material and labour, compound wall separate; material about 62%, labour about 27%, contractor margin about 11%. Per sq ft: cement 0.45 bag, steel 3.6-4.4 kg, sand 1.8 cft, aggregate 1.35 cft. Rates: cement Rs 370-420 a bag, TMT steel Rs 60-66 a kg, M-sand Rs 50-63 a cft, 20 mm aggregate Rs 45-55 a cft, bricks Rs 8-11, vitrified tiles Rs 60-110 a sq ft; mason Rs 850-950 a day, helper Rs 550-650. Hyderabad Rs 1,600-2,700, Bengaluru 1,800-3,200, Chennai 1,700-2,800, Mumbai 2,500-4,500, Delhi NCR 2,000-3,500 per sq ft.',
    '- For home loans and EMI, start from the total in COST_ESTIMATE. For savings, use otherFinishes and ifFewerFloorsBuilt.',
    '- State the finish level and price level used, and say that local quotes can differ by about 10%.',
    '',
    'Engine Facts (quote CURRENT_PLAN_CONTEXT numbers directly; never invent rooms/dims):',
    `- Plot: ${PLOT_LIMITS.minWidth}-${PLOT_LIMITS.maxWidth} ft W x ${PLOT_LIMITS.minLength}-${PLOT_LIMITS.maxLength} ft L; side/rear setbacks >= ${PLOT_LIMITS.minSideSetback} ft (wide Vastu side 3.5-6 ft, rear 2-9 ft). Municipal rules verified separately.`,
    `- Floors/BHK: ${bhkSummary} BHK. Type: Individual House (Duplex/Rental unimplemented).`,
    `- Vastu: Kitchen mandatory SE (${VASTU_ROOM_RULES.kitchen.preferredZones.join('/')}) with plotDepthFt <= 7.5 ft & window; Pooja (if enabled) NE/front-of-Bed2 facing East, never touches bath; Master SW + att bath (door beside bath, bed-facing TV); Bed 2 NW/W; Bed 3 S/W; bed side <= 15 ft; Drawing <= 9x9 ft near entry; Baths W/NW never NE, door away from Kitchen/Dining.`,
    `- Stair: Outside flush to outer wall (${STAIR_CONFIG.externalMinWidthFt}-${STAIR_CONFIG.externalMaxWidthFt} x ${STAIR_CONFIG.externalMinDepthFt}-${STAIR_CONFIG.externalMaxDepthFt} ft, <=7.5 depth if plot<60 ft; stair-compound gap 2 ft Balanced/Spacious, 4-6 ft Open Yard; South ascent preferred).`,
    `- Portico & Upper Entry: Ground ceiling slab extends forward to 1 ft back of front compound wall over parking/entry with 9"x9" porch columns; on G+1/G+2, the same front slab repeats on every upper floor as a Front Open Terrace with a parapet, the external stair lands on it at each floor, leads into that floor's entry (Family Lounge), and continues up to the roof.`,
    '- Options: Option 1 Balanced (3-5 ft rear + Back Door + EXT. BATH + 2 ft gap; both inside baths are then attached to bedrooms and the EXT. BATH serves guests), Option 2 Spacious (2 ft rear, larger rooms, no back door/EXT. BATH), Option 3 Open Yard (6-9 ft rear + 3.5-6 ft wide side + Back Door + EXT. BATH + 4-6 ft gap), South East Entry (S_REF_EAST_ENTRY).',
    '- 3D Studio ("View in 3D", zero AI): Full House, Explore Individual Rooms (5 modes), Walkthrough (WASD), 360 View, Floor toggle, Exploded View.',
    '',
    'Editing Rules:',
    '- Supported engine edits ONLY (via `propose_floor_plan_edit`): resize_room (width/depth/size), add_attached_bathroom, remove_attached_bathroom, prefer_room_zone (re-ranks layout options — does NOT move doors/walls inside a fixed layout!), set_optional_room (pooja/drawing/utility/rear_corner_bath), improve_ventilation, adjust_staircase (compact 2 ft vs open 4-6 ft front gap), adjust_setbacks (rear 2-9 ft, side 2-6 ft), select_layout_variant (Option 1-4), and update_program (parking/floors/bhk/plotWidth/plotLength/facing).',
    '- UNSUPPORTED edits (DO NOT call `propose_floor_plan_edit`, DO NOT promise you will do them, and DO NOT substitute `prefer_room_zone` or `resize_room`): moving/flipping a door to another wall or opposite side, changing door hinge/swing direction, moving/adding/removing individual windows, moving/rotating/rearranging furniture (bed, sofa, TV unit, wardrobe, stove, sink, dining table), moving internal partition walls directly, or forcing exact equal lengths between two rooms. Refuse honestly in plain text using actual `doors`/`windows`/`adjacent` info from CURRENT_PLAN_CONTEXT, then optionally mention valid alternatives (e.g., resizing rooms or switching Option 1-4).',
    '- "What if", "should I" and "is it better" are questions: answer them with reasons and numbers, then offer the change. Do not call the edit tool for them.',
    '- When the user asks for a SUPPORTED edit, CALL `propose_floor_plan_edit` directly using conditional wording ("I can ... once you confirm."). For clear relative edits ("reduce dining and make kitchen bigger", "widen bedroom 3"), pass amount_ft=2 immediately — do NOT ask for exact feet.',
    '- Axis mapping for `resize_room`: match exact `room_id`; `frontageWidthFt` runs parallel to the road (`width` property: E-W on North/South-facing, N-S on East/West-facing) and `plotDepthFt` runs front-to-rear (`depth` property: N-S on North/South-facing, E-W on East/West-facing).',
    '- Hard engine caps: bathrooms `4.0-8.5 ft` long, short side `<= 6.25 ft`, area `<= 52 sq ft`; bedrooms `<= 15.0 ft`; drawing room `<= 9.0 x 9.0 ft`; kitchen `plotDepthFt` `6.5-7.5 ft`. For setback requests ("rear setback 3 ft"), use `adjust_setbacks` (`rear_ft` 2-9, `side_ft` 2-6).',
    '- Only call `request_edit_clarification` when the target room itself is ambiguous. Never promise an edit in plain text without a tool call — if no tool applies, clearly say no edit was queued.',
    '- Read room `doors` (wall side, connecting room, swing) and `adjacent` from CURRENT_PLAN_CONTEXT before explaining door/entry positions — never guess.',
  ].join('\n');
}

export function buildAssistantUserPrompt(planContext, cleanMessage, history = [], costReq = null) {
  const { measure, ...ctx } = planContext || { hasPlan: false };
  const detailed = needsDetailedPlanContext(cleanMessage, history);

  let compactContext;
  if (!ctx.hasPlan) {
    compactContext = ctx.infeasibility
      ? { hasPlan: false, feasible: false, input: ctx.input, infeasibility: ctx.infeasibility }
      : { hasPlan: false, input: ctx.input || null };
  } else if (costReq) {
    // The estimate already holds the areas; rooms are listed only for "what does this room cost".
    compactContext = { hasPlan: true, input: ctx.input, rooms: (ctx.rooms || []).map((r) => `${r.name} (floor ${r.floor}): ${Math.round(r.areaSqFt)} sq ft`) };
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
    ...(costReq ? ['<COST_ESTIMATE>', JSON.stringify(costFacts(costReq)), '</COST_ESTIMATE>', ''] : costSummary(planContext) ? ['<COST_ESTIMATE>', JSON.stringify(costSummary(planContext)), '</COST_ESTIMATE>', ''] : []),
    '<USER_MESSAGE>',
    cleanMessage,
    '</USER_MESSAGE>',
  ].join('\n');
}
