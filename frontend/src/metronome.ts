/// <reference lib="dom" />
/**
 * Sample-accurate Web Audio Metronome Engine.
 *
 * Supports:
 * - Score-synced playback locked to AlphaTab's tick/AudioContext clock
 * - Standalone practice mode when the score is paused
 * - Subdivisions / subtones: 1 (quarter), 2 (eighths), 3 (triplets), 4 (sixteenths)
 * - Beat 1 accent, adjustable volume & subtone emphasis
 * - Three musical timbres: woodblock, mechanical (Wittner-style), soft
 */

export type MetronomeSound = "woodblock" | "mechanical" | "soft";
export type MetronomeSubdivision = 1 | 2 | 3 | 4;

export interface MetronomeConfig {
    sound: MetronomeSound;
    subdivision: MetronomeSubdivision;
    accentFirstBeat: boolean;
    volume: number; // 0..1
    subtoneVolume: number; // 0..1 relative multiplier for subdivisions
}

export interface BeatPulseEvent {
    beatIndex: number; // 0-based beat within the bar
    subIndex: number; // 0 = main beat, 1..subdivision-1 = subtone
    beatsPerBar: number;
}

export interface MasterBarTiming {
    start: number;
    timeSignatureNumerator: number;
    timeSignatureDenominator: number;
}

export interface SyncAnchor {
    tick: number;
    bpm: number; // effective modified BPM
    ctxTime: number; // AudioContext.currentTime at the moment `tick` was reported
    audioContext?: AudioContext | null; // AlphaTab's own AudioContext (shared hardware clock!)
    synthDelaySec: number; // Pipeline delay from onSamplesPlayed to ctx.destination (e.g. 2*4096/sr in ScriptProcessor)
    visualDelaySec: number; // Extra OS/DAC output latency for visual beat dot pulse
    masterBars: MasterBarTiming[];
}

const LOOKAHEAD_SEC = 0.14;
const SCHEDULER_INTERVAL_MS = 25;

export class MetronomeEngine {
    private ownedCtx: AudioContext | null = null;
    private sharedCtx: AudioContext | null = null;
    private noiseBuffers = new WeakMap<AudioContext, AudioBuffer>();
    private config: MetronomeConfig = {
        sound: "woodblock",
        subdivision: 1,
        accentFirstBeat: true,
        volume: 0.72,
        subtoneVolume: 0.55,
    };

    private onPulse: ((ev: BeatPulseEvent) => void) | null = null;
    private pulseTimers: ReturnType<typeof setTimeout>[] = [];

    // Synced-to-score state
    private syncedActive = false;
    private syncTimer: ReturnType<typeof setInterval> | null = null;
    private anchor: SyncAnchor | null = null;
    private scheduledTicks = new Set<number>();
    private lastAnchorTick = -1;

    // Standalone practice state
    private standaloneActive = false;
    private standaloneTimer: ReturnType<typeof setInterval> | null = null;
    private standaloneBpm = 80;
    private standaloneBeatsPerBar = 4;
    private standaloneNextTime = 0;
    private standaloneStepIndex = 0;

    setOnPulse(cb: ((ev: BeatPulseEvent) => void) | null) {
        this.onPulse = cb;
    }

    updateConfig(partial: Partial<MetronomeConfig>) {
        const subChanged =
            partial.subdivision !== undefined && partial.subdivision !== this.config.subdivision;
        this.config = { ...this.config, ...partial };
        if (subChanged) {
            this.scheduledTicks.clear();
            if (this.standaloneActive) {
                // Re-align standalone step to next main beat cleanly
                this.standaloneStepIndex = 0;
            }
        }
    }

    getConfig(): MetronomeConfig {
        return { ...this.config };
    }

    private getActiveContext(preferShared: boolean): AudioContext | null {
        if (preferShared && this.sharedCtx && this.sharedCtx.state !== "closed") {
            if (this.sharedCtx.state === "suspended") {
                this.sharedCtx.resume().catch(() => {});
            }
            return this.sharedCtx;
        }
        return this.ensureOwnedContext();
    }

    private ensureOwnedContext(): AudioContext | null {
        if (typeof window === "undefined") return null;
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return null;
        if (!this.ownedCtx || this.ownedCtx.state === "closed") {
            this.ownedCtx = new AudioCtx();
        }
        if (this.ownedCtx.state === "suspended") {
            this.ownedCtx.resume().catch(() => {});
        }
        return this.ownedCtx;
    }

    /**
     * Call inside a user gesture (click/tap) so mobile Safari / Chrome unlock audio.
     */
    unlock(sharedCtx?: AudioContext | null) {
        if (sharedCtx && sharedCtx.state !== "closed") {
            this.sharedCtx = sharedCtx;
            if (sharedCtx.state === "suspended") {
                sharedCtx.resume().catch(() => {});
            }
            return;
        }
        this.ensureOwnedContext();
    }

    private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
        const existing = this.noiseBuffers.get(ctx);
        if (existing && existing.sampleRate === ctx.sampleRate) {
            return existing;
        }
        const len = Math.floor(ctx.sampleRate * 0.025);
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i++) {
            data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.25));
        }
        this.noiseBuffers.set(ctx, buf);
        return buf;
    }

    /**
     * Synthesize a single click at exact AudioContext timestamp `when`.
     * kind: 'accent' (beat 1), 'beat' (other main beats), 'sub' (subtone / subdivision)
     */
    private scheduleClick(
        ctx: AudioContext,
        when: number,
        kind: "accent" | "beat" | "sub",
        pulseEv?: BeatPulseEvent,
        visualDelaySec = 0,
    ) {
        if (!ctx || ctx.state === "closed") return;

        const baseVol = Math.max(0, Math.min(1, this.config.volume));
        if (baseVol <= 0.001) return;

        const gainLevel =
            kind === "accent"
                ? baseVol * 0.95
                : kind === "beat"
                  ? baseVol * 0.72
                  : baseVol * Math.max(0.12, this.config.subtoneVolume * 0.65);

        const t = Math.max(ctx.currentTime + 0.002, when);

        if (this.config.sound === "woodblock") {
            // Resonant woodblock: crisp pitched sine + subtle woody 2.7x harmonic + tiny transient knock
            const freq = kind === "accent" ? 1560 : kind === "beat" ? 1080 : 820;
            const decay = kind === "sub" ? 0.028 : 0.048;

            const osc1 = ctx.createOscillator();
            const osc2 = ctx.createOscillator();
            const g1 = ctx.createGain();
            const g2 = ctx.createGain();

            osc1.type = "sine";
            osc1.frequency.setValueAtTime(freq, t);
            osc1.frequency.exponentialRampToValueAtTime(freq * 0.92, t + decay);

            osc2.type = "triangle";
            osc2.frequency.setValueAtTime(freq * 2.58, t);

            g1.gain.setValueAtTime(0.0001, t);
            g1.gain.linearRampToValueAtTime(gainLevel, t + 0.0015);
            g1.gain.exponentialRampToValueAtTime(0.0001, t + decay);

            g2.gain.setValueAtTime(0.0001, t);
            g2.gain.linearRampToValueAtTime(gainLevel * 0.28, t + 0.001);
            g2.gain.exponentialRampToValueAtTime(0.0001, t + decay * 0.45);

            osc1.connect(g1).connect(ctx.destination);
            osc2.connect(g2).connect(ctx.destination);
            osc1.start(t);
            osc2.start(t);
            osc1.stop(t + decay + 0.01);
            osc2.stop(t + decay + 0.01);
        } else if (this.config.sound === "mechanical") {
            // Classic Wittner pendulum metronome: tight bandpass noise tick + resonant body click
            const src = ctx.createBufferSource();
            src.buffer = this.getNoiseBuffer(ctx);
            const bp = ctx.createBiquadFilter();
            bp.type = "bandpass";
            bp.frequency.setValueAtTime(kind === "accent" ? 2600 : kind === "beat" ? 1850 : 1350, t);
            bp.Q.setValueAtTime(kind === "accent" ? 4.5 : 3.2, t);

            const ng = ctx.createGain();
            ng.gain.setValueAtTime(gainLevel * 1.15, t);
            ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.022);
            src.connect(bp).connect(ng).connect(ctx.destination);
            src.start(t);

            // Body resonance
            const body = ctx.createOscillator();
            const bg = ctx.createGain();
            body.type = "triangle";
            body.frequency.setValueAtTime(kind === "accent" ? 1320 : kind === "beat" ? 900 : 680, t);
            bg.gain.setValueAtTime(0.0001, t);
            bg.gain.linearRampToValueAtTime(gainLevel * 0.45, t + 0.001);
            bg.gain.exponentialRampToValueAtTime(0.0001, t + 0.025);
            body.connect(bg).connect(ctx.destination);
            body.start(t);
            body.stop(t + 0.03);
        } else {
            // Soft musical sine ping
            const freq = kind === "accent" ? 1174.66 : kind === "beat" ? 880 : 659.25; // D6 / A5 / E5
            const decay = kind === "sub" ? 0.04 : 0.065;
            const osc = ctx.createOscillator();
            const g = ctx.createGain();
            osc.type = "sine";
            osc.frequency.setValueAtTime(freq, t);
            g.gain.setValueAtTime(0.0001, t);
            g.gain.linearRampToValueAtTime(gainLevel * 0.72, t + 0.003);
            g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
            osc.connect(g).connect(ctx.destination);
            osc.start(t);
            osc.stop(t + decay + 0.01);
        }

        if (pulseEv && this.onPulse) {
            const delayMs = Math.max(0, Math.round((t + visualDelaySec - ctx.currentTime) * 1000));
            const timer = setTimeout(() => {
                this.pulseTimers = this.pulseTimers.filter((x) => x !== timer);
                this.onPulse?.(pulseEv);
            }, delayMs);
            this.pulseTimers.push(timer);
        }
    }

    /**
     * Play a single immediate count-in click using the active metronome timbre,
     * sharing AlphaTab's unlocked AudioContext when available.
     */
    playCountInBeat(beatIndex: number, totalBeats: number, sharedCtx?: AudioContext | null) {
        if (sharedCtx) {
            this.sharedCtx = sharedCtx;
        }
        const ctx = this.getActiveContext(true);
        if (!ctx) return;
        const kind: "accent" | "beat" = beatIndex === 0 ? "accent" : "beat";
        this.scheduleClick(
            ctx,
            ctx.currentTime + 0.004,
            kind,
            { beatIndex, subIndex: 0, beatsPerBar: totalBeats },
            0,
        );
    }

    private clearPulseTimers() {
        for (const t of this.pulseTimers) {
            clearTimeout(t);
        }
        this.pulseTimers = [];
    }

    // -------------------------------------------------------------------------
    // Score-synced mode (locked to AlphaTab playback ticks)
    // -------------------------------------------------------------------------

    startSynced(sharedCtx?: AudioContext | null) {
        this.stopStandalone();
        if (sharedCtx && sharedCtx.state !== "closed") {
            this.sharedCtx = sharedCtx;
        }
        this.getActiveContext(true);
        this.syncedActive = true;
        this.scheduledTicks.clear();
        if (this.syncTimer === null) {
            this.syncTimer = setInterval(() => this.scheduleSyncedWindow(), SCHEDULER_INTERVAL_MS);
        }
        this.scheduleSyncedWindow();
    }

    stopSynced() {
        this.syncedActive = false;
        this.anchor = null;
        this.scheduledTicks.clear();
        this.lastAnchorTick = -1;
        if (this.syncTimer !== null) {
            clearInterval(this.syncTimer);
            this.syncTimer = null;
        }
        this.clearPulseTimers();
    }

    resetSyncHistory() {
        this.scheduledTicks.clear();
        this.lastAnchorTick = -1;
    }

    updateSyncAnchor(anchor: SyncAnchor) {
        // Detect seek or loop wrap-around (tick jumped backward or far forward)
        if (
            this.lastAnchorTick >= 0 &&
            (anchor.tick < this.lastAnchorTick - 60 || anchor.tick > this.lastAnchorTick + 1920)
        ) {
            this.scheduledTicks.clear();
        }
        this.lastAnchorTick = anchor.tick;

        if (anchor.audioContext && anchor.audioContext.state !== "closed") {
            this.sharedCtx = anchor.audioContext;
            this.anchor = anchor;
        } else {
            const ctx = this.ensureOwnedContext();
            this.anchor = {
                ...anchor,
                ctxTime: ctx ? ctx.currentTime : anchor.ctxTime,
            };
        }

        if (this.syncedActive) {
            this.scheduleSyncedWindow();
        }
    }

    private findMasterBar(bars: MasterBarTiming[], tick: number): number {
        let lo = 0;
        let hi = bars.length - 1;
        let res = 0;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (bars[mid].start <= tick) {
                res = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        return res;
    }

    private scheduleSyncedWindow() {
        if (!this.syncedActive || !this.anchor || !this.anchor.masterBars.length) return;
        const ctx = this.getActiveContext(Boolean(this.anchor.audioContext));
        if (!ctx || ctx.state !== "running") return;

        const { tick: anchorTick, bpm, ctxTime, synthDelaySec, visualDelaySec, masterBars } = this.anchor;
        if (!bpm || bpm <= 0) return;

        const now = ctx.currentTime;
        const ticksPerSec = (bpm * 960) / 60;

        // `anchorTick` will reach ctx.destination at `ctxTime + synthDelaySec`.
        // Therefore the tick currently hitting ctx.destination at `now` is:
        const audibleTickNow = anchorTick + (now - (ctxTime + synthDelaySec)) * ticksPerSec;
        const horizonTick = audibleTickNow + LOOKAHEAD_SEC * ticksPerSec;

        if (horizonTick < 0) return;

        const sub = this.config.subdivision;
        let barIdx = this.findMasterBar(masterBars, Math.max(0, audibleTickNow - 40));

        // Walk bars covering [audibleTickNow, horizonTick]
        while (barIdx < masterBars.length) {
            const bar = masterBars[barIdx];
            if (bar.start > horizonTick) break;

            const num = bar.timeSignatureNumerator || 4;
            const den = bar.timeSignatureDenominator || 4;
            const beatTicks = Math.round(3840 / den); // 960 for /4, 480 for /8
            const barEnd =
                barIdx + 1 < masterBars.length ? masterBars[barIdx + 1].start : bar.start + num * beatTicks;

            const subStep = beatTicks / sub;

            for (let beat = 0; beat < num; beat++) {
                for (let s = 0; s < sub; s++) {
                    const eventTick = Math.round(bar.start + beat * beatTicks + s * subStep);
                    if (eventTick >= barEnd) break;
                    if (eventTick < audibleTickNow - 20) continue;
                    if (eventTick > horizonTick) break;
                    if (this.scheduledTicks.has(eventTick)) continue;

                    const when = ctxTime + synthDelaySec + (eventTick - anchorTick) / ticksPerSec;
                    if (when < now - 0.025) continue;

                    this.scheduledTicks.add(eventTick);

                    const kind: "accent" | "beat" | "sub" =
                        s > 0
                            ? "sub"
                            : beat === 0 && this.config.accentFirstBeat
                              ? "accent"
                              : "beat";

                    this.scheduleClick(
                        ctx,
                        when,
                        kind,
                        {
                            beatIndex: beat,
                            subIndex: s,
                            beatsPerBar: num,
                        },
                        visualDelaySec,
                    );
                }
            }
            barIdx++;
        }

        // Prune old ticks from the dedup set
        if (this.scheduledTicks.size > 128) {
            const cutoff = audibleTickNow - 960;
            for (const t of this.scheduledTicks) {
                if (t < cutoff) this.scheduledTicks.delete(t);
            }
        }
    }

    // -------------------------------------------------------------------------
    // Standalone practice metronome mode (works while score is paused)
    // -------------------------------------------------------------------------

    isStandaloneRunning(): boolean {
        return this.standaloneActive;
    }

    startStandalone(bpm: number, beatsPerBar: number) {
        this.stopSynced();
        const ctx = this.ensureOwnedContext();
        if (!ctx) return;

        this.standaloneBpm = Math.max(20, Math.min(300, bpm || 80));
        this.standaloneBeatsPerBar = Math.max(1, Math.min(12, beatsPerBar || 4));
        this.standaloneActive = true;
        this.standaloneStepIndex = 0;
        this.standaloneNextTime = ctx.currentTime + 0.04;

        if (this.standaloneTimer === null) {
            this.standaloneTimer = setInterval(() => this.scheduleStandaloneWindow(), SCHEDULER_INTERVAL_MS);
        }
        this.scheduleStandaloneWindow();
    }

    updateStandaloneTempo(bpm: number, beatsPerBar?: number) {
        this.standaloneBpm = Math.max(20, Math.min(300, bpm || 80));
        if (beatsPerBar !== undefined && beatsPerBar >= 1) {
            this.standaloneBeatsPerBar = beatsPerBar;
        }
    }

    stopStandalone() {
        this.standaloneActive = false;
        if (this.standaloneTimer !== null) {
            clearInterval(this.standaloneTimer);
            this.standaloneTimer = null;
        }
        this.clearPulseTimers();
    }

    private scheduleStandaloneWindow() {
        if (!this.standaloneActive || !this.ownedCtx) return;
        const ctx = this.ownedCtx;
        const now = ctx.currentTime;
        const sub = this.config.subdivision;
        const stepDurationSec = 60 / this.standaloneBpm / sub;
        const totalStepsPerBar = this.standaloneBeatsPerBar * sub;

        if (this.standaloneNextTime < now - 0.1) {
            this.standaloneNextTime = now + 0.02;
        }

        while (this.standaloneNextTime < now + LOOKAHEAD_SEC) {
            const stepInBar = this.standaloneStepIndex % totalStepsPerBar;
            const beat = Math.floor(stepInBar / sub);
            const subIdx = stepInBar % sub;

            const kind: "accent" | "beat" | "sub" =
                subIdx > 0
                    ? "sub"
                    : beat === 0 && this.config.accentFirstBeat
                      ? "accent"
                      : "beat";

            this.scheduleClick(ctx, this.standaloneNextTime, kind, {
                beatIndex: beat,
                subIndex: subIdx,
                beatsPerBar: this.standaloneBeatsPerBar,
            });

            this.standaloneStepIndex++;
            this.standaloneNextTime += stepDurationSec;
        }
    }

    destroy() {
        this.stopSynced();
        this.stopStandalone();
        this.sharedCtx = null;
        if (this.ownedCtx && this.ownedCtx.state !== "closed") {
            this.ownedCtx.close().catch(() => {});
        }
        this.ownedCtx = null;
    }
}

export const metronomeEngine = new MetronomeEngine();
