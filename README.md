# durations

Real-time visualizer of notes duration from your MIDI controller.

## How to use

1. **Connect your MIDI controller**: Plug in your MIDI device to your computer.
2. **Open the site** (index.html) in a browser that supports WebMIDI.
3. **Select your device**: Choose your MIDI controller from the dropdown menu.
4. **Play**: Start playing your instrument. The histogram will update in real-time, showing the duration of each note you play.

## Features

- **Real-time histogram** of how long you hold each note, with the latest note highlighted.
- **Timeline**: the last 500 values in the order you played them, with a rolling median line, to show drift or tiring during a session.
- **Tempo markers**: enter a tempo in the settings to mark where 1/16, 1/8, 1/4 and other note values should fall.
- **Metronome**: clicks on every quarter note at that tempo, accenting the first beat of each 4/4 bar.
- **Summary numbers**: note count, mean, standard deviation and variation (standard deviation / mean) of what the histogram shows.
- **Velocity histogram**: how evenly hard you press the keys.
- **Outlier hiding**: optionally hide unusually long values, such as a note held during a pause.
- **Adjustable history**: keep the last 500, 1000, 10,000 or 100,000 notes.
- **Channel selection**: listen to one MIDI channel or all of them.
- **Light and dark theme**, following your system setting.
- **Made for practice on a tablet**: settings are remembered between visits, the screen is kept on while the page is open, and the page can be installed to the home screen and works offline after the first visit.
- Notes played while the page is in a background tab aren't counted: the browser holds MIDI messages back until the page is shown again, so their timing is lost.

## Technical Details

- Powered by [WebMidi.js](https://webmidijs.org/) for MIDI integration.
- Uses [Plotly.js](https://plotly.com/javascript/) for high-performance data visualization.
- Built with [Pico CSS](https://picocss.com/) for a clean, minimal interface.

## Development

The page is plain HTML and JavaScript with no build step: serve the `web/`
directory with any static file server (for example `python3 -m http.server -d web`)
and open it in the browser. `web/logic.js` holds the data handling and
statistics, `web/metronome.js` the metronome, and `web/app.js` the page, MIDI
and chart code.

`web/sw.js` is a service worker: it caches the page and its libraries for
offline use, and always checks the page's own files with the server when
online, so a new version shows up right after it is deployed. Add any new page
file to its `PAGE_FILES` list and bump `CACHE`.

Run the unit tests for `web/logic.js` with Node.js 20 or later:

```sh
npm test
```

## Deployment

The site is static and is served by GitHub Pages. Every push to `main` runs
`.github/workflows/pages.yml`, which runs the tests and then publishes the
`web/` directory. Pull requests only run the tests.

One-time setup: in the repository's **Settings → Pages**, set **Source** to
**GitHub Actions**. The site is then served at
https://identitynr8.github.io/durations/
