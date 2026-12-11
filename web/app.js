import {
  MidiDataLogger,
  beatMarkers,
  filterOutliers,
  histogramBins,
  histogramCounts,
  rollingMedian,
  summarize,
} from "./logic.js";
import {Metronome} from "./metronome.js";

const NUM_BINS = 200;
// The timeline shows only the most recent values, so it stays quick to draw.
const TIMELINE_POINTS = 500;
const ROLLING_MEDIAN_WINDOW = 25;
const DEFAULT_METRONOME_BPM = 100;
const SETTINGS_KEY = "durations.settings";

const AXIS_TITLE = "Note duration (ms)";

const COLORS = {
  values: "#4c74af",
  latest: "#4caf6b",
  trend: "#e0803a",
  velocity: "#af8a4c",
};

const $ = id => document.getElementById(id);

const plotElement = $("histogram-plot");
const overlayElement = $("histogram-overlay");
const overlayMessage = $("histogram-overlay-message");
const velocityPlotElement = $("velocity-plot");
const velocitySummary = $("velocity-summary");
const statusBadge = $("connection-status");
const deviceSelector = $("device-selector");
const viewSelector = $("view-selector");
const channelSelector = $("channel-selector");
const limitSelector = $("limit-selector");
const limitDurationsSelector = $("limit-durations-selector");
const bpmInput = $("bpm-input");
const clearButton = $("clear-button");
const metronomeButton = $("metronome-button");
const stats = {
  count: $("stat-count"),
  median: $("stat-median"),
  mean: $("stat-mean"),
  std: $("stat-std"),
  cv: $("stat-cv"),
};

// ---------------------------------------------------------------------------
// Settings, remembered between visits

const SETTINGS_ELEMENTS = {
  view: viewSelector,
  outliers: limitDurationsSelector,
  channel: channelSelector,
  limit: limitSelector,
  bpm: bpmInput,
};

function loadSettings() {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {};
  } catch {
    return {};
  }
}

function saveSettings() {
  const settings = {device: deviceSelector.value || savedSettings.device};
  for (const [key, element] of Object.entries(SETTINGS_ELEMENTS)) {
    settings[key] = element.value;
  }
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Storage can be unavailable (e.g. blocked); settings then just aren't kept.
  }
}

const savedSettings = loadSettings();
for (const [key, element] of Object.entries(SETTINGS_ELEMENTS)) {
  const value = savedSettings[key];
  if (typeof value !== "string") continue;
  // Only restore values the control still offers.
  if (element.tagName === "SELECT" && ![...element.options].some(o => o.value === value)) continue;
  element.value = value;
}

const logger = new MidiDataLogger(parseInt(limitSelector.value, 10));

let currentInput = null;
let currentListeners = [];
let midiError = null;

const DEFAULT_OVERLAY_MESSAGE = overlayMessage.textContent;

// ---------------------------------------------------------------------------
// Charts

function themeColors() {
  const style = getComputedStyle(document.body);
  const read = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
  return {
    text: read("--pico-color", "#373c44"),
    muted: read("--pico-muted-color", "#646b79"),
    grid: read("--pico-muted-border-color", "#e7eaf0"),
  };
}

function baseLayout(colors, xTitle, yTitle) {
  return {
    paper_bgcolor: "rgba(0,0,0,0)",
    plot_bgcolor: "rgba(0,0,0,0)",
    font: {color: colors.text},
    xaxis: {title: {text: xTitle}, gridcolor: colors.grid, zerolinecolor: colors.grid},
    yaxis: {title: {text: yTitle}, gridcolor: colors.grid, zerolinecolor: colors.grid},
    showlegend: false,
    barmode: "overlay",
    bargap: 0,
    margin: {t: 30, r: 20, b: 50, l: 60},
  };
}

const PLOT_CONFIG = {editable: false, staticPlot: true, responsive: true};

/**
 * Lines (with labels) where each note value falls at the chosen tempo.
 * Only markers near the data are drawn, so they don't stretch the axis.
 * `axis` is the axis the values are on: "x" for the histogram, "y" for the
 * timeline.
 */
function tempoMarkers(bpm, min, max, axis, colors) {
  const span = Math.max(max - min, 0.2 * max);
  const markers = beatMarkers(bpm).filter(m => m.ms >= min - 0.2 * span && m.ms <= max + 0.2 * span);
  const vertical = axis === "x";
  return {
    shapes: markers.map(m => ({
      type: "line",
      xref: vertical ? "x" : "paper",
      yref: vertical ? "paper" : "y",
      x0: vertical ? m.ms : 0,
      x1: vertical ? m.ms : 1,
      y0: vertical ? 0 : m.ms,
      y1: vertical ? 1 : m.ms,
      line: {color: colors.muted, width: 1, dash: "dot"},
    })),
    annotations: markers.map(m => ({
      xref: vertical ? "x" : "paper",
      yref: vertical ? "paper" : "y",
      x: vertical ? m.ms : 1,
      y: vertical ? 1 : m.ms,
      xanchor: vertical ? "center" : "right",
      yanchor: "bottom",
      text: m.label,
      showarrow: false,
      font: {color: colors.muted, size: 11},
    })),
  };
}

function drawHistogram(shown, latest, bpm, colors) {
  // The bars are counted here rather than by Plotly, which lets the page use
  // Plotly's small "basic" bundle. The latest value's bar uses the same bins,
  // so it lines up exactly with the main histogram.
  const bins = histogramBins(shown, NUM_BINS);
  const {centres, counts} = histogramCounts(shown, bins);

  const traces = [{
    x: centres,
    y: counts,
    width: bins.size,
    type: "bar",
    marker: {color: COLORS.values},
  }];

  // The latest value is only highlighted when it is shown, i.e. it was not
  // hidden as an outlier.
  if (latest !== undefined && latest >= bins.min && latest <= bins.max) {
    const latestBin = histogramCounts([latest], bins);
    const i = latestBin.counts.indexOf(1);
    traces.push({
      x: [latestBin.centres[i]],
      y: [1],
      width: bins.size,
      type: "bar",
      marker: {color: COLORS.latest},
    });
  }

  const layout = baseLayout(colors, AXIS_TITLE, "Count");
  Object.assign(layout, tempoMarkers(bpm, bins.min, bins.max, "x", colors));

  // Plotly.react updates the existing plot instead of rebuilding it.
  Plotly.react(plotElement, traces, layout, PLOT_CONFIG);
}

function drawTimeline(shown, latest, bpm, colors) {
  const recent = shown.slice(-TIMELINE_POINTS);
  const first = shown.length - recent.length + 1;
  const xs = recent.map((_, i) => first + i);
  // Compute the rolling median with enough earlier values that the first
  // shown point already has a full window.
  const trend = rollingMedian(shown.slice(-(TIMELINE_POINTS + ROLLING_MEDIAN_WINDOW - 1)), ROLLING_MEDIAN_WINDOW)
    .slice(-recent.length);

  const traces = [
    {x: xs, y: recent, type: "scatter", mode: "markers", marker: {color: COLORS.values, size: 5, opacity: 0.7}},
    {x: xs, y: trend, type: "scatter", mode: "lines", line: {color: COLORS.trend, width: 2}},
  ];
  if (recent.length > 0 && recent[recent.length - 1] === latest) {
    traces.push({
      x: [xs[xs.length - 1]],
      y: [latest],
      type: "scatter",
      mode: "markers",
      marker: {color: COLORS.latest, size: 10},
    });
  }

  const layout = baseLayout(colors, "Order played (notes, most recent on the right)", AXIS_TITLE);
  layout.yaxis.rangemode = "tozero";
  Object.assign(layout, tempoMarkers(bpm, Math.min(...recent), Math.max(...recent), "y", colors));

  Plotly.react(plotElement, traces, layout, PLOT_CONFIG);
}

function drawVelocities(velocities, colors) {
  if (velocities.length === 0) {
    Plotly.purge(velocityPlotElement);
    velocitySummary.textContent = "Play some notes to see how hard you press the keys.";
    return;
  }

  const {centres, counts} = histogramCounts(velocities, {start: 0, size: 1, count: 128});
  const trace = {x: centres, y: counts, width: 1, type: "bar", marker: {color: COLORS.velocity}};
  const layout = baseLayout(colors, "Velocity (0–127)", "Count");
  layout.xaxis.range = [0, 128];

  Plotly.react(velocityPlotElement, [trace], layout, PLOT_CONFIG);

  const s = summarize(velocities);
  velocitySummary.textContent =
    `Median ${formatNumber(s.median)}, standard deviation ${formatNumber(s.std, 1)} (${s.count} notes)`;
}

function formatNumber(x, digits = 0) {
  return x === undefined || Number.isNaN(x) ? "–" : x.toFixed(digits);
}

function updateStats(values, total) {
  const s = summarize(values);
  stats.count.textContent = s.count === total ? `${total}` : `${s.count} of ${total}`;
  stats.median.textContent = s.count ? `${formatNumber(s.median)} ms` : "–";
  stats.mean.textContent = s.count ? `${formatNumber(s.mean)} ms` : "–";
  stats.std.textContent = s.count ? `${formatNumber(s.std)} ms` : "–";
  stats.cv.textContent = s.cv !== undefined ? `${formatNumber(s.cv * 100, 1)} %` : "–";
}

let redrawPending = false;

// Redraw at most once per animation frame, so fast playing doesn't trigger a
// full recomputation and redraw for every single note.
function updateCharts() {
  if (redrawPending) return;
  redrawPending = true;
  requestAnimationFrame(() => {
    redrawPending = false;
    const all = logger.durations;
    const shown = filterOutliers(all, parseInt(limitDurationsSelector.value, 10));
    const latest = all[all.length - 1];
    const bpm = parseFloat(bpmInput.value);
    const colors = themeColors();

    overlayMessage.textContent = midiError || DEFAULT_OVERLAY_MESSAGE;
    overlayElement.style.display = shown.length > 0 && !midiError ? "none" : "flex";

    if (shown.length === 0) {
      Plotly.purge(plotElement);
    } else if (viewSelector.value === "timeline") {
      drawTimeline(shown, latest, bpm, colors);
    } else {
      drawHistogram(shown, latest, bpm, colors);
    }
    updateStats(shown, all.length);
    drawVelocities(logger.velocities, colors);
  });
}

// ---------------------------------------------------------------------------
// MIDI

function setStatus(text, connected, title = "") {
  statusBadge.textContent = text;
  statusBadge.title = title;
  statusBadge.className = `status-badge ${connected ? "status-connected" : "status-disconnected"}`;
}

function showMidiError(status, message) {
  midiError = message;
  setStatus(status, false);
  deviceSelector.disabled = true;
  updateCharts();
}

function deviceLabel(input) {
  return [input.manufacturer, input.name].filter(Boolean).join(" ") || "MIDI input";
}

function updateDeviceList() {
  // Prefer the device chosen now, else the one chosen on a previous visit.
  const preferredId = deviceSelector.value || savedSettings.device;
  deviceSelector.innerHTML = "";

  if (WebMidi.inputs.length < 1) {
    const opt = document.createElement("option");
    opt.text = "No devices detected";
    opt.value = "";
    deviceSelector.add(opt);
  } else {
    for (const input of WebMidi.inputs) {
      const opt = document.createElement("option");
      opt.text = deviceLabel(input);
      opt.value = input.id;
      deviceSelector.add(opt);
    }
    // Devices are matched by ID because their position in the list can change.
    deviceSelector.value = WebMidi.getInputById(preferredId) ? preferredId : WebMidi.inputs[0].id;
  }

  // Only re-attach when the selected device actually changed, so held notes
  // aren't forgotten every time some other device is plugged in.
  if (deviceSelector.value !== (currentInput?.id ?? "")) {
    setupListeners();
  } else {
    updateStatus();
  }
}

function updateStatus() {
  if (WebMidi.inputs.length < 1) {
    setStatus("No devices", false);
  } else if (currentInput && currentInput.state === "connected") {
    setStatus("Connected", true, deviceLabel(currentInput));
  } else {
    setStatus("Disconnected", false);
  }
}

function removeListeners() {
  for (const listener of currentListeners) {
    listener.remove();
  }
  currentListeners = [];
}

function setupListeners() {
  removeListeners();
  logger.resetPending();

  currentInput = WebMidi.getInputById(deviceSelector.value) || null;
  updateStatus();
  if (!currentInput) return;

  const channelValue = channelSelector.value;
  const target = channelValue === "all" ? currentInput : currentInput.channels[parseInt(channelValue, 10)];

  // Times are read when the event arrives rather than taken from the event's
  // own timestamp (e.timestamp): some browsers or drivers stamp an event with
  // the time of the previous one, so a 1-second note played after 10 seconds
  // of silence measured as 10 seconds. Redraws are limited to one per frame,
  // so handlers run promptly.
  //
  // WebMidi.js already reports "note on" with velocity 0 as "note off".
  const onNoteOn = e => {
    if (!listening) return;
    logger.noteOn(e.message.channel, e.note.number, performance.now(), e.note.rawAttack);
    updateCharts();
  };

  const onNoteOff = e => {
    if (!listening) return;
    if (logger.noteOff(e.message.channel, e.note.number, performance.now())) {
      updateCharts();
    }
  };

  // addListener returns one listener, or one per channel when listening on a
  // whole input.
  currentListeners = [
    target.addListener("noteon", onNoteOn),
    target.addListener("noteoff", onNoteOff),
  ].flat();
}

function onEnabled() {
  updateDeviceList();

  // Listen for device connections/disconnections
  WebMidi.addListener("connected", updateDeviceList);
  WebMidi.addListener("disconnected", updateDeviceList);

  deviceSelector.addEventListener("change", () => {
    setupListeners();
    saveSettings();
  });
  channelSelector.addEventListener("change", setupListeners);
}

// ---------------------------------------------------------------------------
// Background tabs
//
// While the page is in a background tab, Chrome holds MIDI messages back and
// delivers them all at once when the page is shown again, so every note would
// measure about 0 ms. Notes are therefore ignored from the moment the page is
// hidden until shortly after it is shown again, which also drops that burst
// of held-back messages. `listening` is only turned back on by the
// "visible" event, so the burst is ignored even if it arrives before it.

const IGNORE_AFTER_SHOWN_MS = 500;

let listening = document.visibilityState === "visible";
let resumeTimer = null;

document.addEventListener("visibilitychange", () => {
  clearTimeout(resumeTimer);
  listening = false;
  logger.resetPending();
  if (document.visibilityState === "visible") {
    resumeTimer = setTimeout(() => {
      logger.resetPending();
      listening = true;
    }, IGNORE_AFTER_SHOWN_MS);
  }
});

// ---------------------------------------------------------------------------
// Metronome

const metronome = new Metronome(() => parseFloat(bpmInput.value));

function updateMetronomeButton() {
  metronomeButton.setAttribute("aria-pressed", String(metronome.running));
  metronomeButton.classList.toggle("outline", !metronome.running);
  metronomeButton.textContent = metronome.running ? "Stop metronome" : "Metronome";
}

metronomeButton.addEventListener("click", () => {
  if (metronome.running) {
    metronome.stop();
  } else {
    if (!(parseFloat(bpmInput.value) > 0)) {
      bpmInput.value = DEFAULT_METRONOME_BPM;
      saveSettings();
      updateCharts();
    }
    metronome.start();
  }
  updateMetronomeButton();
});

// ---------------------------------------------------------------------------
// Keep the screen on while the page is open, so a tablet on the music stand
// doesn't dim or lock during practice. The browser releases the lock when the
// page is hidden, so it is requested again when the page becomes visible.

let wakeLock = null;

async function keepScreenOn() {
  if (!("wakeLock" in navigator) || wakeLock || document.visibilityState !== "visible") return;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener("release", () => {
      wakeLock = null;
    });
  } catch {
    // Not allowed right now (e.g. battery saver); the screen just may dim.
  }
}

document.addEventListener("visibilitychange", keepScreenOn);
keepScreenOn();

// ---------------------------------------------------------------------------
// Settings controls

limitSelector.addEventListener("change", () => {
  logger.setLimit(limitSelector.value);
  updateCharts();
});

for (const element of [limitDurationsSelector, viewSelector]) {
  element.addEventListener("change", updateCharts);
}
bpmInput.addEventListener("input", updateCharts);

for (const element of Object.values(SETTINGS_ELEMENTS)) {
  element.addEventListener("change", saveSettings);
}

clearButton.addEventListener("click", () => {
  logger.clear();
  updateCharts();
});

// Redraw the charts in the new colours when the system theme changes.
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", updateCharts);

// ---------------------------------------------------------------------------
// Start

// The service worker makes the page load offline and always fetch the newest
// version when online.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {
    // Not essential: the page works without it.
  });
}

if (!navigator.requestMIDIAccess) {
  showMidiError(
    "Not supported",
    "This browser doesn't support Web MIDI. Please open the page in Chrome (also on Android), Edge, Firefox or Opera.",
  );
} else {
  WebMidi
    .enable()
    .then(onEnabled)
    .catch(err => {
      showMidiError(
        "MIDI blocked",
        `The browser didn't allow access to MIDI devices (${err.message || err}). ` +
        "Allow MIDI access for this site in the browser's site settings, then reload the page.",
      );
    });
}

updateMetronomeButton();
updateCharts();
