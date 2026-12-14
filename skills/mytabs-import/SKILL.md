---
name: mytabs-import
description: >
  Agentic workflow to find, convert (from PDF, song name, URL, MusicXML, Guitar Pro,
  or audio), clean, annotate with classical guitar fingerings/barrés/string numbers,
  validate, and upload playable scores into an its-mytabs instance.
---

# `mytabs-import` — Agentic Score Finder, Converter & Uploader

Use this skill whenever the user asks to **import, find, transcribe, convert, or clean up a piece of music** (from a song name, PDF URL/file, Guitar Pro/MusicXML link, or YouTube/audio recording) and publish it to `its-mytabs`.

## Core Philosophy

Keep `its-mytabs` focused on fast rendering & playback. All research, PDF reading, OMR, audio verification, fingering annotation, and QA happen here in the agent workflow, producing a clean standard score file (`.tex` AlphaTex, `.xml`/`.mxl` MusicXML, or `.gp`/`.gpx`/`.gp5`) pushed via the `its-mytabs` REST API.

---

## Step-by-Step Workflow

### 1. Choose the Best Source Strategy (Priority Order)

1. **Direct digital score (highest accuracy)**
   - If given a **song title / composer**, search first for clean open digital scores:
     - **Mutopia Project** (`.ly` / MIDI / PDF — classical guitar goldmine)
     - **IMSLP** (public domain editions + typeset MusicXML/LilyPond)
     - **Guitar Pro / MusicXML** repositories or existing tabs already in the user's `its-mytabs` library (`mytabs_cli.mjs list`).
   - Prefer **AlphaTex (`.tex`)** or **MusicXML (`.xml` / `.mxl`)** when you need to edit or inject fingerings, barrés, and string numbers — they are plain text, diffable, and natively rendered by `alphaTab 1.8.4`.

2. **PDF Sheet Music → Clean Fingered AlphaTex / MusicXML**
   - When given a **PDF URL or file** (e.g., Classical Guitar Shed, IMSLP, personal method books):
     1. Download the PDF and inspect **every page visually** (read the PDF directly or render pages to high-res PNGs).
     2. Check if a base GP/MusicXML score for the same arrangement already exists — if so, convert it to AlphaTex with `mytabs_cli.mjs clean-gp <in> <out.tex>` and reconcile bar-by-bar against the PDF screenshots!
     3. If no base digital score exists:
        - Run OMR if installed (`audiveris`, `homr`, `oemer`) to generate draft MusicXML, **OR** transcribe directly into AlphaTex bar-by-bar (especially reliable when the PDF includes TAB + Standard Notation).
        - **Always perform Vision QA**: read the PDF pages carefully and inject every **left-hand fingering (`1–4`)**, **right-hand fingering (`p i m a`)**, **circled string number (`①–⑥`)**, **barré bracket (`II`, `IV`, `V`, `VII`, `IX`, `X`)**, **harmonic**, **fermata**, **repeat/volta**, and **expression marking** (`ritard.`, `a tempo`, `marc.`, `cresc.`, `D.S. al Fine`) — OMR engines routinely drop these.

3. **Audio / YouTube Fallback (or Cross-Check)**
   - When no sheet music exists or rhythm/tempo is ambiguous:
     - Fetch/listen to a reference recording (or extract pitch/onsets with `basic-pitch` / `demucs` if available).
     - Optionally attach the reference YouTube recording to the uploaded tab via `mytabs_cli.mjs add-youtube <id> <url>` so the user can practice against the real performance.

---

## Critical AlphaTab 1.8.4 Engraving Rules (Do NOT Skip!)

These rules prevent the most common classical guitar rendering bugs in `its-mytabs`:

1. **Left-hand fingering index offset in AlphaTex (`lf`)**:
   - AlphaTex `lf` uses 1–5 piano numbering mapped onto guitar fingers:
     - `lf 1` → `t` (Thumb)
     - **`lf 2` → `1` (Index finger)**
     - **`lf 3` → `2` (Middle finger)**
     - **`lf 4` → `3` (Ring finger)**
     - **`lf 5` → `4` (Pinky)**
   - Right-hand fingerings (`rf`): `rf 1` = `p`, `rf 2` = `i`, `rf 3` = `m`, `rf 4` = `a`, `rf 5` = `c`.
2. **String numbers (`①–⑥`)**: Add `string` inside note braces (e.g. `7.2{string lf 5}`).
3. **Barré brackets (`II-----┐`)**: Add `barre (FRET full)` or `barre (FRET half)` inside beat braces (e.g. `4.1{lf 4}.2{d barre (2 full)}`).
4. **No hanging `f`s**: Guitar Pro puts default `DynamicValue.F` on every voice independently, causing staggered floating `f`s on polyphonic guitar scores. Always include `\hideDynamics` in AlphaTex unless the piece has genuine dynamic changes (`p`, `mp`, `mf`, `f`, `ff`).
5. **No floating rests on pickup / tacit bars**: Leave secondary voices empty (`|`) on pickup (`\ac`) or single-voice bars instead of writing `r.4`.
6. **No clef-crossing slurs**: Use **shift slide (`ss`)** instead of legato slide (`sl`) when sliding across a barline / system break.
7. **Track header cleanliness**: For solo guitar pieces, keep the short track name empty (`\track "Classical Guitar"` with no rotated short label) so the left margin stays clean.
8. **Natural harmonics**: Use `{nh}` on the harmonic fret (e.g., `7.5{nh string lf 4}`) with `{txt "arm. VII"}`.

---

## CLI Helper (`scripts/mytabs_cli.mjs`)

Set `MYTABS_URL`, `MYTABS_EMAIL`, and `MYTABS_PASSWORD` in your environment (or `/opt/data/.env`).

```bash
# 1. Convert an existing GP/MusicXML file into clean editable AlphaTex
node skills/mytabs-import/scripts/mytabs_cli.mjs clean-gp input.gp draft.tex

# 2. Validate syntax, bar durations, fingerings, barrés, and dynamics
node skills/mytabs-import/scripts/mytabs_cli.mjs validate score.tex

# 3. List existing tabs in its-mytabs
node skills/mytabs-import/scripts/mytabs_cli.mjs list

# 4. Upload a brand-new tab
node skills/mytabs-import/scripts/mytabs_cli.mjs upload score.tex \
  --title "Gran Vals (Classical Guitar Shed)" \
  --artist "Francisco Tárrega"

# 5. Or replace an existing tab in-place (keeps ID, favorites, audio/YouTube sync)
node skills/mytabs-import/scripts/mytabs_cli.mjs replace 3 score.tex

# 6. Optionally attach a reference YouTube video
node skills/mytabs-import/scripts/mytabs_cli.mjs add-youtube 3 "https://youtu.be/VIDEO_ID"
```

---

## Required E2E Verification Before Reporting Done

Never hand off a score blindly! Always verify:
1. **`validate` passes** with `ok: true` and `durationWarnings: []`.
2. **Visual inspection**: Open the uploaded `/tab/<id>` in headless Chromium, switch to **Score** and **Score+Tab** modes (Light & Dark), screenshot the rendered pages, and compare against the source PDF/reference to verify:
   - Zero hanging `f`s, zero floating stray rests, zero clef-crossing slurs.
   - Left-hand fingerings (`1–4`), barré brackets (`II`, `VII`, ...), string numbers (`①–⑥`), and expressions render cleanly and toggle properly with Display → `Fingerings` (`Score` / `Band` / `Off`).
3. **Playback & sync check**: Press Play in headless Chromium, confirm non-zero continuous WebAudio output (`badAudio === 0`) and smooth cursor motion (`0` backward jumps / `0` console errors).
