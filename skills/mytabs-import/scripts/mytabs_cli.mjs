#!/usr/bin/env node
/**
 * mytabs_cli.mjs — Zero-dependency CLI helper for the mytabs-import agent skill.
 *
 * Commands:
 *   validate <file>                         Parse & validate a .tex/.xml/.mxl/.gp* score with alphaTab
 *   clean-gp <input> <output.tex>           Convert GP/MusicXML -> clean AlphaTex (hides default f, trims shortName)
 *   list                                    List tabs in the target its-mytabs instance
 *   upload <file> --title T [--artist A]    Upload a new score to its-mytabs
 *   replace <id> <file>                     Replace an existing tab's score file in-place
 *   add-youtube <id> <url-or-video-id>      Attach a YouTube recording to a tab
 *
 * Auth / Target (via env vars or .env file):
 *   MYTABS_URL       (default: http://host.docker.internal:47777 or http://localhost:3000)
 *   MYTABS_EMAIL     Login email
 *   MYTABS_PASSWORD  Login password
 *   MYTABS_ENV_FILE  Optional path to .env file (auto-checks /opt/data/.env if present)
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

function loadEnv() {
    const env = { ...process.env };
    const candidates = [env.MYTABS_ENV_FILE, "/opt/data/.env", path.join(REPO_ROOT, ".env")].filter(Boolean);
    for (const p of candidates) {
        if (!fs.existsSync(p)) continue;
        const lines = fs.readFileSync(p, "utf8").split(/\r?\n/);
        for (const line of lines) {
            const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
            if (!m) continue;
            const k = m[1];
            let v = m[2].trim();
            if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
                v = v.slice(1, -1);
            }
            if (!(k in env)) env[k] = v;
        }
    }
    return env;
}

async function loadAlphaTab() {
    const candidates = [
        path.join(REPO_ROOT, "frontend/node_modules/@coderline/alphatab/dist/alphaTab.core.mjs"),
        path.join(process.cwd(), "frontend/node_modules/@coderline/alphatab/dist/alphaTab.core.mjs"),
        path.join(process.cwd(), "node_modules/@coderline/alphatab/dist/alphaTab.core.mjs"),
    ];
    for (const c of candidates) {
        if (fs.existsSync(c)) {
            return await import(pathToFileURL(c).href);
        }
    }
    throw new Error("Could not locate @coderline/alphatab. Run `npm install` inside frontend/ first.");
}

async function loginAndGetCookie(baseUrl, email, password) {
    if (!email || !password) {
        throw new Error("MYTABS_EMAIL and MYTABS_PASSWORD must be set in env or .env file.");
    }
    const res = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
    });
    if (!res.ok) {
        const body = await res.text();
        throw new Error(`Login failed (${res.status}): ${body}`);
    }
    const setCookies = typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [res.headers.get("set-cookie")].filter(Boolean);
    const cookieHeader = setCookies.map((c) => c.split(";")[0]).join("; ");
    if (!cookieHeader) {
        throw new Error("Login succeeded but no session cookie was returned.");
    }
    return cookieHeader;
}

function parseFlags(args) {
    const positional = [];
    const flags = {};
    for (let i = 0; i < args.length; i++) {
        if (args[i].startsWith("--")) {
            const key = args[i].slice(2);
            const next = args[i + 1];
            if (next && !next.startsWith("--")) {
                flags[key] = next;
                i++;
            } else {
                flags[key] = true;
            }
        } else {
            positional.push(args[i]);
        }
    }
    return { positional, flags };
}

async function cmdValidate(filePath) {
    if (!filePath || !fs.existsSync(filePath)) {
        throw new Error(`File not found: ${filePath}`);
    }
    const alphaTab = await loadAlphaTab();
    const { Fingers, DynamicValue } = alphaTab.model;
    const bytes = fs.readFileSync(filePath);
    let score;
    try {
        score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, new alphaTab.Settings());
    } catch (loadErr) {
        if (filePath.toLowerCase().endsWith(".tex") && alphaTab.importer.AlphaTexImporter) {
            const imp = new alphaTab.importer.AlphaTexImporter();
            imp.initFromString(bytes.toString("utf8"), new alphaTab.Settings());
            try {
                score = imp.readScore();
            } catch (texErr) {
                const diags = [
                    ...(imp.lexerDiagnostics?.items || []),
                    ...(imp.parserDiagnostics?.items || []),
                    ...(imp.semanticDiagnostics?.items || []),
                ];
                if (diags.length > 0) {
                    const errorsOnly = diags.filter((d) => d.severity === 2);
                    const shown = (errorsOnly.length > 0 ? errorsOnly : diags).slice(0, 15);
                    const formatted = shown.map((d) => {
                        const loc = d.start ? `L${d.start.line}:C${d.start.col}` : "?";
                        return `  ${loc} [${d.code || "ERR"}] ${d.message}`;
                    }).join("\n");
                    throw new Error(`AlphaTex syntax/semantic errors:\n${formatted}`);
                }
                throw texErr;
            }
        } else {
            throw loadErr;
        }
    }

    let lfCount = 0;
    let rfCount = 0;
    let stringNumCount = 0;
    let barreBeatCount = 0;
    let noteCount = 0;
    const dynamics = new Set();
    const durationWarnings = [];

    for (let ti = 0; ti < score.tracks.length; ti++) {
        const track = score.tracks[ti];
        for (const staff of track.staves) {
            for (let bi = 0; bi < staff.bars.length; bi++) {
                const mb = score.masterBars[bi];
                const expectedTicks = Math.round((mb.timeSignatureNumerator * 4 / mb.timeSignatureDenominator) * 960);
                for (const voice of staff.bars[bi].voices) {
                    if (voice.isEmpty) continue;
                    let totalTicks = 0;
                    for (const bt of voice.beats) {
                        totalTicks += bt.playbackDuration;
                        if (bt.barreFret > 0) barreBeatCount++;
                        if (!bt.isEmpty && !bt.isRest) {
                            dynamics.add(bt.dynamics);
                        }
                        for (const n of bt.notes) {
                            noteCount++;
                            if (n.leftHandFinger !== Fingers.Unknown) lfCount++;
                            if (n.rightHandFinger !== Fingers.Unknown) rfCount++;
                            if (n.showStringNumber) stringNumCount++;
                        }
                    }
                    if (!mb.isAnacrusis && Math.abs(totalTicks - expectedTicks) > 240) {
                        durationWarnings.push({
                            track: ti,
                            bar: bi,
                            voice: voice.index,
                            ticks: totalTicks,
                            expected: expectedTicks,
                        });
                    }
                }
            }
        }
    }

    const report = {
        ok: durationWarnings.length === 0,
        file: path.basename(filePath),
        bytes: bytes.length,
        title: score.title,
        artist: score.artist,
        tracks: score.tracks.map((t) => t.name),
        bars: score.masterBars.length,
        notes: noteCount,
        leftHandFingerings: lfCount,
        rightHandFingerings: rfCount,
        stringNumbers: stringNumCount,
        barreBeats: barreBeatCount,
        hideDynamics: score.stylesheet.hideDynamics,
        uniformDefaultFWarning: !score.stylesheet.hideDynamics && dynamics.size === 1 && dynamics.has(DynamicValue.F),
        durationWarnings,
    };
    console.log(JSON.stringify(report, null, 2));
    if (durationWarnings.length > 0) process.exit(2);
}

async function cmdCleanGp(inputPath, outputPath) {
    if (!inputPath || !outputPath) {
        throw new Error("Usage: mytabs_cli.mjs clean-gp <input> <output.tex>");
    }
    const alphaTab = await loadAlphaTab();
    const { DynamicValue } = alphaTab.model;
    const bytes = fs.readFileSync(inputPath);
    const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, new alphaTab.Settings());

    // Check if every beat uses default DynamicValue.F
    const dynamics = new Set();
    for (const t of score.tracks) {
        if (score.tracks.length === 1) t.shortName = "";
        for (const s of t.staves) {
            // Remove stray rest-only secondary voices on anacrusis bar 0
            if (score.masterBars[0]?.isAnacrusis && s.bars[0]) {
                for (let vi = 1; vi < s.bars[0].voices.length; vi++) {
                    const v = s.bars[0].voices[vi];
                    if (v.beats.every((b) => b.isRest || b.isEmpty)) {
                        v.beats = [];
                    }
                }
            }
            for (const bar of s.bars) {
                for (const v of bar.voices) {
                    for (const bt of v.beats) {
                        if (!bt.isEmpty && !bt.isRest) dynamics.add(bt.dynamics);
                    }
                }
            }
        }
    }
    if (dynamics.size <= 1 && (dynamics.size === 0 || dynamics.has(DynamicValue.F))) {
        score.stylesheet.hideDynamics = true;
    }

    const exporter = new alphaTab.exporter.AlphaTexExporter();
    const tex = exporter.exportToString(score, new alphaTab.Settings());
    fs.writeFileSync(outputPath, tex, "utf8");
    console.log(JSON.stringify({ ok: true, input: inputPath, output: outputPath, bytes: tex.length, hideDynamics: score.stylesheet.hideDynamics }, null, 2));
}

async function cmdList(baseUrl, cookie) {
    const res = await fetch(`${baseUrl}/api/tabs`, { headers: { Cookie: cookie } });
    if (!res.ok) throw new Error(`GET /api/tabs failed (${res.status}): ${await res.text()}`);
    const data = await res.json();
    const tabs = Array.isArray(data) ? data : (data.tabs || []);
    console.log(JSON.stringify(tabs.map((t) => ({
        id: t.id,
        title: t.title,
        artist: t.artist,
        folder: t.folder || "",
        originalFilename: t.originalFilename,
        url: `${baseUrl}/tab/${t.id}`,
    })), null, 2));
}

async function cmdUpload(baseUrl, cookie, filePath, flags) {
    if (!filePath || !fs.existsSync(filePath)) {
        throw new Error(`File not found: ${filePath}`);
    }
    const buf = fs.readFileSync(filePath);
    const filename = path.basename(filePath);
    const form = new FormData();
    form.append("file", new Blob([buf], { type: "application/octet-stream" }), filename);
    form.append("title", flags.title || path.parse(filename).name);
    form.append("artist", flags.artist || "");
    if (flags.folder) form.append("folder", flags.folder);

    const res = await fetch(`${baseUrl}/api/new-tab`, {
        method: "POST",
        headers: { Cookie: cookie },
        body: form,
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
        throw new Error(`Upload failed (${res.status}): ${JSON.stringify(data)}`);
    }
    console.log(JSON.stringify({ ok: true, id: data.id, url: `${baseUrl}/tab/${data.id}` }, null, 2));
}

async function cmdReplace(baseUrl, cookie, tabId, filePath) {
    if (!tabId || !filePath || !fs.existsSync(filePath)) {
        throw new Error("Usage: mytabs_cli.mjs replace <id> <file>");
    }
    const buf = fs.readFileSync(filePath);
    const filename = path.basename(filePath);
    const form = new FormData();
    form.append("file", new Blob([buf], { type: "application/octet-stream" }), filename);

    const res = await fetch(`${baseUrl}/api/tab/${encodeURIComponent(tabId)}/replace`, {
        method: "POST",
        headers: { Cookie: cookie },
        body: form,
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
        throw new Error(`Replace failed (${res.status}): ${JSON.stringify(data)}`);
    }
    console.log(JSON.stringify({ ok: true, id: tabId, url: `${baseUrl}/tab/${tabId}` }, null, 2));
}

async function cmdSetFolder(baseUrl, cookie, tabId, folder) {
    if (!tabId || folder === undefined) {
        throw new Error("Usage: mytabs_cli.mjs set-folder <id> <folder>");
    }
    const res = await fetch(`${baseUrl}/api/tab/${encodeURIComponent(tabId)}/folder`, {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ folder }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
        throw new Error(`Set folder failed (${res.status}): ${JSON.stringify(data)}`);
    }
    console.log(JSON.stringify({ ok: true, id: tabId, folder }, null, 2));
}

async function cmdAddYoutube(baseUrl, cookie, tabId, videoArg) {
    if (!tabId || !videoArg) {
        throw new Error("Usage: mytabs_cli.mjs add-youtube <id> <youtube-url-or-id>");
    }
    const m = videoArg.match(/(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{11})/);
    const videoID = m ? m[1] : videoArg;
    const res = await fetch(`${baseUrl}/api/tab/${encodeURIComponent(tabId)}/youtube`, {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ videoID }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
        throw new Error(`Add YouTube failed (${res.status}): ${JSON.stringify(data)}`);
    }
    console.log(JSON.stringify({ ok: true, id: tabId, videoID }, null, 2));
}

async function main() {
    const [, , cmd, ...rest] = process.argv;
    const { positional, flags } = parseFlags(rest);
    const env = loadEnv();
    const baseUrl = (flags.url || env.MYTABS_URL || "http://host.docker.internal:47777").replace(/\/$/, "");

    if (!cmd || cmd === "--help" || cmd === "-h") {
        console.log("Usage: mytabs_cli.mjs <validate|clean-gp|list|upload|replace|set-folder|add-youtube> [args]");
        process.exit(0);
    }

    if (cmd === "validate") return await cmdValidate(positional[0]);
    if (cmd === "clean-gp") return await cmdCleanGp(positional[0], positional[1]);

    const cookie = await loginAndGetCookie(baseUrl, env.MYTABS_EMAIL, env.MYTABS_PASSWORD);
    if (cmd === "list") return await cmdList(baseUrl, cookie);
    if (cmd === "upload") return await cmdUpload(baseUrl, cookie, positional[0], flags);
    if (cmd === "replace") return await cmdReplace(baseUrl, cookie, positional[0], positional[1]);
    if (cmd === "set-folder") return await cmdSetFolder(baseUrl, cookie, positional[0], positional[1]);
    if (cmd === "add-youtube") return await cmdAddYoutube(baseUrl, cookie, positional[0], positional[1]);

    throw new Error(`Unknown command: ${cmd}`);
}

main().catch((err) => {
    console.error("ERROR:", err.message);
    process.exit(1);
});
