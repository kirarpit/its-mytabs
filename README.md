<div align="center" width="100%">
    <img src="./frontend/public/icon.png" width="112" alt="It's MyTabs" />
    <h1>It's MyTabs (Enhanced Fork)</h1>
    <p>
        Open-source, self-hosted guitar &amp; bass tab and classical sheet-music viewer/player.<br/>
        Forked from <a href="https://github.com/louislam/its-mytabs"><code>louislam/its-mytabs</code></a> with a compact studio UI, sample-accurate 60fps cursor sync, paginated 2-page book mode, classical guitar engraving polish, and an agentic score-import skill.
    </p>
</div>

<p align="center">
    <a href="https://github.com/kirarpit/its-mytabs"><img src="https://img.shields.io/github/last-commit/kirarpit/its-mytabs?style=flat" alt="Last commit" /></a>
    <a href="https://github.com/louislam/its-mytabs"><img src="https://img.shields.io/badge/upstream-louislam%2Fits--mytabs-blue?style=flat" alt="Upstream" /></a>
    <a href="https://github.com/kirarpit/its-mytabs/blob/master/LICENSE"><img src="https://img.shields.io/github/license/kirarpit/its-mytabs?style=flat" alt="License" /></a>
</p>

![2-Page Book Spread — Light Mode](./docs/screenshots/player-2page-light.png)

---

## What's Improved Over Upstream (`louislam/its-mytabs`)

This fork keeps full compatibility with upstream's backend, auth, data format, and zero-bloat Deno Docker build (no extra npm packages added) while focusing on **reading comfort, classical guitar notation, playback sync accuracy, and everyday practice ergonomics**.

| Area | Upstream (`louislam/its-mytabs`) | This Fork (`kirarpit/its-mytabs`) |
| --- | --- | --- |
| **UI & Workspace Density** | Bootstrap 5 chrome, taller headers & toolbar | Compact monochrome studio UI (`42px` top bar, single-line song header, `44px` transport dock), responsive down to `720px` with zero clipping, cohesive Light & Dark themes |
| **2-Page Book Spread** | Single scrolling column only | **Paginated 2-Page Book Mode** (`Pages 1–2 / N`) sized to viewport with zero vertical scroll, `‹ / ›` pager, `PageUp`/`PageDown`/`[`/`]` & **tablet touch-swipe** page turns, **automatic page turns during playback**, and full click-to-seek + drag-selection on both pages |
| **Resume Last Bar** | Always resets to bar 1 on reload | Automatically saves and restores your last played/seeked bar per tab across reloads (including opening the exact 2-Page spread), with `Home` to jump back to bar 1 |
| **Vector PDF / Print Export** | No print/PDF button | One-click **Print / PDF** export via vector SVG rendering with title/artist header and forced black-on-white ink (even from Dark Mode), plus clean `@media print` fallback |
| **Tablet / iPad Music Stand** | Standard web page | Installable **PWA** (`manifest.webmanifest` + Apple touch/standalone meta tags), safe-area dock insets, horizontal **touch-swipe page turns** in 2-Page mode, and larger coarse-pointer tap targets |
| **Inline AlphaTex Quick-Editor** | Re-upload entire file to tweak score | Live toggleable **AlphaTex** code drawer directly inside the player for `.tex` tabs with syntax pre-validation, instant **`Preview` (`⌘/Ctrl+Enter`)**, **`Save` (`⌘/Ctrl+S`)** back to server, **`Revert`**, and an inline fingering/barré cheat sheet |
| **Page Width Control** | Always stretches 100% viewport width | In-player **Width** control (`860` / **`1040` default** / `1280` / `Full`) so 5–6 bars per row keep crisp printed-sheet proportions on wide screens |
| **Audio ↔ Cursor Sync** | Synth cursor leads speaker output by ~200–350ms over HTTP (`ScriptProcessor` buffer + hardware latency); CSS transitions overshoot/flicker in Smooth mode | **60fps `AudioContext`-synced cursor** compensating WebAudio buffer + `baseLatency` + `outputLatency` (upstream fix opened in [PR #116](https://github.com/louislam/its-mytabs/pull/116)), exclusive flicker-free Smooth `rAF` interpolation, and `-150ms..+250ms` **Sync Offset** slider |
| **Speed & Volume Controls** | Text `%` input with 1000ms debounce; no master volume slider | **`- 100% +` Speed stepper** (`±5%`) + **Playback Speed popover** (slider `25–150%`, one-click presets `50%..125%`, custom `%`, Reset); **inline Master Volume slider + Mute (`M`)** persisted across reloads for Synth, Backing Track, Audio, and YouTube |
| **In-Player Display Inspector** | Most display options tucked into Settings page | Live floating **Display & Sync** popover right in the dock: Stave (`Score+Tab`/`Score`/`Tab`/`Horiz`), Bars/row (`Auto`, `3`–`6`), Page (`Single`/`2-Page`), Width, Spacing (`Tight`/`Normal`/`Wide`), Fingerings (`Score`/`Band`/`Off`), Full-Contrast Voices, Score Theme (`Light`/`Dark`), Cursor (`Snap`/`Smooth`), Sync Offset |
| **Zoom Control** | Browser zoom only | In-player **Zoom (`50%–150%`)** stepper in the dock + `-` / `=` shortcuts |
| **Classical Engraving Polish** | Default GP `f` stamped on every voice (staggered hanging `f`s); voice rests collide with noteheads/barrés; `Fingerings: Off` left inline fingerings visible | Auto-hides uniform untouched GP default `f` dynamics, surgically hides only colliding polyphonic spacer rests (preserving all clean inner/bass voice rests), and properly hides inline + band fingerings in `Off` mode |
| **Score Formats** | `.gp`, `.gpx`, `.gp3`, `.gp4`, `.gp5`, `.musicxml`, `.capx` | Adds **`.xml`**, **`.mxl`** (compressed MusicXML), and **`.tex`** (AlphaTex — ideal for clean editable fingerings, barrés, and string numbers) |
| **Agentic Score Import** | Manual file upload only | Checked-in **[`skills/mytabs-import`](./skills/mytabs-import/SKILL.md)** agent skill + zero-dep CLI ([`mytabs_cli.mjs`](./skills/mytabs-import/scripts/mytabs_cli.mjs)) for validating, cleaning GP files, uploading/replacing scores, and attaching YouTube recordings |
| **Regression Tests & Docker Build** | Base E2E tests; Docker build expected prebuilt `dist` | Multi-stage `Dockerfile` builds frontend directly from source; Playwright regression suite ([`audio-sync-cursor.spec.ts`](./frontend/e2e/audio-sync-cursor.spec.ts)) covering audio buffer continuity, flicker-free Smooth cursor, volume, speed, dock overflow, dynamics, and 2-page spread |

---

## Screenshots

### 2-Page Book Spread — Dark Mode
![2-Page Book Spread — Dark Mode](./docs/screenshots/player-2page-dark.png)

### Score + Tab (`1040px` Page Width) & Live Display / Sync Inspector
![Score + Tab with Display & Sync Popover](./docs/screenshots/player-scoretab-display.png)

### Quick Speed Presets & Master Volume Controls
![Dark Score+Tab with Playback Speed Popover](./docs/screenshots/player-dark-speed.png)

---

## Core Features (Inherited + Enhanced)

- Free and open source (MIT License)
- Guitar, classical guitar, and bass notation + tablature powered by [alphaTab](https://github.com/CoderLine/alphaTab)
- Sync tabs with local audio files (`.mp3`, `.ogg`, `.flac`) or YouTube videos, plus built-in MIDI Synth with per-track Mute/Solo/Volume
- Supports `.gp`, `.gpx`, `.gp3`, `.gp4`, `.gp5`, `.musicxml`, `.xml`, `.mxl`, `.tex` (AlphaTex), and `.capx`
- Drag-to-select practice ranges with start/end handles, looping, count-in, and metronome
- Shareable tab links and mobile-friendly responsive layout

---

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play / Pause |
| `←` / `→` | Step cursor to previous / next bar (auto-turns pages in 2-Page mode) |
| `↑` | Restart from highlighted range (or first bar with notes) |
| `S` | Play from first bar containing notes (`-2` bar lead-in) |
| `M` | Toggle Master Mute |
| `-` / `=` | Zoom out / Zoom in (`50%–150%`) |
| `Home` | Jump back to bar 1 (resets saved resume position) |
| `PageUp` / `PageDown` (or `[` / `]`) | Flip to previous / next spread in 2-Page mode (swipe left/right on tablet) |
| `⌘/Ctrl + Enter` / `⌘/Ctrl + S` | Live preview / Save inside the inline AlphaTex quick-editor |

---

## Installation (Build From Source with Docker Compose)

```bash
git clone https://github.com/kirarpit/its-mytabs.git
cd its-mytabs
```

Create a `docker-compose.yml` (or point `build:` at the cloned directory):

```yaml
services:
    app:
        build: .
        ports:
            - "47777:47777"
        volumes:
            - ./data:/app/data
        restart: unless-stopped
```

```bash
docker compose up -d --build
```

Open `http://localhost:47777` in your browser.

> **Tip:** YouTube embeds may require `localhost` or a domain/HTTPS depending on browser policies. Plain HTTP LAN access (`http://host:47777`) is fully supported for MIDI Synth playback with sample-accurate WebAudio cursor sync.

### Deno (Non-Docker)

Requirements: [Deno](https://deno.land/) 2.4.4+ and Git.

```bash
git clone https://github.com/kirarpit/its-mytabs.git
cd its-mytabs
deno task setup
deno task start
```

---

## Agentic Score Import Skill (`skills/mytabs-import`)

This repo includes a reusable agent skill ([`skills/mytabs-import/SKILL.md`](./skills/mytabs-import/SKILL.md)) and zero-dependency Node CLI ([`mytabs_cli.mjs`](./skills/mytabs-import/scripts/mytabs_cli.mjs)) to keep score discovery, PDF conversion, fingering/barré annotation, and validation cleanly decoupled from the web player:

```bash
# Convert a Guitar Pro / MusicXML score into clean editable AlphaTex
node skills/mytabs-import/scripts/mytabs_cli.mjs clean-gp input.gp draft.tex

# Validate syntax, bar durations, fingerings, barrés, and dynamics via alphaTab
node skills/mytabs-import/scripts/mytabs_cli.mjs validate score.tex

# List, upload, or replace tabs on your its-mytabs server
MYTABS_URL=http://localhost:47777 MYTABS_EMAIL=you@example.com MYTABS_PASSWORD=secret \
  node skills/mytabs-import/scripts/mytabs_cli.mjs upload score.tex \
  --title "Gran Vals" --artist "Francisco Tárrega"
```

---

## Environment Variables

```ini
# Server host (default: all interfaces)
MYTABS_HOST=

# Server port (default: 47777)
MYTABS_PORT=47777

# Launch browser automatically on startup (desktop only, default: true)
MYTABS_LAUNCH_BROWSER=true
```

---

## Development & Testing

```bash
# Install backend & frontend dependencies
deno install
cd frontend && npm install

# Build frontend
cd frontend && npm run build

# Start dev server
deno task dev
```

Playwright E2E tests live in [`frontend/e2e/`](./frontend/e2e/) (including [`audio-sync-cursor.spec.ts`](./frontend/e2e/audio-sync-cursor.spec.ts)).

---

## Credits & Special Thanks

- **[It's MyTabs](https://github.com/louislam/its-mytabs)** by [Louis Lam](https://github.com/louislam) — the original open-source project this fork is built on
- **[alphaTab](https://github.com/CoderLine/alphaTab)** by [Daniel Kuschny](https://github.com/Danielku15) — the sheet music, tablature, and synthesizer engine
