// A metronome that clicks on every quarter note, accenting the first beat of
// each 4/4 bar. Clicks are scheduled slightly ahead on the audio clock, so
// timer jitter on the main thread doesn't make the beat uneven.

const LOOKAHEAD_MS = 25; // how often the scheduler runs
const SCHEDULE_AHEAD_S = 0.1; // how far ahead clicks are scheduled
const BEATS_PER_BAR = 4;

export class Metronome {
  /**
   * @param {() => number} getBpm - Returns the current tempo in quarter notes
   *   per minute; read before each click so tempo changes apply right away.
   */
  constructor(getBpm) {
    this.getBpm = getBpm;
    this.context = null;
    this.timer = null;
    this.nextClickTime = 0;
    this.beat = 0;
  }

  get running() {
    return this.timer !== null;
  }

  /** Must be called from a user gesture (e.g. a click) so audio may play. */
  start() {
    if (this.running) return;
    this.context ??= new AudioContext();
    this.context.resume();
    this.beat = 0;
    this.nextClickTime = this.context.currentTime + 0.05;
    this.timer = setInterval(() => this._schedule(), LOOKAHEAD_MS);
    this._schedule();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  _schedule() {
    const bpm = this.getBpm();
    if (!(bpm > 0)) return;
    // If the page was in the background, don't play a burst of missed clicks.
    if (this.nextClickTime < this.context.currentTime) {
      this.nextClickTime = this.context.currentTime + 0.05;
    }
    while (this.nextClickTime < this.context.currentTime + SCHEDULE_AHEAD_S) {
      this._click(this.nextClickTime, this.beat % BEATS_PER_BAR === 0);
      this.nextClickTime += 60 / bpm;
      this.beat++;
    }
  }

  _click(time, accent) {
    const osc = this.context.createOscillator();
    const gain = this.context.createGain();
    osc.frequency.value = accent ? 1600 : 1000;
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(accent ? 0.6 : 0.35, time + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.04);
    osc.connect(gain).connect(this.context.destination);
    osc.start(time);
    osc.stop(time + 0.05);
  }
}
