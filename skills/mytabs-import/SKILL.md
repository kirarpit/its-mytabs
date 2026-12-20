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
   - When given a **PDF URL or file** (e.g., Classical Guitar Shed, IMSLP, RCM books, personal method books):
     1. **Never transcribe directly from a full-page photo or tiny page thumbnail!** Always extract the full-resolution image (via `pypdf` / `pdftoppm`), rotate upright if sideways, and **crop into zoomed per-system (or 2–3 bar) strips** with `PIL` so every ledger line, accidental, tie, and fingering is unmistakable.
     2. Check if a base GP/MusicXML score for the same arrangement already exists — if so, convert it to AlphaTex with `mytabs_cli.mjs clean-gp <in> <out.tex>` and reconcile bar-by-bar against the zoomed system crops.
     3. If transcribing directly into AlphaTex bar-by-bar:
        - **Verify every bass ledger line explicitly** against standard guitar treble clef (sounds 1 octave lower than written):
          - Space below 1st staff line = **D4** (`0.4`)
          - 1st ledger line below = **C4** (`3.5`) / **C♯4** (`4.5`)
          - Space below 1st ledger line = **B3** (`2.5`)
          - 2nd ledger line below = **A3** (`0.5`) / **A♯3** (`1.5`)
          - Space below 2nd ledger line = **G3** (`3.6`) / **G♯3** (`4.6`)
          - 3rd ledger line below = **F3** (`1.6`) / **F♯3** (`2.6`)
          - Space below 3rd ledger line = **E3** (`0.6`, open 6th string — the #1 most misread note when reading unzoomed scans!)
        - **Harmonic sanity check**: Read the resulting bass + melody chord progression bar by bar (`I – ii – V6 – I – vi...`). If a bass note produces an unexplained clash (e.g., G3 under an E-minor arpeggio), immediately zoom 4× on that bar's ledger lines and re-count them.
        - **Include all editorial markings**: Inject every **left-hand fingering (`1–4`)**, **right-hand fingering (`p i m a`)**, **circled string number (`①–⑥`)**, **barré bracket (`II`, `IV`, `V`, `VII`, `IX`, `X`)**, **harmonic**, **explicit accidental (`{acc ForceSharp}` / `{acc ForceNatural}`)**, **fermata**, **repeat/volta**, **layout (`\systemsLayout`)**, and **expression marking** (`ritard.`, `a tempo`, `marc.`, `cresc.`, `D.S. al Fine`).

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
   - **Right-hand fingerings (`rf`)**: ALWAYS encode `p i m a c` using AlphaTex's native note-level `rf` (`rf 1` = `p`, `rf 2` = `i`, `rf 3` = `m`, `rf 4` = `a`, `rf 5` = `c`) — **NEVER** use beat text `{txt "m"}` / `{txt "i"}` / `{txt "a"}` / `{txt "p"}`! `its-mytabs` includes a custom classical-guitar engraving pass (`vite-plugin-classical-fingering.ts`) that renders `lf` (`1–4`) cleanly beside each notehead, `rf` (`i m a c`) centered right above the beam/stem tip (stacked cleanly for chords, below volta brackets), and `rf 1` (`p`) right below the bass stem, while toggling cleanly with Display → `Fingerings`.
2. **String numbers (`①–⑥`)**: Add `string` inside note braces (e.g. `7.2{string lf 5}`).
3. **Barré brackets (`II-----┐`)**: Add `barre (FRET full)` or `barre (FRET half)` inside beat braces (e.g. `4.1{lf 4}.2{d barre (2 full)}`).
4. **No hanging `f`s**: Guitar Pro / AlphaTab puts default `DynamicValue.F` on every voice independently, causing staggered floating `f`s on polyphonic guitar scores. Always include `\hideDynamics` in AlphaTex unless the piece has genuine dynamic changes (`p`, `mp`, `mf`, `f`, `ff`).
5. **No duplicate beat-1 bass attacks or floating rests**:
   - When Voice 2 holds a bass note on beat 1 (e.g., half note `0.4.2`) and Voice 1 enters on the `&` of beat 1 with eighth notes, NEVER duplicate the bass note (`0.4.8`) in Voice 1 — that causes double noteheads in Score mode and double-plucked audio. Use `r.8` in Voice 1 instead.
   - Leave secondary voices empty (`|`) on pickup (`\ac`) or single-voice bars instead of writing unnecessary full-bar rests.
6. **No clef-crossing slurs**: Use **shift slide (`ss`)** instead of legato slide (`sl`) when sliding across a barline / system break.
7. **Track header cleanliness**: For solo guitar pieces, keep the short track name empty (`\track "Classical Guitar"` with no rotated short label) so the left margin stays clean.
8. **Natural harmonics**: Use `{nh}` on the harmonic fret (e.g., `7.5{nh string lf 4}`) with `{txt "arm. VII"}`.
9. **Beaming & arpeggio grouping (`\beaming`)**: Match the original edition's beam groupings! In 4/4 arpeggio etudes (e.g., `r.8` + 7 eighth notes per bar), AlphaTab's default 2+2+2+2 beaming creates an awkward isolated flagged eighth note after the rest; add `\beaming (8 4 4) \beaming (16 8 8)` in bar 1 (or beat-level `{beam merge}` / `{beam split}`) to produce clean half-bar 3+4 extended beams matching published classical guitar editions.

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

## Required E2E Verification Before Reporting Done (NON-NEGOTIABLE)

Never hand off a transcribed score after only checking syntax! Always complete ALL three gates:

1. **Strict CLI validation (`mytabs_cli.mjs validate`)**:
   - Must pass with `"ok": true`, `"durationWarnings": []`, and `"uniformDefaultFWarning": false`.
2. **Side-by-side Visual Score Diff (Headless Chromium)**:
   - After uploading/replacing `/tab/<id>`, open it in headless Chromium (e.g. `/opt/hermes/tools/chromium-1254/chrome-linux64/chrome`), switch Display → **Score** (Light theme) and **Score+Tab**, capture full-page screenshots, and **visually read the rendered Score screenshot alongside your zoomed source crops**.
   - Compare **every single bar** for:
     - Exact bass ledger lines (E3 vs F3 vs G3 vs A3 vs B3 vs C4 vs D4) and harmonic correctness
     - Exact melody noteheads, accidentals (sharps/naturals/flats), cross-barline ties, and repeats/voltas
     - Zero hanging `f`s, zero overlapping rests/noteheads, zero clef-crossing slurs, zero orphan trailing bars
     - Left-hand fingerings (`1–4`), right-hand fingerings (`p i m a`), barré brackets, and string numbers rendering cleanly
   - If ANY note, tie, ledger line, or fingering differs from the source scan, fix the `.tex` file, re-validate, `replace <id>`, and re-screenshot until it matches bar for bar!
3. **Playback & console sanity check**: Confirm `0` console/page errors on `/tab/<id>` (and when testing playback changes, confirm continuous non-zero WebAudio output and smooth cursor motion).
