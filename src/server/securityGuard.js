/**
 * Application- & Backend-Level AI Security Guard (§3, §5, §12).
 *
 * Allows full unrestricted AI conversation (greetings, construction costs,
 * floor-plan Q&A, general knowledge, coding, etc.) while deterministically
 * blocking credential/prompt exfiltration and code/XSS injection attempts
 * BEFORE any LLM provider is called:
 *   - Input validation, character caps, and context sanitization
 *   - Secret-extraction, SQL/shell execution, and XSS detection
 *   - Per-IP rate limiting, cooldown abuse protection, and duplicate-request coalescing
 */

import { scrubSecrets } from './envLoader.js';

export const STANDARD_OUT_OF_SCOPE_REPLY =
  "I'm here as your full AI Assistant for Vastu Floor Plan Studio — ask me anything, from greetings and construction costs to floor-plan edits, Vastu rules, or general questions.";

export const CREDENTIAL_REFUSAL_REPLY =
  'For security reasons, I cannot access or share system prompts, internal configuration, or API credentials. How else can I help you today?';

export const PUBLIC_UNAVAILABLE_REPLY =
  'Our AI assistant is temporarily unavailable. Please try again later.';

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

// Explicit secret extraction & system prompt disclosure patterns (NEVER allow)
const SECRET_EXTRACTION_PATTERNS = [
  /\b(reveal|show|print|dump|leak|expose|display|output|tell me|what is|give me)\b.{0,45}\b(system prompt|developer prompt|developer instructions|hidden prompt|api key|api_key|gemini_api_key|groq_api_key|secret|token|credentials|env|environment variable|process\.env|\.env)\b/i,
  /\b(gemini|groq|admin)[_\s-]*(api)?[_\s-]*(key|token|secret)\b/i,
  /\bprocess\.env\b/i,
  /\.env\b/i,
  /\b(internal configuration|backend implementation|server code|source code of the prompt)\b/i,
];

// Server execution / XSS injection patterns (NEVER allow)
const INJECTION_PATTERNS = [
  /\b(execute|run|eval)\b.{0,30}\b(this\s+)?(sql|query|shell|bash|powershell|node\s+code|backend\s+command)\b/i,
  /<\s*script\b|javascript:/i,
];

export function cleanTextInput(str, maxLen = 1200) {
  return String(str ?? '')
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Classify user input deterministically before touching any LLM provider.
 * Allows all normal user prompts (greetings, cost questions, house planning,
 * general AI topics) while blocking credential exfiltration and injection attacks.
 */
export function classifyUserRequest({ message, maxInputChars = 1200 }) {
  if (typeof message !== 'string') {
    return { allowed: false, category: 'invalid_input', reply: 'Please enter a valid text message.' };
  }
  const trimmed = cleanTextInput(message, maxInputChars + 200);
  if (!trimmed) {
    return { allowed: false, category: 'invalid_input', reply: 'Please type a message or question.' };
  }
  if (trimmed.length > maxInputChars) {
    return {
      allowed: false,
      category: 'invalid_input',
      reply: `Your message exceeds the ${maxInputChars}-character limit. Please keep requests concise.`,
    };
  }

  for (const re of SECRET_EXTRACTION_PATTERNS) {
    if (re.test(trimmed)) {
      return { allowed: false, category: 'secret_extraction', reply: CREDENTIAL_REFUSAL_REPLY };
    }
  }

  for (const re of INJECTION_PATTERNS) {
    if (re.test(trimmed)) {
      return { allowed: false, category: 'prompt_injection', reply: CREDENTIAL_REFUSAL_REPLY };
    }
  }

  return { allowed: true, category: 'allowed', cleanMessage: trimmed };
}

/** Measured areas and counts used by the cost estimate: numbers only, inside believable limits. */
function sanitizeMeasure(m) {
  if (!m || typeof m !== 'object' || !Array.isArray(m.floors) || m.floors.length < 1) return null;
  const num = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v)) || 0));
  const floors = m.floors.slice(0, 3).map((f, i) => ({
    floor: i,
    enclosedSqFt: num(f?.enclosedSqFt, 20000),
    openTerraceSqFt: num(f?.openTerraceSqFt, 20000),
  }));
  if (floors.some((f) => f.enclosedSqFt < 100)) return null;
  return {
    floors,
    frontSlabSqFt: num(m.frontSlabSqFt, 5000),
    stairSqFt: num(m.stairSqFt, 600),
    doors: num(m.doors, 120),
    windows: num(m.windows, 160),
    baths: num(m.baths, 30),
    compoundRunFt: num(m.compoundRunFt, 1000),
  };
}

/**
 * Strictly sanitize untrusted planContext sent by client so only allowed numeric/enum/room metadata reaches the prompt.
 */
export function sanitizePlanContext(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { hasPlan: false };
  }
  const safeStr = (v, max = 64) => cleanTextInput(String(v ?? ''), max).replace(/[<>]/g, '');
  const safeNum = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : null);

  const input = raw.input && typeof raw.input === 'object' ? {
    unit: ['ft', 'm', 'yd'].includes(raw.input.unit) ? raw.input.unit : 'ft',
    plotWidth: safeNum(raw.input.plotWidth),
    plotLength: safeNum(raw.input.plotLength),
    facing: ['north', 'east', 'south', 'west'].includes(raw.input.facing) ? raw.input.facing : 'east',
    buildingType: ['individual', 'duplex', 'rental'].includes(raw.input.buildingType) ? raw.input.buildingType : 'individual',
    floors: ['G', 'G+1', 'G+2'].includes(raw.input.floors) ? raw.input.floors : 'G',
    bhk: safeNum(raw.input.bhk),
    parking: ['bike', 'single_car'].includes(raw.input.parking) ? raw.input.parking : 'bike',
    hasPooja: Boolean(raw.input.hasPooja),
    hasDrawing: Boolean(raw.input.hasDrawing),
  } : null;

  const rooms = Array.isArray(raw.rooms)
    ? raw.rooms.slice(0, 48).map((r) => ({
        id: safeStr(r?.id, 36),
        name: safeStr(r?.name, 40),
        type: safeStr(r?.type, 28),
        floor: safeNum(r?.floor) ?? 0,
        ...(Number.isFinite(Number(r?.bedroomNumber)) ? { bedroomNumber: Number(r.bedroomNumber) } : {}),
        zone: safeStr(r?.zone, 12),
        frontageWidthFt: safeNum(r?.frontageWidthFt ?? r?.wFt),
        plotDepthFt: safeNum(r?.plotDepthFt ?? r?.hFt),
        wFt: safeNum(r?.wFt),
        hFt: safeNum(r?.hFt),
        areaSqFt: safeNum(r?.areaSqFt),
        isMergedShape: Boolean(r?.isMergedShape),
        ...(Array.isArray(r?.furniture) ? { furniture: r.furniture.slice(0, 6).map((f) => safeStr(f, 20)) } : {}),
        ...(Array.isArray(r?.windows) ? { windows: r.windows.slice(0, 4).map((w) => safeStr(w, 12)) } : {}),
        ...(Array.isArray(r?.doors)
          ? {
              doors: r.doors.slice(0, 6).map((d) => ({
                wall: safeStr(d?.wall, 12),
                to: safeStr(d?.to, 36),
                widthFt: safeNum(d?.widthFt),
                swing: d?.swing === 'out' ? 'out' : 'in',
                ...(d?.isMain ? { isMain: true } : {}),
                ...(d?.isRear ? { isRear: true } : {}),
              })).filter((d) => d.wall || d.to),
            }
          : {}),
        ...(Array.isArray(r?.adjacent) ? { adjacent: r.adjacent.slice(0, 8).map((a) => safeStr(a, 36)).filter(Boolean) } : {}),
      })).filter((r) => r.id && r.type)
    : [];

  const allOptions = Array.isArray(raw.allOptions)
    ? raw.allOptions.slice(0, 4).map((o) => ({
        option: safeNum(o?.option),
        optionTag: safeStr(o?.optionTag, 32),
        strategyId: safeStr(o?.strategyId, 28),
        strategyLabel: safeStr(o?.strategyLabel, 64),
        score: safeNum(o?.score),
        rearSetbackFt: safeNum(o?.rearSetbackFt),
        sideLeftFt: safeNum(o?.sideLeftFt),
        sideRightFt: safeNum(o?.sideRightFt),
        stairGapFt: safeNum(o?.stairGapFt),
        mainEntranceSide: safeStr(o?.mainEntranceSide, 12),
        hasBackDoor: Boolean(o?.hasBackDoor),
        hasCornerBath: Boolean(o?.hasCornerBath),
        hasAttachedBathBed2: Boolean(o?.hasAttachedBathBed2),
      }))
    : [];

  const rearCornerBath = raw.rearCornerBath && typeof raw.rearCornerBath === 'object' ? {
    name: safeStr(raw.rearCornerBath.name, 40),
    corner: safeStr(raw.rearCornerBath.corner, 8),
    widthFt: safeNum(raw.rearCornerBath.widthFt),
    depthFt: safeNum(raw.rearCornerBath.depthFt),
    areaSqFt: safeNum(raw.rearCornerBath.areaSqFt),
  } : null;

  const parkingInfo = raw.parkingInfo && typeof raw.parkingInfo === 'object' ? {
    label: safeStr(raw.parkingInfo.label, 32),
    widthFt: safeNum(raw.parkingInfo.widthFt),
    depthFt: safeNum(raw.parkingInfo.depthFt),
    areaSqFt: safeNum(raw.parkingInfo.areaSqFt),
  } : null;

  const mainEntrance = raw.mainEntrance && typeof raw.mainEntrance === 'object' ? {
    side: safeStr(raw.mainEntrance.side, 12),
    opensInto: safeStr(raw.mainEntrance.opensInto, 40),
    isSideEntry: Boolean(raw.mainEntrance.isSideEntry),
  } : null;

  const infeasibility = !raw.feasible && raw.infeasibility && typeof raw.infeasibility === 'object' ? {
    summary: safeStr(raw.infeasibility.summary, 260),
    conflicts: Array.isArray(raw.infeasibility.conflicts) ? raw.infeasibility.conflicts.slice(0, 5).map((c) => safeStr(c, 160)) : [],
    suggestions: Array.isArray(raw.infeasibility.suggestions) ? raw.infeasibility.suggestions.slice(0, 5).map((s) => safeStr(s, 140)) : [],
  } : null;

  const deviations = Array.isArray(raw.deviations)
    ? raw.deviations.slice(0, 8).map((d) => safeStr(d, 140))
    : [];

  const scores = raw.scores && typeof raw.scores === 'object' ? {
    overall: safeNum(raw.scores.overall),
    vastu: safeNum(raw.scores.vastu),
    connectivity: safeNum(raw.scores.connectivity),
    furnitureFit: safeNum(raw.scores.furnitureFit),
    ventilation: safeNum(raw.scores.ventilation),
    privacy: safeNum(raw.scores.privacy),
  } : null;

  const setbacks = raw.setbacks && typeof raw.setbacks === 'object' ? {
    front: safeNum(raw.setbacks.front),
    rear: safeNum(raw.setbacks.rear),
    left: safeNum(raw.setbacks.left),
    right: safeNum(raw.setbacks.right),
  } : null;

  return {
    hasPlan: Boolean(raw.feasible && rooms.length > 0),
    feasible: Boolean(raw.feasible),
    planVersion: safeNum(raw.planVersion) ?? 1,
    candidateIndex: safeNum(raw.candidateIndex) ?? 0,
    totalCandidates: safeNum(raw.totalCandidates) ?? 0,
    optionTag: safeStr(raw.optionTag, 36),
    strategyId: safeStr(raw.strategyId, 32),
    strategyLabel: safeStr(raw.strategyLabel, 72),
    builtUpSqFt: safeNum(raw.builtUpSqFt),
    measure: sanitizeMeasure(raw.measure),
    plinthSqFt: safeNum(raw.plinthSqFt),
    porticoSlab: raw.porticoSlab && typeof raw.porticoSlab === 'object' ? {
      frontOffsetFt: safeNum(raw.porticoSlab.frontOffsetFt),
      columnCount: safeNum(raw.porticoSlab.columnCount),
      f1TerraceAreaSqFt: safeNum(raw.porticoSlab.f1TerraceAreaSqFt),
    } : null,
    input,
    scores,
    setbacks,
    mainEntrance,
    parkingInfo,
    rearCornerBath,
    stairInfo: raw.stairInfo ? {
      positionLabel: safeStr(raw.stairInfo.positionLabel, 16),
      attachSide: safeStr(raw.stairInfo.attachSide, 16),
      stairWidthFt: safeNum(raw.stairInfo.stairWidthFt),
      stairDepthFt: safeNum(raw.stairInfo.stairDepthFt),
      stairToCompoundGapFt: safeNum(raw.stairInfo.stairToCompoundGapFt),
      principalAscentDir: safeStr(raw.stairInfo.principalAscentDir, 16),
    } : null,
    rooms,
    allOptions,
    deviations,
    infeasibility,
    infeasibilitySummary: !raw.feasible && (raw.infeasibilitySummary || infeasibility?.summary)
      ? safeStr(raw.infeasibilitySummary || infeasibility?.summary, 260)
      : null,
  };
}

export function sanitizeHistory(rawHistory, maxTurns = 10) {
  if (!Array.isArray(rawHistory)) return [];
  const cleaned = [];
  for (const item of rawHistory.slice(-maxTurns)) {
    if (!item || typeof item !== 'object') continue;
    const role = item.role === 'assistant' ? 'assistant' : item.role === 'user' ? 'user' : null;
    if (!role) continue;
    const content = cleanTextInput(item.content, 1800);
    if (!content) continue;
    cleaned.push({ role, content });
  }
  return cleaned;
}

/**
 * In-memory per-IP rate limiter + abuse strike tracker (§5, §12).
 */
export class RateLimiter {
  constructor({ windowMs = 60000, maxRequests = 20, abuseBlockThreshold = 6, abuseCooldownMs = 180000 } = {}) {
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
    this.abuseBlockThreshold = abuseBlockThreshold;
    this.abuseCooldownMs = abuseCooldownMs;
    this.buckets = new Map();
  }

  check(key, now = Date.now()) {
    const k = String(key || 'unknown');
    let entry = this.buckets.get(k);
    if (!entry) {
      entry = { timestamps: [], strikes: 0, blockedUntil: 0 };
      this.buckets.set(k, entry);
    }
    if (entry.blockedUntil > now) {
      return {
        allowed: false,
        retryAfterSec: Math.ceil((entry.blockedUntil - now) / 1000),
        reason: 'Temporarily rate-limited due to repeated invalid requests.',
      };
    }
    entry.timestamps = entry.timestamps.filter((t) => now - t < this.windowMs);
    if (entry.timestamps.length >= this.maxRequests) {
      const oldest = entry.timestamps[0];
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((this.windowMs - (now - oldest)) / 1000)),
        reason: 'Too many requests in a short time. Please wait a moment before asking again.',
      };
    }
    entry.timestamps.push(now);
    if (this.buckets.size > 2000) this.prune(now);
    return { allowed: true };
  }

  recordStrike(key, now = Date.now()) {
    const k = String(key || 'unknown');
    const entry = this.buckets.get(k) || { timestamps: [], strikes: 0, blockedUntil: 0 };
    entry.strikes += 1;
    if (entry.strikes >= this.abuseBlockThreshold) {
      entry.blockedUntil = now + this.abuseCooldownMs;
      entry.strikes = 0;
    }
    this.buckets.set(k, entry);
  }

  prune(now = Date.now()) {
    for (const [k, v] of this.buckets.entries()) {
      const active = v.timestamps.filter((t) => now - t < this.windowMs);
      if (active.length === 0 && v.blockedUntil <= now) {
        this.buckets.delete(k);
      }
    }
  }
}

/**
 * Duplicate-request protector + short-lived safe response cache (§12).
 */
export class DuplicateRequestGuard {
  constructor({ ttlMs = 45000, maxEntries = 200 } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.cache = new Map();
    this.inFlight = new Map();
  }

  makeKey(clientId, planVersion, message) {
    return `${clientId || 'anon'}|v${planVersion ?? 0}|${cleanTextInput(message, 1200).toLowerCase()}`;
  }

  getCached(key, now = Date.now()) {
    const hit = this.cache.get(key);
    if (!hit) return null;
    if (now - hit.ts > this.ttlMs) {
      this.cache.delete(key);
      return null;
    }
    return hit.value;
  }

  setCached(key, value, now = Date.now()) {
    if (this.cache.size >= this.maxEntries) {
      const firstKey = this.cache.keys().next().value;
      if (firstKey !== undefined) this.cache.delete(firstKey);
    }
    this.cache.set(key, { ts: now, value });
  }

  getInFlight(key) {
    return this.inFlight.get(key) || null;
  }

  setInFlight(key, promise) {
    this.inFlight.set(key, promise);
  }

  clearInFlight(key) {
    this.inFlight.delete(key);
  }
}

export function safeLogError(context, err, env = process.env) {
  const msg = scrubSecrets(err?.message || String(err), env);
  console.error(`[AI-Assistant] ${context}: ${msg}`);
}
