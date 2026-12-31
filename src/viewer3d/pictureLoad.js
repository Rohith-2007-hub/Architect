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

// A browser saving battery shows 30 pictures a second at most, however light they are.
const USUAL_BEAT = 1000 / 60;
const SAVING_BEAT = 34;
const TOO_SLOW = 1.6; // times the beat: below 37 pictures a second on an ordinary screen
const TOO_SLOW_SAVING = 1.25;
const SMOOTH = 1.11;
const CRAWL_MS = 50; // only then is the moving picture made coarser than the screen
const LISTEN = 7; // empty frames; the first two still belong to the last picture
const SMALL_WINDOW = 6e5; // a phone: few points to draw, so each can be finer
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
    this.beat = USUAL_BEAT;
    this.asking = false; // true: draw nothing for a moment and call `hear` instead
    this.finer = null; // the level just left, and how slow it was
    this.atEase = 0; // slower than usual, but a coarser picture did not help
    this._restart();
  }

  settings(level = this.level) {
    const s = LEVELS[level];
    const fine = this.device.pixels < SMALL_WINDOW ? 1.25 : 1;
    return { ...s, ratio: Math.min(this.device.dpr, s.ratio * fine), still: Math.min(this.device.dpr, s.still * fine) };
  }

  get ratio() { return this.settings().ratio; }

  get full() { return Math.max(this.ratio, this.settings().still); }

  get weak() { return this.level >= 2; }

  get _slowMs() { return this.beat * (this.beat > 25 ? TOO_SLOW_SAVING : TOO_SLOW); }

  /** The coarsest level this device may be given. */
  get _lowest() {
    if (this.device.noChip) return LEVELS.length - 1;
    return this.ema > CRAWL_MS ? 3 : 2;
  }

  /** Find out how often the browser lets this page draw at all. */
  listen() {
    this.asking = true;
    this.heard = [];
  }

  /**
   * An empty frame took `ms`. If empty frames are as slow as drawn ones, a coarser picture gains nothing:
   * the browser is saving battery, or the page is busy with something else.
   */
  hear(ms) {
    this.heard.push(ms);
    if (this.heard.length < LISTEN) return;
    this.asking = false;
    const beat = this.heard.slice(2).sort((a, b) => a - b)[Math.floor((LISTEN - 2) / 2)];
    const drawn = this.ema;
    const judged = this.judgedMs > 0;
    const busy = beat > SAVING_BEAT * 1.2;
    this.beat = busy ? USUAL_BEAT : Math.min(SAVING_BEAT, Math.max(USUAL_BEAT, beat));
    if (!judged || busy || drawn <= this._slowMs || this.level >= this._lowest) {
      this._restart();
      return;
    }
    this.tooMuch = Math.max(this.tooMuch, this.level);
    this.finer = { level: this.level, ms: drawn };
    this._go(this.level + 1);
  }

  _restart() {
    this.ema = 16;
    this.frames = 0;
    this.warmMs = 0;
    this.judgedMs = 0;
    this.pauses = 0;
    this.smoothMs = 0;
    this.sure = true; // the next answer comes from a whole new measurement
  }

  /** One moving picture took `ms`. `mayClimb`: a change for the better would not be noticed now. */
  measure(ms, mayClimb = true) {
    if (this.asking) return;
    // One long gap is a pause; several in a row are a very slow device.
    this.pauses = ms > 60 ? this.pauses + 1 : 0;
    if (ms > 60 && this.pauses < 3) return;
    this.frames += 1;
    if (this.frames <= WARM_UP.frames && this.warmMs < WARM_UP.ms) {
      this.warmMs += ms;
      return;
    }
    this.judgedMs += ms;
    this.ema += (ms - this.ema) * (ms > 60 ? Math.min(0.5, ms / 280) : 0.05);
    if (this.frames < JUDGE.frames + WARM_UP.frames && this.judgedMs < JUDGE.ms) return;
    if (this.ema < this.beat * 0.7) this.beat = USUAL_BEAT; // the charger is back in
    const slow = this.ema > Math.max(this._slowMs, this.atEase);
    if (slow && !this.sure) {
      this.sure = true; // it has only just begun: measure once more in full
      this.frames = WARM_UP.frames;
      this.judgedMs = 0;
      return;
    }
    this.sure = slow;
    const { finer } = this;
    this.finer = null;
    if (slow) {
      if (finer && this.ema > finer.ms * 0.85) {
        // Not the number of points but the work behind them is slow: then rather a sharp picture.
        this.atEase = Math.max(this.ema, finer.ms) * 1.3;
        this.tooMuch = finer.level - 1;
        this._go(finer.level);
      } else if (this.level < this._lowest) this.listen();
      return;
    }
    if (this.ema <= this._slowMs) this.atEase = 0;
    this.smoothMs = this.ema < this.beat * SMOOTH ? this.smoothMs + ms : 0;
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
