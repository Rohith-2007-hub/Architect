/**
 * Timeline of the construction animation. Pure logic, no Three.js.
 *
 * The playhead runs in "construction seconds". How far it may go is decided by the stage the
 * server has really reached, so the picture never claims more than has happened. No percentages:
 * the generator reports stages, not measured progress.
 */

export const STAGES = Object.freeze([
  { id: 'plan', title: 'Reading your plan' },
  { id: 'foundation', title: 'Laying the foundation' },
  { id: 'walls', title: 'Raising the walls' },
  { id: 'openings', title: 'Fitting doors and windows' },
  { id: 'roof', title: 'Casting the roof' },
  { id: 'finishes', title: 'Adding the finishes' },
  { id: 'reveal', title: 'Your house' },
]);

/** What the generator is doing, by the stage name it reports. */
const SERVER_NOTES = Object.freeze({
  preparing: 'Checking every room and wall',
  textures: 'Getting tiles, paint and wood ready',
  building: 'Mixing the materials',
  materials: 'Modelling your exact rooms',
  furnishing: 'Placing the furniture',
  exporting: 'Working out light and shade in every corner',
  rendering: 'Taking a picture of your house',
  rooms: 'Preparing each room to walk into',
  validating: 'Checking the finished house',
  ready: 'Your house is ready. Finishing the last steps',
});

/** The last construction stage that may finish while the server is at a given stage. */
const GATES = Object.freeze({
  preparing: 'plan',
  textures: 'plan',
  building: 'foundation',
  materials: 'foundation',
  furnishing: 'foundation',
  exporting: 'walls',
  rendering: 'openings',
  rooms: 'roof',
  validating: 'roof',
  ready: 'roof',
});

const SERVER_ORDER = Object.keys(GATES);
const SOFT_ZONE_S = 2.6;
const HURRY_S = 8;

export function serverNote(stage, status) {
  if (status === 'queued') return 'Waiting for the house before yours to finish';
  return SERVER_NOTES[stage] || SERVER_NOTES.preparing;
}

/** Start and end of each building stage for a house with `floorCount` floors. */
export function createWindows(floorCount) {
  const n = Math.max(1, floorCount);
  const wallsPerFloor = 7;
  const lengths = { plan: 4.6, foundation: 3.4, walls: wallsPerFloor * n, openings: 4 + 1.5 * (n - 1), roof: 4.6 };
  const windows = {};
  let at = 0;
  for (const [id, len] of Object.entries(lengths)) {
    windows[id] = { start: at, end: at + len };
    at += len;
  }
  windows.total = at;
  windows.wallsPerFloor = wallsPerFloor;
  return windows;
}

export class ConstructionTimeline {
  constructor(floorCount) {
    this.floorCount = Math.max(1, floorCount);
    this.windows = createWindows(floorCount);
    this.t = 0;
    this.rate = 1;
    this.serverStage = 'preparing';
    this.houseReady = false;
    this._catchUpRate = 1;
  }

  /** Stages only ever move forward, even if a late reply arrives out of order. */
  setServerStage(stage) {
    if (!(stage in GATES)) return;
    if (SERVER_ORDER.indexOf(stage) > SERVER_ORDER.indexOf(this.serverStage)) this.serverStage = stage;
  }

  /** The finished model is loaded: play what is left quickly instead of making the user wait. */
  setHouseReady() {
    if (this.houseReady) return;
    this.houseReady = true;
    this.serverStage = 'ready';
    const left = this.windows.total - this.t;
    const allowed = Math.min(left, 3 + this.floorCount);
    this._catchUpRate = Math.max(1, left / Math.max(0.5, allowed));
  }

  get gate() {
    return this.windows[GATES[this.serverStage]].end;
  }

  get done() {
    return this.houseReady && this.t >= this.windows.total - 1e-3;
  }

  advance(dt) {
    const left = this.gate - this.t;
    // Slow down softly in front of a gate (a hard stop would look like a freeze), and hurry a
    // little when the server is well ahead.
    const pace = left > HURRY_S ? 1.25 : 1;
    const wanted = this.houseReady ? this._catchUpRate : Math.min(pace, Math.max(0, left) / SOFT_ZONE_S);
    this.rate += (wanted - this.rate) * Math.min(1, dt * 3);
    this.t += Math.min(this.rate * dt, Math.max(0, left));
  }

  get stageId() {
    for (const id of ['plan', 'foundation', 'walls', 'openings']) if (this.t < this.windows[id].end - 0.02) return id;
    return 'roof';
  }

  /** Which floor's walls are going up, for the caption. */
  get wallFloor() {
    const f = Math.floor((this.t - this.windows.walls.start) / this.windows.wallsPerFloor);
    return Math.max(0, Math.min(this.floorCount - 1, f));
  }
}
