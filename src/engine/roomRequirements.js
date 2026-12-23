/**
 * Room Requirement Builder (Stage B, §6, §9, §12).
 * Builds structured room specifications for every floor before any geometry is created.
 * Enforces exact BHK distribution and prevents duplicate kitchens on upper floors.
 */

import { getWidthProfileForPlot } from './config/widthProfiles.js';
import { applyWidthBias } from './roomWidthManager.js';
import { VASTU_ROOM_RULES } from './config/vastuConfig.js';

/**
 * Create room requirement objects for all floors of an individual residential house.
 */
export function buildIndividualRoomRequirements(input) {
  const { category, ranges: rawRanges } = getWidthProfileForPlot(input.plotWidth);
  const ranges = input.aiPreferences?.roomSizeBias
    ? Object.fromEntries(Object.entries(rawRanges).map(([rt, rng]) => [rt, applyWidthBias(rng, rt, input.aiPreferences)]))
    : rawRanges;
  const { bedroomDistribution, floorNames, hasPooja, hasDrawing } = input;
  // Individual houses ALWAYS include an external attached staircase (including Ground-only 'G' for terrace access!)

  let nextBedIndex = 1;
  const floorsSpec = [];

  for (let floorIdx = 0; floorIdx < bedroomDistribution.length; floorIdx++) {
    const isGround = floorIdx === 0;
    const numBeds = bedroomDistribution[floorIdx];
    const rooms = [];

    if (isGround) {
      // Public & living spaces (NO separate foyer — main entrance opens directly into Living Hall,
      // or into the separate Drawing Room when selected!)
      rooms.push(makeRoomReq({
        id: 'f0_living',
        name: 'Living Hall',
        type: 'living',
        floor: floorIdx,
        required: true,
        widthRange: ranges.living,
        vastuKey: 'living',
        connectsTo: ['f0_dining'],
      }));

      if (hasDrawing) {
        rooms.push(makeRoomReq({
          id: 'f0_drawing',
          name: 'Drawing Room',
          type: 'drawing',
          floor: floorIdx,
          required: true,
          widthRange: ranges.drawing,
          vastuKey: 'drawing',
          connectsTo: ['f0_living'],
        }));
      }

      rooms.push(makeRoomReq({
        id: 'f0_dining',
        name: 'Dining Area',
        type: 'dining',
        floor: floorIdx,
        required: true,
        widthRange: ranges.dining,
        vastuKey: 'dining',
        connectsTo: ['f0_living', 'f0_kitchen'],
      }));

      rooms.push(makeRoomReq({
        id: 'f0_kitchen',
        name: 'Kitchen',
        type: 'kitchen',
        floor: floorIdx,
        required: true,
        widthRange: ranges.kitchen,
        vastuKey: 'kitchen',
        mustExternalWall: true,
        requiresVentilation: true,
        connectsTo: ['f0_dining'],
      }));

      if (hasPooja) {
        rooms.push(makeRoomReq({
          id: 'f0_pooja',
          name: 'Pooja Room',
          type: 'pooja',
          floor: floorIdx,
          required: true,
          widthRange: ranges.pooja,
          vastuKey: 'pooja',
          mustExternalWall: true,
          requiresVentilation: true,
          connectsTo: ['f0_living'],
        }));
      }

      // Utility is optional — included where space comfortably allows unless explicitly disabled
      if (!input.aiPreferences?.disableUtility) {
        rooms.push(makeRoomReq({
          id: 'f0_utility',
          name: 'Utility Area',
          type: 'utility',
          floor: floorIdx,
          required: false,
          widthRange: ranges.utility,
          vastuKey: 'utility',
          mustExternalWall: true,
          requiresVentilation: true,
          connectsTo: ['f0_kitchen'],
        }));
      }

      // Ground bedrooms
      for (let b = 0; b < numBeds; b++) {
        const isMaster = b === 0;
        const bedNum = nextBedIndex++;
        const id = isMaster ? 'f0_bed_master' : `f0_bed_${bedNum}`;
        const name = isMaster ? 'Master Bedroom' : `Bedroom ${bedNum}`;
        const vastuKey = isMaster ? 'master_bedroom' : b === 1 ? 'bedroom_2' : 'bedroom_3';
        rooms.push(makeRoomReq({
          id,
          name,
          type: isMaster ? 'master_bedroom' : 'other_bedroom',
          floor: floorIdx,
          required: true,
          widthRange: isMaster ? ranges.master_bedroom : ranges.other_bedroom,
          vastuKey,
          mustExternalWall: true,
          requiresVentilation: true,
          isBedroom: true,
          bedroomNumber: bedNum,
        }));

        if (isMaster) {
          rooms.push(makeRoomReq({
            id: 'f0_bath_master',
            name: 'Attached Bath (Master)',
            type: 'attached_bath',
            floor: floorIdx,
            required: true,
            widthRange: ranges.attached_bath,
            vastuKey: 'attached_bath',
            mustExternalWall: true,
            requiresVentilation: true,
            attachedTo: id,
          }));
        } else if (b === 1) {
          // Optional attached bath for Bedroom 2 (used by West-facing spine layout!)
          rooms.push(makeRoomReq({
            id: 'f0_bath_bed2',
            name: 'Attached Bath (Bed 2)',
            type: 'attached_bath',
            floor: floorIdx,
            required: false,
            widthRange: ranges.attached_bath,
            vastuKey: 'attached_bath',
            mustExternalWall: true,
            requiresVentilation: true,
            attachedTo: id,
          }));
        }
      }

      // On West-facing houses with dual attached baths (Master + Bed 2), Common Bath
      // is optional indoors (an exterior corner backyard washroom serves Options 1 & 3).
      rooms.push(makeRoomReq({
        id: 'f0_bath_common',
        name: 'Common Bath',
        type: 'common_bath',
        floor: floorIdx,
        required: input.facing !== 'west' && input.aiPreferences?.preferBathBed2 !== true,
        widthRange: ranges.common_bath,
        vastuKey: 'common_bath',
        mustExternalWall: true,
        requiresVentilation: true,
      }));
      // Note: External staircase (11–13 ft × 8–10 ft) is attached outside the main outer wall on ALL floors (G, G+1, G+2).
    } else {
      // Upper floor: NO duplicate full kitchen, NO duplicate pooja room!
      // External staircase is attached outside the main outer wall with direct landing door into Family Lounge.
      const pfx = `f${floorIdx}`;
      rooms.push(makeRoomReq({
        id: `${pfx}_lounge`,
        name: 'Family Lounge',
        type: 'family_lounge',
        floor: floorIdx,
        required: true,
        widthRange: ranges.family_lounge,
        vastuKey: 'living',
      }));

      for (let b = 0; b < numBeds; b++) {
        const bedNum = nextBedIndex++;
        const id = `${pfx}_bed_${bedNum}`;
        const name = `Bedroom ${bedNum}`;
        const vastuKey = b === 0 ? 'master_bedroom' : b === 1 ? 'bedroom_2' : 'bedroom_3';
        rooms.push(makeRoomReq({
          id,
          name,
          type: b === 0 ? 'master_bedroom' : 'other_bedroom',
          floor: floorIdx,
          required: true,
          widthRange: b === 0 ? ranges.master_bedroom : ranges.other_bedroom,
          vastuKey,
          mustExternalWall: true,
          requiresVentilation: true,
          isBedroom: true,
          bedroomNumber: bedNum,
        }));

        if (b === 0) {
          rooms.push(makeRoomReq({
            id: `${pfx}_bath_att_${bedNum}`,
            name: `Attached Bath (Bed ${bedNum})`,
            type: 'attached_bath',
            floor: floorIdx,
            required: true,
            widthRange: ranges.attached_bath,
            vastuKey: 'attached_bath',
            mustExternalWall: true,
            requiresVentilation: true,
            attachedTo: id,
          }));
        } else if (b === 1 && (input.facing === 'west' || input.aiPreferences?.preferBathBed2 === true)) {
          // Optional attached bath for second upper bedroom (keeps West upper floors dual-attached or when requested)
          rooms.push(makeRoomReq({
            id: `${pfx}_bath_att_${bedNum}`,
            name: `Attached Bath (Bed ${bedNum})`,
            type: 'attached_bath',
            floor: floorIdx,
            required: false,
            widthRange: ranges.attached_bath,
            vastuKey: 'attached_bath',
            mustExternalWall: true,
            requiresVentilation: true,
            attachedTo: id,
          }));
        }
      }

      // Common bath on upper floors (optional on West-facing houses using dual attached baths)
      rooms.push(makeRoomReq({
        id: `${pfx}_bath_common`,
        name: 'Common Bath',
        type: 'common_bath',
        floor: floorIdx,
        required: input.facing !== 'west' && input.aiPreferences?.preferBathBed2 !== true && numBeds >= 2,
        widthRange: ranges.common_bath,
        vastuKey: 'common_bath',
        mustExternalWall: true,
        requiresVentilation: true,
      }));
    }

    floorsSpec.push({
      floorIndex: floorIdx,
      floorName: floorNames[floorIdx],
      bedroomCount: numBeds,
      rooms,
    });
  }

  return {
    plotWidthCategory: category,
    widthRanges: ranges,
    totalBedrooms: nextBedIndex - 1,
    floors: floorsSpec,
  };
}

function makeRoomReq(opts) {
  const rule = opts.vastuKey ? VASTU_ROOM_RULES[opts.vastuKey] : null;
  return {
    id: opts.id,
    name: opts.name,
    type: opts.type,
    floor: opts.floor,
    required: Boolean(opts.required),
    widthRange: opts.widthRange ? { ...opts.widthRange } : null,
    vastuKey: opts.vastuKey || null,
    preferredZones: rule ? [...(rule.preferredZones || [])] : [],
    vastuPriority: rule ? rule.priority : 'soft',
    mustExternalWall: Boolean(opts.mustExternalWall),
    requiresVentilation: Boolean(opts.requiresVentilation),
    isBedroom: Boolean(opts.isBedroom),
    bedroomNumber: opts.bedroomNumber || null,
    attachedTo: opts.attachedTo || null,
    connectsTo: opts.connectsTo ? [...opts.connectsTo] : [],
  };
}
