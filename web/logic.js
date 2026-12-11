// Pure data logic, kept free of DOM and library code so it can be unit tested.

// Below this many values, a single long one can't be told apart from an outlier.
export const MIN_VALUES_FOR_OUTLIERS = 10;

// The "Hide outlier durations" setting uses this value to mean "don't hide".
export const NO_OUTLIER_LIMIT = 99999;

/**
 * Collects note durations and note-on velocities from MIDI events, keeping only the most recent `maxNumNotes` of each.
 *
 * Notes are identified by channel and note number, so the same note played on
 * two channels at once is tracked separately.
 */
export class MidiDataLogger {
  constructor(maxNumNotes = 10000) {
    this.maxNumNotes = maxNumNotes;
    this.durations = [];
    this.velocities = [];
    this.pressedNotes = new Map();
  }

  setLimit(limit) {
    this.maxNumNotes = parseInt(limit, 10);
    this._enforceLimit();
  }

  /**
   * @param {number} channel - MIDI channel, 1-16.
   * @param {number} note - MIDI note number, 0-127.
   * @param {number} time - When the event arrived, in ms (performance.now()).
   * @param {number} [velocity] - Note-on velocity, 0-127.
   */
  noteOn(channel, note, time, velocity) {
    this.pressedNotes.set(noteKey(channel, note), time);

    if (velocity !== undefined) {
      this.velocities.push(velocity);
    }
    this._enforceLimit();
  }

  /**
   * @returns {boolean} Whether a duration was recorded.
   */
  noteOff(channel, note, time) {
    const key = noteKey(channel, note);
    const startTime = this.pressedNotes.get(key);
    if (startTime === undefined) return false;
    this.pressedNotes.delete(key);
    const duration = time - startTime;
    if (!(duration >= 0)) return false;
    this.durations.push(duration);
    this._enforceLimit();
    return true;
  }

  /**
   * Forgets notes that are currently held, e.g. when switching device or
   * channel, so no measurement spans the switch.
   */
  resetPending() {
    this.pressedNotes.clear();
  }

  clear() {
    this.durations = [];
    this.velocities = [];
    this.resetPending();
  }

  _enforceLimit() {
    for (const key of ["durations", "velocities"]) {
      if (this[key].length > this.maxNumNotes) {
        this[key] = this[key].slice(-this.maxNumNotes);
      }
    }
  }
}

function noteKey(channel, note) {
  return `${channel}:${note}`;
}

/**
 * Returns `values` without long outliers: a value is hidden when it is more
 * than `maxStd` standard deviations above the mean of all the *other* values.
 *
 * Leaving the tested value out matters: an outlier inflates the standard
 * deviation enough to hide itself (with n values none can be more than
 * (n-1)/sqrt(n) standard deviations from a mean that includes it, so at 6σ
 * nothing could be hidden below ~37 notes). Mean and standard deviation are
 * used, rather than something like the median, so that a second peak of
 * longer note values is not mistaken for outliers.
 */
export function filterOutliers(values, maxStd) {
  if (maxStd >= NO_OUTLIER_LIMIT) return values;

  const n = values.length;
  if (n < MIN_VALUES_FOR_OUTLIERS) return values;

  let sum = 0;
  let sumSq = 0;
  for (const x of values) {
    sum += x;
    sumSq += x * x;
  }

  return values.filter(x => {
    const mean = (sum - x) / (n - 1);
    const variance = (sumSq - x * x) / (n - 1) - mean * mean;
    if (!(variance > 0)) return true;
    return x <= mean + maxStd * Math.sqrt(variance);
  });
}

/**
 * Summary statistics for the values shown in the histogram.
 * `cv` is the coefficient of variation: standard deviation / mean.
 */
export function summarize(values) {
  const n = values.length;
  if (n === 0) return {count: 0};

  const sorted = [...values].sort((a, b) => a - b);
  const mid = n >> 1;
  const median = n % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = values.reduce((a, x) => a + (x - mean) ** 2, 0) / n;
  const std = Math.sqrt(variance);

  return {count: n, median, mean, std, cv: mean > 0 ? std / mean : undefined};
}

/**
 * Equal-width bins covering min..max of `values`: `count` bins of width
 * `size` starting at `start`. All values at once fall into a single bin.
 */
export function histogramBins(values, numBins) {
  let min = Infinity;
  let max = -Infinity;
  for (const x of values) {
    if (x < min) min = x;
    if (x > max) max = x;
  }
  if (!(max > min)) return {start: min - 0.5, size: 1, count: 1, min, max};
  return {start: min, size: (max - min) / numBins, count: numBins, min, max};
}

/**
 * Counts `values` into `bins` (from histogramBins). Returns the bins' centres
 * and counts, ready to draw as bars. Values outside the bins are ignored.
 */
export function histogramCounts(values, bins) {
  const counts = new Array(bins.count).fill(0);
  for (const x of values) {
    // The maximum lands exactly on the last bin's upper edge: count it there.
    const i = Math.min(Math.floor((x - bins.start) / bins.size), bins.count - 1);
    if (i >= 0 && x <= bins.start + bins.count * bins.size) counts[i]++;
  }
  const centres = counts.map((_, i) => bins.start + (i + 0.5) * bins.size);
  return {centres, counts};
}

/**
 * Median of the last `window` values at each position (fewer at the start),
 * to show slow drift over a practice session without note-to-note noise.
 */
export function rollingMedian(values, window) {
  const result = new Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const slice = values.slice(Math.max(0, i - window + 1), i + 1).sort((a, b) => a - b);
    const mid = slice.length >> 1;
    result[i] = slice.length % 2 ? slice[mid] : (slice[mid - 1] + slice[mid]) / 2;
  }
  return result;
}

/**
 * Note values for a tempo given in quarter-note beats per minute, with their
 * nominal length in ms. Used to mark where each note value should fall.
 */
export function beatMarkers(bpm) {
  if (!(bpm > 0)) return [];
  const quarter = 60000 / bpm;
  return [
    {label: "1/16", ms: quarter / 4},
    {label: "1/8 triplet", ms: quarter / 3},
    {label: "1/8", ms: quarter / 2},
    {label: "1/4 triplet", ms: (quarter * 2) / 3},
    {label: "1/4", ms: quarter},
    {label: "1/2", ms: quarter * 2},
    {label: "1/1", ms: quarter * 4},
  ];
}
