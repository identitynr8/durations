import {test} from "node:test";
import assert from "node:assert/strict";

import {
  MIN_VALUES_FOR_OUTLIERS,
  MidiDataLogger,
  NO_OUTLIER_LIMIT,
  beatMarkers,
  filterOutliers,
  histogramBins,
  histogramCounts,
  rollingMedian,
  summarize,
} from "../web/logic.js";

// Deterministic pseudo-random numbers, so the tests don't flake.
function random(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

function normal(rand, mean, std) {
  const u = 1 - rand();
  const v = rand();
  return mean + std * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function samples(seed, count, mean, std) {
  const rand = random(seed);
  return Array.from({length: count}, () => normal(rand, mean, std));
}

const countHidden = (values, k) => values.length - filterOutliers(values, k).length;

test("records the time between note on and note off", () => {
  const logger = new MidiDataLogger();
  logger.noteOn(1, 60, 1000, 80);
  assert.equal(logger.noteOff(1, 60, 1250), true);
  assert.deepEqual(logger.durations, [250]);
});

test("ignores note off without a matching note on", () => {
  const logger = new MidiDataLogger();
  assert.equal(logger.noteOff(1, 60, 1000), false);
  assert.deepEqual(logger.durations, []);
});

test("tracks the same note on different channels separately", () => {
  const logger = new MidiDataLogger();
  logger.noteOn(1, 60, 1000);
  logger.noteOn(2, 60, 1100);
  logger.noteOff(1, 60, 1500);
  logger.noteOff(2, 60, 1400);
  assert.deepEqual(logger.durations, [500, 300]);
});

test("records velocities of every note, including chord notes", () => {
  const logger = new MidiDataLogger();
  logger.noteOn(1, 60, 1000, 64);
  logger.noteOn(1, 64, 1005, 90);
  assert.deepEqual(logger.velocities, [64, 90]);
});

test("keeps only the most recent notes", () => {
  const logger = new MidiDataLogger(3);
  for (let i = 0; i < 5; i++) {
    logger.noteOn(1, 60, i * 1000, 10 + i);
    logger.noteOff(1, 60, i * 1000 + 100 + i);
  }
  assert.deepEqual(logger.durations, [102, 103, 104]);
  assert.deepEqual(logger.velocities, [12, 13, 14]);

  logger.setLimit("2");
  assert.deepEqual(logger.durations, [103, 104]);
});

test("resetPending forgets held notes", () => {
  const logger = new MidiDataLogger();
  logger.noteOn(1, 60, 1000);
  logger.resetPending();
  assert.equal(logger.noteOff(1, 60, 1200), false);
});

test("clear removes everything", () => {
  const logger = new MidiDataLogger();
  logger.noteOn(1, 60, 1000, 70);
  logger.noteOff(1, 60, 1200);
  logger.noteOn(1, 62, 1500, 70);
  logger.clear();
  assert.deepEqual(logger.durations, []);
  assert.deepEqual(logger.velocities, []);
  assert.equal(logger.noteOff(1, 62, 1700), false);
});

test("filterOutliers hides a single outlier even among few notes", () => {
  const values = [...samples(1, 10, 200, 15), 3000];
  for (const k of [6, 5, 4]) {
    assert.equal(countHidden(values, k), 1, `k=${k}`);
  }
});

test("filterOutliers hides a few outliers among many notes", () => {
  const values = [...samples(2, 1000, 200, 15), 3000, 3000, 3000];
  assert.equal(countHidden(values, 6), 3);
});

test("filterOutliers keeps a second peak of longer note values", () => {
  const values = [...samples(3, 800, 150, 10), ...samples(4, 200, 600, 30)];
  for (const k of [6, 5, 4]) {
    assert.equal(countHidden(values, k), 0, `k=${k}`);
  }
});

test("filterOutliers does nothing below the minimum number of notes", () => {
  const values = [200, 210, 205, 5000].slice(0, MIN_VALUES_FOR_OUTLIERS - 1);
  assert.deepEqual(filterOutliers(values, 4), values);
});

test("filterOutliers does nothing when switched off or values are equal", () => {
  const values = [...samples(5, 20, 200, 15), 3000];
  assert.equal(filterOutliers(values, NO_OUTLIER_LIMIT), values);
  const same = Array(20).fill(100);
  assert.deepEqual(filterOutliers(same, 4), same);
});

test("summarize computes median, mean, deviation and variation", () => {
  assert.deepEqual(summarize([]), {count: 0});
  const s = summarize([100, 200, 300, 400]);
  assert.equal(s.count, 4);
  assert.equal(s.median, 250);
  assert.equal(s.mean, 250);
  assert.ok(Math.abs(s.std - Math.sqrt(12500)) < 1e-9);
  assert.ok(Math.abs(s.cv - Math.sqrt(12500) / 250) < 1e-9);
  assert.equal(summarize([5, 1, 3]).median, 3);
});

test("histogramBins and histogramCounts count every value once", () => {
  const values = [100, 300, 200, 250, 100];
  const bins = histogramBins(values, 200);
  assert.equal(bins.count, 200);
  assert.equal(bins.size, 1);
  const {centres, counts} = histogramCounts(values, bins);
  assert.equal(counts.reduce((a, b) => a + b), values.length);
  assert.equal(counts[0], 2); // both 100s
  assert.equal(counts[199], 1); // the maximum, 300, goes in the last bin
  assert.equal(centres[0], 100.5);
});

test("histogramBins puts identical values in one bin", () => {
  const bins = histogramBins([150, 150], 200);
  assert.equal(bins.count, 1);
  const {centres, counts} = histogramCounts([150, 150], bins);
  assert.deepEqual(counts, [2]);
  assert.deepEqual(centres, [150]);
});

test("histogramCounts ignores values outside the bins", () => {
  const bins = histogramBins([100, 200], 10);
  assert.deepEqual(histogramCounts([50, 5000], bins).counts, new Array(10).fill(0));
});

test("rollingMedian uses the last values at each position", () => {
  assert.deepEqual(rollingMedian([], 3), []);
  assert.deepEqual(rollingMedian([10, 30, 20, 100, 40], 3), [10, 20, 20, 30, 40]);
});

test("beatMarkers gives note lengths for a tempo", () => {
  assert.deepEqual(beatMarkers(NaN), []);
  assert.deepEqual(beatMarkers(0), []);
  const markers = Object.fromEntries(beatMarkers(120).map(m => [m.label, m.ms]));
  assert.equal(markers["1/4"], 500);
  assert.equal(markers["1/8"], 250);
  assert.equal(markers["1/16"], 125);
  assert.equal(markers["1/2"], 1000);
  assert.ok(Math.abs(markers["1/8 triplet"] - 500 / 3) < 1e-9);
});
