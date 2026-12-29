/**
 * How finely the picture is drawn, chosen for the device and corrected by what it really manages.
 * Only the drawing gets lighter (resolution, shadow detail, room reflections, texture size); the house,
 * its rooms and its furniture are the same on every device.
 */

/** From the usual picture down to the lightest one. `ratio`: moving, `still`: once nothing moves. */
export const LEVELS = Object.freeze([
  { ratio: 1.75, still: 2, shadow: 2048, reflections: 128 },
  { ratio: 1.25, still: 1.75, shadow: 2048, reflections: 128 },
  { ratio: 1, still: 1.5, shadow: 1024, reflections: 64 },
  // The house itself stays sharp when it stands still; only a moving picture is drawn coarser than the screen.
  { ratio: 0.8, still: 1, shadow: 1024, reflections: 0 },
  { ratio: 0.5, still: 1, shadow: 512, reflections: 0 }, // computers without a working graphics chip
].map(Object.freeze));

const SLOW_MS = 27; // below 37 pictures a second
const SMOOTH_MS = 18.5;
const WARM_UP = { frames: 20, ms: 1200 }; // not judged after a change, whichever is over first
const JUDGE = { frames: 90, ms: 3500 };
const CLIMB_AFTER_MS = 12000;

/** What the browser tells about the device. The name of the graphics chip is not used. */
export function readDevice(renderer, { mobile = false, noChip = false, width = 1280, height = 720 } = {}) {
  const nav = typeof navigator === 'undefined' ? {} : navigator;
  return {
    mobile,
    noChip,
    memoryGB: nav.deviceMemory || null,
    cores: nav.hardwareConcurrency || null,
    maxTexture: renderer.capabilities.maxTextureSize,
    dpr: (typeof window !== 'undefined' && window.devicePixelRatio) || 1,
    pixels: width * height,
  };
}

/** The level to begin with. The measured speed soon corrects a wrong guess. */
export function firstLevel({ mobile, memoryGB, cores, maxTexture, dpr, pixels, noChip = false }) {
  if (noChip) return LEVELS.length - 1;
  if (maxTexture < 4096 || (memoryGB && memoryGB <= 1)) return 3;
  if ((memoryGB && memoryGB <= 2) || (cores && cores <= 2)) return 2;
  const heavyScreen = pixels * Math.min(dpr, LEVELS[0].ratio) ** 2 > 6.5e6;
  if (heavyScreen || (mobile && ((memoryGB && memoryGB <= 4) || (cores && cores <= 4)))) return 1;
  return 0;
}

export class PictureLoad {
  /** `apply(settings, level)` is called whenever something has to be drawn differently. */
  constructor(device, apply) {
    this.device = device;
    this.apply = apply;
    this.level = firstLevel(device);
    this.tooMuch = -1; // finest level that proved too heavy: never tried twice
    this._restart();
  }

  settings(level = this.level) {
    const s = LEVELS[level];
    const top = this.device.mobile ? 1.5 : Infinity;
    return { ...s, ratio: Math.min(this.device.dpr, s.ratio, top), still: Math.min(this.device.dpr, s.still) };
  }

  get ratio() { return this.settings().ratio; }

  get full() { return Math.max(this.ratio, this.settings().still); }

  get weak() { return this.level >= 2; }

  _restart() {
    this.ema = 16;
    this.frames = 0;
    this.warmMs = 0;
    this.judgedMs = 0;
    this.pauses = 0;
    this.smoothMs = 0;
  }

  /** One moving picture took `ms`. `mayClimb`: a change for the better would not be noticed now. */
  measure(ms, mayClimb = true) {
    // One long gap is a pause; several in a row are a very slow device.
    this.pauses = ms > 250 ? this.pauses + 1 : 0;
    if (ms > 250 && this.pauses < 3) return;
    this.frames += 1;
    if (this.frames <= WARM_UP.frames && this.warmMs < WARM_UP.ms) {
      this.warmMs += ms;
      return;
    }
    this.judgedMs += ms;
    this.ema += (ms - this.ema) * (ms > 60 ? Math.min(0.5, ms / 280) : 0.05);
    if (this.frames < JUDGE.frames + WARM_UP.frames && this.judgedMs < JUDGE.ms) return;
    if (this.ema > SLOW_MS) {
      if (this.level === LEVELS.length - 1) return;
      this.tooMuch = Math.max(this.tooMuch, this.level);
      this._go(this.level + 1);
      return;
    }
    this.smoothMs = this.ema < SMOOTH_MS ? this.smoothMs + ms : 0;
    if (mayClimb && this.smoothMs > CLIMB_AFTER_MS && this.level - 1 > this.tooMuch) this._go(this.level - 1);
  }

  _go(level) {
    const before = JSON.stringify(this.settings());
    this.level = level;
    this._restart();
    // On an ordinary screen some levels look the same: go straight on to one that makes a difference.
    if (JSON.stringify(this.settings()) !== before) this.apply(this.settings(), level);
  }
}
