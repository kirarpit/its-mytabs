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

// Minimal 2-second 16x16 all-keyframe VP8/Opus WebM (plus MP4 fallback for Safari)
// used as a Screen Wake Lock fallback when navigator.wakeLock is unavailable (plain HTTP LAN).
const NOSLEEP_WEBM_DATA_URL =
    "data:video/webm;base64,GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAAfCEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggGkTbuMU6uEHFO7a1OsggeZ7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDFXQYxMYXZmNjMuMS4xMDFEiYhAn2AAAAAAABZUrmtAyK4BAAAAAAAATteBAXPFiD+3Hj3wq0hhnIEAIrWcg3VuZIiBAIaFVl9WUDiDgQEj44OEO5rKAOCQsIEQuoEQmoECVbCEVbmBAVXugQDsAQAAAAAAAAIAAK4BAAAAAAAAaNeBAnPFiCqyZu0m2iIDnIEAIrWcg3VuZIiBAIaGQV9PUFVTVqqDYy6gVruEBMS0AIOBAiPjg4QBMS0A4ZGfgQG1iEDncAAAAAAAYmSBEFXugQBjopNPcHVzSGVhZAEBOAGAuwAAAAAAElTDZ0DTc3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2My4xLjEwMXNz1WPAi2PFiD+3Hj3wq0hhZ8igRaOHRU5DT0RFUkSHk0xhdmM2My4xLjEwMSBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAyLjAwMDAwMDAwMABzc9ZjwItjxYgqsmbtJtoiA2fIoUWjh0VOQ09ERVJEh5RMYXZjNjMuMS4xMDEgbGlib3B1c2fIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDIuMDA4MDAwMDAwAB9DtnVFFueBAKOLggAAgAgL5LmgvISjo4EAAIAQAgCdASoQABAAAEcIhYWImYSIAgIADA1gAP7/q1CAo4qCABWACAfGsw7Go4qCACmACAfGsw7Go4qCAD2ACAfGsw7Go4qCAFGACAfGsw7Go4qCAGWACAfGsw7Go4qCAHmACAfGsw7Go4qCAI2ACAfGsw7Go4qCAKGACAfGsw7Go4qCALWACAfGsw7Go4qCAMmACAfGsw7Go4qCAN2ACAfGsw7Go4qCAPGACAfGsw7Go4qCAQWACAfGsw7Go4qCARmACAfGsw7Go4qCAS2ACAfGsw7Go4qCAUGACAfGsw7Go4qCAVWACAfGsw7Go4qCAWmACAfGsw7Go4qCAX2ACAfGsw7Go4qCAZGACAfGsw7Go4qCAaWACAfGsw7Go4qCAbmACAfGsw7Go4qCAc2ACAfGsw7Go4qCAeGACAfGsw7Go4qCAfWACAfGsw7Go4qCAgmACAfGsw7Go4qCAh2ACAfGsw7Go4qCAjGACAfGsw7Go4qCAkWACAfGsw7Go4qCAlmACAfGsw7Go4qCAm2ACAfGsw7Go4qCAoGACAfGsw7Go4qCApWACAfGsw7Go4qCAqmACAfGsw7Go4qCAr2ACAfGsw7Go4qCAtGACAfGsw7Go4qCAuWACAfGsw7Go4qCAvmACAfGsw7Go4qCAw2ACAfGsw7Go4qCAyGACAfGsw7Go4qCAzWACAfGsw7Go4qCA0mACAfGsw7Go4qCA12ACAfGsw7Go4qCA3GACAfGsw7Go4qCA4WACAfGsw7Go4qCA5mACAfGsw7Go4qCA62ACAfGsw7Go4qCA8GACAfGsw7Go4qCA9WACAfGsw7Go4qCA+mACAfGsw7Go6OBA+iAEAIAnQEqEAAQAABHCIWFiJmEiAICAAwNYAD+/6tQgKOKggP9gAgHxrMOxqOKggQRgAgHxrMOxqOKggQlgAgHxrMOxqOKggQ5gAgHxrMOxqOKggRNgAgHxrMOxqOKggRhgAgHxrMOxqOKggR1gAgHxrMOxqOKggSJgAgHxrMOxqOKggSdgAgHxrMOxqOKggSxgAgHxrMOxqOKggTFgAgHxrMOxqOKggTZgAgHxrMOxqOKggTtgAgHxrMOxqOKggUBgAgHxrMOxqOKggUVgAgHxrMOxqOKggUpgAgHxrMOxqOKggU9gAgHxrMOxqOKggVRgAgHxrMOxqOKggVlgAgHxrMOxqOKggV5gAgHxrMOxqOKggWNgAgHxrMOxqOKggWhgAgHxrMOxqOKggW1gAgHxrMOxqOKggXJgAgHxrMOxqOKggXdgAgHxrMOxqOKggXxgAgHxrMOxqOKggYFgAgHxrMOxqOKggYZgAgHxrMOxqOKggYtgAgHxrMOxqOKggZBgAgHxrMOxqOKggZVgAgHxrMOxqOKggZpgAgHxrMOxqOKggZ9gAgHxrMOxqOKggaRgAgHxrMOxqOKggalgAgHxrMOxqOKgga5gAgHxrMOxqOKggbNgAgHxrMOxqOKggbhgAgHxrMOxqOKggb1gAgHxrMOxqOKggcJgAgHxrMOxqOKggcdgAgHxrMOxqOKggcxgAgHxrMOxqOKggdFgAgHxrMOxqOKggdZgAgHxrMOxqOKggdtgAgHxrMOxqOKggeBgAgHxrMOxqOKggeVgAgHxrMOxqOKggepgAgHxrMOxqOKgge9gAgHxrMOxqCWoYqCB9EACAfGsw7Gm4EHdaKEAM3+YBxTu2uku4+zgQC3iveBAfGCAn3wgRC7kbOCA+i3i/eBAfGCAn3wggKN";
const NOSLEEP_MP4_DATA_URL =
    "data:video/mp4;base64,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AAAkqXRvbwAAABxkYXRhAAAAAQAAAABMYXZmNjMuMS4xMDEAAAAIZnJlZQAAA/ltZGF03ABMYXZjNjMuMS4xMDEAAjBADgAAAmIGBf//XtxF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNjUgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDI1IC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MCByZWY9MyBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgxOjB4MTExIG1lPWhleCBzdWJtZT03IHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTEgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0xIDh4OGRjdD0wIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PS0yIHRocmVhZHM9MSBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTAgd2VpZ2h0cD0wIGtleWludD0yNTAga2V5aW50X21pbj0xIHNjZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9NDAgcmM9Y3JmIG1idHJlZT0xIGNyZj0yMy4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4wMACAAAAADmWIhAW///8PRQABT3+AARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcAAAAGQZo4CvqAARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBw==";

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
        video.volume = 0.001;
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

async function startNoSleepFallback(fromGesture = false) {
    const video = ensureNoSleepVideo();
    if (!video) return;
    try {
        // On a user gesture, unmute the digital-silence AAC track so Chromium's
        // media wake-lock heuristics treat it as an active media presentation.
        if (fromGesture) {
            video.muted = false;
            video.volume = 0.001;
        }
        if (video.paused) {
            await video.play();
        }
    } catch {
        // If unmuted autoplay was rejected before gesture, fall back to muted play
        try {
            video.muted = true;
            if (video.paused) {
                await video.play();
            }
        } catch {
            // Will retry automatically on next pointerdown/keydown gesture
        }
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
        startNoSleepFallback(true);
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

    await startNoSleepFallback(false);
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
