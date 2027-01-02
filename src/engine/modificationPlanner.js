/**
 * Constraint-Preserving Floor-Plan Modification Planner (§6, §7, §8, §9).
 *
 * Bridges natural-language AI intent (strict validated JSON actions) with our
 * deterministic 2D constraint engine (generateFloorPlans).
 *
 * Guarantees:
 *   - NEVER bypasses Vastu rules, setbacks, width bounds, kitchen <= 7.5 ft depth,
 *     connectivity, ventilation, furniture fit, or external stair requirements.
 *   - Rejects prohibited operations cleanly before geometry regeneration.
 *   - Applies modifications ONLY via generateFloorPlans() after user approval.
 *   - Retains the previous valid plan whenever constraints cannot be satisfied.
 */

import { generateFloorPlans, getAllowedBhks, toFeet, PLOT_LIMITS } from './floorPlanEngine.js';
import { getWidthProfileForPlot } from './config/widthProfiles.js';
import { FLOOR_OPTIONS, PARKING_CONFIG } from './config/floorBhkConfig.js';
import { CARDINAL_DIRECTIONS } from './config/vastuConfig.js';
import { getVastuZoneForPoint } from './directionMapper.js';
import { clamp } from './config/units.js';

/**
 * Engine-aligned hard clear-dimension limits for AI `resize_room` validation.
 * The solver legitimately stretches baths (up to ~8.5 ft within <= 52 sq ft),
 * lounges (open L-wings), and bedrooms (up to 15.0 ft) beyond preferred width
 * profile hints — so validation checks true architectural caps rather than
 * rejecting rooms the engine itself already generated.
 */
function getHardRoomWidthBounds(roomType, profileRange, currentFrontageFt = null) {
  let minFt = profileRange?.min ?? 3.0;
  let maxFt = profileRange?.max ?? 24.0;

  if (roomType === 'attached_bath' || roomType === 'common_bath') {
    minFt = 4.0;
    maxFt = 8.5;
  } else if (roomType === 'master_bedroom' || roomType === 'other_bedroom') {
    minFt = Math.min(minFt, 8.5);
    maxFt = 15.0;
  } else if (roomType === 'drawing') {
    minFt = Math.min(minFt, 7.5);
    maxFt = 9.0;
  } else if (roomType === 'kitchen') {
    minFt = Math.min(minFt, 6.5);
    maxFt = Math.max(maxFt, 14.0);
  } else if (roomType === 'dining') {
    minFt = Math.min(minFt, 6.5);
    maxFt = Math.max(maxFt, 16.0);
  } else if (roomType === 'pooja') {
    minFt = 4.0;
    maxFt = Math.max(maxFt, 8.0);
  } else if (roomType === 'living' || roomType === 'family_lounge') {
    minFt = Math.min(minFt, 8.5);
    maxFt = Math.max(maxFt, 24.0);
  } else if (roomType === 'utility') {
    minFt = Math.min(minFt, 4.0);
    maxFt = Math.max(maxFt, 9.0);
  }

  // Never reject a room's own already-generated valid frontage width
  if (Number.isFinite(currentFrontageFt) && currentFrontageFt > 0) {
    minFt = Math.min(minFt, Math.floor(currentFrontageFt * 100) / 100);
    maxFt = Math.max(maxFt, Math.ceil(currentFrontageFt * 100) / 100);
  }

  return { min: minFt, max: maxFt };
}

export const MODIFICATION_ACTIONS = Object.freeze([
  'resize_room',
  'add_attached_bathroom',
  'remove_attached_bathroom',
  'prefer_room_zone',
  'set_optional_room',
  'improve_ventilation',
  'adjust_staircase',
  'adjust_setbacks',
  'select_layout_variant',
  'update_program',
]);

export const VALID_ROOM_TYPES = Object.freeze([
  'living',
  'master_bedroom',
  'other_bedroom',
  'kitchen',
  'dining',
  'pooja',
  'drawing',
  'attached_bath',
  'common_bath',
  'utility',
  'family_lounge',
  'staircase',
]);

export const VALID_PROPERTIES = Object.freeze(['width', 'depth', 'size']);
export const VALID_OPERATIONS = Object.freeze(['increase', 'decrease', 'set']);
export const VALID_ZONES = Object.freeze(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW', 'C', 'front', 'rear']);
export const VALID_VARIANTS = Object.freeze(['alternative', 'balanced', 'spacious', 'wide_yard', 'east_entry']);
export const VALID_STAIR_PREFS = Object.freeze(['front', 'south_ascent', 'compact_gap', 'open_gap', 'inside', 'rear']);

const ROOM_LABELS = Object.freeze({
  living: 'Living Hall',
  master_bedroom: 'Master Bedroom',
  other_bedroom: 'Bedroom 2',
  kitchen: 'Kitchen',
  dining: 'Dining Area',
  pooja: 'Pooja Room',
  drawing: 'Drawing Room',
  attached_bath: 'Attached Bathroom',
  common_bath: 'Common Bathroom',
  utility: 'Utility Area',
  family_lounge: 'Family Lounge',
  staircase: 'External Staircase',
  rear_corner_bath: 'Backyard Corner Bath',
});

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype', 'eval', 'function', 'script']);

function hasForbiddenKeys(obj) {
  if (!obj || typeof obj !== 'object') return false;
  for (const k of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(k)) return true;
  }
  return false;
}

/**
 * Resolve room reference (`room_id` or `room_type`) against actual candidate rooms cleanly.
 */
export function resolveTargetRoom(mod, candidate) {
  const allRooms = [];
  for (const fl of candidate?.floors || []) {
    for (const r of fl.rooms || []) {
      if (!r.isExtension && r.type !== 'open_terrace' && r.type !== 'passage') {
        allRooms.push(r);
      }
    }
  }

  const rawId = typeof mod.room_id === 'string' ? mod.room_id.trim().toLowerCase() : '';
  const rawType = typeof mod.room_type === 'string' ? mod.room_type.trim().toLowerCase() : '';

  const aliasMap = {
    living_room: 'f0_living',
    living_hall: 'f0_living',
    hall: 'f0_living',
    living: 'f0_living',
    master_bedroom: 'f0_bed_master',
    master_bed: 'f0_bed_master',
    master: 'f0_bed_master',
    bedroom_2: 'f0_bed_2',
    bed_2: 'f0_bed_2',
    second_bedroom: 'f0_bed_2',
    bedroom_3: 'f0_bed_3',
    bed_3: 'f0_bed_3',
    kitchen: 'f0_kitchen',
    dining: 'f0_dining',
    dining_room: 'f0_dining',
    dining_area: 'f0_dining',
    pooja: 'f0_pooja',
    pooja_room: 'f0_pooja',
    puja: 'f0_pooja',
    drawing: 'f0_drawing',
    drawing_room: 'f0_drawing',
    utility: 'f0_utility',
    utility_area: 'f0_utility',
    common_bath: 'f0_bath_common',
    common_bathroom: 'f0_bath_common',
    attached_bath: 'f0_bath_master',
    master_bath: 'f0_bath_master',
    attached_bath_2: 'f0_bath_bed2',
    family_lounge: 'f1_lounge',
    lounge: 'f1_lounge',
  };

  const mappedId = aliasMap[rawId] || rawId;
  let room = allRooms.find((r) => r.id.toLowerCase() === mappedId);
  // Where the backyard has a bathroom, the second bath inside belongs to a bedroom.
  if (!room && mappedId === 'f0_bath_common') room = allRooms.find((r) => /^f0_bath_bed\d$/.test(r.id));
  if (!room && mappedId) {
    const bathNumMatch = mappedId.match(/(?:attached_bath|att_bath|bath_att|bathroom|bath)[_-]?(\d+)/);
    if (bathNumMatch) {
      const targetNum = Number(bathNumMatch[1]);
      room = allRooms.find((r) => {
        if (!['attached_bath', 'common_bath'].includes(r.type)) return false;
        const rid = r.id.toLowerCase();
        return (
          rid === `f0_bath_bed${targetNum}` ||
          rid.endsWith(`_bath_att_${targetNum}`) ||
          rid.endsWith(`_bath_${targetNum}`)
        );
      });
    }
  }
  if (!room && mappedId) {
    const bedNumMatch = mappedId.match(/(?:bed|bedroom)[_-]?(\d+)/);
    if (bedNumMatch) {
      const targetNum = Number(bedNumMatch[1]);
      room = allRooms.find((r) => r.bedroomNumber === targetNum || r.id.toLowerCase().endsWith(`_bed_${targetNum}`));
    }
  }
  if (!room && rawType) {
    room = allRooms.find((r) => r.type === rawType || (rawType === 'bedroom_2' && r.id === 'f0_bed_2'));
  }
  if (!room && aliasMap[rawType]) {
    room = allRooms.find((r) => r.id.toLowerCase() === aliasMap[rawType]);
  }
  if (room) {
    return { ok: true, id: room.id, type: room.type, name: room.name, room };
  }

  // Allow canonical optional/absent room types if adding/enabling them
  const canonicalType = rawType || (
    mappedId.includes('bed_master') ? 'master_bedroom' :
    mappedId.includes('bed_2') ? 'other_bedroom' :
    mappedId.includes('kitchen') ? 'kitchen' :
    mappedId.includes('dining') ? 'dining' :
    mappedId.includes('living') ? 'living' :
    mappedId.includes('pooja') ? 'pooja' :
    mappedId.includes('drawing') ? 'drawing' :
    mappedId.includes('utility') ? 'utility' :
    mappedId.includes('bath_common') ? 'common_bath' :
    mappedId.includes('bath') ? 'attached_bath' :
    ''
  );
  if (canonicalType && VALID_ROOM_TYPES.includes(canonicalType)) {
    return {
      ok: true,
      id: mappedId || `f0_${canonicalType}`,
      type: canonicalType,
      name: ROOM_LABELS[canonicalType] || canonicalType,
      room: null,
    };
  }
  return { ok: false, error: `Unknown or invalid room target "${mod.room_id || mod.room_type || ''}".` };
}

/**
 * Strictly validate an array of AI-produced modification objects against schema.
 */
export function validateModificationSchema(modifications, currentCandidate) {
  if (!Array.isArray(modifications) || modifications.length === 0) {
    return { ok: false, error: 'No structured modifications were specified.', validated: [] };
  }
  if (modifications.length > 5) {
    return { ok: false, error: 'Too many simultaneous modifications requested (maximum 5 per turn).', validated: [] };
  }

  const validated = [];
  for (const raw of modifications) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || hasForbiddenKeys(raw)) {
      return { ok: false, error: 'Invalid modification payload structure.', validated: [] };
    }
    const action = String(raw.action || '').trim();
    if (!MODIFICATION_ACTIONS.includes(action)) {
      return { ok: false, error: `Unsupported modification action "${action}".`, validated: [] };
    }

    if (action === 'resize_room') {
      const target = resolveTargetRoom(raw, currentCandidate);
      if (!target.ok) return { ok: false, error: target.error, validated: [] };
      const prop = VALID_PROPERTIES.includes(raw.property) ? raw.property : 'size';
      const op = VALID_OPERATIONS.includes(raw.operation) ? raw.operation : null;
      if (!op) return { ok: false, error: `Invalid resize operation "${raw.operation}".`, validated: [] };
      const amount = raw.amount_ft != null ? Number(raw.amount_ft) : null;
      const targetFt = raw.target_ft != null ? Number(raw.target_ft) : null;
      if (amount !== null && (!Number.isFinite(amount) || amount < 0.5 || amount > 12)) {
        return { ok: false, error: 'Modification delta must be between 0.5 ft and 12 ft.', validated: [] };
      }
      if (targetFt !== null && (!Number.isFinite(targetFt) || targetFt <= 0 || targetFt > 30)) {
        return { ok: false, error: 'Target room dimension must be a realistic positive number in feet.', validated: [] };
      }
      validated.push({
        action,
        room_id: target.id,
        room_type: target.type,
        room_name: target.name,
        property: prop,
        operation: op,
        amount_ft: amount,
        target_ft: targetFt,
      });
      continue;
    }

    if (action === 'add_attached_bathroom' || action === 'remove_attached_bathroom') {
      const target = resolveTargetRoom(raw, currentCandidate);
      if (!target.ok) return { ok: false, error: target.error, validated: [] };
      validated.push({
        action,
        room_id: target.id,
        room_type: target.type,
        room_name: target.name,
      });
      continue;
    }

    if (action === 'prefer_room_zone') {
      const target = resolveTargetRoom(raw, currentCandidate);
      if (!target.ok) return { ok: false, error: target.error, validated: [] };
      const tz = String(raw.target_zone || '').trim();
      const normalizedZone = VALID_ZONES.find((z) => z.toLowerCase() === tz.toLowerCase());
      if (!normalizedZone) {
        return { ok: false, error: `Invalid cardinal zone "${raw.target_zone}".`, validated: [] };
      }
      validated.push({
        action,
        room_id: target.id,
        room_type: target.type,
        room_name: target.name,
        target_zone: normalizedZone,
      });
      continue;
    }

    if (action === 'set_optional_room') {
      const rt = String(raw.room_type || '').trim().toLowerCase();
      if (!['pooja', 'drawing', 'utility', 'rear_corner_bath'].includes(rt)) {
        if (['kitchen', 'living', 'master_bedroom', 'other_bedroom'].includes(rt)) {
          return {
            ok: false,
            error: `${ROOM_LABELS[rt] || rt} is a mandatory core residential room and cannot be removed or toggled off.`,
            validated: [],
          };
        }
        return { ok: false, error: `Room type "${rt}" cannot be added or removed as an optional room.`, validated: [] };
      }
      if (typeof raw.enabled !== 'boolean') {
        return { ok: false, error: `Expected boolean "enabled" for optional room "${rt}".`, validated: [] };
      }
      validated.push({ action, room_type: rt, room_name: ROOM_LABELS[rt], enabled: raw.enabled });
      continue;
    }

    if (action === 'improve_ventilation') {
      const tgt = String(raw.target || raw.room_type || raw.room_id || 'house').trim().toLowerCase();
      validated.push({ action, target: tgt });
      continue;
    }

    if (action === 'adjust_staircase') {
      const pref = String(raw.preference || 'front').trim().toLowerCase();
      if (!VALID_STAIR_PREFS.includes(pref)) {
        return { ok: false, error: `Unsupported staircase preference "${pref}".`, validated: [] };
      }
      validated.push({ action, preference: pref });
      continue;
    }

    if (action === 'adjust_setbacks') {
      const rearFt = raw.rear_ft != null ? Number(raw.rear_ft) : null;
      const sideFt = raw.side_ft != null ? Number(raw.side_ft) : null;
      const op = raw.operation && VALID_OPERATIONS.includes(raw.operation) ? raw.operation : null;
      const amt = raw.amount_ft != null ? Number(raw.amount_ft) : 1.0;
      if (rearFt !== null && (!Number.isFinite(rearFt) || rearFt < 0 || rearFt > 25)) {
        return { ok: false, error: 'Rear setback must be a positive number of feet.', validated: [] };
      }
      if (sideFt !== null && (!Number.isFinite(sideFt) || sideFt < 0 || sideFt > 15)) {
        return { ok: false, error: 'Side setback must be a positive number of feet.', validated: [] };
      }
      if (rearFt === null && sideFt === null && !op) {
        return { ok: false, error: 'Specify rear_ft, side_ft, or an operation for adjust_setbacks.', validated: [] };
      }
      validated.push({
        action,
        rear_ft: rearFt,
        side_ft: sideFt,
        operation: op,
        amount_ft: Number.isFinite(amt) && amt > 0 ? Math.min(amt, 6) : 1.0,
      });
      continue;
    }

    if (action === 'select_layout_variant') {
      const variant = String(raw.variant || 'alternative').trim().toLowerCase();
      if (!VALID_VARIANTS.includes(variant)) {
        return { ok: false, error: `Unsupported layout variant "${variant}".`, validated: [] };
      }
      validated.push({ action, variant });
      continue;
    }

    if (action === 'update_program') {
      const field = String(raw.field || '').trim();
      if (!['parking', 'floors', 'bhk', 'plotWidth', 'plotLength', 'facing'].includes(field)) {
        return { ok: false, error: `Unsupported program field "${field}".`, validated: [] };
      }
      validated.push({ action, field, value: raw.value });
    }
  }

  return { ok: true, validated };
}

/**
 * Evaluate validated modification actions against project hard Vastu, width, depth,
 * BHK, parking, and staircase rules BEFORE user confirmation or engine regeneration.
 */
export function evaluateModificationProposal({ currentInput, currentCandidate, modifications, explanation = '' }) {
  const schemaCheck = validateModificationSchema(modifications, currentCandidate);
  if (!schemaCheck.ok) {
    return {
      ok: false,
      blocked: true,
      reason: schemaCheck.error,
      preview: null,
    };
  }

  const input = currentInput || {};
  const plotW = toFeet(Number(input.plotWidth) || 35, input.unit || 'ft');
  const { ranges } = getWidthProfileForPlot(plotW);
  const facing = currentCandidate?.plotGeom?.facing || input.facing || 'east';
  const isEW = facing === 'east' || facing === 'west';
  const blockedReasons = [];
  const addBlockedReason = (msg) => {
    if (msg && !blockedReasons.includes(msg)) blockedReasons.push(msg);
  };
  const affectedRooms = new Set();
  const requestedChanges = [];
  const tradeoffs = new Set();

  for (const mod of schemaCheck.validated) {
    if (mod.action === 'resize_room') {
      const groundRooms = currentCandidate?.floors?.[0]?.rooms;
      if (mod.room_type === 'dining' && groundRooms?.length && !groundRooms.some((r) => r.type === 'dining')) {
        addBlockedReason('This plan has no separate dining, because the plot is small. The dining table can stand in the hall.');
        continue;
      }
      affectedRooms.add(mod.room_name);
      const isKitchen = mod.room_type === 'kitchen';
      if (isKitchen && (mod.property === 'depth' && (mod.operation === 'increase' || (mod.target_ft !== null && mod.target_ft > 7.5)))) {
        addBlockedReason(
          `Our project's kitchen plot-depth rule caps Kitchen depth at 7.5 ft (currently 6.5–7.5 ft). I can widen the kitchen frontage width instead while keeping depth within 7.5 ft.`
        );
        continue;
      }
      if (isKitchen && mod.property === 'depth' && mod.target_ft !== null && mod.target_ft < 6.5) {
        addBlockedReason(`Kitchen minimum functional depth is 6.5 ft.`);
        continue;
      }
      const targetRm = currentCandidate?.floors
        ?.flatMap((fl) => fl.rooms || [])
        .find((r) => !r.isExtension && r.id === mod.room_id) || null;
      const currentFrontW = targetRm
        ? (Number.isFinite(targetRm.frontageWidthFt) ? targetRm.frontageWidthFt : (isEW ? (targetRm.hFt ?? targetRm.h) : (targetRm.wFt ?? targetRm.w)))
        : null;
      const currentDepth = targetRm
        ? (Number.isFinite(targetRm.plotDepthFt) ? targetRm.plotDepthFt : (isEW ? (targetRm.wFt ?? targetRm.w) : (targetRm.hFt ?? targetRm.h)))
        : null;
      const isBath = mod.room_type === 'attached_bath' || mod.room_type === 'common_bath';
      const rng = ranges[mod.room_type];
      if (mod.target_ft !== null && rng) {
        if (mod.room_type === 'drawing' && mod.target_ft > 9.0) {
          addBlockedReason(`Drawing Room is capped at 9' × 9' maximum in this application so bedrooms stay spacious.`);
          continue;
        }
        if (['master_bedroom', 'other_bedroom'].includes(mod.room_type) && mod.target_ft > 15.0) {
          addBlockedReason(`${mod.room_name} dimensions cannot exceed 15 ft per bedroom proportion rules.`);
          continue;
        }
        if (isBath && mod.target_ft > 8.5) {
          addBlockedReason(`${mod.room_name} dimensions cannot exceed 8.5 ft (and single bathrooms stay <= 52 sq ft).`);
          continue;
        }
        if (isBath && mod.target_ft < 4.0) {
          addBlockedReason(`${mod.room_name} dimensions must be at least 4 ft for usable fixtures.`);
          continue;
        }
        if (isBath && Number.isFinite(currentFrontW) && Number.isFinite(currentDepth)) {
          const estOther = mod.property === 'width' ? currentDepth : currentFrontW;
          if (mod.target_ft * estOther > 52.05) {
            addBlockedReason(`${mod.room_name} area cannot exceed 52 sq ft (setting ${mod.property} to ${mod.target_ft} ft × ${estOther.toFixed(2)} ft would be ${(mod.target_ft * estOther).toFixed(1)} sq ft).`);
            continue;
          }
        }
        if (mod.property === 'width') {
          const hard = getHardRoomWidthBounds(mod.room_type, rng, currentFrontW);
          if (mod.target_ft < hard.min - 1e-4 || mod.target_ft > hard.max + 1e-4) {
            addBlockedReason(
              `${mod.room_name} clear width must stay between ${hard.min} ft and ${hard.max} ft (requested ${mod.target_ft} ft).`
            );
            continue;
          }
        }
      }
      const opWord = mod.operation === 'increase' ? 'Increase' : mod.operation === 'decrease' ? 'Reduce' : `Set to ${mod.target_ft} ft`;
      requestedChanges.push(
        mod.operation === 'set'
          ? `Set ${mod.room_name} ${mod.property} to ${mod.target_ft} ft`
          : `${opWord} ${mod.room_name} ${mod.property}${mod.amount_ft ? ` by ~${mod.amount_ft} ft` : ''}`
      );
      tradeoffs.add('Adjacent room widths/depths and setbacks will be re-balanced within configured bounds by the 2D engine.');
    } else if (mod.action === 'add_attached_bathroom') {
      affectedRooms.add(mod.room_name);
      affectedRooms.add('Attached Bath');
      if (mod.room_type === 'master_bedroom') {
        blockedReasons.push('Master Bedroom already includes an attached bathroom by default.');
        continue;
      }
      requestedChanges.push(`Add an attached bathroom for ${mod.room_name}`);
      tradeoffs.add('An interior bathroom bay may replace or split the shared Common Bathroom or expand the wet-zone column.');
    } else if (mod.action === 'remove_attached_bathroom') {
      affectedRooms.add(mod.room_name);
      if (mod.room_type === 'master_bedroom') {
        blockedReasons.push('Master Bedroom attached bathroom is a required room in Individual House layouts.');
        continue;
      }
      requestedChanges.push(`Remove optional attached bathroom on ${mod.room_name} (favor Common Bathroom)`);
      tradeoffs.add('Switching away from dual attached baths prioritizes layouts with a shared Common Bathroom.');
    } else if (mod.action === 'prefer_room_zone') {
      affectedRooms.add(mod.room_name);
      const tz = mod.target_zone;
      if (mod.room_type === 'kitchen' && tz !== 'SE') {
        blockedReasons.push(
          `Your current project rules reserve the Southeast (SE) corner exclusively for the Kitchen and the Northeast (NE) zone for the Pooja room. I cannot place the Kitchen in ${tz} while preserving mandatory Vastu rules.`
        );
        continue;
      }
      if (mod.room_type === 'pooja' && !['NE', 'N', 'E'].includes(tz)) {
        blockedReasons.push(
          `Your project's Vastu rules mandate the Pooja room in the Northeast (NE) zone and forbid placing it in ${tz}.`
        );
        continue;
      }
      if (['attached_bath', 'common_bath'].includes(mod.room_type) && tz === 'NE') {
        blockedReasons.push(
          `Bathrooms are strictly forbidden in the Northeast (NE) pooja zone under our project's Vastu rules.`
        );
        continue;
      }
      requestedChanges.push(`Prefer placing ${mod.room_name} toward ${tz} zone`);
      tradeoffs.add('This re-ranks or switches between layout options (Option 1–4) rather than moving a single wall or door inside the current layout.');
    } else if (mod.action === 'set_optional_room') {
      affectedRooms.add(mod.room_name);
      requestedChanges.push(`${mod.enabled ? 'Add' : 'Remove'} separate ${mod.room_name}`);
      if (mod.room_type === 'pooja' && mod.enabled) {
        tradeoffs.add('Pooja room will occupy the Northeast (NE) zone with external light and non-kitchen/bath access.');
      } else if (mod.room_type === 'drawing' && mod.enabled) {
        tradeoffs.add('Separate Drawing Room (capped at ≤ 9\'×9\') will be placed near the main entrance.');
      }
    } else if (mod.action === 'improve_ventilation') {
      affectedRooms.add(ROOM_LABELS[mod.target] || 'All Rooms');
      requestedChanges.push(`Maximize natural ventilation and window openings (${mod.target})`);
      tradeoffs.add('Favors Balanced / Open Yard layouts with wider Vastu side setbacks (3.5–6 ft) and wider external windows.');
    } else if (mod.action === 'adjust_staircase') {
      affectedRooms.add('External Staircase');
      if (mod.preference === 'inside' || mod.preference === 'rear') {
        blockedReasons.push(
          'In Individual House mode, our project requires the staircase to sit externally attached to the main outer wall in the front portion (11–13 ft × 7–10 ft, South ascent preferred). Only compact (2 ft) vs Open Yard (4–6 ft) front stair-wall gap options can be switched.'
        );
        continue;
      }
      requestedChanges.push(
        mod.preference === 'compact_gap'
          ? 'Switch to compact 2 ft front stair-to-compound gap (L-shape wing where applicable)'
          : mod.preference === 'open_gap'
            ? 'Switch to Open Yard 4–6 ft front stair-to-compound gap'
            : `Ensure staircase stays in front outer bay (${mod.preference.replace('_', ' ')})`
      );
      tradeoffs.add('Adjusts front setback, L-shaped front wing, and rear yard preset cleanly within stair rules.');
    } else if (mod.action === 'adjust_setbacks') {
      affectedRooms.add('Building Setbacks & Envelope');
      if (mod.rear_ft !== null && (mod.rear_ft < 2.0 || mod.rear_ft > 9.0)) {
        blockedReasons.push(
          `Mandatory setback rules require the rear setback to stay between 2 ft minimum and 9 ft maximum (requested ${mod.rear_ft} ft).`
        );
        continue;
      }
      if (mod.side_ft !== null && (mod.side_ft < 2.0 || mod.side_ft > 6.0)) {
        blockedReasons.push(
          `Mandatory setback rules require side setbacks to stay between 2 ft minimum and 6 ft maximum (requested ${mod.side_ft} ft).`
        );
        continue;
      }
      const parts = [];
      if (mod.rear_ft !== null) parts.push(`rear setback to ${mod.rear_ft} ft`);
      if (mod.side_ft !== null) parts.push(`wide side setback to ${mod.side_ft} ft`);
      if (parts.length === 0 && mod.operation) {
        parts.push(`${mod.operation} open setback by ~${mod.amount_ft} ft`);
      }
      requestedChanges.push(`Adjust ${parts.join(' and ')}`);
      tradeoffs.add('Room depths and front/rear courtyard proportions will adjust while preserving >= 2 ft minimum clearances.');
    } else if (mod.action === 'select_layout_variant') {
      affectedRooms.add('Overall Floor Arrangement');
      requestedChanges.push(`Switch to a different valid layout arrangement (${mod.variant.replace('_', ' ')})`);
      tradeoffs.add('Other room positions may shift while maintaining all BHK, setback, and Vastu rules.');
    } else if (mod.action === 'update_program') {
      if (mod.field === 'parking') {
        const pVal = String(mod.value || '').toLowerCase();
        if (!PARKING_CONFIG[pVal]) {
          blockedReasons.push(`Unsupported parking type "${mod.value}". Use bike or single_car.`);
          continue;
        }
        affectedRooms.add('Parking & Front Setback');
        requestedChanges.push(`Change parking requirement to ${PARKING_CONFIG[pVal].label}`);
        tradeoffs.add('Building envelope and front setback will recalculate to accommodate vehicle bay clearance.');
      } else if (mod.field === 'floors') {
        const fVal = String(mod.value || '');
        if (!FLOOR_OPTIONS[fVal]) {
          blockedReasons.push(`Floor configuration must be G, G+1, or G+2 (got "${mod.value}").`);
          continue;
        }
        affectedRooms.add('Floors & BHK Distribution');
        requestedChanges.push(`Change floors to ${FLOOR_OPTIONS[fVal].label}`);
        const allowed = getAllowedBhks(fVal);
        if (!allowed.includes(Number(input.bhk))) {
          tradeoffs.add(`Total BHK will auto-adjust to ${allowed[0]} BHK (allowed for ${fVal}: ${allowed.join(', ')} BHK).`);
        }
      } else if (mod.field === 'bhk') {
        const bVal = Number(mod.value);
        const allowed = getAllowedBhks(input.floors || 'G');
        if (!allowed.includes(bVal)) {
          blockedReasons.push(
            `For ${input.floors || 'G'}, total BHK must be one of ${allowed.map((b) => `${b}BHK`).join(', ')}. To use ${bVal}BHK, switch floors first.`
          );
          continue;
        }
        affectedRooms.add('Bedrooms & Bathrooms');
        requestedChanges.push(`Change total BHK to ${bVal} BHK`);
      } else if (mod.field === 'facing') {
        const fDir = String(mod.value || '').toLowerCase();
        if (!CARDINAL_DIRECTIONS.includes(fDir)) {
          blockedReasons.push(`Road-facing direction must be north, east, south, or west.`);
          continue;
        }
        affectedRooms.add('Entire Plan Orientation');
        requestedChanges.push(`Regenerate for ${fDir}-facing orientation with true cardinal Vastu rules`);
      } else if (mod.field === 'plotWidth' || mod.field === 'plotLength') {
        const num = Number(mod.value);
        const ftVal = toFeet(num, input.unit || 'ft');
        if (!Number.isFinite(ftVal) || (mod.field === 'plotWidth' && (ftVal < PLOT_LIMITS.minWidth || ftVal > PLOT_LIMITS.maxWidth)) || (mod.field === 'plotLength' && (ftVal < PLOT_LIMITS.minLength || ftVal > PLOT_LIMITS.maxLength))) {
          blockedReasons.push(
            `${mod.field === 'plotWidth' ? `Plot width must stay between ${PLOT_LIMITS.minWidth}–${PLOT_LIMITS.maxWidth} ft` : `Plot length must stay between ${PLOT_LIMITS.minLength}–${PLOT_LIMITS.maxLength} ft`}.`
          );
          continue;
        }
        affectedRooms.add('Plot Envelope');
        requestedChanges.push(`Update ${mod.field === 'plotWidth' ? 'plot width' : 'plot length'} to ${num} ${input.unit || 'ft'}`);
      }
    }
  }

  if (blockedReasons.length > 0) {
    return {
      ok: false,
      blocked: true,
      reason: blockedReasons.join(' '),
      preview: null,
    };
  }

  return {
    ok: true,
    blocked: false,
    reason: null,
    preview: {
      affectedRooms: Array.from(affectedRooms),
      requestedChanges,
      tradeoffs: Array.from(tradeoffs),
      constraintStatus: 'Pending Engine Validation',
      explanation: explanation || 'Review the requested changes below and click Confirm Changes to validate and regenerate via the 2D engine.',
      validatedModifications: schemaCheck.validated,
    },
  };
}

/**
 * Apply validated modifications through the real 2D floor-plan generation engine.
 * Never mutates room geometry directly — always generates, validates, and verifies.
 */
export function applyModificationProposal({ currentInput, currentCandidate, modifications, engineFn = generateFloorPlans }) {
  const preCheck = evaluateModificationProposal({ currentInput, currentCandidate, modifications });
  if (!preCheck.ok || !preCheck.preview) {
    return {
      ok: false,
      applied: false,
      reason: preCheck.reason || 'Requested modification violates project constraints.',
    };
  }

  const nextInput = { ...currentInput };
  const prefs = {
    ...(currentInput?.aiPreferences || {}),
    roomSizeBias: { ...(currentInput?.aiPreferences?.roomSizeBias || {}) },
    zonePreferences: { ...(currentInput?.aiPreferences?.zonePreferences || {}) },
  };

  if (currentCandidate?.floors?.length) {
    const env = currentCandidate.plotGeom?.innerRect;
    prefs.baselineRooms = currentCandidate.floors.flatMap((fl, flIdx) =>
      (fl.rooms || []).filter((r) => !r.isExtension && r.type !== 'open_terrace').map((r) => ({
        id: r.id,
        type: r.type,
        floor: r.floor ?? fl.floorIndex ?? flIdx,
        w: r.wFt ?? r.w,
        h: r.hFt ?? r.h,
        areaSqFt: r.areaSqFt || (r.wFt ?? r.w) * (r.hFt ?? r.h),
        zone: r.zone || (env ? getVastuZoneForPoint(r.x + r.w / 2, r.y + r.h / 2, env) : ''),
      }))
    );
  }

  for (const mod of preCheck.preview.validatedModifications) {
    if (mod.action === 'resize_room') {
      const rt = mod.room_type;
      const biasKey = mod.room_id || rt;
      const cur = { ...(prefs.roomSizeBias[biasKey] || {}) };
      const delta = mod.amount_ft ?? 2.0;
      const effectiveProp = (rt === 'kitchen' && mod.property === 'size') ? 'width' : mod.property;
      if (mod.operation === 'increase') {
        if (effectiveProp === 'width') {
          delete cur.targetWidthFt;
          cur.widthDelta = clamp((cur.widthDelta || 0) + delta, -4, 4);
        } else if (effectiveProp === 'depth') {
          delete cur.targetDepthFt;
          cur.depthDelta = clamp((cur.depthDelta || 0) + delta, -4, 4);
        } else {
          delete cur.targetWidthFt;
          delete cur.targetDepthFt;
          cur.widthDelta = clamp((cur.widthDelta || 0) + delta, -4, 4);
          cur.depthDelta = clamp((cur.depthDelta || 0) + delta, -4, 4);
        }
        cur.flex = 2.5;
      } else if (mod.operation === 'decrease') {
        if (effectiveProp === 'width') {
          delete cur.targetWidthFt;
          cur.widthDelta = clamp((cur.widthDelta || 0) - delta, -4, 4);
        } else if (effectiveProp === 'depth') {
          delete cur.targetDepthFt;
          cur.depthDelta = clamp((cur.depthDelta || 0) - delta, -4, 4);
        } else {
          delete cur.targetWidthFt;
          delete cur.targetDepthFt;
          cur.widthDelta = clamp((cur.widthDelta || 0) - delta, -4, 4);
          cur.depthDelta = clamp((cur.depthDelta || 0) - delta, -4, 4);
        }
        cur.flex = 0.4;
      } else if (mod.operation === 'set' && mod.target_ft !== null) {
        if (effectiveProp === 'width') {
          delete cur.widthDelta;
          cur.targetWidthFt = mod.target_ft;
        } else if (effectiveProp === 'depth') {
          delete cur.depthDelta;
          cur.targetDepthFt = mod.target_ft;
        } else {
          delete cur.widthDelta;
          delete cur.depthDelta;
          cur.targetWidthFt = mod.target_ft;
          cur.targetDepthFt = mod.target_ft;
        }
        cur.flex = 2.2;
      }
      prefs.roomSizeBias[biasKey] = cur;
      // Favor spacious envelope when user asks to enlarge ground living/bedrooms
      if (mod.operation === 'increase' && ['living', 'master_bedroom', 'other_bedroom'].includes(rt) && biasKey.startsWith('f0_') && !prefs.presetBias) {
        prefs.presetBias = 'spacious';
      }
    } else if (mod.action === 'add_attached_bathroom') {
      prefs.preferBathBed2 = true;
    } else if (mod.action === 'remove_attached_bathroom') {
      prefs.preferBathBed2 = false;
    } else if (mod.action === 'prefer_room_zone') {
      prefs.zonePreferences[mod.room_id || mod.room_type] = mod.target_zone;
    } else if (mod.action === 'set_optional_room') {
      if (mod.room_type === 'pooja') nextInput.hasPooja = mod.enabled;
      else if (mod.room_type === 'drawing') nextInput.hasDrawing = mod.enabled;
      else if (mod.room_type === 'utility') prefs.disableUtility = !mod.enabled;
      else if (mod.room_type === 'rear_corner_bath') prefs.disableRearBath = !mod.enabled;
    } else if (mod.action === 'improve_ventilation') {
      prefs.maximizeVentilation = true;
      prefs.ventilationTarget = mod.target;
      prefs.presetBias = 'wide_yard';
    } else if (mod.action === 'adjust_staircase') {
      if (mod.preference === 'compact_gap') {
        prefs.stairGapPreference = 'compact';
        if (prefs.presetBias === 'wide_yard') delete prefs.presetBias;
      } else if (mod.preference === 'open_gap') {
        prefs.stairGapPreference = 'open';
        prefs.presetBias = 'wide_yard';
      }
    } else if (mod.action === 'adjust_setbacks') {
      const curRear = currentCandidate?.plotGeom?.setbacks?.rear ?? 4.0;
      if (mod.rear_ft !== null) {
        prefs.rearTargetFt = clamp(mod.rear_ft, 2.0, 9.0);
      } else if (mod.operation === 'increase') {
        prefs.rearTargetFt = clamp(curRear + (mod.amount_ft ?? 1.5), 2.0, 9.0);
      } else if (mod.operation === 'decrease') {
        prefs.rearTargetFt = clamp(curRear - (mod.amount_ft ?? 1.5), 2.0, 9.0);
      }
      if (Number.isFinite(prefs.rearTargetFt)) {
        if (prefs.rearTargetFt <= 2.5) prefs.presetBias = 'spacious';
        else if (prefs.rearTargetFt <= 5.5) prefs.presetBias = 'balanced';
        else prefs.presetBias = 'wide_yard';
      }
      if (mod.side_ft !== null) {
        prefs.wideSideTargetFt = clamp(mod.side_ft, 2.0, 6.0);
      }
    } else if (mod.action === 'select_layout_variant') {
      if (mod.variant === 'alternative') {
        if (currentCandidate?.strategyId) prefs.avoidStrategyId = currentCandidate.strategyId;
      } else if (mod.variant === 'east_entry') {
        prefs.preferStrategyId = 'S_REF_EAST_ENTRY';
      } else {
        prefs.presetBias = mod.variant;
      }
    } else if (mod.action === 'update_program') {
      if (mod.field === 'floors') {
        nextInput.floors = String(mod.value);
        const allowed = getAllowedBhks(nextInput.floors);
        if (!allowed.includes(Number(nextInput.bhk))) nextInput.bhk = allowed[0];
      } else if (mod.field === 'bhk') {
        nextInput.bhk = Number(mod.value);
      } else {
        nextInput[mod.field] = mod.value;
      }
      if (['facing', 'floors', 'plotWidth', 'plotLength'].includes(mod.field)) {
        prefs.roomSizeBias = {};
        prefs.zonePreferences = {};
        delete prefs.preferStrategyId;
        delete prefs.avoidStrategyId;
        delete prefs.baselineRooms;
      }
    }
  }

  if (Object.keys(prefs.roomSizeBias).length === 0) delete prefs.roomSizeBias;
  if (Object.keys(prefs.zonePreferences).length === 0) delete prefs.zonePreferences;
  nextInput.aiPreferences = Object.keys(prefs).length > 0 ? prefs : undefined;

  const result = engineFn(nextInput);
  if (!result.feasible || !result.candidates || result.candidates.length === 0) {
    const conflicts = result.infeasibility?.conflicts?.join(' ') || result.validationErrors?.map((e) => e.message).join(' ') || 'Available building envelope cannot accommodate this change cleanly.';
    return {
      ok: false,
      applied: false,
      reason: `Could not apply the requested changes without violating architectural or Vastu constraints: ${conflicts} Your previous valid plan has been preserved.`,
    };
  }

  const chosen = result.candidates[0];
  // Check whether requested attached bathroom for Bed 2 was actually achievable
  if (prefs.preferBathBed2 === true) {
    const hasBed2Bath = chosen.floors[0].rooms.some((r) => r.id === 'f0_bath_bed2');
    if (!hasBed2Bath) {
      return {
        ok: false,
        applied: false,
        reason: 'This plot width/depth cannot accommodate an additional attached bathroom for Bedroom 2 while keeping all rooms within minimum dimensions, setbacks, and external ventilation rules. Consider increasing plot dimensions or switching to West-facing spine layout.',
      };
    }
  }

  // Check whether requested prefer_room_zone actually placed targeted rooms in the requested zone
  const zoneMods = preCheck.preview.validatedModifications.filter((m) => m.action === 'prefer_room_zone');
  const zoneMismatches = [];
  if (zoneMods.length > 0 && chosen.plotGeom?.innerRect) {
    const envRect = chosen.plotGeom.innerRect;
    const allChosenRooms = chosen.floors.flatMap((fl) => fl.rooms || []);
    for (const mod of zoneMods) {
      const target = allChosenRooms.find((r) => !r.isExtension && (r.id === mod.room_id || r.type === mod.room_type));
      if (!target) continue;
      const actualZone = getVastuZoneForPoint(target.x + target.w / 2, target.y + target.h / 2, envRect);
      const wantZone = mod.target_zone;
      const matched = actualZone === wantZone || (wantZone.length === 1 && actualZone.includes(wantZone));
      if (!matched) {
        zoneMismatches.push(`${target.name} stayed in ${actualZone} (requested ${wantZone})`);
      }
    }
    if (zoneMismatches.length > 0) {
      return {
        ok: false,
        applied: false,
        reason: `No valid layout candidate could place the requested room there: ${zoneMismatches.join('; ')}. Your previous valid plan has been preserved.`,
      };
    }
  }

  // Build transparent summary comparing before vs after for the exact targeted rooms
  const summaryLines = [...preCheck.preview.requestedChanges];
  if (
    currentCandidate?.strategyId &&
    chosen.strategyId &&
    currentCandidate.strategyId !== chosen.strategyId
  ) {
    const prevLbl = currentCandidate.optionTag || currentCandidate.strategyId;
    const nextLbl = chosen.optionTag || chosen.strategyId;
    summaryLines.push(`Layout switched: ${prevLbl} -> ${nextLbl}`);
  }
  const isEW = chosen.input.facing === 'east' || chosen.input.facing === 'west';
  const setbackMods = preCheck.preview.validatedModifications.filter((m) => m.action === 'adjust_setbacks');
  if (setbackMods.length > 0 && chosen.plotGeom?.setbacks) {
    const prevRear = currentCandidate?.plotGeom?.setbacks?.rear;
    const nextRear = chosen.plotGeom.setbacks.rear;
    if (Number.isFinite(prevRear) && Number.isFinite(nextRear) && Math.abs(nextRear - prevRear) >= 0.1) {
      summaryLines.push(`Rear Setback: ${prevRear.toFixed(1)}' -> ${nextRear.toFixed(1)}'`);
    }
  }
  const resizeMods = preCheck.preview.validatedModifications.filter((m) => m.action === 'resize_room');
  let anyResizeChanged = resizeMods.length === 0;
  const unchangedLabels = [];
  if (currentCandidate) {
    const seenIds = new Set();
    for (const mod of resizeMods) {
      const targetKey = mod.room_id || mod.room_type;
      const findRoom = (cand) => {
        const all = cand.floors.flatMap((fl) => fl.rooms);
        return all.find((r) => !r.isExtension && (r.id === targetKey || r.type === targetKey))
          || (/^f0_bath_(common|bed\d)$/.test(targetKey) ? all.find((r) => /^f0_bath_(common|bed\d)$/.test(r.id)) : undefined);
      };
      const prevR = findRoom(currentCandidate);
      const nextR = findRoom(chosen);
      if (prevR && nextR && !seenIds.has(nextR.id)) {
        seenIds.add(nextR.id);
        const pw = isEW ? (prevR.hFt ?? prevR.h) : (prevR.wFt ?? prevR.w);
        const pd = isEW ? (prevR.wFt ?? prevR.w) : (prevR.hFt ?? prevR.h);
        const nw = isEW ? nextR.h : nextR.w;
        const nd = isEW ? nextR.w : nextR.h;
        // The change must be the one asked for, not just any difference.
        const dir = mod.operation === 'decrease' ? -1 : 1;
        const total = (cand, room) => cand.floors.flatMap((fl) => fl.rooms)
          .filter((r) => r.id === room.id || (r.isExtension && r.type === room.type && r.floor === room.floor))
          .reduce((sum, r) => sum + (r.wFt ?? r.w) * (r.hFt ?? r.h), 0);
        const area = (total(chosen, nextR) - total(currentCandidate, prevR)) * dir;
        const along = mod.property === 'depth' || mod.property === 'length' ? nd - pd : nw - pw;
        const done = mod.operation === 'set'
          ? Math.abs(nw - mod.target_ft) < Math.abs(pw - mod.target_ft) - 0.08
          : area >= 2 || (along * dir >= 0.08 && (mod.property !== 'size' || area > -2)); // narrower but bigger is not smaller
        if (done) {
          anyResizeChanged = true;
        } else {
          unchangedLabels.push(`${nextR.name} (${nw.toFixed(1)}' × ${nd.toFixed(1)}')`);
        }
        const flSuffix = nextR.floor > 0 ? ` (${chosen.floors[nextR.floor]?.floorName || `Floor ${nextR.floor}`})` : '';
        summaryLines.push(`${nextR.name}${flSuffix}: ${pw.toFixed(1)}' × ${pd.toFixed(1)}' -> ${nw.toFixed(1)}' × ${nd.toFixed(1)}'`);
      }
    }
  }

  if (resizeMods.length > 0 && currentCandidate && !anyResizeChanged && unchangedLabels.length > 0) {
    return {
      ok: false,
      applied: false,
      reason: `Could not resize ${unchangedLabels.join(', ')} further without violating setbacks, Vastu zones, or adjacent room minimums. Your previous valid plan has been preserved.`,
    };
  }

  return {
    ok: true,
    applied: true,
    result,
    updatedInput: nextInput,
    selectedCandidateIdx: 0,
    summaryLines,
  };
}
