/**
 * Deterministic 0-ms AI Fast-Path Responder.
 * Handles trivial standalone greetings, exact room-dimension table lookups,
 * and static 3D Studio navigation guides immediately without waiting on or
 * consuming external LLM API quota. Returns null for everything else so
 * general AI, cost estimates, Vastu reasoning, and modifications go to Gemini/Groq.
 */

const PURE_GREETING_RE =
  /^(?:hi+|hlo+|he+y+|hello+|good\s*(?:morning|afternoon|evening)|namaste|hola|greetings?)[!.,?\s]*$/i;

const THANKS_RE = /^(?:thanks?(?:\s*you)?|ty|thx|ok\s*thanks)[!.,?\s]*$/i;

const ROOM_LIST_QUERY_RE =
  /^(?:(?:show|list|give|what\s+are|tell\s+me)\s+(?:all\s+|my\s+)?(?:room\s*(?:dimensions?|sizes?|list)|all\s+rooms?)(?:\s+in\s+(?:this|my)\s+(?:house|plan))?)[?.\s]*$/i;

const VIEW_3D_HOWTO_RE =
  /^(?:how\s+(?:do\s+i|to|can\s+i)\s+(?:explore|view|open|use)\s+(?:rooms?\s+in\s+|my\s+house\s+in\s+)?3\s*d(?:\s+studio|\s+view)?)[?.\s]*$/i;

function formatDimensionList(planContext) {
  const rooms = planContext.rooms || [];
  if (rooms.length === 0) {
    return 'Generate a floor plan first to view the exact dimensions of every room.';
  }
  const byFloor = new Map();
  for (const r of rooms) {
    const fl = Number(r.floor) || 0;
    if (!byFloor.has(fl)) byFloor.set(fl, []);
    byFloor.get(fl).push(r);
  }
  const floorLabel = (fl) => (fl === 0 ? 'Ground Floor' : fl === 1 ? 'First Floor' : `Floor ${fl}`);
  const lines = [];
  if (planContext.input) {
    lines.push(
      `Here are the exact dimensions for your **${planContext.input.plotWidth}×${planContext.input.plotLength} ${planContext.input.unit} ${planContext.input.facing}-facing ${planContext.input.floors} ${planContext.input.bhk}BHK** plan:`
    );
  } else {
    lines.push('Here are the exact dimensions in your current floor plan:');
  }
  for (const [fl, list] of [...byFloor.entries()].sort((a, b) => a[0] - b[0])) {
    lines.push(`\n**${floorLabel(fl)}:**`);
    for (const r of list) {
      const w = r.frontageWidthFt ?? r.wFt;
      const d = r.plotDepthFt ?? r.hFt;
      const area = r.areaSqFt ? `, ${Math.round(r.areaSqFt)} sq ft` : '';
      const zone = r.zone ? ` [${r.zone}]` : '';
      lines.push(`- **${r.name}**: ${w}' × ${d}'${area}${zone}`);
    }
  }
  if (planContext.rearCornerBath) {
    const rb = planContext.rearCornerBath;
    lines.push(`- **${rb.name} (${rb.corner} Corner)**: ${rb.widthFt}' × ${rb.depthFt}' (${Math.round(rb.areaSqFt || 0)} sq ft)`);
  }
  if (planContext.stairInfo) {
    const st = planContext.stairInfo;
    lines.push(`- **External Staircase**: ${st.stairWidthFt}' × ${st.stairDepthFt}' (${st.attachSide} outer wall, Gap ${st.stairToCompoundGapFt}')`);
  }
  if (planContext.builtUpSqFt) {
    lines.push(`\nTotal Built-up Area: ~**${Math.round(planContext.builtUpSqFt)} sq ft**.`);
  }
  return lines.join('\n');
}

export function tryFastPathResponse({ message, planContext }) {
  const clean = String(message || '').trim();
  if (!clean) return null;

  if (PURE_GREETING_RE.test(clean)) {
    const planTag = planContext?.hasPlan && planContext.input
      ? ` I'm currently synced with your **${planContext.input.plotWidth}×${planContext.input.plotLength} ${planContext.input.unit} ${planContext.input.facing}-facing ${planContext.input.floors} ${planContext.input.bhk}BHK** plan${planContext.builtUpSqFt ? ` (~${Math.round(planContext.builtUpSqFt)} sq ft built-up)` : ''}.`
      : '';
    return {
      intent: 'answer_question',
      reply: `Hello! I'm your AI Assistant in Vastu Floor Plan Studio.${planTag} Ask me anything — estimated construction cost, Vastu placement, resizing rooms, 3D walkthrough help, or general questions!`,
      modifications: [],
      requires_clarification: false,
      clarification_question: null,
      fastPath: true,
    };
  }

  if (THANKS_RE.test(clean)) {
    return {
      intent: 'answer_question',
      reply: "You're welcome! Let me know anytime if you'd like to adjust room sizes, check Vastu details, estimate construction costs, or explore another topic.",
      modifications: [],
      requires_clarification: false,
      clarification_question: null,
      fastPath: true,
    };
  }

  if (ROOM_LIST_QUERY_RE.test(clean) && planContext?.hasPlan) {
    return {
      intent: 'answer_question',
      reply: formatDimensionList(planContext),
      modifications: [],
      requires_clarification: false,
      clarification_question: null,
      fastPath: true,
    };
  }

  if (VIEW_3D_HOWTO_RE.test(clean)) {
    return {
      intent: 'answer_question',
      reply:
        'Click **View in 3D** above the floor plan to open the interactive 3D Studio (works instantly without AI):\n' +
        '- **Full House / Floors / Exploded View**: Inspect all floors stacked or exploded vertically.\n' +
        '- **Explore Individual Rooms**: Pick any room on the left panel for Cutaway or Eye-Level Interior mode.\n' +
        '- **Walkthrough**: Walk room-to-room and up external stairs with **W/A/S/D** + mouse look.\n' +
        '- **360° View**: Orbit smoothly around the exterior or inside rooms.',
      modifications: [],
      requires_clarification: false,
      clarification_question: null,
      fastPath: true,
    };
  }

  return null;
}
