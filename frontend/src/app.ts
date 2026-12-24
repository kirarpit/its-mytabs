import { io } from "socket.io-client";
import { midiProgramCodeList } from "../../backend/common.ts";
import { notify } from "@kyvg/vue3-notification";
import { SettingSchema } from "./zod.ts";

let systemThemeMedia: MediaQueryList | null = null;
let systemThemeListener: ((e: MediaQueryListEvent) => void) | null = null;

export function applyAppTheme(theme: "light" | "dark" | "system" = "light"): "light" | "dark" {
    if (typeof window === "undefined" || typeof document === "undefined") {
        return "light";
    }
    if (systemThemeMedia && systemThemeListener) {
        systemThemeMedia.removeEventListener("change", systemThemeListener);
        systemThemeListener = null;
    }
    const resolve = (mode: "light" | "dark" | "system"): "light" | "dark" => {
        if (mode === "dark" || mode === "light") return mode;
        return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    };
    const setDom = (resolved: "light" | "dark") => {
        document.documentElement.setAttribute("data-bs-theme", resolved);
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) {
            meta.setAttribute("content", resolved === "dark" ? "#0e0e10" : "#f7f7f8");
        }
    };
    const resolved = resolve(theme);
    setDom(resolved);
    if (theme === "system" && window.matchMedia) {
        systemThemeMedia = window.matchMedia("(prefers-color-scheme: dark)");
        systemThemeListener = (e: MediaQueryListEvent) => {
            setDom(e.matches ? "dark" : "light");
        };
        systemThemeMedia.addEventListener("change", systemThemeListener);
    }
    return resolved;
}

export function connectSocketIO() {
    const socket = io(baseURL, {
        query: {
            clientType: "tabPlayer",
        },
        withCredentials: true,
    });

    return socket;
}

/**
 * Get the base URL
 * Mainly used for dev, because the backend and the frontend are in different ports.
 * @returns Base URL
 */
export function getBaseURL(): string {
    const env = process.env.NODE_ENV;
    if (env === "development") {
        return location.protocol + "//" + location.hostname + ":47777";
    } else {
        return "";
    }
}

export const baseURL = getBaseURL();

export function getInstrumentName(midiProgram: number) {
    return midiProgramCodeList[midiProgram] || "Unknown";
}

/** Firefox drops the audio output device while media is paused. */
export function isFirefox(): boolean {
    return typeof navigator !== "undefined" && navigator.userAgent.includes("Firefox");
}

/** MIDI program ranges for the preferred instrument auto-selection. */
export const PREFERRED_INSTRUMENT_PROGRAM_RANGES: Record<"bass" | "guitar", [number, number]> = {
    bass: [32, 39],
    guitar: [24, 31],
};

export type PreferredInstrument = "none" | "bass" | "guitar";

/**
 * Find the first track matching the preferred instrument (bass/guitar),
 * matched by track name or MIDI program range. Returns null when none matches.
 */
export function findPreferredTrack(
    tracks: { name?: string; playbackInfo: { program: number } }[],
    preferred: PreferredInstrument,
) {
    if (preferred === "none") {
        return null;
    }
    const [min, max] = PREFERRED_INSTRUMENT_PROGRAM_RANGES[preferred];
    return (
        tracks.find(
            (t) =>
                (t.name ?? "").toLowerCase().includes(preferred) ||
                (t.playbackInfo?.program >= min && t.playbackInfo?.program <= max),
        ) ?? null
    );
}

export async function checkFetch(res: Response): Promise<void> {
    let data;

    try {
        if (!res.ok) {
            data = await res.json();
        }
    } catch (e) {
        throw new Error("Failed to fetch without message: " + res.status);
    }

    if (data) {
        if (data.msg) {
            throw new Error(data.msg);
        } else {
            throw new Error(JSON.stringify(data));
        }
    }

    // if response is not in json type
    if (res.headers.get("content-type") !== "application/json") {
        throw new Error("Response is not in JSON format");
    }
}

export function successMessage(msg: string): void {
    notify({
        text: msg,
        type: "success",
    });
}

export function generalError(e: unknown): void {
    if (!(e instanceof Error)) {
        notify({
            text: "Unknown error",
            type: "error",
        });
        console.error("Unknown error", e);
    } else {
        notify({
            text: e.message,
            type: "error",
        });
    }
}

/**
 * @param alphaTexString
 */
export function convertAlphaTexSyncPoint(alphaTexString: string) {
    // To array each line
    const lines = alphaTexString.split("\n");

    const syncPoints = [];

    for (const line of lines) {
        if (line.trim().startsWith("\\sync")) {
            const parts = line.split(" ");

            const barIndex = parseInt(parts[1]);
            const barOccurence = parseInt(parts[2]);
            const millisecondOffset = parseInt(parts[3]);
            let barPosition = 0;
            if (parts[4]) {
                barPosition = parseInt(parts[4]);
            }

            syncPoints.push({
                barIndex,
                barOccurence,
                millisecondOffset,
                barPosition,
            });
        }
    }

    return syncPoints;
}

export function getSetting() {
    const savedSetting = localStorage.getItem("userSetting");
    try {
        const setting = JSON.parse(savedSetting);
        return SettingSchema.parse(setting);
    } catch (e) {
        return SettingSchema.parse({});
    }
}

export class ActionBuffer {
    delay: number = 2000;
    timer: ReturnType<typeof setTimeout> | null = null;
    action: (() => void) | null = null;

    constructor(delay: number) {
        this.delay = delay;
        this.timer = null;
    }

    run(action: () => void) {
        if (this.timer) {
            //If cold down not finished, place it in buffer
            this.action = action;
            console.log("Action buffered, still in cold down");
        } else {
            // If no timer, run immediately
            action();
            console.log("Action run, start cold down");
            this.timer = setTimeout(() => {
                // Cold down finished, run the buffered action if exists
                if (this.action !== null) {
                    this.action();
                    console.log("Buffered action run after cold down");
                }
                this.timer = null;
                this.action = null;
            }, this.delay);
        }
    }
}

// Minimal 2-second 16x16 VIDEO-ONLY (zero audio tracks!) VP8 WebM + H.264 MP4 fallback
// used when navigator.wakeLock is unavailable (plain HTTP LAN). Must stay video-only and
// muted=true so it never opens a competing audio stream on Bluetooth/WASAPI.
const NOSLEEP_WEBM_DATA_URL = "data:video/webm;base64,GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAIrEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEyTbuMU6uEHFO7a1OsggID7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDFXQYxMYXZmNjMuMS4xMDFEiYhAn0AAAAAAABZUrmvXrgEAAAAAAABO14EBc8WI+u/lbnifI5mcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4Q7msoA4JCwgRC6gRCagQJVsIRVuYEBVe6BAOwBAAAAAAAAAgAAElTDZ/pzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYzLjEuMTAxc3PVY8CLY8WI+u/lbnifI5lnyKBFo4dFTkNPREVSRIeTTGF2YzYzLjEuMTAxIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDIuMDAwMDAwMDAwAB9DtnXN54EAo6OBAACAEAIAnQEqEAAQAABHCIWFiJmEiAICAAwNYAD+/6tQgKOjgQPogBACAJ0BKhAAEAAARwiFhYiZhIgCAgAMDWAA/v+rUIAcU7tro7uPs4EAt4r3gQHxggGx8IEDu5CzggPot4r3gQHxggGx8IEo";
const NOSLEEP_MP4_DATA_URL = "data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMVbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAB9AAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAkB0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAB9AAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAfQAAAAAAABAAAAAAG4bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAgABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABY21pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAASNzdGJsAAAAt3N0c2QAAAAAAAAAAQAAAKdhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABFExhdmM2My4xLjEwMSBsaWJ4MjY0AAAAAAAAAAAAAAAAGP//AAAALWF2Y0MBQsAe/+EAFWdCwB7d7ARAAAADAEAAAAMAg8WL4AEABWjODyyAAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAACdQAAAAAAAAAGHN0dHMAAAAAAAAAAQAAAAIAAEAAAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAACAAAAAQAAABxzdHN6AAAAAAAAAAAAAAACAAACYwAAABIAAAAUc3RjbwAAAAAAAAABAAADRQAAAGF1ZHRhAAAAWW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALGlsc3QAAAAkqXRvbwAAABxkYXRhAAAAAQAAAABMYXZmNjMuMS4xMDEAAAAIZnJlZQAAAn1tZGF0AAACUAYF//9M3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NSAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAzLTIwMjUgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0wIHJlZj0xIGRlYmxvY2s9MTowOjAgYW5hbHlzZT0weDE6MHgxMTEgbWU9aGV4IHN1Ym1lPTcgcHN5PTEgcHN5X3JkPTEuMDA6MC4wMCBtaXhlZF9yZWY9MCBtZV9yYW5nZT0xNiBjaHJvbWFfbWU9MSB0cmVsbGlzPTEgOHg4ZGN0PTAgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9LTIgdGhyZWFkcz0xIGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MCB3ZWlnaHRwPTAga2V5aW50PTEga2V5aW50X21pbj0xIHNjZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByYz1jcmYgbWJ0cmVlPTAgY3JmPTIzLjAgcWNvbXA9MC42MCBxcG1pbj0wIHFwbWF4PTY5IHFwc3RlcD00IGlwX3JhdGlvPTEuNDAgYXE9MToxLjAwAIAAAAALZYiEBLyYoAA4o4AAAAAOZYiCAX///8PRQABV5+A";

let wakeLock: WakeLockSentinel | null = null;
let wakeLockWanted = false;
let noSleepVideo: HTMLVideoElement | null = null;
let gestureHookAttached = false;

function ensureNoSleepVideo(): HTMLVideoElement | null {
    if (typeof document === "undefined" || !document.body) {
        return null;
    }
    if (!noSleepVideo) {
        const video = document.createElement("video");
        video.setAttribute("playsinline", "");
        video.setAttribute("aria-hidden", "true");
        video.loop = true;
        video.muted = true;
        video.volume = 0;
        const srcWebm = document.createElement("source");
        srcWebm.src = NOSLEEP_WEBM_DATA_URL;
        srcWebm.type = "video/webm";
        const srcMp4 = document.createElement("source");
        srcMp4.src = NOSLEEP_MP4_DATA_URL;
        srcMp4.type = "video/mp4";
        video.appendChild(srcWebm);
        video.appendChild(srcMp4);
        // Keep rendered in viewport (1x1 at ~1% opacity) so Chromium holds a display wake lock
        video.style.position = "fixed";
        video.style.width = "1px";
        video.style.height = "1px";
        video.style.bottom = "0";
        video.style.right = "0";
        video.style.opacity = "0.01";
        video.style.pointerEvents = "none";
        video.style.zIndex = "-1";
        document.body.appendChild(video);
        noSleepVideo = video;
    }
    return noSleepVideo;
}

async function startNoSleepFallback() {
    const video = ensureNoSleepVideo();
    if (!video) return;
    try {
        video.muted = true;
        if (video.paused) {
            await video.play();
        }
    } catch {
        // Will retry automatically on next pointerdown/keydown gesture
    }
}

function stopNoSleepFallback() {
    if (noSleepVideo) {
        try {
            noSleepVideo.pause();
            noSleepVideo.remove();
        } catch {
            // ignore
        }
        noSleepVideo = null;
    }
}

function onWakeLockUserGesture() {
    if (!wakeLockWanted || document.visibilityState !== "visible") {
        return;
    }
    if ("wakeLock" in navigator) {
        if (!wakeLock || wakeLock.released) {
            requestWakeLock();
        }
    } else {
        startNoSleepFallback();
    }
}

function attachWakeLockGestureHook() {
    if (gestureHookAttached || typeof window === "undefined") return;
    gestureHookAttached = true;
    window.addEventListener("pointerdown", onWakeLockUserGesture, { passive: true });
    window.addEventListener("keydown", onWakeLockUserGesture, { passive: true });
}

function detachWakeLockGestureHook() {
    if (!gestureHookAttached || typeof window === "undefined") return;
    gestureHookAttached = false;
    window.removeEventListener("pointerdown", onWakeLockUserGesture);
    window.removeEventListener("keydown", onWakeLockUserGesture);
}

// Re-acquire wake lock automatically whenever returning to this browser tab
document.addEventListener("visibilitychange", async () => {
    if (!wakeLockWanted) return;
    if (document.visibilityState === "visible") {
        await requestWakeLock();
    } else if (noSleepVideo && !noSleepVideo.paused) {
        noSleepVideo.pause();
    }
});

export async function requestWakeLock() {
    wakeLockWanted = true;
    attachWakeLockGestureHook();

    if (document.visibilityState !== "visible") {
        return;
    }

    if ("wakeLock" in navigator) {
        try {
            if (wakeLock && !wakeLock.released) {
                return;
            }
            wakeLock = await navigator.wakeLock.request("screen");
            wakeLock.addEventListener("release", () => {
                wakeLock = null;
            });
            return;
        } catch {
            // Fall through to video fallback if Wake Lock request was rejected
        }
    }

    await startNoSleepFallback();
}

export async function releaseWakeLock() {
    wakeLockWanted = false;
    detachWakeLockGestureHook();
    stopNoSleepFallback();
    try {
        if (wakeLock != null) {
            await wakeLock.release();
            wakeLock = null;
        }
    } catch (err) {
        console.error(`${err.name}, ${err.message}`);
    }
}
