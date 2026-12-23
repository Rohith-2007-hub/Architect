/**
 * Configurable furniture footprint & clearance model (§14).
 * Completely independent of room width profiles and SVG rendering code.
 * Dimensions are in feet: { w: width along primary edge, d: depth out from wall }.
 */

export const DOOR_CLEARANCE_DEPTH = 2.75; // minimum clearance in front of door swings

export const FURNITURE_SPECS = Object.freeze({
  master_bedroom: Object.freeze({
    items: Object.freeze([
      { id: 'bed',       label: 'Queen Bed',   w: 5.5, d: 6.5, required: true,  wallPreference: 'solid' },
      { id: 'side_l',    label: 'Side Table',  w: 1.5, d: 1.5, required: false },
      { id: 'side_r',    label: 'Side Table',  w: 1.5, d: 1.5, required: false },
      { id: 'wardrobe',  label: 'Wardrobe',    w: 5.0, d: 2.0, required: true,  wallPreference: 'solid' },
      { id: 'tv_unit',   label: 'TV Unit',     w: 3.5, d: 0.85, required: false },
    ]),
    minBedSideClearance: 1.75,
    minFootClearance: 2.25,
    minWalkAisle: 2.25,
  }),
  other_bedroom: Object.freeze({
    items: Object.freeze([
      { id: 'bed',       label: 'Double Bed',  w: 5.0, d: 6.25, required: true,  wallPreference: 'solid' },
      { id: 'side_l',    label: 'Side Table',  w: 1.25, d: 1.25, required: false },
      { id: 'wardrobe',  label: 'Wardrobe',    w: 4.0, d: 1.75, required: true,  wallPreference: 'solid' },
      { id: 'tv_unit',   label: 'TV Unit',     w: 3.25, d: 0.85, required: false },
    ]),
    minBedSideClearance: 1.5,
    minFootClearance: 2.0,
    minWalkAisle: 2.0,
  }),
  living: Object.freeze({
    items: Object.freeze([
      { id: 'sofa_main', label: '3-Seat Sofa', w: 6.5, d: 2.75, required: true },
      { id: 'sofa_side', label: '2-Seat Sofa', w: 4.5, d: 2.5,  required: false },
      { id: 'coffee',    label: 'Center Table', w: 3.5, d: 1.75, required: true },
      { id: 'tv_unit',   label: 'TV Console',  w: 4.5, d: 1.25, required: true },
    ]),
    minWalkAisle: 2.5,
    minTvViewingGap: 3.25,
  }),
  family_lounge: Object.freeze({
    items: Object.freeze([
      { id: 'sofa_main', label: 'Sofa',        w: 5.5, d: 2.5, required: true },
      { id: 'coffee',    label: 'Table',       w: 3.0, d: 1.5, required: false },
      { id: 'tv_unit',   label: 'TV Unit',     w: 3.5, d: 1.0, required: false },
    ]),
    minWalkAisle: 2.25,
  }),
  drawing: Object.freeze({
    items: Object.freeze([
      { id: 'sofa_main', label: 'Sofa',        w: 5.25, d: 2.35, required: true },
      { id: 'chair_1',   label: 'Accent Chair', w: 2.1, d: 2.1, required: false },
      { id: 'coffee',    label: 'Coffee Table', w: 2.6, d: 1.5, required: true },
      { id: 'side_cons', label: 'Console',     w: 3.0, d: 1.15, required: false },
    ]),
    minWalkAisle: 2.0,
  }),
  dining: Object.freeze({
    items: Object.freeze([
      { id: 'table_6',   label: '6-Seat Table', w: 5.5, d: 3.0, required: false },
      { id: 'table_4',   label: '4-Seat Table', w: 4.0, d: 2.75, required: true },
    ]),
    chairPulloutFt: 1.75,
    minWalkAisle: 2.0,
  }),
  kitchen: Object.freeze({
    items: Object.freeze([
      { id: 'counter_main', label: 'Main Counter', w: 5.5, d: 2.0, required: true },
      { id: 'stove',        label: 'Stove',        w: 2.0, d: 1.55, required: true },
      { id: 'sink',         label: 'Sink',         w: 1.8, d: 1.5, required: true },
      { id: 'fridge',       label: 'Fridge',       w: 2.1, d: 2.1, required: true },
    ]),
    counterDepthFt: 2.0,
    minWorkAisleFt: 3.0,
  }),
  attached_bath: Object.freeze({
    items: Object.freeze([
      { id: 'wc',     label: 'WC',       w: 1.6, d: 2.2, required: true },
      { id: 'basin',  label: 'Basin',    w: 1.8, d: 1.5, required: true },
      { id: 'shower', label: 'Shower',   w: 2.5, d: 2.5, required: true },
    ]),
    minClearFt: 1.75,
  }),
  common_bath: Object.freeze({
    items: Object.freeze([
      { id: 'wc',     label: 'WC',       w: 1.6, d: 2.2, required: true },
      { id: 'basin',  label: 'Basin',    w: 1.8, d: 1.5, required: true },
      { id: 'shower', label: 'Shower',   w: 2.5, d: 2.5, required: true },
    ]),
    minClearFt: 1.75,
  }),
  pooja: Object.freeze({
    items: Object.freeze([
      { id: 'altar', label: 'Pooja Altar', w: 2.5, d: 1.5, required: true },
    ]),
    minPrayerSpaceFt: 2.25,
  }),
  utility: Object.freeze({
    items: Object.freeze([
      { id: 'washer', label: 'Washer',   w: 2.2, d: 2.2, required: true },
      { id: 'sink',   label: 'Wash Sink', w: 2.0, d: 1.6, required: false },
    ]),
    minClearFt: 2.0,
  }),
  foyer: Object.freeze({
    items: Object.freeze([
      { id: 'shoe_rack', label: 'Shoe Unit', w: 2.5, d: 1.0, required: false },
    ]),
    minClearFt: 3.0,
  }),
  passage: Object.freeze({ items: Object.freeze([]), minClearFt: 3.0 }),
  staircase: Object.freeze({ items: Object.freeze([]), minClearFt: 3.0 }),
  open_terrace: Object.freeze({ items: Object.freeze([]), minClearFt: 0 }),
  shaft: Object.freeze({ items: Object.freeze([]), minClearFt: 0 }),
});
