<script>
import {
    ActionBuffer,
    baseURL,
    checkFetch,
    connectSocketIO,
    convertAlphaTexSyncPoint,
    findPreferredTrack,
    generalError,
    getInstrumentName,
    getSetting,
    isFirefox,
    releaseWakeLock,
    requestWakeLock,
} from "../app.js";
import { defineComponent } from "vue";
import { BDropdown, BDropdownDivider, BDropdownItem } from "bootstrap-vue-next";
import { notify } from "@kyvg/vue3-notification";
import { FontAwesomeIcon } from "@fortawesome/vue-fontawesome";
import { isLoggedIn } from "../auth-client.js";
import { getKeySignature } from "../util.ts";
import { countIn } from "../count-in.ts";
import { metronomeEngine } from "../metronome.ts";
import { setupSelection } from "../selection.ts";
import { SettingSchema } from "../zod.ts";

const alphaTab = await import("@coderline/alphatab");
const { FingeringMode, LayoutMode, NotationElement, PlayerOutputMode, ScrollMode, StaveProfile } = alphaTab;

function isGuitarProgram(program) {
    return typeof program === "number" && program >= 24 && program <= 31;
}

function getHarmonicChannelForTrack(trackIndex) {
    return 11 + (trackIndex % 4);
}

function scoreHasHarmonics(score) {
    if (!score?.tracks) return false;
    for (const track of score.tracks) {
        if (track.isPercussion || !isGuitarProgram(track.playbackInfo?.program)) continue;
        for (const staff of track.staves || []) {
            for (const bar of staff.bars || []) {
                for (const voice of bar.voices || []) {
                    for (const beat of voice.beats || []) {
                        for (const note of beat.notes || []) {
                            if (note.isHarmonic) return true;
                        }
                    }
                }
            }
        }
    }
    return false;
}

class VoiceFilterMidiGenerator extends alphaTab.midi.MidiFileGenerator {
    constructor(score, settings, handler, mutedVoices) {
        super(score, settings, handler);
        this.mutedVoices = mutedVoices;
        this.harmonicTracks = new Set();
        for (const track of score?.tracks || []) {
            if (!track.isPercussion && isGuitarProgram(track.playbackInfo?.program)) {
                this.harmonicTracks.add(track.index);
            }
        }
    }

    _generateTrack(track) {
        super._generateTrack(track);
        if (this.harmonicTracks.has(track.index)) {
            const hCh = getHarmonicChannelForTrack(track.index);
            this._generateChannel(track, hCh, {
                volume: track.playbackInfo.volume,
                balance: track.playbackInfo.balance,
                bank: 0,
                program: 31,
            });
        }
    }

    _determineChannel(track, note) {
        if (this.harmonicTracks.has(track.index)) {
            if (note.isHarmonic) {
                return getHarmonicChannelForTrack(track.index);
            }
            let cur = note;
            while (cur.isTieDestination && cur.tieOrigin) {
                cur = cur.tieOrigin;
                if (cur.isHarmonic) return getHarmonicChannelForTrack(track.index);
            }
            cur = note;
            while (cur.isTieOrigin && cur.tieDestination) {
                cur = cur.tieDestination;
                if (cur.isHarmonic) return getHarmonicChannelForTrack(track.index);
            }
        }
        return super._determineChannel(track, note);
    }

    _generateVoice(voice, barStartTick, track, bar, channel) {
        if (this.mutedVoices && this.mutedVoices.has(voice.index)) {
            return;
        }
        return super._generateVoice(voice, barStartTick, track, bar, channel);
    }
}

const ZOOM_STEPS = [0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5];
const SPEED_PRESETS = [50, 65, 75, 85, 100, 115];

const speedActionBuffer = new ActionBuffer(150);
const syncOffsetYoutubeActionBuffer = new ActionBuffer(200);
const syncOffsetAudioActionBuffer = new ActionBuffer(200);

export default defineComponent({
    /**
     * @type {SocketIOClient.Socket}
     */
    socket: null,

    /**
     * @type {alphaTab.AlphaTabApi}
     */
    api: null,

    audioHandler: null,

    alphaTabYoutubeHandler: null,

    youtubePlayer: null,

    components: { FontAwesomeIcon, BDropdownDivider, BDropdownItem, BDropdown },
    emits: ["setFixedHeader"],
    data() {
        return {
            isLoggedIn: false,
            title: "",
            artist: "",
            youtube: {},
            tabID: -1,
            tracks: [],
            showTrackList: false,
            showAudioList: false,
            showDisplayMenu: false,
            showSpeedMenu: false,
            showMetronomeMenu: false,
            speedPresets: SPEED_PRESETS,
            scoreTempo: 120,
            currentBaseTempo: 120,
            currentModifiedTempo: 120,
            tapTimes: [],
            metronomeSound: "woodblock",
            metronomeSubdivision: 1,
            metronomeAccent: true,
            metronomeVolume: 72,
            metronomeSubtoneVolume: 55,
            standaloneMetronome: false,
            activeBeatIndex: -1,
            activeSubIndex: 0,
            currentBeatsPerBar: 4,
            currentTimeSignatureLabel: "4/4",
            showAllTracks: false,
            trackVolumes: {},
            voiceCount: 1,
            mutedVoices: {},
            cursorSyncRaf: null,
            lastSynthPos: null,
            measuredScriptProcLeadMs: null,
            synthReady: false,
            pendingPlayOnReady: false,
            lastRenderedTick: null,
            playStartTick: 0,
            origCursorUpdateTick: null,
            tab: {},
            playing: false,
            enableCountIn: false,
            enableMetronome: false,
            isCountingIn: false,
            seekDownBeat: null,
            enableBackingTrack: true,
            isLooping: false,
            speed: 100,
            masterVolume: 100,
            isMuted: false,
            lastNonZeroVolume: 100,
            ready: false,
            selectedTrack: 0,
            soloTrackID: -1,
            muteTrackList: {},
            currentAudio: "synth",
            youtubeList: [],
            audioList: [],
            audio: {},
            scrollMode: ScrollMode.Continuous,
            keySignature: "",
            playbackRange: null,
            savedPlaybackRange: null,
            playbackRangeRestoreTimer: undefined,
            selectionController: null,
            keepAwakeContext: null,

            keyEvents: (e) => {
                // Do not handle these tagName, because the only input is sync point, it is weird when play space to test the sync point
                // It will type a space in the input instead of playing the music
                const el = e.target;
                const isTextEditor =
                    el &&
                    (el.tagName === "TEXTAREA" ||
                        el.tagName === "SELECT" ||
                        el.isContentEditable ||
                        (el.tagName === "INPUT" && el.type !== "number" && el.type !== "range"));
                if (isTextEditor) {
                    return;
                }
                const isEditable =
                    el &&
                    ((el.tagName === "INPUT" && el.type !== "range") ||
                        el.tagName === "TEXTAREA" ||
                        el.tagName === "SELECT" ||
                        el.isContentEditable);

                if (e.code === "Space") {
                    e.preventDefault();
                    this.playPause();
                } else if (e.code === "ArrowLeft") {
                    e.preventDefault();
                    this.moveToBar(-1);
                } else if (e.code === "ArrowRight") {
                    e.preventDefault();
                    this.moveToBar(1);
                } else if (e.code === "ArrowUp") {
                    e.preventDefault();
                    const result = this.playFromHighlightedRange();

                    // Also act as the key S if not highlighted
                    if (!result) {
                        this.playFromFirstBarContainingNotes(-2);
                    }
                } else if (e.code === "KeyS") {
                    e.preventDefault();
                    this.playFromFirstBarContainingNotes(-2);
                } else if (!isEditable && !e.ctrlKey && !e.metaKey && !e.altKey) {
                    if (e.key === "-" || e.code === "Minus" || e.code === "NumpadSubtract") {
                        e.preventDefault();
                        this.zoomOut();
                    } else if (e.key === "=" || e.key === "+" || e.code === "Equal" || e.code === "NumpadAdd") {
                        e.preventDefault();
                        this.zoomIn();
                    } else if (e.code === "KeyM") {
                        e.preventDefault();
                        this.toggleMasterMute();
                    } else if (e.code === "Home") {
                        e.preventDefault();
                        this.resetToStart();
                    } else if (this.isDoublePageActive && (e.code === "PageDown" || e.key === "]")) {
                        e.preventDefault();
                        this.nextSpread();
                    } else if (this.isDoublePageActive && (e.code === "PageUp" || e.key === "[")) {
                        e.preventDefault();
                        this.prevSpread();
                    }
                }
            },
            setting: {},
            globalSetting: {},
            hasTabOverrides: false,
            simpleSyncSecond: -1,
            toolbarAutoHide: false,
            isInitializingAudio: false, // Flag to prevent sync point clearing during audio init
            viewportWidth: typeof window !== "undefined" ? window.innerWidth : 1280,
            viewportHeight: typeof window !== "undefined" ? window.innerHeight : 800,
            spreadPages: [],
            spreadTotalHeight: 0,
            currentSpread: 0,
            totalPages: 0,
            totalSpreads: 0,
            hasRestoredPosition: false,
            showTexEditor: false,
            texDraft: "",
            texOriginal: "",
            texLoading: false,
            texSaving: false,
            texError: "",
            texStatus: "",
        };
    },
    computed: {
        animatedCursor() {
            return this.setting.cursor === "animated";
        },

        zoomPercent() {
            return Math.round((this.setting.scale ?? 1) * 100);
        },

        canZoomOut() {
            return (this.setting.scale ?? 1) > ZOOM_STEPS[0] + 0.001;
        },

        canZoomIn() {
            return (this.setting.scale ?? 1) < ZOOM_STEPS[ZOOM_STEPS.length - 1] - 0.001;
        },

        syncMethod() {
            if (this.currentAudio.startsWith("youtube-")) {
                return this.youtube.syncMethod;
            } else if (this.currentAudio.startsWith("audio-")) {
                return this.audio.syncMethod;
            } else {
                return undefined;
            }
        },

        isClassicalNylonTrack() {
            const track = this.tracks.find((t) => t.id === this.selectedTrack) ?? this.tracks[this.selectedTrack];
            return track?.program === 24;
        },

        effectiveBpm() {
            const base = this.currentBaseTempo || this.scoreTempo || 120;
            return Math.max(20, Math.round(base * (this.speed / 100)));
        },

        isTempoModified() {
            return Math.abs(this.speed - 100) >= 0.4;
        },

        tempoSliderMax() {
            return Math.max(220, Math.round((this.scoreTempo || 120) * 2));
        },

        metronomeSubdivisionBadge() {
            const badges = { 1: "", 2: "♫", 3: "♪³", 4: "♬" };
            return badges[this.metronomeSubdivision] || "";
        },

        hasAnyPartMuted() {
            return (
                Object.values(this.muteTrackList).some(Boolean) ||
                Object.values(this.mutedVoices).some(Boolean)
            );
        },

        partsButtonLabel() {
            if (this.showAllTracks && this.tracks.length > 1) {
                return `All Parts (${this.tracks.length})`;
            }
            if (this.tracks.length > 0) {
                const track = this.tracks.find((t) => t.id === this.selectedTrack) ?? this.tracks[0];
                return track?.name || "Part";
            }
            return "Loading...";
        },

        voiceLabels() {
            const count = this.voiceCount || 1;
            if (count <= 1) return [];
            if (count === 2) {
                return [
                    { id: 0, name: "Upper Voice (Melody)" },
                    { id: 1, name: "Lower Voice (Bass)" },
                ];
            }
            return Array.from({ length: count }, (_, i) => ({
                id: i,
                name: i === 0 ? "Voice 1 (Melody)" : i === count - 1 ? `Voice ${i + 1} (Bass)` : `Voice ${i + 1}`,
            }));
        },

        synthSourceLabel() {
            return this.isClassicalNylonTrack ? "Nylon Guitar" : "Synth";
        },

        currentAudioLabel() {
            if (this.currentAudio === "synth") {
                return this.synthSourceLabel;
            } else if (this.currentAudio === "backingTrack") {
                return "Backing";
            } else if (this.currentAudio.startsWith("youtube-")) {
                return "YouTube";
            } else if (this.currentAudio.startsWith("audio-")) {
                return "Audio";
            } else if (this.currentAudio === "none") {
                return "Muted";
            }
            return "Audio";
        },

        effectiveMasterVolume() {
            if (this.currentAudio === "none" || this.isMuted || this.masterVolume <= 0) {
                return 0;
            }
            return Math.max(0, Math.min(1, this.masterVolume / 100));
        },

        displayedVolume() {
            if (this.currentAudio === "none" || this.isMuted) {
                return 0;
            }
            return this.masterVolume;
        },

        volumeIcon() {
            if (this.currentAudio === "none" || this.isMuted || this.masterVolume === 0) {
                return "volume-xmark";
            }
            if (this.masterVolume < 50) {
                return "volume-low";
            }
            return "volume-high";
        },

        canUseDoublePage() {
            return this.setting.scoreStyle !== "horizontal-tab" && this.viewportWidth >= 1024;
        },

        isDoublePageActive() {
            return this.setting.pageLayout === "double" && this.canUseDoublePage;
        },

        spreadLabel() {
            if (this.totalPages <= 0) return "";
            const left = this.currentSpread * 2 + 1;
            const right = Math.min(this.totalPages, left + 1);
            return left === right
                ? `Page ${left} / ${this.totalPages}`
                : `Pages ${left}–${right} / ${this.totalPages}`;
        },

        doublePageMetrics() {
            const gutter = 28;
            const spreadWidth = Math.min(Math.max(960, this.viewportWidth - 36), 1680);
            const colWidth = Math.floor((spreadWidth - gutter) / 2);
            return {
                gutter,
                colWidth,
                totalWidth: colWidth * 2 + gutter,
            };
        },

        scoreCanvasStyle() {
            if (this.setting.scoreStyle === "horizontal-tab") {
                return { maxWidth: "100%" };
            }
            if (this.isDoublePageActive) {
                const { totalWidth } = this.doublePageMetrics;
                return {
                    maxWidth: `${totalWidth + 20}px`,
                    minHeight: this.spreadTotalHeight > 0 ? `${this.spreadTotalHeight + 48}px` : undefined,
                };
            }
            const widthMap = {
                narrow: "860px",
                page: "1040px",
                wide: "1280px",
                full: "100%",
            };
            const maxWidth = widthMap[this.setting.pageWidth || "page"] || "1040px";
            return { maxWidth };
        },

        isAlphaTexTab() {
            return Boolean(this.tab?.originalFilename?.toLowerCase().endsWith(".tex"));
        },

        texDirty() {
            return this.texDraft !== this.texOriginal;
        },
    },

    watch: {
        async simpleSyncSecond(newVal, oldVal) {
            if (!this.api) {
                return;
            }

            // Skip if we're in the middle of initializing audio to prevent clearing sync points
            if (this.isInitializingAudio) {
                console.log("Skipping simpleSyncSecond watcher during audio initialization");
                return;
            }

            let obj;

            if (this.currentAudio.startsWith("youtube-")) {
                if (!this.youtube) {
                    return;
                }
                obj = this.youtube;
            } else if (this.currentAudio.startsWith("audio-")) {
                if (!this.audio) {
                    return;
                }
                obj = this.audio;
            }

            this.pause();

            obj.simpleSync = this.simpleSyncSecond * 1000;

            // Bug? If change to EnabledExternalMedia, andthis.api.updateSettings(), this sync point can not be applied correctly.
            // So it must change to EnabledSynthesizer first, then change to EnabledExternalMedia
            this.api.settings.player.playerMode = alphaTab.PlayerMode.EnabledSynthesizer;
            this.api.updateSettings();

            this.simpleSync(obj.simpleSync);

            // Restore
            this.api.settings.player.playerMode = alphaTab.PlayerMode.EnabledExternalMedia;
            this.api.updateSettings();

            // Save
            if (this.currentAudio.startsWith("youtube-")) {
                this.api.player.output.handler = this.alphaTabYoutubeHandler;
                syncOffsetYoutubeActionBuffer.run(() => {
                    if (oldVal !== -1) {
                        this.saveYoutube();
                    }
                });
            } else {
                this.api.player.output.handler = this.audioHandler;
                syncOffsetAudioActionBuffer.run(() => {
                    if (oldVal !== -1) {
                        this.saveAudio();
                    }
                });
            }
        },

        "youtube.simpleSync"() {
            if (!this.api || !this.youtube) {
                return;
            }
            this.simpleSyncSecond = parseFloat((this.youtube.simpleSync / 1000).toFixed(2));
        },

        "audio.simpleSync"() {
            if (!this.api || !this.audio) {
                return;
            }
            this.simpleSyncSecond = parseFloat((this.audio.simpleSync / 1000).toFixed(2));
        },

        playing() {
            if (!this.api) {
                return;
            }

            if (this.playing) {
                // Stop standalone practice metronome cleanly before handing off to score-synced playback
                if (this.standaloneMetronome) {
                    this.stopStandaloneMetronome();
                }

                // Keep the endpoint open for keyboard play (no pointerdown)
                this.keepAudioDeviceAwake();

                this.api.settings.player.scrollMode = this.scrollMode;
                this.api.updateSettings();

                // Always keep alphaTab's built-in metronome and native count-in disabled;
                // our Web Audio metronome & count-in avoid AlphaTab 1.8.4's _notPlayedSamples deadlock.
                this.api.metronomeVolume = 0;
                this.api.countInVolume = 0;

                // Unlock AlphaTab's WebAudio output synchronously on the user gesture
                // so delayed playback after count-in is never blocked by autoplay policy.
                this.attachAudioLatencyProbe();
                try {
                    this.api.player?.output?.activate?.();
                } catch {
                    // ignore
                }
                const out = this.api.player?.output;
                if (out && typeof out._requestedBufferCount === "number" && out._requestedBufferCount > 0) {
                    out._requestedBufferCount = 0;
                }

                if (this.enableCountIn && this.needsCustomCountIn()) {
                    this.startExternalCountIn();
                } else {
                    this.api.play();
                }

                if (this.enableMetronome) {
                    const sharedCtx = this.api?.player?.output?.context || null;
                    metronomeEngine.unlock(sharedCtx);
                    metronomeEngine.startSynced(sharedCtx);
                }

                this.startCursorSyncLoop();
                requestWakeLock();
            } else {
                const savedTick = this.api?.tickPosition ?? 0;
                this.stopCursorSyncLoop();
                metronomeEngine.stopSynced();
                this.activeBeatIndex = -1;
                countIn.cancel();
                this.isCountingIn = false;
                if (this.currentAudio === "synth") {
                    this.resetSynthToTick(savedTick);
                } else {
                    this.api.pause();
                }
                this.saveLastTick(savedTick);
            }

            // Hide the cursor when playing
            if (this.setting.cursor === "invisible" || this.setting.cursor === "bar") {
                const cursor = document.querySelector(".at-cursor-beat");
                if (cursor) {
                    if (this.playing) {
                        console.log("Hide cursor");
                        cursor.classList.add("invisible");
                    } else {
                        console.log("Show cursor");
                        cursor.classList.remove("invisible");
                    }
                }
            }

            // Show the bar cursor if enabled
            if (this.setting.cursor === "bar") {
                const barCursor = document.querySelector(".at-cursor-bar");
                if (barCursor) {
                    barCursor.classList.add("enable");
                }
            }
        },

        enableCountIn() {
            if (!this.api) {
                return;
            }
            this.applyCountInVolume();
            this.setConfig("enableCountIn", this.enableCountIn);
        },

        enableMetronome() {
            if (!this.api) {
                return;
            }
            // Our custom Web Audio metronomeEngine handles all metronome sounds (subdivisions, triplets, accents)
            this.api.metronomeVolume = 0;
            this.setConfig("enableMetronome", this.enableMetronome);
            if (this.playing) {
                if (this.enableMetronome) {
                    const sharedCtx = this.api?.player?.output?.context || null;
                    metronomeEngine.unlock(sharedCtx);
                    metronomeEngine.startSynced(sharedCtx);
                    if (this.lastSynthPos) {
                        this.pushMetronomeSyncAnchor(
                            this.lastSynthPos.tick,
                            this.lastSynthPos.modifiedTempo,
                            this.lastSynthPos.ctxTime,
                        );
                    }
                } else {
                    metronomeEngine.stopSynced();
                    this.activeBeatIndex = -1;
                }
            }
        },

        isLooping() {
            if (!this.api) {
                return;
            }
            this.api.isLooping = this.isLooping;
            this.setConfig("isLooping", this.isLooping);
        },

        speed(newVal) {
            if (!this.api) {
                return;
            }
            let speed = Number(newVal);

            if (typeof speed !== "number" || isNaN(speed)) {
                speed = 100;
            } else if (speed < 20) {
                speed = 20;
            } else if (speed > 400) {
                speed = 400;
            }

            // Update standalone metronome immediately so tempo feels instant
            metronomeEngine.updateStandaloneTempo(this.effectiveBpm, this.currentBeatsPerBar);
            if (this.playing && this.enableMetronome) {
                metronomeEngine.resetSyncHistory();
            }

            // Rate limit the speed change action (4 decimal places for exact BPM accuracy)
            speedActionBuffer.run(() => {
                if (!this.api) return;
                this.api.playbackSpeed = parseFloat((speed / 100).toFixed(4));
                this.setConfig("speed", parseFloat(speed.toFixed(2)));
            });
        },

        // Switch Audio Source
        async currentAudio() {
            console.log("Switching audio to:", this.currentAudio);

            if (!this.api) {
                return;
            }

            // alphaTab's native count-in only works on the synthesizer player, so reset
            // its volume here to avoid a silent count-in running on external media.
            this.applyCountInVolume();

            // Save the playback range before switching audio source.
            const range = this.api.playbackRange;
            if (range) {
                this.savedPlaybackRange = { startTick: range.startTick, endTick: range.endTick };
            }

            this.applyMasterVolume();

            if (this.currentAudio === "synth") {
                await this.initSynth();
            } else if (this.currentAudio === "backingTrack") {
                this.api.settings.player.playerMode = alphaTab.PlayerMode.EnabledBackingTrack;
                this.api.updateSettings();
                this.pause();
            } else if (this.currentAudio.startsWith("youtube-")) {
                const videoID = this.currentAudio.substring(8);
                await this.initYoutube(videoID);
            } else if (this.currentAudio.startsWith("audio-")) {
                const filename = this.currentAudio.substring(6);
                await this.initAudio(filename);
            } else if (this.currentAudio === "none") {
                // Workaround: alphaTab.PlayerMode.Disabled is not working, so just mute the volume
                this.api.player.masterVolume = 0;
                this.pause();
            } else {
                // Unknown audio source, fallback to synth
                await this.initSynth();
                notify({
                    type: "error",
                    title: "Error",
                    text: "Unknown audio source, fallback to synth.",
                });
                return;
            }

            this.applyMasterVolume();
            this.setConfig("audio", this.currentAudio);
        },
    },

    // Mounted
    async mounted() {
        this.isLoggedIn = await isLoggedIn();
        this.tabID = this.$route.params.id;
        this.globalSetting = getSetting();
        const tabOverrides = this.loadTabOverrides();
        delete tabOverrides.visualSyncOffsetMs;
        this.hasTabOverrides = Object.keys(tabOverrides).length > 0;
        this.setting = SettingSchema.parse({
            ...this.globalSetting,
            ...tabOverrides,
            visualSyncOffsetMs: this.globalSetting.visualSyncOffsetMs ?? 0,
        });
        this.toolbarHidden = this.setting.toolbarAutoHide;
        this.loadSavedVolume();
        this.loadSavedMetronomeSettings();
        metronomeEngine.setOnPulse((ev) => {
            this.activeBeatIndex = ev.beatIndex;
            this.activeSubIndex = ev.subIndex;
            if (ev.beatsPerBar > 0) {
                this.currentBeatsPerBar = ev.beatsPerBar;
            }
        });
        const urlParams = new URLSearchParams(window.location.search);

        try {
            // Override trackID if provided in URL
            const trackParam = urlParams.get("track");
            if (trackParam) {
                const id = parseInt(trackParam);
                if (!isNaN(id)) {
                    this.setConfig("trackID", id);
                }
            }

            // Override audio source if provided in URL
            const audioParam = urlParams.get("audio");
            if (audioParam) {
                this.setConfig("audio", audioParam);
            }

            const trackID = this.getConfig("trackID", -1);

            // Load the AlphaTab
            await this.load(trackID);

            window.addEventListener("keydown", this.keyEvents);

            this._resizeTimer = null;
            this._onWindowResize = () => {
                clearTimeout(this._resizeTimer);
                this._resizeTimer = setTimeout(() => {
                    const prevDouble = this.isDoublePageActive;
                    const prevCol = this.doublePageMetrics.colWidth;
                    this.viewportWidth = window.innerWidth;
                    this.viewportHeight = window.innerHeight;
                    const nextDouble = this.isDoublePageActive;
                    const nextCol = this.doublePageMetrics.colWidth;
                    if (prevDouble !== nextDouble || (nextDouble && Math.abs(prevCol - nextCol) > 8)) {
                        this.syncContainerWidthForLayout();
                        if (this.api) {
                            this.api.render();
                        }
                    }
                }, 140);
            };
            window.addEventListener("resize", this._onWindowResize);

            // Warm up the audio device on first interaction
            window.addEventListener("pointerdown", this.keepAudioDeviceAwake, { once: true });

            // Close open lists when clicking outside
            this._onDocumentClick = (e) => {
                try {
                    // Track list
                    if (this.showTrackList) {
                        const sel = this.$refs.trackSelector;
                        const list = this.$refs.trackList;
                        if (sel && list && !sel.contains(e.target) && !list.contains(e.target)) {
                            this.showTrackList = false;
                        }
                    }

                    // Audio list
                    if (this.showAudioList) {
                        const sel = this.$refs.audioSelector;
                        const list = this.$refs.audioList;
                        if (sel && list && !sel.contains(e.target) && !list.contains(e.target)) {
                            this.showAudioList = false;
                        }
                    }

                    // Display popover
                    if (this.showDisplayMenu) {
                        const sel = this.$refs.displaySelector;
                        const menu = this.$refs.displayMenu;
                        if (sel && menu && !sel.contains(e.target) && !menu.contains(e.target)) {
                            this.showDisplayMenu = false;
                        }
                    }

                    // Speed popover
                    if (this.showSpeedMenu) {
                        const sel = this.$refs.speedSelector;
                        const menu = this.$refs.speedMenu;
                        if (sel && menu && !sel.contains(e.target) && !menu.contains(e.target)) {
                            this.showSpeedMenu = false;
                        }
                    }

                    // Metronome popover
                    if (this.showMetronomeMenu) {
                        const sel = this.$refs.metronomeSelector;
                        const menu = this.$refs.metronomeMenu;
                        if (sel && menu && !sel.contains(e.target) && !menu.contains(e.target)) {
                            this.showMetronomeMenu = false;
                        }
                    }
                } catch (err) {
                    console.error(err);
                }
            };
            window.addEventListener("click", this._onDocumentClick);

            this._onPageHide = () => {
                if (this.api && this.hasRestoredPosition && this.api.tickPosition !== undefined) {
                    this.saveLastTick(this.api.tickPosition);
                }
            };
            window.addEventListener("pagehide", this._onPageHide);
        } catch (e) {
            notify({
                type: "error",
                title: "Error",
                text: e.message,
            });
        }

        // Keep the screen awake for the entire time this score is open (even while paused/reading)
        requestWakeLock();

        await this.initSocketIO();

        console.log("Mounted");
    },
    beforeUnmount() {
        console.log("Before unmount");
        releaseWakeLock();
        if (this.api && this.hasRestoredPosition && this.api.tickPosition !== undefined) {
            this.saveLastTick(this.api.tickPosition);
        }
        this.destroyContainer();
        window.removeEventListener("keydown", this.keyEvents);
        window.removeEventListener("pointerdown", this.keepAudioDeviceAwake);
        if (this._onWindowResize) {
            window.removeEventListener("resize", this._onWindowResize);
            this._onWindowResize = undefined;
        }
        if (this._onPageHide) {
            window.removeEventListener("pagehide", this._onPageHide);
            this._onPageHide = undefined;
        }
        clearTimeout(this._resizeTimer);
        this.closeKeepAwakeContext();
        metronomeEngine.destroy();

        if (this._onDocumentClick) {
            window.removeEventListener("click", this._onDocumentClick);
            this._onDocumentClick = undefined;
        }

        this.socket.disconnect();
    },
    methods: {
        async load(trackID) {
            if (this.api) {
                this.destroyContainer();
            }

            const res = await fetch(baseURL + `/api/tab/${this.tabID}`, {
                credentials: "include",
            });

            try {
                await checkFetch(res);
            } catch (e) {
                if (e.message === "Not logged in") {
                    this.$router.push("/login");
                    return;
                } else {
                    throw e;
                }
            }

            const data = await res.json();
            if (data.tab) {
                this.tab = data.tab;
                this.youtubeList = data.youtubeList;
                this.audioList = data.audioList;
            }

            const tempToken = await this.getTempToken();

            // Requested trackID may be invalid, so we need to get the actual trackID used
            trackID = await this.initContainer(tempToken, trackID);

            this.setConfig("trackID", trackID);
        },

        countIn() {
            this.enableCountIn = !this.enableCountIn;
        },

        metronome() {
            metronomeEngine.unlock(this.api?.player?.output?.context || null);
            this.enableMetronome = !this.enableMetronome;
        },

        loop() {
            this.isLooping = !this.isLooping;
        },

        playPause() {
            if (!this.api || !this.ready) {
                return;
            }
            if (this.currentAudio === "synth" && !this.synthReady && !this.api.isReadyForPlayback) {
                this.pendingPlayOnReady = !this.pendingPlayOnReady;
                if (this.pendingPlayOnReady) {
                    this.keepAudioDeviceAwake();
                    try {
                        this.api.player?.output?.activate?.();
                    } catch {
                        // ignore
                    }
                }
                return;
            }

            this.playing = !this.playing;
        },

        play() {
            if (!this.api || !this.ready) {
                return;
            }
            if (this.currentAudio === "synth" && !this.synthReady && !this.api.isReadyForPlayback) {
                this.pendingPlayOnReady = true;
                this.keepAudioDeviceAwake();
                try {
                    this.api.player?.output?.activate?.();
                } catch {
                    // ignore
                }
                return;
            }
            this.playing = true;
        },

        pause() {
            this.pendingPlayOnReady = false;
            if (!this.api || !this.ready) {
                return;
            }
            this.playing = false;
        },

        /**
         * Cleanly stop AlphaSynth and position it at `targetTick`.
         *
         * AlphaTab 1.8.4's `pause()` discards buffered WebAudio samples without
         * resetting `_notPlayedSamples` (and triggers `_onPlayerStateChanged`
         * which can yank `tickPosition` back to the stale beat). That causes
         * `checkForFinish()` to deadlock at `playbackRange.endTick` or count-in end.
         * Calling `stop()` resets `_notPlayedSamples = 0`, sequencer state, and
         * emits `stopped: true`, keeping seeks and restarts deadlock-free.
         */
        resetSynthToTick(targetTick) {
            if (!this.api) {
                return;
            }
            // Immediately disconnect WebAudio output on the main thread BEFORE posting stop()
            // so zero stale `samplesPlayed` packets from the previous audio buffer can arrive
            // at the worker after seek/stop and permanently push _timePosition ahead of audio.
            const out = this.api.player?.output;
            try {
                out?.pause?.();
                out?.resetSamples?.();
            } catch {
                // ignore
            }
            if (out && typeof out._requestedBufferCount === "number") {
                out._requestedBufferCount = 0;
            }
            this.api.stop();
            this.lastSynthPos = null;
            this.lastRenderedTick = null;
            this.playStartTick = targetTick;
            metronomeEngine.resetSyncHistory();
            this.api.tickPosition = targetTick;
        },

        /**
         * Start (or restart) playback, optionally seeking to `targetTick`.
         *
         * The `playing` watcher only reacts to state changes, so restarting while
         * already playing (e.g. the "Restart" button, loop+count-in, or beat click)
         * resets the synth cleanly and launches playback (or count-in) directly.
         */
        startPlayback(targetTick = null) {
            if (!this.api || !this.ready) {
                return;
            }

            const seekTick = targetTick !== null ? targetTick : (this.api.tickPosition ?? 0);

            if (this.playing) {
                countIn.cancel();
                this.isCountingIn = false;

                if (this.currentAudio === "synth") {
                    this.resetSynthToTick(seekTick);
                } else {
                    this.api.pause();
                    if (targetTick !== null) {
                        this.api.tickPosition = seekTick;
                    }
                }

                try {
                    this.api.player?.output?.activate?.();
                } catch {
                    // ignore
                }

                if (this.enableCountIn && this.needsCustomCountIn()) {
                    this.startExternalCountIn();
                } else {
                    this.api.play();
                }

                this.startCursorSyncLoop();
            } else {
                if (targetTick !== null) {
                    this.api.tickPosition = seekTick;
                }
                this.play();
            }
        },

        /**
         * Play from the beginning of highlighted range
         * Do nothing if no bar is highlighted
         */
        playFromHighlightedRange() {
            if (!this.api || !this.ready) {
                return;
            }

            const playbackRange = this.api.playbackRange;
            if (!playbackRange) {
                return false;
            }

            this.startPlayback(playbackRange.startTick);
            return true;
        },

        /**
         * A stable identifier for a beat, used to tell a plain click on a beat
         * from a drag-selection. Different model instances can represent the
         * same logical beat (e.g. multiple voices), so compare bar + beat + tick.
         * @param beat The beat from a beatMouseDown/beatMouseUp event
         * @returns {string | null}
         */
        getBeatKey(beat) {
            const modelBeat = beat ? beat.beat ?? beat : null;
            const bar = modelBeat && modelBeat.voice ? modelBeat.voice.bar : null;
            if (!bar) {
                return null;
            }
            return `${bar.index}:${modelBeat.index}:${modelBeat.absolutePlaybackStart}`;
        },

        /**
         * Keep the audio endpoint awake with a silent WebAudio graph.
         * Firefox drops the device while external audio is paused (~0.5-1s to wake).
         */
        keepAudioDeviceAwake() {
            if (!isFirefox()) {
                return;
            }

            try {
                if (!this.keepAwakeContext) {
                    // eslint-disable-next-line no-undef
                    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
                    if (!AudioContextClass) {
                        return;
                    }

                    const context = new AudioContextClass();
                    const oscillator = context.createOscillator();
                    const gain = context.createGain();
                    gain.gain.value = 0.00001;
                    oscillator.connect(gain);
                    gain.connect(context.destination);
                    oscillator.start();
                    this.keepAwakeContext = context;
                }

                this.keepAwakeContext.resume?.();
            } catch (e) {
                console.error("Failed to keep the audio device awake", e);
            }
        },

        closeKeepAwakeContext() {
            try {
                this.keepAwakeContext?.close();
            } catch {
                // Already closed
            }
            this.keepAwakeContext = null;
        },

        /**
         * Whether the current audio source uses our custom Web Audio count-in.
         * We use our own cancellable Web Audio count-in for ALL playable sources
         * (including synth) because alphaTab 1.8.4's native count-in can deadlock
         * on stale `_notPlayedSamples` across pause/restart/loop boundaries.
         * @returns {boolean}
         */
        needsCustomCountIn() {
            return this.currentAudio !== "none";
        },

        /**
         * Always disable alphaTab's native count-in so our custom Web Audio
         * count-in handles all sources consistently without worker deadlocks.
         */
        applyCountInVolume() {
            if (!this.api) {
                return;
            }
            this.api.countInVolume = 0;
        },

        /**
         * Get the tempo and time signature at the current playback position,
         * adjusted for the playback speed, to time the count-in beats.
         * @returns {{ bpm: number, beats: number }}
         */
        getCountInInfo() {
            const masterBars = this.api.score.masterBars;
            const tick = this.api.tickPosition ?? 0;

            let bar = masterBars[0];
            let bpm = this.scoreTempo || this.currentBaseTempo || 120;
            for (const masterBar of masterBars) {
                if (masterBar.start <= tick) {
                    bar = masterBar;
                    if (masterBar.tempoAutomations && masterBar.tempoAutomations.length > 0) {
                        const lastTempo = masterBar.tempoAutomations[masterBar.tempoAutomations.length - 1];
                        if (lastTempo && lastTempo.value > 0) {
                            bpm = lastTempo.value;
                        }
                    }
                } else {
                    break;
                }
            }

            const beats = bar.timeSignatureNumerator ?? 4;
            const denom = bar.timeSignatureDenominator ?? 4;
            const playbackSpeed = this.api.playbackSpeed ?? 1;
            const beatBpm = bpm * (denom / 4) * playbackSpeed;
            return { bpm: Math.max(10, beatBpm), beats };
        },

        /**
         * Play a count-in (one bar of metronome beats) via the Web Audio API,
         * then start the actual playback cleanly.
         */
        startExternalCountIn() {
            countIn.cancel();
            this.isCountingIn = true;

            const sharedCtx = this.api?.player?.output?.context || null;
            metronomeEngine.unlock(sharedCtx);

            const { bpm, beats } = this.getCountInInfo();
            countIn.start({
                bpm,
                beats,
                onBeat: (beatIndex, totalBeats) => {
                    metronomeEngine.playCountInBeat(beatIndex, totalBeats, this.api?.player?.output?.context || null);
                },
                onFinished: () => {
                    this.isCountingIn = false;
                    if (this.playing && this.api) {
                        this.lastSynthPos = null;
                        this.lastRenderedTick = null;
                        metronomeEngine.resetSyncHistory();
                        this.api.play();
                    }
                },
            });
        },

        /**
         * Restore the playback range that was saved before switching audio source.
         */
        restorePlaybackRange() {
            if (!this.savedPlaybackRange || !this.api) {
                return;
            }
            const range = this.savedPlaybackRange;
            this.api.playbackRange = range;

            clearTimeout(this.playbackRangeRestoreTimer);
            this.playbackRangeRestoreTimer = setTimeout(() => {
                this.savedPlaybackRange = null;
                this.playbackRangeRestoreTimer = undefined;
            }, 1500);
        },

        /**
         * If a playback range is highlighted, move the cursor to its start.
         * Switching audio sources re-creates the player / external element at
         * position 0, which drags the cursor back to the first bar.
         */
        seekToHighlightedRangeStart() {
            const range = this.api?.playbackRange;
            if (range) {
                this.api.tickPosition = range.startTick;
            }
        },

        /**
         * Play from the first bar containing notes in the current track
         * If offset is provided, play from the first bar containing notes after the offset bar
         */
        playFromFirstBarContainingNotes(offset = 0) {
            if (!this.api || !this.ready) {
                return;
            }

            // Find the first bar containing notes in the current track
            const track = this.api.score.tracks[this.selectedTrack];

            let targetBar = null;

            // Check the first staff only
            for (let i = 0; i < track.staves[0].bars.length; i++) {
                const bar = track.staves[0].bars[i];

                // See if bar contains any notes by scanning voices -> beats -> notes
                let hasNotes = false;
                if (bar && bar.voices) {
                    for (const voice of bar.voices) {
                        if (!voice || !voice.beats) continue;
                        for (const beat of voice.beats) {
                            if (beat && beat.notes && beat.notes.length > 0) {
                                hasNotes = true;
                                break;
                            }
                        }
                        if (hasNotes) break;
                    }
                }

                // Apply offset
                if (hasNotes) {
                    const bars = track.staves[0].bars;
                    // clamp target index between 0 and last bar index
                    const targetIndex = Math.max(0, Math.min(i + offset, bars.length - 1));
                    targetBar = bars[targetIndex];
                    break;
                }
            }

            if (targetBar) {
                const firstBeat = targetBar.voices[0].beats[0];
                api.tickPosition = firstBeat.absoluteDisplayStart;
            }

            this.startPlayback();
        },

        getFileURL(tempToken) {
            return baseURL + `/api/tab/${this.tabID}/file?tempToken=${tempToken}`;
        },

        async getTempToken() {
            const fileURL = baseURL + `/api/tab/${this.tabID}/temp-token`;

            // fetch the file as array buffer
            const response = await fetch(fileURL, {
                credentials: "include",
            });

            if (!response.ok) {
                throw new Error("Failed to get get temp token");
            }
            return (await response.json()).token;
        },

        /**
         * @param tempToken
         * @param trackID
         * @returns {Promise<number>} The actual trackID used
         */
        initContainer(tempToken, trackID) {
            return new Promise((resolve, reject) => {
                if (this.api) {
                    this.destroyContainer();
                }

                if (!(this.$refs.bassTabContainer instanceof HTMLElement)) {
                    reject(new Error("Container element not found"));
                }

                const displayResources = this.getDisplayResourcesJson();

                const layoutMode =
                    this.setting.scoreStyle === "horizontal-tab"
                        ? LayoutMode.Horizontal
                        : LayoutMode.Page;

                this.$emit("setFixedHeader", this.setting.scoreStyle === "horizontal-tab");

                this.syncContainerWidthForLayout();

                this.api = new alphaTab.AlphaTabApi(this.$refs.bassTabContainer, {
                    notation: {
                        // Hide tab rhythm when the score staff is visible (Tab + Score)
                        rhythmMode: alphaTab.TabRhythmMode.Automatic,
                        fingeringMode: this.getAlphaTabFingeringMode(),
                        showLeftHandFingering: this.setting.showLeftHandFingering !== false,
                        showRightHandFingering: this.setting.showRightHandFingering !== false,
                        elements: {
                            scoreTitle: false,
                            scoreSubTitle: false,
                            scoreArtist: false,
                            scoreAlbum: false,
                            scoreWords: false,
                            scoreMusic: false,
                            scoreWordsAndMusic: false,
                            scoreCopyright: false,
                            effectFingering: (this.setting.fingeringMode || "score") !== "hidden",
                        },
                    },
                    core: {
                        file: this.getFileURL(tempToken),
                        //tracks: [trackID],
                        fontDirectory: "/font/",
                        engine: "html5",
                        enableLazyLoading: false,
                    },
                    player: {
                        enablePlayer: true,

                        // Always enable, so we can navigate to any position
                        enableCursor: true,
                        enableAnimatedBeatCursor: this.animatedCursor,
                        enableUserInteraction: true,
                        outputMode: PlayerOutputMode.WebAudioAudioWorklets,
                        // Must be >= 500ms: ScriptProcessor reads 8192 interleaved stereo samples per
                        // callback while each sampleRequest returns 4096 samples, so halfBufferCount
                        // must be >= 2 (_bufferCount >= 5) to avoid 46ms sound / 46ms silence chopping.
                        bufferTimeInMilliseconds: 500,
                        soundFont: "/mytabs-classical.sf2?v=5",
                        // Avoid initial scroll jump in scroll mode, which make it unable to see the title
                        scrollMode: ScrollMode.Off,
                        scrollOffsetY: -50,
                        playerMode: alphaTab.PlayerMode.EnabledSynthesizer,
                    },
                    display: {
                        staveProfile: this.getStaveProfile(),
                        resources: displayResources,
                        layoutMode,
                        scale: this.setting.scale,
                        barsPerRow: this.setting.barsPerRow ?? -1,
                        stretchForce: this.setting.stretchForce ?? 1,
                    },
                });

                this.synthReady = false;
                this.measuredScriptProcLeadMs = null;
                this.attachAudioLatencyProbe();
                this.applyFingeringSettings();

                // Track live modified tempo + AudioContext timestamp for sample-accurate cursor & metronome sync
                this.api.playerPositionChanged.on((e) => {
                    if (!e) {
                        return;
                    }
                    if (e.originalTempo > 0) {
                        this.currentBaseTempo = Math.round(e.originalTempo);
                    }
                    if (e.modifiedTempo > 0) {
                        this.currentModifiedTempo = e.modifiedTempo;
                    }
                    const ctx = this.api?.player?.output?.context;
                    const cursorSpeed = e.originalTempo > 0 ? e.modifiedTempo / e.originalTempo : 1;
                    this.lastSynthPos = {
                        tick: e.currentTick,
                        modifiedTempo: e.modifiedTempo > 0 ? e.modifiedTempo : this.currentModifiedTempo || this.effectiveBpm,
                        cursorSpeed,
                        ctxTime: ctx ? ctx.currentTime : null,
                        perfTime: performance.now(),
                        isSeek: !!e.isSeek,
                    };
                    this.updateCurrentBarMeter(e.currentTick);
                    if (e.isSeek) {
                        this.lastRenderedTick = null;
                        this.playStartTick = e.currentTick;
                        metronomeEngine.resetSyncHistory();
                        this.saveLastTick(e.currentTick);
                    } else if (this.playing && e.currentTick >= 0) {
                        if (this.enableMetronome && !this.isCountingIn) {
                            this.pushMetronomeSyncAnchor(
                                e.currentTick,
                                this.lastSynthPos.modifiedTempo,
                                this.lastSynthPos.ctxTime,
                            );
                        }
                        if (e.currentTick > 0) {
                            const now = Date.now();
                            if (!this._lastSavedTickAt || now - this._lastSavedTickAt >= 1500) {
                                this._lastSavedTickAt = now;
                                this.saveLastTick(e.currentTick);
                            }
                        }
                    }
                });

                // Prevent alphaTab's per-beat CSS transition handler from fighting our 60fps
                // rAF cursor positioning during live Smooth synth playback (which causes flicker).
                this.api.customCursorHandler = {
                    onAttach: (cursors) => this.api?._defaultCursorHandler?.onAttach(cursors),
                    onDetach: (cursors) => this.api?._defaultCursorHandler?.onDetach(cursors),
                    placeBarCursor: (barCursor, beatBounds) => {
                        const barBounds = beatBounds.barBounds.masterBarBounds.visualBounds;
                        const off = this.getSystemOffset(beatBounds);
                        if (this.isDoublePageActive && off.visible === false) {
                            barCursor.setBounds(-9999, -9999, 0, 0);
                            return;
                        }
                        barCursor.setBounds(barBounds.x + off.dx, barBounds.y + off.dy, barBounds.w, barBounds.h);
                    },
                    placeBeatCursor: (beatCursor, beatBounds, startBeatX) => {
                        if (this.currentAudio === "synth" && this.playing && this.animatedCursor) {
                            return;
                        }
                        if (this.isDoublePageActive) {
                            const off = this.ensureBeatSpreadVisible(beatBounds);
                            if (off.visible === false) {
                                beatCursor.stopAnimation();
                                beatCursor.setBounds(-9999, -9999, 0, 0);
                                return;
                            }
                            const barBounds = beatBounds.barBounds.masterBarBounds.visualBounds;
                            beatCursor.stopAnimation();
                            beatCursor.setBounds(startBeatX + off.dx, barBounds.y + off.dy, 1, barBounds.h);
                        } else if (this.api?._defaultCursorHandler) {
                            this.api._defaultCursorHandler.placeBeatCursor(beatCursor, beatBounds, startBeatX);
                        } else {
                            const barBounds = beatBounds.barBounds.masterBarBounds.visualBounds;
                            beatCursor.stopAnimation();
                            beatCursor.setBounds(startBeatX, barBounds.y, 1, barBounds.h);
                        }
                    },
                    transitionBeatCursor: (beatCursor, beatBounds, startBeatX, nextBeatX, duration, cursorMode) => {
                        if (this.currentAudio === "synth" && this.playing && this.animatedCursor) {
                            return;
                        }
                        if (this.isDoublePageActive) {
                            const off = this.ensureBeatSpreadVisible(beatBounds);
                            if (off.visible === false) {
                                beatCursor.stopAnimation();
                                beatCursor.setBounds(-9999, -9999, 0, 0);
                                return;
                            }
                            const barBounds = beatBounds.barBounds.masterBarBounds.visualBounds;
                            beatCursor.stopAnimation();
                            beatCursor.setBounds(startBeatX + off.dx, barBounds.y + off.dy, 1, barBounds.h);
                            if (typeof beatCursor.transitionToX === "function" && duration > 0 && cursorMode !== 0) {
                                beatCursor.transitionToX(duration, nextBeatX + off.dx);
                            }
                        } else if (this.api?._defaultCursorHandler) {
                            this.api._defaultCursorHandler.transitionBeatCursor(
                                beatCursor,
                                beatBounds,
                                startBeatX,
                                nextBeatX,
                                duration,
                                cursorMode,
                            );
                        }
                    },
                };

                // In 2-Page book mode, flip pages automatically instead of scrolling vertically.
                // In vertical Single Page mode, only scroll when the active system actually
                // approaches/leaves the visible viewport (never yank an already-visible line).
                this.api.customScrollHandler = {
                    forceScrollTo: (beatBounds) => {
                        if (this.isDoublePageActive) {
                            this.flipToBeatSpread(beatBounds);
                        } else if (this.setting.scoreStyle === "horizontal-tab") {
                            this.api?._defaultScrollHandler?.forceScrollTo(beatBounds);
                        } else {
                            this.smartScrollToBeat(beatBounds, true);
                        }
                    },
                    onBeatCursorUpdating: (startBeat, endBeat, cursorMode, startX, endX, duration) => {
                        if (this.isDoublePageActive) {
                            this.flipToBeatSpread(startBeat);
                        } else if (this.setting.scoreStyle === "horizontal-tab") {
                            this.api?._defaultScrollHandler?.onBeatCursorUpdating(
                                startBeat,
                                endBeat,
                                cursorMode,
                                startX,
                                endX,
                                duration,
                            );
                        } else {
                            this.smartScrollToBeat(startBeat, false);
                        }
                    },
                };

                this.api.postRenderFinished.on(() => {
                    this.applyDoublePageLayout();
                });

                this.api.playbackRangeHighlightChanged.on((e) => {
                    this._lastHighlightBlocks = e?.highlightBlocks || [];
                    if (this.isDoublePageActive) {
                        this.applyDoublePageSelection();
                    }
                });

                // Guard against alphaTab 1.8.4 bug where a plain click leaves _selectionStart
                // defined with _selectionEnd undefined, causing _onPostRenderFinished to throw
                // on subsequent re-renders (e.g. toggling Dark/Light theme in 2-Page mode).
                this.api.renderFinished.on(() => {
                    if (this.api && this.api._selectionStart && !this.api._selectionEnd) {
                        this.api._selectionStart = undefined;
                    }
                });

                if (typeof this.api._cursorUpdateTick === "function") {
                    const origCursorUpdateTick = this.api._cursorUpdateTick.bind(this.api);
                    this.origCursorUpdateTick = origCursorUpdateTick;
                    this.api._cursorUpdateTick = (tick, stop, cursorSpeed, shouldScroll = false, forceUpdate = false) => {
                        // During live synth playback, the 60fps AudioContext-synced rAF loop drives
                        // cursor updates with full WebAudio buffer + hardware outputLatency compensation
                        // so the cursor never leads the sound by 200ms+ in ScriptProcessor mode.
                        if (this.currentAudio === "synth" && this.playing && !stop && !forceUpdate) {
                            return;
                        }
                        const offsetMs = this.setting.visualSyncOffsetMs || 0;
                        if (offsetMs !== 0 && this.playing && !stop && !forceUpdate) {
                            const bpm = this.currentModifiedTempo || 120;
                            const offsetTicks = Math.round((offsetMs * bpm * 960) / 60000);
                            tick = Math.max(0, tick - offsetTicks);
                        }
                        return origCursorUpdateTick(tick, stop, cursorSpeed, shouldScroll, forceUpdate);
                    };
                }

                // Exposing api to window for debugging
                window.api = this.api;

                // Custom selection handles + "click keeps the selection" behavior
                this.selectionController = setupSelection(
                    this.$refs.bassTabContainer,
                    this.api,
                    (beatBounds) => this.getSystemOffset(beatBounds),
                );

                // Used for showing/hiding the "Restart" button
                this.api.playbackRangeChanged.on(() => {
                    this.playbackRange = this.api.playbackRange;
                });

                // Restore the saved playback range once the new player is ready.
                // A source switch also resets the cursor to the first bar, so
                // put it back at the highlighted range start as well. Only do
                // this right after a source switch (while the range is saved),
                // and on a later tick once the re-initialized player settles.
                this.api.playerReady.on(() => {
                    this.synthReady = true;
                    this.applyMasterVolume();
                    this.syncHarmonicChannelStates();
                    this.restorePlaybackRange();
                    if (this.savedPlaybackRange) {
                        setTimeout(() => this.seekToHighlightedRangeStart(), 0);
                    } else {
                        this.restoreSavedPosition();
                    }
                    if (this.pendingPlayOnReady) {
                        this.pendingPlayOnReady = false;
                        this.playing = true;
                    }
                });

                // Automatically route guitar harmonics ({nh}/{ah}/{ph}/{th}/{sh}) to our
                // dedicated calibrated Nylon Harmonics preset (Program 31) before AlphaSynth
                // loads the MIDI. Uses `midiLoad` (not `midiLoaded`, which has an upstream
                // infinite-recursion bug in alphaTab 1.8.4's AlphaSynthWebWorkerApi.loadedMidiInfo).
                this.api.midiLoad.on((midiFile) => {
                    if (!this.api?.score || !scoreHasHarmonics(this.api.score)) {
                        return;
                    }
                    const mutedSet = new Set(
                        Object.entries(this.mutedVoices || {})
                            .filter(([, muted]) => Boolean(muted))
                            .map(([idx]) => Number(idx)),
                    );
                    const customMidi = new alphaTab.midi.MidiFile();
                    const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(customMidi);
                    const gen = new VoiceFilterMidiGenerator(this.api.score, this.api.settings, handler, mutedSet);
                    gen.applyTranspositionPitches = false;
                    gen.generate();
                    midiFile.tracks = customMidi.tracks;
                    midiFile.tickShift = customMidi.tickShift;
                });

                // Clicking on the score seeks. When already playing with count-in
                // enabled, restart from the clicked beat with a count-in.
                this.api.beatMouseDown.on((beat) => {
                    this.seekDownBeat = this.getBeatKey(beat);
                });
                this.api.beatMouseUp.on((beat) => {
                    const downKey = this.seekDownBeat;
                    this.seekDownBeat = null;

                    // Only a plain click (same beat down/up), not a drag-selection
                    if (!downKey || downKey !== this.getBeatKey(beat)) {
                        return;
                    }

                    // When a range is selected, only clicks inside it count
                    if (this.selectionController && !this.selectionController.isWithinSelection(beat)) {
                        return;
                    }

                    const modelBeat = beat?.beat ?? beat;
                    const tickCache = this.api?._tickCache;
                    const masterBar = modelBeat?.voice?.bar?.masterBar;
                    const clickedTick =
                        tickCache?.getMasterBarStart && masterBar
                            ? tickCache.getMasterBarStart(masterBar) + modelBeat.playbackStart
                            : modelBeat?.absolutePlaybackStart;
                    if (typeof clickedTick === "number" && clickedTick >= 0) {
                        this.saveLastTick(clickedTick, true);
                    }

                    if (this.playing && (this.enableCountIn || this.currentAudio === "synth")) {
                        // Mid-play synth seek: cleanly stop output + reset worker before playing from
                        // clickedTick so stale in-flight samplesPlayed messages cannot push the cursor
                        // permanently ahead of the audio.
                        this.startPlayback(typeof clickedTick === "number" && clickedTick >= 0 ? clickedTick : null);
                    }
                });

                // iOS 16.4+: Enable audio playback even when silent switch is ON
                if ("audioSession" in navigator) {
                    try {
                        navigator.audioSession.type = "playback";
                    } catch (error) {
                        console.error("Failed to set navigator.audioSession.type to 'playback':", error);
                    }
                }

                // Score Loaded
                this.api.scoreLoaded.on(async (score) => {
                    console.log("Score loaded");

                    this.cleanDefaultDynamics(score);
                    this.cleanPolyphonicRests(score);
                    this.applyColors(score);

                    // Track
                    // -1: never picked; auto-select the preferred instrument track
                    if (trackID === -1) {
                        trackID = findPreferredTrack(score.tracks, this.setting.preferredInstrument)?.index ?? 0;
                    }
                    if (trackID < 0 || trackID >= score.tracks.length) {
                        trackID = 0;
                    }

                    this.selectedTrack = trackID;

                    if (this.isDrum()) {
                        this.api.settings.display.staveProfile = StaveProfile.ScoreTab;
                    } else {
                        // This will break drum score
                        this.overrideHiddenStaves(score);
                    }

                    this.api.renderTracks([this.api.score.tracks[trackID]]);

                    // Always show tempo automation on the master bar
                    if (api.score.masterBars.length > 0 && api.score.masterBars[0].tempoAutomations.length > 0) {
                        api.score.masterBars[0].tempoAutomations[0].isVisible = true;
                    }

                    // Get key signature & initial tempo / meter from the score
                    const firstBar = this.api.score.tracks[trackID].staves[0].bars[0];
                    this.keySignature = getKeySignature(firstBar);

                    const rawScoreTempo =
                        score.masterBars?.[0]?.tempoAutomations?.[0]?.value || score.tempo || 120;
                    this.scoreTempo = Math.max(20, Math.round(rawScoreTempo));
                    this.currentBaseTempo = this.scoreTempo;
                    this.currentModifiedTempo = this.scoreTempo;
                    if (score.masterBars?.length > 0) {
                        const mb0 = score.masterBars[0];
                        this.currentBeatsPerBar = mb0.timeSignatureNumerator || 4;
                        this.currentTimeSignatureLabel = `${mb0.timeSignatureNumerator || 4}/${mb0.timeSignatureDenominator || 4}`;
                    }

                    // Set Audio source
                    this.currentAudio = this.getConfig("audio", "synth");

                    // Metronome
                    this.enableMetronome = this.getConfig("enableMetronome", false);
                    this.api.metronomeVolume = 0;

                    // Count in
                    this.enableCountIn = this.getConfig("enableCountIn", false);

                    // Looping
                    this.isLooping = this.getConfig("isLooping", false);

                    // Speed
                    this.speed = 100;
                    this.speed = this.getConfig("speed", 100);
                    metronomeEngine.updateStandaloneTempo(this.effectiveBpm, this.currentBeatsPerBar);

                    // Scroll Mode
                    // Force Smooth from horizontal tab
                    if (this.setting.scoreStyle === "horizontal-tab") {
                        this.scrollMode = ScrollMode.Smooth;
                    } else {
                        this.scrollMode = this.setting.scrollMode;
                    }

                    this.tracks = [];
                    const initVols = {};

                    // List all tracks
                    score.tracks.forEach((track) => {
                        let name = (track.name ?? "").trim();
                        if (!name) {
                            name = (track.shortName ?? "").trim();
                        }
                        if (!name) {
                            name = getInstrumentName(track.playbackInfo.program);
                        }
                        this.tracks.push({
                            id: track.index,
                            name,
                            program: track.playbackInfo.program,
                        });
                        initVols[track.index] = 100;
                    });
                    this.trackVolumes = initVols;
                    this.showAllTracks = false;
                    this.mutedVoices = {};

                    this.selectedTrack = trackID;
                    this.updateVoiceCount();

                    this.enableBackingTrack = this.hasBackingTrack();

                    this.ready = true;
                    resolve(trackID);
                });

                this.api.playerFinished.on(() => {
                    if (!this.isLooping) {
                        this.playing = false;
                        this.saveLastTick(0, true);
                    } else {
                        const range = this.api.playbackRange;
                        const startTick = range ? range.startTick : 0;
                        if (this.enableCountIn) {
                            // Looping a highlighted range wraps back to its start and
                            // counts in cleanly before the next iteration.
                            this.startPlayback(startTick);
                        } else {
                            // Seamless loop: AlphaTab wraps back to startTick automatically;
                            // reset local cursor and metronome sync anchors.
                            this.lastRenderedTick = null;
                            this.playStartTick = startTick;
                            metronomeEngine.resetSyncHistory();
                        }
                    }
                });
            });
        },

        destroyContainer() {
            this.stopCursorSyncLoop();
            metronomeEngine.stopSynced();
            metronomeEngine.stopStandalone();
            this.standaloneMetronome = false;
            this.activeBeatIndex = -1;
            this.origCursorUpdateTick = null;
            this.lastSynthPos = null;
            this.measuredScriptProcLeadMs = null;
            this.lastRenderedTick = null;
            this.api?.destroy();
            this.api = undefined;

            // Remove custom selection handles + restore alphaTab's default method
            this.selectionController?.clear();
            this.selectionController = null;

            // Reset states
            this.ready = false;
            this.playing = false;
            this.currentAudio = "synth";
            this.enableMetronome = false;
            this.enableCountIn = false;
            this.isLooping = false;
            this.speed = 100;
            this.scrollMode = ScrollMode.Continuous;
            this.soloTrackID = -1;
            this.youtube = {};
            this.simpleSyncSecond = -1;
            this.muteTrackList = {};
            this.playbackRange = null;
            this.savedPlaybackRange = null;
            clearTimeout(this.playbackRangeRestoreTimer);
            this.playbackRangeRestoreTimer = undefined;
            countIn.cancel();
            this.isCountingIn = false;
            this.seekDownBeat = null;
            this.hasRestoredPosition = false;
            this._lastSavedTickAt = 0;
        },

        simpleSync(offset) {
            // Apply sync points
            const syncPoints = [
                { "barIndex": 0, "barOccurence": 0, "barPosition": 0, "millisecondOffset": offset },
            ];
            this.api.score.applyFlatSyncPoints(syncPoints);
        },

        advancedSync(syncPointsText) {
            const syncPoints = convertAlphaTexSyncPoint(syncPointsText);
            this.api.score.applyFlatSyncPoints(syncPoints);
            console.log("Applying advanced sync points:", syncPoints);
        },

        /**
         * Guitar Pro files leave default DynamicValue.F on every voice independently,
         * which causes alphaTab to draw staggered hanging "f" markings on multi-voice
         * classical guitar scores when no real dynamics were authored. Hide dynamics
         * automatically when every non-rest beat uses that untouched default F.
         */
        cleanDefaultDynamics(score) {
            if (!score || !score.stylesheet || score.stylesheet.hideDynamics) {
                return;
            }
            const defaultF = alphaTab.model.DynamicValue.F;
            let sawAnyBeat = false;
            for (const track of score.tracks || []) {
                for (const staff of track.staves || []) {
                    for (const bar of staff.bars || []) {
                        for (const voice of bar.voices || []) {
                            if (voice.isEmpty) continue;
                            for (const beat of voice.beats || []) {
                                if (beat.isEmpty || beat.isRest) continue;
                                sawAnyBeat = true;
                                if (beat.dynamics !== defaultF) {
                                    return;
                                }
                            }
                        }
                    }
                }
            }
            if (sawAnyBeat) {
                score.stylesheet.hideDynamics = true;
            }
        },

        /**
         * In polyphonic guitar scores, alphaTab's multi-voice collision solver pushes
         * secondary-voice spacer rests (e.g. beat-1 quarter rests in Voice 2) high above
         * the melody staff where they collide with string numbers and barré brackets.
         * Hide redundant secondary-voice rests when another voice already occupies that
         * beat (standard classical guitar engraving practice), while keeping all real
         * melody/silence rests visible.
         */
        /**
         * Hide ONLY polyphonic rests that genuinely collide with a notehead or get
         * pushed above the staff onto string numbers/barré brackets by alphaTab's
         * collision solver. All clean inner/bass rests (e.g. beat-1 rests sitting
         * neatly inside the staff and bass rests on beats 2-3) remain visible.
         */
        cleanPolyphonicRests(score) {
            if (!score) {
                return;
            }
            const { BeatStyle, BeatSubElement, Color, HarmonicType } = alphaTab.model;
            const transparent = new Color(0, 0, 0, 0);
            for (const track of score.tracks || []) {
                for (const staff of track.staves || []) {
                    for (const bar of staff.bars || []) {
                        const activeVoices = (bar.voices || []).filter((v) => !v.isEmpty);
                        if (activeVoices.length <= 1) continue;
                        for (const voice of activeVoices) {
                            for (const beat of voice.beats || []) {
                                if (!beat.isRest || beat.isEmpty) continue;
                                let shouldHide = false;
                                if (voice.index === 0) {
                                    // Voice-0 rests are anchored rigidly at the middle staff line without
                                    // collision offset; hide only when a lower voice starts a harmonic or
                                    // an in-staff note (F#3/MIDI 54 .. E4/MIDI 64) on the exact same beat.
                                    if (beat.dots === 0) {
                                        shouldHide = activeVoices.some((other) => {
                                            if (other.index === 0) return false;
                                            return (other.beats || []).some((ob) => {
                                                if (ob.isEmpty || ob.isRest || ob.playbackStart !== beat.playbackStart) {
                                                    return false;
                                                }
                                                return (ob.notes || []).some(
                                                    (n) =>
                                                        n.harmonicType !== HarmonicType.None ||
                                                        (n.realValue >= 54 && n.realValue <= 64),
                                                );
                                            });
                                        });
                                    }
                                } else {
                                    // For secondary voices, keep clean rests inside the staff visible;
                                    // only hide when another voice sounds directly in the middle-staff
                                    // rest zone (causing alphaTab to throw the rest above the melody stem)
                                    // or when an earlier voice already displays an identical rest here.
                                    shouldHide = activeVoices.some((other) => {
                                        if (other.index === voice.index) return false;
                                        return (other.beats || []).some((ob) => {
                                            if (ob.isEmpty) return false;
                                            const sameBeat =
                                                ob.playbackStart <= beat.playbackStart &&
                                                ob.playbackStart + ob.playbackDuration > beat.playbackStart;
                                            if (!sameBeat) return false;
                                            if (ob.isRest && other.index < voice.index) {
                                                return true;
                                            }
                                            if (ob.isRest) return false;
                                            return (ob.notes || []).some(
                                                (n) =>
                                                    n.harmonicType !== HarmonicType.None ||
                                                    (n.realValue >= 54 && n.realValue <= 64) ||
                                                    (other.index > voice.index && n.realValue >= 54),
                                            );
                                        });
                                    });
                                }
                                if (shouldHide) {
                                    if (!beat.style) {
                                        beat.style = new BeatStyle();
                                    }
                                    beat.style.colors.set(BeatSubElement.StandardNotationRests, transparent);
                                }
                            }
                        }
                    }
                }
            }
        },

        // Style the score with custom colors
        applyColors(score) {
            let stringColors = {
                1: alphaTab.model.Color.fromJson("#bf3732"),
                2: alphaTab.model.Color.fromJson("#fff800"),
                3: alphaTab.model.Color.fromJson("#0080ff"),
                4: alphaTab.model.Color.fromJson("#e07b39"),
                5: alphaTab.model.Color.fromJson("#2A8E08"),
                6: alphaTab.model.Color.fromJson("#A349A4"),
            };

            if (this.setting.scoreColor === "light") {
                stringColors[2] = alphaTab.model.Color.fromJson("#b5a33a");
            }

            // traverse hierarchy and apply colors as desired
            for (const track of score.tracks) {
                for (const staff of track.staves) {
                    console.log(this.setting.noteColor, staff.stringTuning.tunings.length);

                    // Coloring 5string bass line for louis-bass-v
                    if (this.setting.noteColor === "louis-bass-v" && staff.stringTuning.tunings.length === 5) {
                        stringColors = {
                            1: alphaTab.model.Color.fromJson("#b1da68"),
                            2: alphaTab.model.Color.fromJson("#bf3732"),
                            3: alphaTab.model.Color.fromJson("#fff800"),
                            4: alphaTab.model.Color.fromJson("#0080ff"),
                            5: alphaTab.model.Color.fromJson("#e07b39"),
                        };
                    }

                    for (const bar of staff.bars) {
                        for (const voice of bar.voices) {
                            for (const beat of voice.beats) {
                                if (this.setting.noteColor !== "none") {
                                    for (const note of beat.notes) {
                                        note.style = new alphaTab.model.NoteStyle();
                                        note.style.colors.set(alphaTab.model.NoteSubElement.GuitarTabFretNumber, stringColors[note.string]);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        },

        /**
         * Override hidden staves based on Style settings to fix Guitar Pro hidden tabs.
         * ⚠️ This will break drum score
         * - Style "tab": showTablature = true, showStandardNotation = false
         * - Style "score": showTablature = false, showStandardNotation = true
         * - Style "score-tab": both = true
         */
        overrideHiddenStaves(score) {
            for (const track of score.tracks) {
                for (const staff of track.staves) {
                    // Override visibility flags based on user's Style setting
                    if (this.setting.scoreStyle === "tab" || this.setting.scoreStyle === "horizontal-tab") {
                        staff.showTablature = true;
                        staff.showStandardNotation = false;
                    } else if (this.setting.scoreStyle === "score") {
                        staff.showTablature = false;
                        staff.showStandardNotation = true;
                    } else if (this.setting.scoreStyle === "score-tab") {
                        staff.showTablature = true;
                        staff.showStandardNotation = true;
                    }
                }
            }
        },

        async initSocketIO() {
            if (this.socket) {
                this.socket.disconnect();
                this.socket = null;
            }
            this.socket = connectSocketIO();

            this.socket.on("connect", () => {
                console.log("Connected to server");
            });

            this.socket.on("disconnect", () => {
                console.log("Disconnected from server");
            });

            // Play
            this.socket.on("play", () => {
                this.play();
            });

            // Pause
            this.socket.on("pause", () => {
                this.pause();
            });

            // Seek
            this.socket.on("seek", (time) => {
                if (!this.api) {
                    return;
                }
                const diff = Math.abs(this.api.timePosition - time);
                console.log(this.api.timePosition, time, diff);
                if (diff < 100) {
                    return;
                }
                this.api.timePosition = time;
            });

            this.socket.on("no-audio", () => {
                this.currentAudio = "none";
            });
        },

        async audioYoutube(videoID) {
            this.currentAudio = "youtube-" + videoID;
            this.closeAllList();
        },

        async audioFile(filename) {
            this.currentAudio = "audio-" + filename;
            this.closeAllList();
        },

        async initAudio(filename) {
            if (!this.api) {
                return;
            }

            this.isInitializingAudio = true;
            this.closeAllList();

            const audioPlayer = this.$refs.audioPlayer;

            // Init the audio handler if not exists
            if (!this.audioHandler) {
                this.audioHandler = {
                    get backingTrackDuration() {
                        const duration = audioPlayer.duration;
                        return Number.isFinite(duration) ? duration * 1000 : 0;
                    },
                    get playbackRate() {
                        return audioPlayer.playbackRate;
                    },
                    set playbackRate(value) {
                        audioPlayer.playbackRate = value;
                    },
                    get masterVolume() {
                        return audioPlayer.volume;
                    },
                    set masterVolume(value) {
                        audioPlayer.volume = value;
                    },
                    seekTo(time) {
                        audioPlayer.currentTime = time / 1000;
                    },
                    play() {
                        audioPlayer.play();
                    },
                    pause() {
                        audioPlayer.pause();
                    },
                };

                let updateTimer = 0;
                const onTimeUpdate = () => {
                    // Synth output lacks updatePosition during source switches
                    this.api?.player?.output?.updatePosition?.(
                        audioPlayer.currentTime * 1000,
                    );
                };

                audioPlayer.addEventListener("timeupdate", onTimeUpdate);
                audioPlayer.addEventListener("seeked", onTimeUpdate);
                audioPlayer.addEventListener("play", () => {
                    window.clearInterval(updateTimer);
                    this.playing = true;
                    this.api?.play();
                    updateTimer = window.setInterval(onTimeUpdate, 50);
                });

                // state updates
                audioPlayer.addEventListener("pause", () => {
                    // If the audio ended, the "pause" event will also be triggered
                    // Ignore this, because we have "ended" event to handle it
                    if (audioPlayer.ended) {
                        return;
                    }

                    // Ignore the pause caused by restarting with a count-in,
                    // otherwise it would cancel the pending count-in playback.
                    if (this.isCountingIn) {
                        return;
                    }

                    console.log("[audioPlayer] paused");
                    this.playing = false;
                    this.api.pause();
                    window.clearInterval(updateTimer);
                });
                audioPlayer.addEventListener("ended", () => {
                    console.log("[audioPlayer] ended");

                    // If isLooping is true, seek to the beginning and play again
                    // Else just pause
                    if (this.isLooping) {
                        audioPlayer.currentTime = 0;
                        audioPlayer.play();
                    } else {
                        this.playing = false;
                        this.api.pause();
                        window.clearInterval(updateTimer);
                    }
                });
                audioPlayer.addEventListener("volumechange", () => {
                    this.api.masterVolume = audioPlayer.volume;
                });
                audioPlayer.addEventListener("ratechange", () => {
                    this.api.playbackSpeed = audioPlayer.playbackRate;
                });
            }

            // Bug? If change to EnabledExternalMedia, and this.api.updateSettings(), this sync point can not be applied correctly.
            // So it must change to EnabledSynthesizer first, then change to EnabledExternalMedia
            this.api.settings.player.playerMode = alphaTab.PlayerMode.EnabledSynthesizer;
            this.api.updateSettings();

            let found = false;
            let syncMethod = null;
            let syncData = null;

            // Get offset from audioList
            for (const audio of this.audioList) {
                if (audio.filename === filename) {
                    this.audio = audio;
                    syncMethod = audio.syncMethod;
                    syncData = audio.syncMethod === "advanced" ? audio.advancedSync : audio.simpleSync;

                    if (audio.syncMethod === "advanced") {
                        this.advancedSync(audio.advancedSync);
                    } else {
                        this.simpleSync(audio.simpleSync);
                    }
                    found = true;
                    break;
                }
            }

            // Probably provided an audio file not in the list, switch to synth
            if (!found) {
                this.isInitializingAudio = false;
                notify({
                    type: "error",
                    title: "Error",
                    text: "Audio file not found, fallback to synth.",
                });
                this.currentAudio = "synth";
                return;
            }

            this.api.settings.player.playerMode = alphaTab.PlayerMode.EnabledExternalMedia;
            this.api.updateSettings();

            this.api.player.output.handler = this.audioHandler;

            const path = baseURL + `/api/tab/${this.tabID}/audio/${encodeURIComponent(filename)}`;

            audioPlayer.src = path;
            audioPlayer.load();
            audioPlayer.playbackRate = this.api.playbackSpeed;
            audioPlayer.volume = this.effectiveMasterVolume;

            // Switching in an external audio element resets it to position 0,
            // which drags the cursor to the first bar. If a playback range is
            // highlighted, seek the cursor back to its start once the audio is
            // actually loaded (earlier seeks are ignored by the element).
            audioPlayer.addEventListener("loadeddata", () => this.seekToHighlightedRangeStart(), { once: true });
            audioPlayer.addEventListener("canplay", () => this.seekToHighlightedRangeStart(), { once: true });
            if (audioPlayer.readyState >= 1) {
                this.seekToHighlightedRangeStart();
            }

            this.pause();

            // Re-apply sync points after pause() completes (pause triggers playing watcher which calls updateSettings)
            await this.$nextTick();
            if (syncMethod === "advanced") {
                this.advancedSync(syncData);
            } else {
                this.simpleSync(syncData);
            }

            this.isInitializingAudio = false;
        },

        async initYoutube(videoID) {
            this.isInitializingAudio = true;
            this.closeAllList();

            if (!this.youtubePlayer) {
                await this.initYoutubePlayer();
            }

            // Bug? If change to EnabledExternalMedia, and this.api.updateSettings(), this sync point can not be applied correctly.
            // So it must change to EnabledSynthesizer first, then change to EnabledExternalMedia
            this.api.settings.player.playerMode = alphaTab.PlayerMode.EnabledSynthesizer;
            this.api.updateSettings();

            let found = false;
            let syncMethod = null;
            let syncData = null;

            // Get offset from youtubeList
            for (const yt of this.youtubeList) {
                if (yt.videoID === videoID) {
                    this.youtube = yt;
                    syncMethod = yt.syncMethod;
                    syncData = yt.syncMethod === "advanced" ? yt.advancedSync : yt.simpleSync;

                    if (yt.syncMethod === "advanced") {
                        this.advancedSync(yt.advancedSync);
                    } else {
                        this.simpleSync(yt.simpleSync);
                    }
                    found = true;
                    break;
                }
            }

            // Probably provided a video ID not in the list, switch to synth
            if (!found) {
                this.isInitializingAudio = false;
                notify({
                    type: "error",
                    title: "Error",
                    text: "YouTube video not found, fallback to synth.",
                });
                this.currentAudio = "synth";
                return;
            }

            this.api.settings.player.playerMode = alphaTab.PlayerMode.EnabledExternalMedia;
            this.api.updateSettings();

            this.api.player.output.handler = this.alphaTabYoutubeHandler;
            this.youtubePlayer.cueVideoById(videoID);
            this.youtubePlayer.setPlaybackRate(this.api.playbackSpeed);
            this.pause();

            // Re-apply sync points after pause() completes (pause triggers playing watcher which calls updateSettings)
            await this.$nextTick();
            if (syncMethod === "advanced") {
                this.advancedSync(syncData);
            } else {
                this.simpleSync(syncData);
            }

            this.isInitializingAudio = false;
        },

        async initYoutubePlayer() {
            const ytWarning = setTimeout(() => {
                notify({
                    type: "warning",
                    title: "Warning",
                    text: "If YouTube is taking too long to load, please refresh the page.",
                });
            }, 5000);

            this.$refs.youtube.innerHTML = "";

            const isScriptLoaded = typeof YT !== "undefined";
            console.log("isScriptLoaded:", isScriptLoaded);

            // Create playerElement inside this.$refs.youtube
            const playerElement = document.createElement("div");
            this.$refs.youtube.appendChild(playerElement);

            if (!isScriptLoaded) {
                const tag = document.createElement("script");
                tag.src = "https://www.youtube.com/player_api";
                const firstScriptTag = document.getElementsByTagName("script")[0];
                firstScriptTag.parentNode.insertBefore(tag, firstScriptTag);
                console.log("Loading YouTube API");

                const youtubeApiReady = Promise.withResolvers();
                window.onYouTubePlayerAPIReady = youtubeApiReady.resolve;
                await youtubeApiReady.promise;
                console.log("YouTube API ready");

                // Now Youtube Script is loaded
                // The YT object is now available globally, even if vue route changed. Be careful.
            } else {
                console.log("YouTube API already loaded");
            }

            const youtubePlayerReady = Promise.withResolvers();
            let currentTimeInterval = 0;
            const player = new YT.Player(playerElement, {
                height: "180",
                width: "320",
                //videoId: videoID,
                playerVars: { "autoplay": 0 }, // we do not want autoplay
                events: {
                    "onReady": (e) => {
                        youtubePlayerReady.resolve();
                    },

                    // when the player state changes we update alphatab accordingly.
                    "onStateChange": (e) => {
                        //
                        switch (e.data) {
                            case YT.PlayerState.PLAYING:
                                currentTimeInterval = window.setInterval(() => {
                                    this.api?.player?.output?.updatePosition?.(player.getCurrentTime() * 1000);
                                }, 50);
                                this.playing = true;
                                this.api?.play();
                                break;
                            case YT.PlayerState.ENDED:
                                window.clearInterval(currentTimeInterval);
                                this.playing = false;
                                this.api?.stop();
                                break;
                            case YT.PlayerState.PAUSED:
                                window.clearInterval(currentTimeInterval);
                                // Ignore the pause caused by restarting with a count-in,
                                // otherwise it would cancel the pending count-in playback.
                                if (this.isCountingIn) {
                                    break;
                                }
                                this.playing = false;
                                this.api?.pause();
                                break;
                            default:
                                break;
                        }
                    },
                    "onPlaybackRateChange": (e) => {
                        this.api.playbackSpeed = e.data;
                    },
                    "onError": (e) => {
                        youtubePlayerReady.reject(e);
                    },
                },
            });

            await youtubePlayerReady.promise;
            console.log("YouTube Player ready");

            let initialSeek = -1;
            const alphaTabYoutubeHandler = {
                get backingTrackDuration() {
                    return player.getDuration() * 1000;
                },
                get playbackRate() {
                    console.log("Get playback rate:", player.getPlaybackRate());
                    return player.getPlaybackRate();
                },
                set playbackRate(value) {
                    console.log("Set playback rate:", value);
                    player.setPlaybackRate(value);
                },
                get masterVolume() {
                    return player.getVolume() / 100;
                },
                set masterVolume(value) {
                    player.setVolume(value * 100);
                },
                seekTo(time) {
                    if (
                        player.getPlayerState() !== YT.PlayerState.PAUSED &&
                        player.getPlayerState() !== YT.PlayerState.PLAYING
                    ) {
                        initialSeek = time / 1000;
                    } else {
                        player.seekTo(time / 1000);
                    }
                },
                play() {
                    player.playVideo();
                    if (initialSeek >= 0) {
                        player.seekTo(initialSeek);
                        initialSeek = -1;
                    }
                },
                pause() {
                    player.pauseVideo();
                },
            };

            this.youtubePlayer = player;
            this.alphaTabYoutubeHandler = alphaTabYoutubeHandler;
            clearTimeout(ytWarning);
        },

        getStaveProfile() {
            if (this.setting.scoreStyle === "tab" || this.setting.scoreStyle === "horizontal-tab") {
                return StaveProfile.Tab;
            } else if (this.setting.scoreStyle === "score") {
                return StaveProfile.Score;
            } else if (this.setting.scoreStyle === "score-tab") {
                return StaveProfile.ScoreTab;
            } else {
                return StaveProfile.Default;
            }
        },

        async audioSynth() {
            this.currentAudio = "synth";
            this.closeAllList();
        },

        async initSynth() {
            this.synthReady = false;
            this.measuredScriptProcLeadMs = null;
            this.api.settings.player.playerMode = alphaTab.PlayerMode.EnabledSynthesizer;
            this.api.updateSettings();
            this.attachAudioLatencyProbe();
            this.pause();
        },

        async audioBackingTrack() {
            if (!this.hasBackingTrack()) {
                notify({
                    type: "error",
                    title: "Error",
                    text: "No backing track found in this tab.",
                });
                return;
            }
            this.currentAudio = "backingTrack";
            this.closeAllList();
        },

        /**
         * Check if the current track is a drum track (program 0).
         * this.selectedTrack must be set before calling this function.
         * @returns {boolean}
         */
        isDrum() {
            if (!this.api || !this.api.score || !this.api.score.tracks) {
                return false;
            }
            const track = this.api.score.tracks[this.selectedTrack];
            return track.playbackInfo.program === 0;
        },

        /**
         * Change the displayed track.
         * @param trackID
         * @returns {Promise<void>}
         */
        async changeTrack(trackID) {
            const fromDrum = this.isDrum();
            this.showAllTracks = false;
            this.selectedTrack = trackID;
            const isDrum = this.isDrum();

            // If switching from/to drum track, need to re-render the whole score
            // Due to the bug that Drum is not able to render in Tab View
            if (fromDrum || isDrum) {
                await this.load(trackID);
            } else {
                this.api.renderTracks([this.api.score.tracks[trackID]]);
                this.setConfig("trackID", trackID);
                this.updateVoiceCount();
            }

            // A practice range is tied to the previous instrument's bars, so it
            // must not carry over to the newly selected track.
            this.api.playbackRange = null;
            this.api.clearPlaybackRangeHighlight();

            this.closeAllList();
        },

        toggleShowAllTracks() {
            if (!this.api || !this.api.score || this.api.score.tracks.length <= 1) {
                return;
            }
            this.showAllTracks = !this.showAllTracks;
            if (this.showAllTracks) {
                this.api.renderTracks(this.api.score.tracks);
            } else {
                const t = this.api.score.tracks[this.selectedTrack] || this.api.score.tracks[0];
                this.api.renderTracks([t]);
            }
        },

        playAlongDuetMode(mode) {
            if (!this.api || !this.api.score || this.api.score.tracks.length < 2) {
                return;
            }
            this.soloTrackID = -1;
            const tracks = this.api.score.tracks;
            if (mode === "both") {
                this.api.changeTrackMute(tracks, false);
                this.muteTrackList = {};
            } else if (mode === "play-0") {
                // User plays Part 1 -> mute Part 1 so app plays Part 2
                this.api.changeTrackMute([tracks[0]], true);
                this.api.changeTrackMute(tracks.slice(1), false);
                this.muteTrackList = { 0: true };
            } else if (mode === "play-1") {
                // User plays Part 2 -> mute Part 2 so app plays Part 1
                this.api.changeTrackMute([tracks[0]], false);
                this.api.changeTrackMute([tracks[1]], true);
                this.muteTrackList = { 1: true };
            }
            this.syncHarmonicChannelStates();
        },

        syncHarmonicChannelStates() {
            if (!this.api?.score?.tracks || !this.api?.player) return;
            for (const track of this.api.score.tracks) {
                if (track.isPercussion || !isGuitarProgram(track.playbackInfo?.program)) continue;
                const hCh = getHarmonicChannelForTrack(track.index);
                const muted = Boolean(this.muteTrackList[track.index]);
                const solo = this.soloTrackID === track.index;
                this.api.player.setChannelMute?.(hCh, muted);
                this.api.player.setChannelSolo?.(hCh, solo);
                const vol = this.trackVolumes[track.index];
                const baseVol = (track.playbackInfo?.volume ?? 15) / 16;
                if (typeof vol === "number" && vol !== 100) {
                    this.api.player.setChannelVolume?.(hCh, vol / 100);
                } else {
                    this.api.player.setChannelVolume?.(hCh, baseVol);
                }
                const transpositionPitch =
                    track.index < (this.api.settings?.notation?.transpositionPitches?.length ?? 0)
                        ? this.api.settings.notation.transpositionPitches[track.index]
                        : -(track.staves?.[0]?.transpositionPitch ?? 0);
                if (transpositionPitch) {
                    this.api.player.setChannelTranspositionPitch?.(hCh, transpositionPitch);
                }
            }
        },

        updateVoiceCount() {
            if (!this.api?.score?.tracks) {
                this.voiceCount = 1;
                return;
            }
            const track = this.api.score.tracks[this.selectedTrack];
            if (!track?.staves?.[0]?.bars) {
                this.voiceCount = 1;
                return;
            }
            let maxVoices = 1;
            for (const bar of track.staves[0].bars) {
                const nonEmpty = (bar.voices || []).filter((v) => !v.isEmpty).length;
                if (nonEmpty > maxVoices) maxVoices = nonEmpty;
            }
            this.voiceCount = maxVoices;
        },

        toggleVoiceMute(voiceIdx) {
            this.mutedVoices = {
                ...this.mutedVoices,
                [voiceIdx]: !this.mutedVoices[voiceIdx],
            };
            this.applyVoiceMutes();
        },

        setVoicePlayAlongMode(mode) {
            if (mode === "all") {
                this.mutedVoices = {};
            } else if (mode === "mute-melody") {
                this.mutedVoices = { 0: true };
            } else if (mode === "mute-bass") {
                const next = {};
                for (let i = 1; i < this.voiceCount; i++) {
                    next[i] = true;
                }
                this.mutedVoices = next;
            }
            this.applyVoiceMutes();
        },

        applyVoiceMutes() {
            if (!this.api || !this.api.score || !this.api.player) {
                return;
            }
            const mutedSet = new Set(
                Object.entries(this.mutedVoices)
                    .filter(([, muted]) => Boolean(muted))
                    .map(([idx]) => Number(idx)),
            );

            const wasPlaying = this.playing;
            const savedTick = this.api.tickPosition || 0;
            const savedRange = this.api.playbackRange
                ? { startTick: this.api.playbackRange.startTick, endTick: this.api.playbackRange.endTick }
                : null;

            if (wasPlaying) {
                this.api.pause();
            }

            if (mutedSet.size === 0) {
                this.api.loadMidiForScore();
            } else {
                const midiFile = new alphaTab.midi.MidiFile();
                const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(midiFile);
                const gen = new VoiceFilterMidiGenerator(this.api.score, this.api.settings, handler, mutedSet);
                gen.applyTranspositionPitches = false;
                gen.generate();
                this.api.player.loadMidiFile(midiFile);
                this.api.player.applyTranspositionPitches?.(gen.transpositionPitches);
            }

            // Re-apply track mutes/volumes and restore tick/range after MIDI reloads
            setTimeout(() => {
                if (!this.api || !this.api.score) return;
                for (const track of this.api.score.tracks) {
                    const muted = Boolean(this.muteTrackList[track.index]);
                    this.api.changeTrackMute([track], muted);
                    const vol = this.trackVolumes[track.index];
                    if (typeof vol === "number" && vol !== 100) {
                        this.api.changeTrackVolume([track], vol / 100);
                    }
                }
                this.syncHarmonicChannelStates();
                if (savedRange) {
                    this.api.playbackRange = savedRange;
                }
                if (savedTick > 0) {
                    this.api.tickPosition = savedTick;
                }
                if (wasPlaying) {
                    this.api.play();
                }
            }, 60);
        },

        showList(type) {
            this.showTrackList = type === "track" ? !this.showTrackList : false;
            this.showAudioList = type === "audio" ? !this.showAudioList : false;
            this.showDisplayMenu = type === "display" ? !this.showDisplayMenu : false;
            this.showSpeedMenu = type === "speed" ? !this.showSpeedMenu : false;
            this.showMetronomeMenu = type === "metronome" ? !this.showMetronomeMenu : false;
        },

        closeAllList() {
            this.showTrackList = false;
            this.showAudioList = false;
            this.showDisplayMenu = false;
            this.showSpeedMenu = false;
            this.showMetronomeMenu = false;
        },

        setSpeed(val) {
            const num = Math.max(20, Math.min(400, Number(val) || 100));
            this.speed = parseFloat(num.toFixed(2));
        },

        stepSpeed(delta) {
            const cur = Number(this.speed) || 100;
            this.setSpeed(cur + delta);
        },

        setBpm(targetBpm) {
            const clamped = Math.max(20, Math.min(300, Math.round(Number(targetBpm) || this.scoreTempo || 120)));
            const base = this.currentBaseTempo || this.scoreTempo || 120;
            const nextSpeed = (clamped / base) * 100;
            this.setSpeed(nextSpeed);
        },

        stepBpm(delta) {
            this.setBpm(this.effectiveBpm + delta);
        },

        resetTempo() {
            this.speed = 100;
        },

        tapTempo() {
            const now = performance.now();
            if (this.tapTimes.length > 0 && now - this.tapTimes[this.tapTimes.length - 1] > 2500) {
                this.tapTimes = [];
            }
            this.tapTimes.push(now);
            if (this.tapTimes.length > 6) {
                this.tapTimes.shift();
            }
            if (this.tapTimes.length >= 2) {
                let sum = 0;
                for (let i = 1; i < this.tapTimes.length; i++) {
                    sum += this.tapTimes[i] - this.tapTimes[i - 1];
                }
                const avgMs = sum / (this.tapTimes.length - 1);
                if (avgMs > 150) {
                    this.setBpm(Math.round(60000 / avgMs));
                }
            }
        },

        presetBpm(pct) {
            const base = this.currentBaseTempo || this.scoreTempo || 120;
            return Math.max(20, Math.round(base * (pct / 100)));
        },

        loadSavedMetronomeSettings() {
            try {
                const raw = localStorage.getItem("mytabsMetronome");
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (["woodblock", "mechanical", "soft"].includes(parsed.sound)) {
                        this.metronomeSound = parsed.sound;
                    }
                    if ([1, 2, 3, 4].includes(Number(parsed.subdivision))) {
                        this.metronomeSubdivision = Number(parsed.subdivision);
                    }
                    if (typeof parsed.accent === "boolean") {
                        this.metronomeAccent = parsed.accent;
                    }
                    if (typeof parsed.volume === "number") {
                        this.metronomeVolume = Math.max(0, Math.min(100, Math.round(parsed.volume)));
                    }
                    if (typeof parsed.subtoneVolume === "number") {
                        this.metronomeSubtoneVolume = Math.max(0, Math.min(100, Math.round(parsed.subtoneVolume)));
                    }
                }
            } catch {
                // ignore
            }
            this.syncMetronomeEngineConfig();
        },

        saveMetronomeSettings() {
            this.syncMetronomeEngineConfig();
            try {
                localStorage.setItem(
                    "mytabsMetronome",
                    JSON.stringify({
                        sound: this.metronomeSound,
                        subdivision: this.metronomeSubdivision,
                        accent: this.metronomeAccent,
                        volume: this.metronomeVolume,
                        subtoneVolume: this.metronomeSubtoneVolume,
                    }),
                );
            } catch {
                // ignore
            }
        },

        syncMetronomeEngineConfig() {
            metronomeEngine.updateConfig({
                sound: this.metronomeSound,
                subdivision: this.metronomeSubdivision,
                accentFirstBeat: this.metronomeAccent,
                volume: this.metronomeVolume / 100,
                subtoneVolume: this.metronomeSubtoneVolume / 100,
            });
        },

        setMetronomeSubdivision(sub) {
            metronomeEngine.unlock();
            this.metronomeSubdivision = sub;
            this.saveMetronomeSettings();
        },

        setMetronomeSound(sound) {
            metronomeEngine.unlock();
            this.metronomeSound = sound;
            this.saveMetronomeSettings();
        },

        toggleMetronomeAccent() {
            this.metronomeAccent = !this.metronomeAccent;
            this.saveMetronomeSettings();
        },

        setMetronomeVolume(val) {
            this.metronomeVolume = Math.max(0, Math.min(100, Math.round(Number(val) || 0)));
            this.saveMetronomeSettings();
        },

        setMetronomeSubtoneVolume(val) {
            this.metronomeSubtoneVolume = Math.max(0, Math.min(100, Math.round(Number(val) || 0)));
            this.saveMetronomeSettings();
        },

        toggleStandaloneMetronome() {
            metronomeEngine.unlock();
            if (this.standaloneMetronome) {
                this.stopStandaloneMetronome();
            } else {
                if (this.playing) {
                    this.pause();
                }
                this.syncMetronomeEngineConfig();
                this.standaloneMetronome = true;
                metronomeEngine.startStandalone(this.effectiveBpm, this.currentBeatsPerBar);
            }
        },

        stopStandaloneMetronome() {
            this.standaloneMetronome = false;
            metronomeEngine.stopStandalone();
            this.activeBeatIndex = -1;
        },

        getExpandedMasterBars() {
            const cacheBars = this.api?.tickCache?.masterBars;
            if (Array.isArray(cacheBars) && cacheBars.length > 0) {
                return cacheBars.map((m) => ({
                    start: m.start,
                    timeSignatureNumerator: m.masterBar?.timeSignatureNumerator || 4,
                    timeSignatureDenominator: m.masterBar?.timeSignatureDenominator || 4,
                }));
            }
            const scoreBars = this.api?.score?.masterBars;
            if (Array.isArray(scoreBars) && scoreBars.length > 0) {
                return scoreBars.map((mb) => ({
                    start: mb.start,
                    timeSignatureNumerator: mb.timeSignatureNumerator || 4,
                    timeSignatureDenominator: mb.timeSignatureDenominator || 4,
                }));
            }
            return [];
        },

        updateCurrentBarMeter(tick) {
            const bars = this.getExpandedMasterBars();
            if (!bars.length) return;
            let lo = 0;
            let hi = bars.length - 1;
            let idx = 0;
            while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                if (bars[mid].start <= tick) {
                    idx = mid;
                    lo = mid + 1;
                } else {
                    hi = mid - 1;
                }
            }
            const b = bars[idx];
            if (b) {
                this.currentBeatsPerBar = b.timeSignatureNumerator || 4;
                this.currentTimeSignatureLabel = `${b.timeSignatureNumerator || 4}/${b.timeSignatureDenominator || 4}`;
            }
        },

        attachAudioLatencyProbe() {
            const out = this.api?.player?.output;
            if (!out || out.__latencyProbed || typeof out.play !== "function") {
                return;
            }
            out.__latencyProbed = true;
            const origPlay = out.play.bind(out);
            out.play = () => {
                origPlay();
                const node = out._audioNode;
                const ctx = out.context;
                if (node && ctx && typeof node.onaudioprocess === "function" && !node.__latencyWrapped) {
                    const origProc = node.onaudioprocess;
                    node.__latencyWrapped = true;
                    node.onaudioprocess = (ev) => {
                        if (ctx && typeof ev.playbackTime === "number" && ev.playbackTime > 0) {
                            const sr = ctx.sampleRate || 44100;
                            const bufFrames = ev.outputBuffer?.length || node.bufferSize || 4096;
                            const leadMs = (ev.playbackTime - ctx.currentTime + bufFrames / sr) * 1000;
                            if (leadMs > 0 && leadMs < 1000) {
                                this.measuredScriptProcLeadMs =
                                    this.measuredScriptProcLeadMs === null
                                        ? leadMs
                                        : this.measuredScriptProcLeadMs * 0.8 + leadMs * 0.2;
                            }
                        }
                        return origProc(ev);
                    };
                }
            };
        },

        getSynthOutputBufferDelayMs() {
            if (this.currentAudio !== "synth" || !this.api?.player?.output) {
                return 0;
            }
            const out = this.api.player.output;
            const ctx = out.context;
            const sampleRate = ctx?.sampleRate || 44100;
            if (out._audioNode) {
                if (this.measuredScriptProcLeadMs !== null) {
                    return this.measuredScriptProcLeadMs;
                }
                const bufFrames = out._audioNode.bufferSize || 4096;
                // Fallback before first onaudioprocess: ScriptProcessor schedules outputBuffer ahead and reports frames immediately
                return 2 * (bufFrames / sampleRate) * 1000;
            }
            // AudioWorklet 128-frame render quantum reporting lead
            return (128 / sampleRate) * 1000;
        },

        pushMetronomeSyncAnchor(tick, bpm, ctxTime = null) {
            const bars = this.getExpandedMasterBars();
            if (!bars.length) return;
            const sharedCtx = this.currentAudio === "synth" ? this.api?.player?.output?.context || null : null;
            const synthDelaySec = this.getSynthOutputBufferDelayMs() / 1000;
            const totalLatencySec = this.getWebAudioLatencyMs() / 1000;
            const visualDelaySec = Math.max(0, totalLatencySec - synthDelaySec);
            metronomeEngine.updateSyncAnchor({
                tick,
                bpm: bpm > 0 ? bpm : this.effectiveBpm,
                ctxTime: sharedCtx && ctxTime !== null ? ctxTime : sharedCtx ? sharedCtx.currentTime : performance.now() / 1000,
                audioContext: sharedCtx,
                synthDelaySec,
                visualDelaySec,
                masterBars: bars,
            });
        },

        loadSavedVolume() {
            try {
                const savedVol = localStorage.getItem("masterVolume");
                if (savedVol !== null) {
                    const parsed = Math.max(0, Math.min(100, Math.round(Number(savedVol))));
                    if (!Number.isNaN(parsed)) {
                        this.masterVolume = parsed;
                        if (parsed > 0) {
                            this.lastNonZeroVolume = parsed;
                        }
                    }
                }
                const savedMuted = localStorage.getItem("masterMuted");
                this.isMuted = savedMuted === "1" || this.masterVolume === 0;
            } catch (e) {
                console.error("Failed to load masterVolume:", e);
            }
        },

        saveVolume() {
            try {
                localStorage.setItem("masterVolume", String(this.masterVolume));
                localStorage.setItem("masterMuted", this.isMuted ? "1" : "0");
            } catch (e) {
                console.error("Failed to save masterVolume:", e);
            }
        },

        applyMasterVolume() {
            const vol = this.effectiveMasterVolume;
            if (this.api && this.api.player) {
                try {
                    this.api.masterVolume = vol;
                } catch (e) {
                    console.error("Failed to apply masterVolume:", e);
                }
            }
            if (this.currentAudio.startsWith("audio-") && this.$refs.audioPlayer) {
                this.$refs.audioPlayer.volume = vol;
            }
        },

        setMasterVolume(val) {
            const num = Math.max(0, Math.min(100, Math.round(Number(val))));
            if (Number.isNaN(num)) {
                return;
            }
            this.masterVolume = num;
            if (num > 0) {
                this.lastNonZeroVolume = num;
                this.isMuted = false;
            } else {
                this.isMuted = true;
            }
            this.saveVolume();
            this.applyMasterVolume();
        },

        toggleMasterMute() {
            if (this.currentAudio === "none") {
                return;
            }
            if (this.isMuted || this.masterVolume === 0) {
                this.isMuted = false;
                if (this.masterVolume === 0) {
                    this.masterVolume = this.lastNonZeroVolume > 0 ? this.lastNonZeroVolume : 100;
                }
            } else {
                this.lastNonZeroVolume = this.masterVolume;
                this.isMuted = true;
            }
            this.saveVolume();
            this.applyMasterVolume();
        },

        getTabSettingStorageKey() {
            return `tabSetting:${this.tabID}`;
        },

        loadTabOverrides() {
            if (!this.tabID) return {};
            try {
                const raw = localStorage.getItem(this.getTabSettingStorageKey());
                if (!raw) return {};
                const parsed = JSON.parse(raw);
                return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
            } catch {
                return {};
            }
        },

        saveSetting() {
            if (!this.tabID) return;
            try {
                const parsed = SettingSchema.parse(this.setting);
                const base = SettingSchema.parse(this.globalSetting || getSetting());
                const overrides = {};
                for (const key of Object.keys(parsed)) {
                    if (key === "visualSyncOffsetMs") continue;
                    if (parsed[key] !== base[key]) {
                        overrides[key] = parsed[key];
                    }
                }
                const keys = Object.keys(overrides);
                this.hasTabOverrides = keys.length > 0;
                if (this.hasTabOverrides) {
                    localStorage.setItem(this.getTabSettingStorageKey(), JSON.stringify(overrides));
                } else {
                    localStorage.removeItem(this.getTabSettingStorageKey());
                }
            } catch (e) {
                console.error("Failed to save per-tab setting:", e);
            }
        },

        saveAsGlobalDefault() {
            try {
                const parsed = SettingSchema.parse(this.setting);
                localStorage.setItem("userSetting", JSON.stringify(parsed));
                this.globalSetting = { ...parsed };
                if (this.tabID) {
                    localStorage.removeItem(this.getTabSettingStorageKey());
                }
                this.hasTabOverrides = false;
                notify({
                    text: "Saved as default for all scores",
                    type: "success",
                });
            } catch (e) {
                console.error("Failed to save global default:", e);
            }
        },

        resetTabOverrides() {
            if (this.tabID) {
                localStorage.removeItem(this.getTabSettingStorageKey());
            }
            this.globalSetting = getSetting();
            this.setting = { ...this.globalSetting };
            this.hasTabOverrides = false;

            const isHorizontal = this.setting.scoreStyle === "horizontal-tab";
            this.$emit("setFixedHeader", isHorizontal);
            this.scrollMode = isHorizontal ? ScrollMode.Smooth : this.setting.scrollMode;

            if (this.api) {
                this.api.settings.display.layoutMode = isHorizontal ? LayoutMode.Horizontal : LayoutMode.Page;
                this.api.settings.display.staveProfile = this.isDrum() ? StaveProfile.ScoreTab : this.getStaveProfile();
                this.api.settings.display.scale = this.setting.scale;
                this.api.settings.display.barsPerRow = this.setting.barsPerRow;
                this.api.settings.display.stretchForce = this.setting.stretchForce;
                this.api.settings.player.scrollMode = this.scrollMode;
                this.api.settings.player.enableAnimatedBeatCursor = this.animatedCursor;
                this.applyFingeringSettings();
                this.applyDisplayResourcesLive();
                if (this.api.score && !this.isDrum()) {
                    this.overrideHiddenStaves(this.api.score);
                    this.applyColors(this.api.score);
                }
                this.$nextTick(() => {
                    this.syncContainerWidthForLayout();
                    this.api.updateSettings();
                    this.api.render();
                });
            }

            notify({
                text: "Reset to default display settings",
                type: "info",
            });
        },

        getDisplayResourcesJson() {
            const isDark = this.setting.scoreColor === "dark";
            const fullContrast = this.setting.fullContrastVoices !== false;
            if (isDark) {
                return {
                    tablatureFont: "bold 14px Arial",
                    barNumberColor: "#6D6D6D",
                    staffLineColor: "#6D6D6D",
                    barSeparatorColor: "#6D6D6D",
                    mainGlyphColor: fullContrast ? "#D4D4D8" : "#A4A4A4",
                    secondaryGlyphColor: fullContrast ? "#D4D4D8" : "rgba(164, 164, 164, 0.4)",
                    scoreInfoColor: "#A3A3A3",
                };
            }
            return {
                tablatureFont: "bold 14px Arial",
                barNumberColor: "#6D6D6D",
                staffLineColor: "#A5A5A5",
                barSeparatorColor: "#222211",
                mainGlyphColor: "#000000",
                secondaryGlyphColor: fullContrast ? "#000000" : "rgba(0, 0, 0, 0.4)",
                scoreInfoColor: "#000000",
            };
        },

        applyDisplayResourcesLive() {
            if (!this.api) {
                return;
            }
            const res = this.api.settings.display.resources;
            const Color = alphaTab.model.Color;
            const isDark = this.setting.scoreColor === "dark";
            const fullContrast = this.setting.fullContrastVoices !== false;

            res.barNumberColor = Color.fromJson("#6D6D6D");
            if (isDark) {
                res.staffLineColor = Color.fromJson("#6D6D6D");
                res.barSeparatorColor = Color.fromJson("#6D6D6D");
                res.mainGlyphColor = Color.fromJson(fullContrast ? "#D4D4D8" : "#A4A4A4");
                res.secondaryGlyphColor = fullContrast
                    ? Color.fromJson("#D4D4D8")
                    : new Color(164, 164, 164, 100);
                res.scoreInfoColor = Color.fromJson("#A3A3A3");
            } else {
                res.staffLineColor = Color.fromJson("#A5A5A5");
                res.barSeparatorColor = Color.fromJson("#222211");
                res.mainGlyphColor = Color.fromJson("#000000");
                res.secondaryGlyphColor = fullContrast
                    ? Color.fromJson("#000000")
                    : new Color(0, 0, 0, 100);
                res.scoreInfoColor = Color.fromJson("#000000");
            }
        },

        getAlphaTabFingeringMode() {
            if (this.setting.fingeringMode === "effect-band" || this.setting.fingeringMode === "hidden") {
                return FingeringMode.SingleNoteEffectBand;
            }
            return FingeringMode.ScoreDefault;
        },

        applyFingeringSettings() {
            if (!this.api) {
                return;
            }
            const mode = this.setting.fingeringMode || "score";
            const showL = this.setting.showLeftHandFingering !== false;
            const showR = this.setting.showRightHandFingering !== false;
            this.api.settings.notation.fingeringMode = this.getAlphaTabFingeringMode();
            this.api.settings.notation.showLeftHandFingering = showL;
            this.api.settings.notation.showRightHandFingering = showR;
            this.api.settings.notation.elements.set(NotationElement.EffectFingering, mode !== "hidden" && (showL || showR));
        },

        setScale(scale) {
            const clamped = Math.max(ZOOM_STEPS[0], Math.min(ZOOM_STEPS[ZOOM_STEPS.length - 1], scale));
            this.setting.scale = clamped;
            this.saveSetting();
            if (this.api) {
                this.api.settings.display.scale = clamped;
                this.api.updateSettings();
                this.api.render();
            }
        },

        zoomIn() {
            const current = this.setting.scale ?? 1;
            const next = ZOOM_STEPS.find((s) => s > current + 0.001);
            if (next !== undefined) {
                this.setScale(next);
            }
        },

        zoomOut() {
            const current = this.setting.scale ?? 1;
            for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
                if (ZOOM_STEPS[i] < current - 0.001) {
                    this.setScale(ZOOM_STEPS[i]);
                    return;
                }
            }
        },

        resetZoom() {
            this.setScale(1);
        },

        setScoreStyle(style) {
            this.setting.scoreStyle = style;
            this.saveSetting();

            const isHorizontal = style === "horizontal-tab";
            this.$emit("setFixedHeader", isHorizontal);
            this.scrollMode = isHorizontal ? ScrollMode.Smooth : this.setting.scrollMode;

            if (!this.api) {
                return;
            }

            this.api.settings.display.layoutMode = isHorizontal ? LayoutMode.Horizontal : LayoutMode.Page;
            this.api.settings.display.staveProfile = this.isDrum() ? StaveProfile.ScoreTab : this.getStaveProfile();
            this.api.settings.player.scrollMode = this.scrollMode;

            if (this.api.score && !this.isDrum()) {
                this.overrideHiddenStaves(this.api.score);
            }

            this.syncContainerWidthForLayout();
            this.api.updateSettings();
            this.api.render();
        },

        toggleFullContrastVoices() {
            this.setting.fullContrastVoices = !(this.setting.fullContrastVoices !== false);
            this.saveSetting();
            if (this.api) {
                this.applyDisplayResourcesLive();
                this.api.updateSettings();
                this.api.render();
            }
        },

        setBarsPerRow(bars) {
            this.setting.barsPerRow = bars;
            this.saveSetting();
            if (this.api) {
                this.api.settings.display.barsPerRow = bars;
                this.api.updateSettings();
                this.api.render();
            }
        },

        setPageWidth(width) {
            this.setting.pageWidth = width;
            this.saveSetting();
            this.$nextTick(() => {
                this.syncContainerWidthForLayout();
                if (this.api) {
                    this.api.render();
                }
            });
        },

        setPageLayout(layout) {
            this.setting.pageLayout = layout;
            this.saveSetting();
            this.$nextTick(() => {
                this.syncContainerWidthForLayout();
                if (this.api) {
                    this.api.render();
                }
            });
        },

        syncContainerWidthForLayout() {
            const el = this.$refs.bassTabContainer;
            if (!el) return;
            this._appliedBoundsLookup = null;
            this._spreadLayoutCache = null;
            this._doublePageByIndex = new Map();
            this._doublePageTransforms = [];
            const surface = el.querySelector(".at-surface");
            const main = el.querySelector(".at-main");
            const viewport = el.querySelector(".at-viewport");
            const cursors = el.querySelector(".at-cursors");
            if (surface) {
                for (const child of Array.from(surface.children)) {
                    if (child.tagName === "DIV") {
                        child.style.display = "inline-block";
                    }
                }
            }
            if (this.isDoublePageActive) {
                const { colWidth } = this.doublePageMetrics;
                el.style.width = `${colWidth}px`;
            } else {
                el.style.width = "";
                if (surface) {
                    surface.style.width = "";
                    surface.style.height = "";
                }
                if (main) main.style.height = "";
                if (viewport) viewport.style.height = "";
                if (cursors) cursors.style.height = "";
                this.spreadPages = [];
                this.spreadTotalHeight = 0;
                this.totalPages = 0;
                this.totalSpreads = 0;
                this.currentSpread = 0;
            }
        },

        getSystemOffset(beatBounds) {
            if (!this.isDoublePageActive || !beatBounds || !this._doublePageByIndex) {
                return { dx: 0, dy: 0, visible: true };
            }
            const sys = beatBounds.barBounds?.masterBarBounds?.staffSystemBounds;
            const t = sys ? this._doublePageByIndex.get(sys.index) : null;
            return t
                ? { dx: t.dx, dy: t.dy, visible: t.visible, spreadIdx: t.spreadIdx }
                : { dx: 0, dy: 0, visible: true };
        },

        flipToBeatSpread(beatBounds) {
            if (!this.isDoublePageActive || !beatBounds || !this._doublePageByIndex) return;
            const sys = beatBounds.barBounds?.masterBarBounds?.staffSystemBounds;
            const t = sys ? this._doublePageByIndex.get(sys.index) : null;
            if (t && t.spreadIdx !== this.currentSpread) {
                this.goToSpread(t.spreadIdx, true);
            }
        },

        ensureBeatSpreadVisible(beatBounds) {
            if (!this.isDoublePageActive || !beatBounds || !this._doublePageByIndex) {
                return { dx: 0, dy: 0, visible: true };
            }
            const sys = beatBounds.barBounds?.masterBarBounds?.staffSystemBounds;
            const t = sys ? this._doublePageByIndex.get(sys.index) : null;
            if (t && t.spreadIdx !== this.currentSpread && this.playing) {
                this.goToSpread(t.spreadIdx, true);
                const updated = this._doublePageByIndex.get(sys.index);
                if (updated) {
                    return { dx: updated.dx, dy: updated.dy, visible: updated.visible, spreadIdx: updated.spreadIdx };
                }
            }
            return t
                ? { dx: t.dx, dy: t.dy, visible: t.visible, spreadIdx: t.spreadIdx }
                : { dx: 0, dy: 0, visible: true };
        },

        prevSpread() {
            if (this.currentSpread > 0) {
                this.goToSpread(this.currentSpread - 1, true);
            }
        },

        nextSpread() {
            if (this.currentSpread < this.totalSpreads - 1) {
                this.goToSpread(this.currentSpread + 1, true);
            }
        },

        /**
         * Build paginated 2-page book spreads from alphaTab's fresh single-column render.
         * Never caches stale div coordinates across re-renders (alphaTab reuses DOM divs
         * on Score <-> Score+Tab / Zoom / Bars / Theme switches and writes fresh styles
         * before postRenderFinished).
         */
        applyDoublePageLayout() {
            const container = this.$refs.bassTabContainer;
            if (!container || !this.api || !this.api.boundsLookup) return;
            const surface = container.querySelector(".at-surface");
            if (!surface) return;

            const lookup = this.api.boundsLookup;
            if (lookup._origGetBeatAtPos) {
                lookup.getBeatAtPos = lookup._origGetBeatAtPos;
            }

            if (!this.isDoublePageActive) {
                for (const child of Array.from(surface.children)) {
                    if (child.tagName === "DIV") {
                        child.style.display = "inline-block";
                    }
                }
                const main = container.querySelector(".at-main");
                const viewport = container.querySelector(".at-viewport");
                const cursors = container.querySelector(".at-cursors");
                if (main) main.style.height = "";
                if (viewport) viewport.style.height = "";
                if (cursors) cursors.style.height = "";
                this._doublePageByIndex = new Map();
                this._doublePageTransforms = [];
                this.spreadPages = [];
                this.spreadTotalHeight = 0;
                this.totalPages = 0;
                this.totalSpreads = 0;
                this._spreadLayoutCache = null;
                this._appliedBoundsLookup = null;
                return;
            }

            // Avoid double-transforming the exact same render pass
            if (this._appliedBoundsLookup === lookup && this._spreadLayoutCache) {
                this.goToSpread(this.currentSpread, false);
                return;
            }

            const systems = lookup.staffSystems || [];
            if (systems.length === 0) return;

            const { colWidth, gutter, totalWidth } = this.doublePageMetrics;
            const children = Array.from(surface.children).filter((el) => el.tagName === "DIV");

            // Capture FRESH single-column geometry directly from alphaTab's just-completed render
            const divs = children.map((el) => ({
                el,
                origLeft: parseFloat(el.style.left) || 0,
                origTop: parseFloat(el.style.top) || 0,
                origHeight: parseFloat(el.style.height) || el.offsetHeight || 0,
            }));

            // Map each staff system to its matching rendered DOM div(s)
            const sysDivs = systems.map(() => []);
            const headerDivs = [];
            const footerDivs = [];
            const firstSysTop = systems[0].realBounds.y;
            const lastSys = systems[systems.length - 1];
            const lastSysBottom = lastSys.realBounds.y + lastSys.realBounds.h;

            for (const d of divs) {
                const mid = d.origTop + d.origHeight / 2;
                if (d.origTop + d.origHeight <= firstSysTop + 4) {
                    headerDivs.push(d);
                    continue;
                }
                if (d.origTop >= lastSysBottom - 2) {
                    footerDivs.push(d);
                    continue;
                }
                let bestIdx = 0;
                let bestDist = Infinity;
                for (let i = 0; i < systems.length; i++) {
                    const s = systems[i].visualBounds;
                    const sMid = s.y + s.h / 2;
                    const dist = Math.abs(mid - sMid);
                    if (dist < bestDist) {
                        bestDist = dist;
                        bestIdx = i;
                    }
                }
                sysDivs[bestIdx].push(d);
            }

            // Compute each system's visual block bounds
            const sysBlocks = systems.map((sys, i) => {
                const matched = sysDivs[i];
                const blockTop = matched.length > 0 ? Math.min(...matched.map((d) => d.origTop)) : sys.realBounds.y;
                const blockBottom = matched.length > 0
                    ? Math.max(...matched.map((d) => d.origTop + d.origHeight))
                    : sys.realBounds.y + sys.realBounds.h;
                return { sys, i, divs: matched, top: blockTop, height: Math.max(40, blockBottom - blockTop) };
            });

            const headerHeight = headerDivs.length > 0
                ? Math.max(...headerDivs.map((d) => d.origTop + d.origHeight)) - Math.min(...headerDivs.map((d) => d.origTop)) + 4
                : 0;

            // Pack systems into viewport-fitting pages (zero vertical scroll needed per spread)
            const pagePadTop = 24;
            const pagePadBottom = 16;
            const maxPageContentH = Math.max(400, this.viewportHeight - 230);
            const pages = [];
            let curPage = [];
            let curH = headerHeight;
            for (const blk of sysBlocks) {
                if (curPage.length > 0 && curH + blk.height > maxPageContentH) {
                    pages.push(curPage);
                    curPage = [blk];
                    curH = blk.height;
                } else {
                    curPage.push(blk);
                    curH += blk.height;
                }
            }
            if (curPage.length > 0) pages.push(curPage);

            // Group pages into 2-page spreads
            const spreads = [];
            for (let s = 0; s < pages.length; s += 2) {
                spreads.push([pages[s], pages[s + 1] || null]);
            }

            this._appliedBoundsLookup = lookup;
            this._spreadLayoutCache = {
                lookup,
                surface,
                colWidth,
                gutter,
                totalWidth,
                pagePadTop,
                pagePadBottom,
                headerDivs,
                headerHeight,
                footerDivs,
                spreads,
                totalPages: pages.length,
            };
            this.totalPages = pages.length;
            this.totalSpreads = spreads.length;

            // Keep the active beat's spread in view across re-renders (e.g. Score <-> Score+Tab or Resume)
            let targetSpread = Math.max(0, Math.min(this.currentSpread, spreads.length - 1));
            const curBeatBounds =
                this.api._currentBeatBounds ||
                (this.api._currentBeat?.beat && lookup.findBeat(this.api._currentBeat.beat)) ||
                (this.api.tickPosition > 0 && this.findBeatBoundsAtTick(this.api.tickPosition, lookup));
            const curSys = curBeatBounds?.barBounds?.masterBarBounds?.staffSystemBounds;
            if (curSys) {
                for (let si = 0; si < spreads.length; si++) {
                    for (const pageBlocks of spreads[si]) {
                        if (pageBlocks && pageBlocks.some((b) => b.sys === curSys)) {
                            targetSpread = si;
                        }
                    }
                }
            }

            // Wrap getBeatAtPos once for this boundsLookup so clicks & drags map to the visible spread
            const origGetBeatAtPos = lookup.getBeatAtPos.bind(lookup);
            lookup._origGetBeatAtPos = origGetBeatAtPos;
            lookup.getBeatAtPos = (x, y) => {
                for (const t of this._doublePageTransforms || []) {
                    if (!t.visible) continue;
                    if (x >= t.targetX && x <= t.targetX + t.targetW && y >= t.targetY && y <= t.targetY + t.targetH) {
                        return origGetBeatAtPos(x - t.dx, y - t.dy);
                    }
                }
                return undefined;
            };

            this.goToSpread(targetSpread, true);
        },

        /**
         * Flip cleanly to a specific 2-page spread (instant DOM update, zero re-render).
         */
        goToSpread(spreadIdx, scrollTop = false) {
            const cache = this._spreadLayoutCache;
            if (!cache || !this.isDoublePageActive) return;

            const {
                surface,
                colWidth,
                gutter,
                totalWidth,
                pagePadTop,
                pagePadBottom,
                headerDivs,
                headerHeight,
                footerDivs,
                spreads,
            } = cache;

            const prevSpread = this.currentSpread;
            const clampedIdx = Math.max(0, Math.min(spreadIdx, spreads.length - 1));
            this.currentSpread = clampedIdx;

            const spreadTopY = 6;
            const newMap = new Map();
            const transforms = [];
            const pageFrames = [];
            const colHeights = [0, 0];

            // Position active spread systems and hide all other spreads
            for (let si = 0; si < spreads.length; si++) {
                const pair = spreads[si];
                const isActive = si === clampedIdx;

                for (let col = 0; col < 2; col++) {
                    const pageBlocks = pair[col];
                    if (!pageBlocks) continue;
                    const dx = col === 1 ? colWidth + gutter : 0;
                    let localY = pagePadTop;

                    // Header text lives at top of Page 1 (spread 0, col 0)
                    if (si === 0 && col === 0 && headerDivs.length > 0) {
                        const minHeaderTop = Math.min(...headerDivs.map((d) => d.origTop));
                        for (const hd of headerDivs) {
                            hd.el.style.display = isActive ? "inline-block" : "none";
                            if (isActive) {
                                hd.el.style.left = `${hd.origLeft + dx}px`;
                                hd.el.style.top = `${spreadTopY + localY + (hd.origTop - minHeaderTop)}px`;
                            }
                        }
                        localY += headerHeight;
                    }

                    for (const blk of pageBlocks) {
                        const targetY = spreadTopY + localY;
                        const dy = targetY - blk.top;
                        for (const d of blk.divs) {
                            d.el.style.display = isActive ? "inline-block" : "none";
                            if (isActive) {
                                d.el.style.left = `${d.origLeft + dx}px`;
                                d.el.style.top = `${d.origTop + dy}px`;
                            }
                        }
                        const t = {
                            dx,
                            dy,
                            spreadIdx: si,
                            visible: isActive,
                            targetX: dx,
                            targetY,
                            targetW: colWidth,
                            targetH: blk.height,
                        };
                        newMap.set(blk.sys.index, t);
                        transforms.push(t);
                        localY += blk.height;
                    }

                    if (isActive) {
                        colHeights[col] = localY + pagePadBottom;
                    }
                }
            }

            const activePair = spreads[clampedIdx];
            const spreadH = Math.max(260, colHeights[0], colHeights[1]);
            for (let col = 0; col < 2; col++) {
                if (!activePair[col]) continue;
                pageFrames.push({
                    pageNum: clampedIdx * 2 + col + 1,
                    left: col === 1 ? colWidth + gutter : 0,
                    top: spreadTopY,
                    width: colWidth,
                    height: spreadH,
                });
            }

            const totalSpreadH = spreadTopY + spreadH;
            for (const fd of footerDivs) {
                fd.el.style.display = clampedIdx === spreads.length - 1 ? "inline-block" : "none";
                if (clampedIdx === spreads.length - 1) {
                    fd.el.style.left = "0px";
                    fd.el.style.top = `${totalSpreadH + 4}px`;
                    fd.el.style.width = `${totalWidth}px`;
                }
            }

            const spreadBoxH = `${totalSpreadH + 28}px`;
            surface.style.width = `${totalWidth}px`;
            surface.style.height = spreadBoxH;
            const host = this.$refs.bassTabContainer;
            const main = host?.querySelector(".at-main");
            const viewport = host?.querySelector(".at-viewport");
            const cursors = host?.querySelector(".at-cursors");
            if (main) main.style.height = spreadBoxH;
            if (viewport) viewport.style.height = spreadBoxH;
            if (cursors) cursors.style.height = spreadBoxH;

            this._doublePageByIndex = newMap;
            this._doublePageTransforms = transforms;
            this.spreadPages = pageFrames;
            this.spreadTotalHeight = totalSpreadH;

            if (typeof window !== "undefined" && window.scrollY > 4 && (scrollTop || clampedIdx !== prevSpread)) {
                window.scrollTo({ top: 0, behavior: "instant" });
            }

            // Re-place cursors & selection overlays onto the active spread
            if (this.origCursorUpdateTick && this.api?.tickPosition !== undefined) {
                this.origCursorUpdateTick(this.api.tickPosition, false, 1, false, true);
            }
            this.applyDoublePageSelection();
            if (this.selectionController?.refreshHandles) {
                this.selectionController.refreshHandles();
            }
        },

        /**
         * Translate alphaTab's .at-selection highlight boxes (ScalableHtmlElementContainer
         * using CSS transform translate + scale) into the visible 2-page spread.
         */
        applyDoublePageSelection() {
            if (!this.isDoublePageActive || !this.api?.boundsLookup || !this._doublePageByIndex) return;
            const wrapper = this.api._selectionWrapper?.element;
            if (!wrapper) return;
            const els = Array.from(wrapper.children);
            const blocks = this._lastHighlightBlocks || [];
            const systems = this.api.boundsLookup.staffSystems || [];
            if (els.length === 0 || blocks.length === 0) return;

            for (let i = 0; i < Math.min(els.length, blocks.length); i++) {
                const el = els[i];
                const b = blocks[i];
                const midY = b.y + b.h / 2;
                let matchedSys = null;
                let bestDist = Infinity;
                for (const sys of systems) {
                    const sMid = sys.visualBounds.y + sys.visualBounds.h / 2;
                    const d = Math.abs(midY - sMid);
                    if (d < bestDist) {
                        bestDist = d;
                        matchedSys = sys;
                    }
                }
                const t = matchedSys ? this._doublePageByIndex.get(matchedSys.index) : null;
                if (!t || !t.visible) {
                    el.style.display = "none";
                } else {
                    el.style.display = "block";
                    el.style.transform = `translate(${b.x + t.dx}px, ${b.y + t.dy}px) scale(${b.w / 100}, ${b.h / 100})`;
                }
            }
        },

        setStretchForce(force) {
            this.setting.stretchForce = force;
            this.saveSetting();
            if (this.api) {
                this.api.settings.display.stretchForce = force;
                this.api.updateSettings();
                this.api.render();
            }
        },

        setFingeringMode(mode) {
            this.setting.fingeringMode = mode;
            if (mode !== "hidden" && this.setting.showLeftHandFingering === false && this.setting.showRightHandFingering === false) {
                this.setting.showLeftHandFingering = true;
                this.setting.showRightHandFingering = true;
            }
            this.saveSetting();
            if (this.api) {
                this.applyFingeringSettings();
                this.api.updateSettings();
                this.api.render();
            }
        },

        toggleLeftHandFingering() {
            const next = this.setting.showLeftHandFingering === false;
            this.setting.showLeftHandFingering = next;
            if (next && this.setting.fingeringMode === "hidden") {
                this.setting.fingeringMode = "score";
            }
            this.saveSetting();
            if (this.api) {
                this.applyFingeringSettings();
                this.api.updateSettings();
                this.api.render();
            }
        },

        toggleRightHandFingering() {
            const next = this.setting.showRightHandFingering === false;
            this.setting.showRightHandFingering = next;
            if (next && this.setting.fingeringMode === "hidden") {
                this.setting.fingeringMode = "score";
            }
            this.saveSetting();
            if (this.api) {
                this.applyFingeringSettings();
                this.api.updateSettings();
                this.api.render();
            }
        },

        setScoreColor(color) {
            this.setting.scoreColor = color;
            this.saveSetting();
            if (this.api) {
                this.applyDisplayResourcesLive();
                if (this.api.score) {
                    this.applyColors(this.api.score);
                }
                this.api.updateSettings();
                this.api.render();
            }
        },

        setCursorMode(mode) {
            const isSmooth = mode === "smooth";
            this.setting.cursor = isSmooth ? "animated" : "instant";
            this.saveSetting();
            if (this.api) {
                this.api.settings.player.enableAnimatedBeatCursor = isSmooth;
                // Workaround for AlphaTab 1.8.4 bug where _cursorHandlerMode is never updated
                this.api._defaultCursorHandler = undefined;
                this.api.updateSettings();
                const cursor = document.querySelector(".at-cursor-beat");
                if (cursor) {
                    cursor.classList.remove("invisible");
                    if (!isSmooth) {
                        cursor.style.transition = "none";
                    }
                }
            }
        },

        setVisualSyncOffset(ms) {
            const val = Math.max(-150, Math.min(350, parseInt(ms, 10) || 0));
            this.setting.visualSyncOffsetMs = val;
            this.lastRenderedTick = null;
            // Save device-wide in global userSetting (audio hardware latency is per-device, not per-score)
            try {
                const base = SettingSchema.parse({ ...(this.globalSetting || getSetting()), visualSyncOffsetMs: val });
                localStorage.setItem("userSetting", JSON.stringify(base));
                this.globalSetting = { ...base };
            } catch (e) {
                console.error("Failed to save global visualSyncOffsetMs:", e);
            }
        },

        /**
         * Measure the real-time WebAudio synth pipeline lead (ms) between when alphaTab
         * fires playerPositionChanged and when those samples actually reach the OS audio output.
         *
         * Combines two live Web Audio measurements instead of static OS guesses:
         * 1. Software buffer lead: exact `(ev.playbackTime - ctx.currentTime + bufSec)` measured
         *    directly from ScriptProcessor's onaudioprocess (or 128-frame quantum in AudioWorklet).
         * 2. Hardware output lead: live `(ctx.currentTime - ctx.getOutputTimestamp().contextTime)`
         *    from Chrome/Safari's audio output clock (captures Windows WASAPI / CoreAudio buffers
         *    even when `ctx.outputLatency` is reported as 0).
         */
        getWebAudioLatencyMs() {
            if (this.currentAudio !== "synth" || !this.api?.player?.output) {
                return 0;
            }
            const out = this.api.player.output;
            const ctx = out.context;
            if (!ctx) {
                return 0;
            }
            const synthBufferLeadMs = this.getSynthOutputBufferDelayMs();
            const reportedOutLatMs = (ctx.outputLatency || 0) * 1000;
            const baseLatMs = (ctx.baseLatency || 0) * 1000;

            let measuredHwMs = 0;
            if (typeof ctx.getOutputTimestamp === "function") {
                try {
                    const ts = ctx.getOutputTimestamp();
                    if (ts && typeof ts.contextTime === "number" && ts.contextTime > 0) {
                        const diffMs = (ctx.currentTime - ts.contextTime) * 1000;
                        if (diffMs > 0 && diffMs < 500) {
                            measuredHwMs = diffMs;
                        }
                    }
                } catch {
                    // ignore
                }
            }

            // Use the live measured OS pipeline delay when available, floored at 45ms for browsers
            // that omit OS mixer/DAC delay.
            const hwLatencyMs = Math.max(measuredHwMs, reportedOutLatMs + baseLatMs, 45);
            return synthBufferLeadMs + hwLatencyMs;
        },

        startCursorSyncLoop() {
            this.stopCursorSyncLoop();
            this.lastSynthPos = null;
            this.measuredScriptProcLeadMs = null;
            this.lastRenderedTick = null;
            this.playStartTick = this.api?.tickPosition ?? 0;

            const step = () => {
                if (!this.playing || !this.api) {
                    this.cursorSyncRaf = null;
                    return;
                }
                if (this.currentAudio === "synth" && this.lastSynthPos && this.origCursorUpdateTick && !this.lastSynthPos.isSeek) {
                    const pos = this.lastSynthPos;
                    const ctx = this.api.player?.output?.context;
                    let elapsedMs = 0;
                    if (ctx && pos.ctxTime !== null) {
                        elapsedMs = Math.max(0, Math.min(150, (ctx.currentTime - pos.ctxTime) * 1000));
                    } else {
                        elapsedMs = Math.max(0, Math.min(150, performance.now() - pos.perfTime));
                    }
                    const totalLatencyMs = this.getWebAudioLatencyMs() + (this.setting.visualSyncOffsetMs || 0);
                    const deltaMs = elapsedMs - totalLatencyMs;
                    const bpm = pos.modifiedTempo || this.currentModifiedTempo || 120;
                    const deltaTicks = Math.round((deltaMs * bpm * 960) / 60000);
                    const minTick = Math.min(0, pos.tick);
                    let correctedTick = Math.max(minTick, pos.tick + deltaTicks);

                    // Never step backward behind the seeked play-start position while initial audio buffer fills
                    if (pos.tick >= this.playStartTick && correctedTick < this.playStartTick) {
                        correctedTick = this.playStartTick;
                    }

                    // Dampen tiny (±5ms) worker postMessage arrival jitter so Smooth cursor never steps backward
                    if (
                        this.lastRenderedTick !== null &&
                        correctedTick < this.lastRenderedTick &&
                        this.lastRenderedTick - correctedTick < 45
                    ) {
                        correctedTick = this.lastRenderedTick;
                    }
                    this.lastRenderedTick = correctedTick;

                    this.origCursorUpdateTick(correctedTick, false, pos.cursorSpeed || 1, false, false);

                    // In Smooth mode, position the beat cursor directly at 60fps from correctedTick.
                    // Always look up beatBounds from lookup.beat directly (not api._currentBeatBounds,
                    // which alphaTab updates asynchronously inside beginInvoke 1 frame later!).
                    if (this.animatedCursor && this.api._beatCursor && this.api._currentBeat && this.api.boundsLookup) {
                        const lookup = this.api._currentBeat;
                        const beatBounds = this.api.boundsLookup.findBeat(lookup.beat);
                        if (beatBounds) {
                            const barBoundings = beatBounds.barBounds.masterBarBounds;
                            const barBounds = barBoundings.visualBounds;
                            let nextBeatX = beatBounds.realBounds.x + beatBounds.realBounds.w;
                            const nextBeat = lookup.nextBeat?.beat;
                            if (nextBeat) {
                                const nextBounds = this.api.boundsLookup.findBeat(nextBeat);
                                if (
                                    nextBounds &&
                                    nextBounds.barBounds.masterBarBounds.staffSystemBounds === barBoundings.staffSystemBounds
                                ) {
                                    nextBeatX = nextBounds.onNotesX;
                                }
                            }
                            const ratio = lookup.tickDuration > 0
                                ? Math.max(0, Math.min(1, (correctedTick - lookup.start) / lookup.tickDuration))
                                : 0;
                            const x = beatBounds.onNotesX + (nextBeatX - beatBounds.onNotesX) * ratio;
                            const off = this.ensureBeatSpreadVisible(beatBounds);
                            this.api._beatCursor.stopAnimation();
                            if (this.isDoublePageActive && off.visible === false) {
                                this.api._beatCursor.setBounds(-9999, -9999, 0, 0);
                            } else {
                                this.api._beatCursor.setBounds(x + off.dx, barBounds.y + off.dy, 1, barBounds.h);
                            }
                        }
                    }
                }
                this.cursorSyncRaf = requestAnimationFrame(step);
            };

            this.cursorSyncRaf = requestAnimationFrame(step);
        },

        stopCursorSyncLoop() {
            if (this.cursorSyncRaf !== null) {
                cancelAnimationFrame(this.cursorSyncRaf);
                this.cursorSyncRaf = null;
            }
        },

        smartScrollToBeat(beatBounds, force = false) {
            if (!beatBounds || this.scrollMode === ScrollMode.Off) {
                return;
            }
            const sysBounds =
                beatBounds.barBounds?.masterBarBounds?.staffSystemBounds?.visualBounds ||
                beatBounds.barBounds?.masterBarBounds?.visualBounds;
            if (!sysBounds) {
                return;
            }
            const surface =
                this.$refs.bassTabContainer?.querySelector(".at-surface") || this.$refs.bassTabContainer;
            if (!surface) {
                return;
            }

            const sysY = Math.round(sysBounds.y);
            if (!force && this._lastSmartScrollSysY === sysY) {
                return;
            }

            const surfRect = surface.getBoundingClientRect();
            const sysTop = surfRect.top + sysBounds.y;
            const sysBottom = sysTop + sysBounds.h;

            // Comfort zone: below top nav bar, above bottom playback dock
            const topSafe = 68;
            const bottomSafe = window.innerHeight - 96;

            // If the active system is already fully visible inside the comfort zone,
            // do not scroll — keeps clicked lines and multi-line selections steady.
            if (sysTop >= topSafe && sysBottom <= bottomSafe) {
                this._lastSmartScrollSysY = sysY;
                return;
            }

            this._lastSmartScrollSysY = sysY;
            const desiredTop = Math.max(topSafe + 16, Math.round(window.innerHeight * 0.18));
            const targetScrollY = Math.max(0, Math.round(window.scrollY + sysTop - desiredTop));
            window.scrollTo({
                top: targetScrollY,
                behavior: "smooth",
            });
        },

        toggleSolo(trackID) {
            if (!this.api) {
                return;
            }

            if (this.soloTrackID === trackID) {
                this.api.changeTrackMute(this.api.score.tracks, false);
                this.soloTrackID = -1;
                this.muteTrackList = {};
            } else {
                const muteList = [];
                const soloList = [];

                for (const track of this.api.score.tracks) {
                    if (track.index !== trackID) {
                        muteList.push(track);
                        this.muteTrackList[track.index] = true;
                    } else {
                        soloList.push(track);
                        this.muteTrackList[track.index] = false;
                    }
                }

                this.api.changeTrackMute(muteList, true);
                this.api.changeTrackMute(soloList, false);

                this.soloTrackID = trackID;
            }
            this.syncHarmonicChannelStates();
        },

        toggleMute(trackID) {
            this.soloTrackID = -1;

            this.muteTrackList[trackID] = !this.muteTrackList[trackID];

            const mute = this.muteTrackList[trackID];

            this.api.changeTrackMute([
                this.api.score.tracks[trackID],
            ], mute);
            this.syncHarmonicChannelStates();
        },

        toggleVolume(trackID, volume) {
            if (!this.api) {
                return;
            }
            const pct = Math.max(0, Math.min(150, Math.round(Number(volume) || 0)));
            this.trackVolumes = { ...this.trackVolumes, [trackID]: pct };
            const track = this.api.score.tracks.find(({ index }) => index === trackID);
            if (track) {
                this.api.changeTrackVolume([track], pct / 100);
            }
            this.syncHarmonicChannelStates();
        },

        edit() {
            this.$router.push(`/tab/${this.tabID}/edit/info`);
        },

        hasBackingTrack() {
            return !!this.api.score.backingTrack;
        },

        setConfig(key, value) {
            localStorage.setItem(`tab-${this.tabID}-${key}`, JSON.stringify(value));
        },

        getConfig(key, defaultValue) {
            const value = localStorage.getItem(`tab-${this.tabID}-${key}`);
            if (value === null) {
                return defaultValue;
            }
            return JSON.parse(value);
        },

        async saveYoutube() {
            let res;
            try {
                res = await fetch(baseURL + `/api/tab/${this.tabID}/youtube/${this.youtube.videoID}`, {
                    method: "POST",
                    credentials: "include",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                        syncMethod: this.youtube.syncMethod,
                        simpleSync: this.youtube.simpleSync,
                        advancedSync: this.youtube.advancedSync,
                    }),
                });

                await checkFetch(res);
            } catch (e) {
                generalError(e);
            }
        },

        async saveAudio() {
            let res;
            try {
                res = await fetch(baseURL + `/api/tab/${this.tabID}/audio/${this.audio.filename}`, {
                    method: "POST",
                    credentials: "include",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                        syncMethod: this.audio.syncMethod,
                        simpleSync: this.audio.simpleSync,
                        advancedSync: this.audio.advancedSync,
                    }),
                });

                await checkFetch(res);
            } catch (e) {
                generalError(e);
            }
        },

        /**
         * Move the cursor to the previous/next bar.
         * @param steps Number of bars to move. Negative for previous bars.
         */
        moveToBar(steps) {
            try {
                if (!this.api || !this.api.score || !this.api.score.masterBars || this.api.score.masterBars.length === 0) {
                    return;
                }

                const masterBars = this.api.score.masterBars;
                const currentTick = Number(this.api.tickPosition ?? 0);
                let index = 0;
                for (let i = 0; i < masterBars.length; i++) {
                    const masterBarStart = masterBars[i].start ?? 0;
                    if (masterBarStart <= currentTick) {
                        index = i;
                    } else {
                        break;
                    }
                }

                let target = index + steps;
                if (target < 0) target = 0;
                if (target >= masterBars.length) target = masterBars.length - 1;

                const targetTick = masterBars[target].start ?? 0;
                this.api.tickPosition = targetTick;
                this.saveLastTick(targetTick, true);
                if (this.isDoublePageActive && this.api.boundsLookup) {
                    const bb = this.findBeatBoundsAtTick(targetTick, this.api.boundsLookup);
                    if (bb) {
                        this.flipToBeatSpread(bb);
                    }
                }
            } catch (err) {
                console.error("moveToBar error:", err);
            }
        },

        saveLastTick(tick, force = false) {
            if (!force && !this.hasRestoredPosition) {
                return;
            }
            const raw = Math.max(0, Math.round(Number(tick) || 0));
            const clean = raw <= 10 ? 0 : raw;
            this.setConfig("lastTick", clean);
        },

        findBeatBoundsAtTick(tick, lookup) {
            if (!this.api?.score || !lookup) return null;
            const track = this.api.score.tracks?.[this.selectedTrack] || this.api.score.tracks?.[0];
            const bars = track?.staves?.[0]?.bars;
            const masterBars = this.api.score.masterBars;
            if (!bars || !masterBars || masterBars.length === 0) return null;

            let barIdx = 0;
            for (let i = 0; i < masterBars.length; i++) {
                if ((masterBars[i].start ?? 0) <= tick) {
                    barIdx = i;
                } else {
                    break;
                }
            }
            const bar = bars[barIdx];
            if (!bar?.voices) return null;
            for (const voice of bar.voices) {
                if (!voice?.beats?.length) continue;
                let chosen = voice.beats[0];
                for (const beat of voice.beats) {
                    const start = beat.absolutePlaybackStart ?? beat.absoluteDisplayStart ?? 0;
                    if (start <= tick) {
                        chosen = beat;
                    } else {
                        break;
                    }
                }
                const bb = lookup.findBeat(chosen);
                if (bb) return bb;
            }
            return null;
        },

        restoreSavedPosition() {
            if (this.hasRestoredPosition || this.savedPlaybackRange || !this.api?.score) {
                return;
            }
            const savedTick = Number(this.getConfig("lastTick", 0));
            this.hasRestoredPosition = true;
            if (!Number.isFinite(savedTick) || savedTick <= 10) {
                return;
            }

            const masterBars = this.api.score.masterBars || [];
            if (masterBars.length === 0) {
                return;
            }

            const lastBar = masterBars[masterBars.length - 1];
            const maxTick = (lastBar.start ?? 0) + (lastBar.calculateDuration?.() ?? 3840);
            const clampedTick = Math.max(0, Math.min(savedTick, maxTick));
            if (clampedTick <= 0) {
                return;
            }

            this.playStartTick = clampedTick;
            this.api.tickPosition = clampedTick;

            if (this.isDoublePageActive && this.api.boundsLookup) {
                const bb = this.findBeatBoundsAtTick(clampedTick, this.api.boundsLookup);
                if (bb) {
                    this.flipToBeatSpread(bb);
                }
            }
        },

        resetToStart() {
            if (!this.api) return;
            this.api.tickPosition = 0;
            this.playStartTick = 0;
            this.saveLastTick(0, true);
            if (this.isDoublePageActive && this.totalSpreads > 0) {
                this.goToSpread(0, true);
            } else {
                window.scrollTo({ top: 0, behavior: "smooth" });
            }
        },

        exportPdf() {
            if (!this.api) return;
            if (this.playing) {
                this.pause();
            }
            const fullContrast = this.setting.fullContrastVoices !== false;
            const printSettings = {
                core: {
                    engine: "svg",
                    fontDirectory: `${window.location.origin}/font/`,
                },
                notation: {
                    fingeringMode: this.getAlphaTabFingeringMode(),
                    showLeftHandFingering: this.setting.showLeftHandFingering !== false,
                    showRightHandFingering: this.setting.showRightHandFingering !== false,
                    elements: {
                        scoreTitle: true,
                        scoreArtist: true,
                        effectFingering: (this.setting.fingeringMode || "score") !== "hidden" &&
                            (this.setting.showLeftHandFingering !== false || this.setting.showRightHandFingering !== false),
                    },
                },
                display: {
                    layoutMode: LayoutMode.Page,
                    scale: 0.85,
                    stretchForce: 0.9,
                    resources: {
                        tablatureFont: "bold 14px Arial",
                        barNumberColor: "#555555",
                        staffLineColor: "#888888",
                        barSeparatorColor: "#222222",
                        mainGlyphColor: "#000000",
                        secondaryGlyphColor: fullContrast ? "#000000" : "rgba(0, 0, 0, 0.45)",
                        scoreInfoColor: "#000000",
                    },
                },
            };

            try {
                this.api.print("210mm", printSettings);
            } catch (err) {
                console.warn("Popup print window blocked or unavailable, falling back to window.print():", err);
                window.print();
            }
        },

        onScoreTouchStart(e) {
            if (!this.isDoublePageActive || this.totalSpreads <= 1) {
                this._touchSwipe = null;
                return;
            }
            if (!e.touches || e.touches.length !== 1) {
                this._touchSwipe = null;
                return;
            }
            const target = e.target;
            if (
                target &&
                target.closest &&
                target.closest(".at-selection-handle, .tex-editor-drawer, button, input, textarea")
            ) {
                this._touchSwipe = null;
                return;
            }
            const t = e.touches[0];
            this._touchSwipe = { x: t.clientX, y: t.clientY, time: Date.now() };
        },

        onScoreTouchEnd(e) {
            const start = this._touchSwipe;
            this._touchSwipe = null;
            if (!start || !this.isDoublePageActive || this.totalSpreads <= 1) {
                return;
            }
            if (!e.changedTouches || e.changedTouches.length !== 1) {
                return;
            }
            const dt = Date.now() - start.time;
            if (dt > 600) {
                return;
            }
            const t = e.changedTouches[0];
            const dx = t.clientX - start.x;
            const dy = t.clientY - start.y;
            if (Math.abs(dx) >= 60 && Math.abs(dx) > Math.abs(dy) * 1.6) {
                if (dx < 0) {
                    this.nextSpread();
                } else {
                    this.prevSpread();
                }
            }
        },

        async toggleTexEditor() {
            this.showTexEditor = !this.showTexEditor;
            if (this.showTexEditor && !this.texOriginal && !this.texLoading) {
                await this.loadTexSource();
            }
        },

        async loadTexSource() {
            this.texLoading = true;
            this.texError = "";
            this.texStatus = "";
            try {
                const token = await this.getTempToken();
                const res = await fetch(this.getFileURL(token), {
                    credentials: "include",
                });
                if (!res.ok) {
                    throw new Error(`Failed to load AlphaTex (${res.status})`);
                }
                const text = await res.text();
                this.texOriginal = text;
                this.texDraft = text;
            } catch (err) {
                this.texError = err.message || String(err);
            } finally {
                this.texLoading = false;
            }
        },

        validateTex(source) {
            try {
                const bytes = new TextEncoder().encode(source);
                const settings = new alphaTab.Settings();
                alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, settings);
                return null;
            } catch (err) {
                return err?.message || String(err);
            }
        },

        previewTex() {
            if (!this.api) return false;
            this.texError = "";
            this.texStatus = "";
            const err = this.validateTex(this.texDraft);
            if (err) {
                this.texError = err;
                return false;
            }
            if (this.playing) {
                this.pause();
            }
            this.syncContainerWidthForLayout();
            this.api.tex(this.texDraft, [this.selectedTrack]);
            this.texStatus = "Preview applied";
            return true;
        },

        async saveTex() {
            if (!this.isLoggedIn || this.texSaving) return;
            this.texError = "";
            this.texStatus = "";
            const err = this.validateTex(this.texDraft);
            if (err) {
                this.texError = err;
                return;
            }
            this.texSaving = true;
            try {
                this.previewTex();
                const filename = this.tab?.originalFilename || `tab-${this.tabID}.tex`;
                const file = new File([this.texDraft], filename, { type: "text/plain" });
                const formData = new FormData();
                formData.append("file", file);

                const response = await fetch(baseURL + `/api/tab/${this.tabID}/replace`, {
                    method: "POST",
                    credentials: "include",
                    body: formData,
                });
                await checkFetch(response);
                this.texOriginal = this.texDraft;
                this.texStatus = "Saved";
                notify({
                    type: "success",
                    title: "Saved",
                    text: `${filename} updated.`,
                    duration: 2200,
                });
            } catch (saveErr) {
                this.texError = saveErr?.message || String(saveErr);
            } finally {
                this.texSaving = false;
            }
        },

        revertTex() {
            this.texDraft = this.texOriginal;
            this.texError = "";
            this.previewTex();
            this.texStatus = "Reverted";
        },

        onTexKeydown(e) {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                this.previewTex();
            } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                if (this.isLoggedIn) {
                    this.saveTex();
                } else {
                    this.previewTex();
                }
            } else if (e.key === "Escape") {
                e.preventDefault();
                this.showTexEditor = false;
            } else if (e.key === "Tab") {
                e.preventDefault();
                const ta = e.target;
                const start = ta.selectionStart;
                const end = ta.selectionEnd;
                this.texDraft = this.texDraft.slice(0, start) + "  " + this.texDraft.slice(end);
                this.$nextTick(() => {
                    ta.selectionStart = ta.selectionEnd = start + 2;
                });
            }
        },
    },
});
</script>

<template>
    <div class="tab-page" :class='{ "light": this.setting.scoreColor === "light", "cursor-snap": !animatedCursor }'>
        <!-- Minimal single-line song bar -->
        <div class="song-header">
            <div class="song-meta">
                <h1 class="song-title">{{ tab.title || "Untitled" }}</h1>
                <span v-if="tab.artist" class="song-divider">—</span>
                <h2 v-if="tab.artist" class="song-artist">{{ tab.artist }}</h2>
                <span class="key-signature" v-if="keySignature && setting.showKeySignature">
                    {{ keySignature }}
                </span>
            </div>

            <div class="header-actions">
                <div class="spread-pager" v-if="isDoublePageActive && totalSpreads > 1">
                    <button
                        type="button"
                        class="spread-nav-btn"
                        @click="prevSpread()"
                        :disabled="currentSpread <= 0"
                        title="Previous pages (PageUp / [)"
                        aria-label="Previous pages"
                    >
                        ‹
                    </button>
                    <span class="spread-pager-label">{{ spreadLabel }}</span>
                    <button
                        type="button"
                        class="spread-nav-btn"
                        @click="nextSpread()"
                        :disabled="currentSpread >= totalSpreads - 1"
                        title="Next pages (PageDown / ])"
                        aria-label="Next pages"
                    >
                        ›
                    </button>
                </div>

                <button
                    v-if="isAlphaTexTab"
                    type="button"
                    class="header-action-btn"
                    :class="{ active: showTexEditor }"
                    @click="toggleTexEditor()"
                    title="Live AlphaTex quick-editor"
                    data-testid="tex-editor-btn"
                >
                    <font-awesome-icon :icon='["fas", "code"]' />
                    <span class="action-label">AlphaTex</span>
                </button>

                <button
                    type="button"
                    class="header-action-btn"
                    @click="exportPdf()"
                    :disabled="!ready"
                    title="Print / Export vector PDF"
                    data-testid="print-pdf-btn"
                >
                    <font-awesome-icon :icon='["fas", "print"]' />
                    <span class="action-label">Print</span>
                </button>

                <button
                    v-if="isLoggedIn"
                    type="button"
                    class="header-edit-btn header-action-btn"
                    @click="edit()"
                    title="Edit tab info, audio &amp; sync"
                >
                    <font-awesome-icon :icon='["fas", "pen"]' />
                    <span class="edit-label action-label">Edit</span>
                </button>
            </div>
        </div>

        <!-- Score Canvas (centered page width or 2-page book spread) -->
        <div
            class="score-canvas"
            :class='{ "double-page": isDoublePageActive }'
            :style="scoreCanvasStyle"
            @touchstart.passive="onScoreTouchStart"
            @touchend.passive="onScoreTouchEnd"
        >
            <div class="spread-stage">
                <div class="spread-pages-bg" v-if="isDoublePageActive && spreadPages.length > 0" aria-hidden="true">
                    <div
                        v-for="p in spreadPages"
                        :key="p.pageNum"
                        class="spread-page-card"
                        :style="{
                            left: p.left + 'px',
                            top: p.top + 'px',
                            width: p.width + 'px',
                            height: p.height + 'px',
                        }"
                    >
                        <span class="spread-page-num">{{ p.pageNum }}</span>
                    </div>
                </div>
                <div ref="bassTabContainer" class="at-host" v-pre></div>
            </div>
        </div>

        <!-- Inline AlphaTex Quick-Editor Drawer -->
        <aside v-if="showTexEditor" class="tex-editor-drawer" aria-label="AlphaTex editor">
            <div class="tex-drawer-header">
                <div class="tex-drawer-title">
                    <font-awesome-icon :icon='["fas", "code"]' />
                    <span>AlphaTex</span>
                    <span v-if="texDirty" class="tex-dirty-dot" title="Unsaved changes"></span>
                    <span v-if="texStatus" class="tex-status">{{ texStatus }}</span>
                </div>
                <div class="tex-drawer-actions">
                    <button
                        type="button"
                        class="tex-btn"
                        @click="previewTex()"
                        :disabled="texLoading || texSaving"
                        title="Apply live preview (Cmd/Ctrl+Enter)"
                        data-testid="tex-preview-btn"
                    >
                        Preview
                    </button>
                    <button
                        type="button"
                        class="tex-btn"
                        @click="revertTex()"
                        :disabled="!texDirty || texLoading || texSaving"
                        title="Revert unsaved edits"
                        data-testid="tex-revert-btn"
                    >
                        Revert
                    </button>
                    <button
                        v-if="isLoggedIn"
                        type="button"
                        class="tex-btn tex-btn-primary"
                        @click="saveTex()"
                        :disabled="texLoading || texSaving"
                        title="Save to server (Cmd/Ctrl+S)"
                        data-testid="tex-save-btn"
                    >
                        <font-awesome-icon :icon='["fas", "floppy-disk"]' />
                        <span>{{ texSaving ? "Saving…" : "Save" }}</span>
                    </button>
                    <button
                        type="button"
                        class="tex-close-btn"
                        @click="showTexEditor = false"
                        aria-label="Close AlphaTex editor"
                    >
                        <font-awesome-icon :icon='["fas", "xmark"]' />
                    </button>
                </div>
            </div>

            <div v-if="texError" class="tex-error-banner" role="alert" data-testid="tex-error">
                {{ texError }}
            </div>

            <div v-if="texLoading" class="tex-loading">Loading AlphaTex source…</div>
            <textarea
                v-else
                v-model="texDraft"
                class="tex-textarea"
                spellcheck="false"
                autocomplete="off"
                autocorrect="off"
                autocapitalize="off"
                @keydown="onTexKeydown"
                aria-label="AlphaTex source code"
                data-testid="tex-textarea"
            ></textarea>

            <div class="tex-drawer-footer">
                <span><code>lf 2..5</code> LH 1–4</span>
                <span><code>string</code> ①–⑥</span>
                <span><code>barre (5 full)</code> barré</span>
                <span><code>nh</code> harm.</span>
                <span class="tex-shortcut">⌘↵ Preview</span>
            </div>
        </aside>

        <!-- Reserve space for YouTube overlay when active -->
        <div :class='{ "yt-margin": currentAudio.startsWith(`youtube-`) }'></div>

        <!-- Compact 44px Bottom Transport Bar -->
        <div class="toolbar" :class='{ "auto-hide": setting.toolbarAutoHide }'>
            <div class="dock-inner scroll">
                <!-- Transport & Tempo (BPM) -->
                <div class="dock-group">
                    <button
                        type="button"
                        class="dock-btn dock-play"
                        @click="playPause"
                        :class="{ active: playing || pendingPlayOnReady }"
                        :title='playing ? "Pause (Space)" : (pendingPlayOnReady ? "Loading sound..." : "Play (Space)")'
                    >
                        <font-awesome-icon :icon='["fas", playing ? "pause" : "play"]' />
                        <span class="dock-label">{{ playing ? "Pause" : (pendingPlayOnReady ? "Loading..." : "Play") }}</span>
                    </button>

                    <button
                        type="button"
                        class="dock-btn dock-restart"
                        @click="playFromHighlightedRange()"
                        v-if="playbackRange"
                        title="Restart highlighted range (Up Arrow)"
                    >
                        <font-awesome-icon :icon='["fas", "rotate-left"]' />
                        <span class="dock-label compact-hide">Restart</span>
                    </button>

                    <div
                        class="speed-control tempo-control selector"
                        ref="speedSelector"
                        :title="`Tempo: ♩ = ${effectiveBpm} BPM (${Math.round(speed)}% of score ${scoreTempo} BPM)`"
                    >
                        <button
                            type="button"
                            class="speed-step-btn"
                            @click="stepBpm(-5)"
                            :disabled="effectiveBpm <= 20"
                            aria-label="Decrease tempo 5 BPM"
                            title="Slower (-5 BPM)"
                        >
                            <font-awesome-icon :icon='["fas", "minus"]' />
                        </button>
                        <button
                            type="button"
                            class="button speed-value tempo-value"
                            :class="{ active: showSpeedMenu || isTempoModified }"
                            @click='showList("speed")'
                            title="Adjust playback tempo (BPM, Tap Tempo &amp; practice presets)"
                            data-testid="tempo-btn"
                        >
                            <span class="tempo-note" aria-hidden="true">♩</span>
                            <span>{{ effectiveBpm }}</span>
                            <span class="tempo-unit compact-hide">BPM</span>
                        </button>
                        <button
                            type="button"
                            class="speed-step-btn"
                            @click="stepBpm(5)"
                            :disabled="effectiveBpm >= 300"
                            aria-label="Increase tempo 5 BPM"
                            title="Faster (+5 BPM)"
                        >
                            <font-awesome-icon :icon='["fas", "plus"]' />
                        </button>
                    </div>
                </div>

                <span class="dock-divider" aria-hidden="true"></span>

                <!-- Parts & Audio -->
                <div class="dock-group">
                    <div class="track-selector selector" ref="trackSelector">
                        <button
                            type="button"
                            class="button dock-btn dock-select"
                            :class="{ active: showTrackList || hasAnyPartMuted }"
                            @click='showList("track")'
                            :title='hasAnyPartMuted ? "Parts & Mixer (some parts/voices muted)" : "Parts, Duet Play-Along & Mixer"'
                            data-testid="parts-btn"
                        >
                            <font-awesome-icon :icon='["fas", "music"]' class="dock-icon" />
                            <span class="track-name">{{ partsButtonLabel }}</span>
                            <span v-if="hasAnyPartMuted" class="muted-indicator-dot" title="Part or voice muted"></span>
                            <font-awesome-icon :icon='["fas", "chevron-down"]' class="dock-caret" />
                        </button>
                    </div>

                    <div class="audio-selector selector" ref="audioSelector">
                        <button
                            type="button"
                            class="button dock-btn dock-select"
                            :class='{ active: showAudioList || currentAudio !== "synth" }'
                            @click='showList("audio")'
                            :title="`Audio source: ${currentAudioLabel}`"
                        >
                            <font-awesome-icon
                                :icon='["fas", "headphones"]'
                                class="dock-icon"
                            />
                            <span class="dock-label compact-hide">{{ currentAudioLabel }}</span>
                            <font-awesome-icon :icon='["fas", "chevron-down"]' class="dock-caret compact-hide" />
                        </button>
                    </div>

                    <div
                        class="volume-control"
                        :class='{ disabled: currentAudio === "none", muted: isMuted || displayedVolume === 0 }'
                        :title="`Volume: ${displayedVolume}% (M to mute)`"
                    >
                        <button
                            type="button"
                            class="volume-mute-btn"
                            @click="toggleMasterMute()"
                            :disabled='currentAudio === "none"'
                            :aria-label='isMuted || displayedVolume === 0 ? "Unmute" : "Mute"'
                            :title='isMuted || displayedVolume === 0 ? "Unmute (M)" : "Mute (M)"'
                        >
                            <font-awesome-icon :icon='["fas", volumeIcon]' />
                        </button>
                        <input
                            type="range"
                            class="volume-slider"
                            min="0"
                            max="100"
                            step="1"
                            :value="displayedVolume"
                            :style="{ '--vol-pct': displayedVolume + '%' }"
                            :disabled='currentAudio === "none"'
                            @input="setMasterVolume($event.target.value)"
                            aria-label="Master volume"
                        />
                        <span class="volume-value compact-hide">{{ displayedVolume }}%</span>
                    </div>
                </div>

                <span class="dock-divider" aria-hidden="true"></span>

                <!-- Practice & Rhythm Tools -->
                <div class="dock-group">
                    <button
                        type="button"
                        class="dock-btn dock-toggle"
                        @click="loop()"
                        :class="{ active: isLooping }"
                        title="Loop playback"
                    >
                        <font-awesome-icon :icon='["fas", "repeat"]' class="dock-icon" />
                        <span class="dock-label compact-hide">Loop</span>
                    </button>

                    <button
                        type="button"
                        class="dock-btn dock-toggle"
                        @click="countIn()"
                        :class="{ active: enableCountIn }"
                        title="Count-in before playback"
                    >
                        <font-awesome-icon :icon='["fas", "stopwatch"]' class="dock-icon" />
                        <span class="dock-label compact-hide">Count in</span>
                    </button>

                    <div class="metronome-split selector" ref="metronomeSelector">
                        <button
                            type="button"
                            class="dock-btn dock-toggle metronome-main-btn"
                            @click="metronome()"
                            :class="{ active: enableMetronome || standaloneMetronome }"
                            :title='enableMetronome ? "Metronome On (click to turn off)" : "Metronome Off (click to turn on)"'
                            data-testid="metronome-toggle-btn"
                        >
                            <font-awesome-icon :icon='["fas", "wave-square"]' class="dock-icon" />
                            <span class="dock-label compact-hide">Metronome</span>
                            <span v-if="metronomeSubdivisionBadge" class="metro-sub-badge">{{ metronomeSubdivisionBadge }}</span>
                        </button>
                        <button
                            type="button"
                            class="dock-btn metronome-menu-btn"
                            :class="{ active: showMetronomeMenu || enableMetronome || standaloneMetronome }"
                            @click='showList("metronome")'
                            aria-label="Metronome settings (subdivisions, triplets, sound)"
                            title="Metronome settings (subdivisions, triplets, accents &amp; standalone click)"
                            data-testid="metronome-menu-btn"
                        >
                            <font-awesome-icon :icon='["fas", "chevron-down"]' class="dock-caret" />
                        </button>
                    </div>
                </div>

                <span class="dock-divider" aria-hidden="true"></span>

                <!-- Zoom & Display -->
                <div class="dock-group">
                    <div class="zoom-control" title="Zoom (- / =)">
                        <button
                            type="button"
                            class="zoom-btn"
                            @click="zoomOut"
                            :disabled="!canZoomOut"
                            aria-label="Zoom out"
                        >
                            <font-awesome-icon :icon='["fas", "minus"]' />
                        </button>
                        <button
                            type="button"
                            class="zoom-value"
                            @click="resetZoom"
                            title="Reset zoom to 100%"
                        >
                            {{ zoomPercent }}%
                        </button>
                        <button
                            type="button"
                            class="zoom-btn"
                            @click="zoomIn"
                            :disabled="!canZoomIn"
                            aria-label="Zoom in"
                        >
                            <font-awesome-icon :icon='["fas", "plus"]' />
                        </button>
                    </div>

                    <div class="display-selector selector" ref="displaySelector">
                        <button
                            type="button"
                            class="button dock-btn dock-select"
                            :class="{ active: showDisplayMenu }"
                            @click='showList("display")'
                            title="Display &amp; Sync settings"
                        >
                            <font-awesome-icon :icon='["fas", "sliders"]' class="dock-icon" />
                            <span class="dock-label narrow-hide">Display</span>
                        </button>
                    </div>
                </div>
            </div>

            <!-- Parts & Play-Along Mixer Popover -->
            <div class="track-list list popover-card parts-popover" v-if="showTrackList" ref="trackList" data-testid="parts-popover">
                <div class="list-header">
                    <span class="list-title">Parts &amp; Play Along</span>
                    <div class="d-flex align-items-center gap-2">
                        <button
                            type="button"
                            v-if="tracks.length > 1"
                            class="reset-offset-btn"
                            :class="{ active: showAllTracks }"
                            @click.stop="toggleShowAllTracks()"
                            title="Show all parts together (Full Score)"
                        >
                            <font-awesome-icon :icon='["fas", "eye"]' class="me-1" />
                            {{ showAllTracks ? "Full Score" : "Show All" }}
                        </button>
                        <button type="button" class="popover-close" @click="showTrackList = false" aria-label="Close">
                            <font-awesome-icon :icon='["fas", "xmark"]' />
                        </button>
                    </div>
                </div>

                <div class="popover-body">
                    <!-- Quick Duet Play-Along Bar when 2 tracks exist -->
                    <div class="play-along-bar" v-if="tracks.length === 2">
                        <div class="play-along-caption">Duet practice (mute your part):</div>
                        <div class="play-along-chips">
                            <button
                                type="button"
                                class="play-along-chip"
                                :class="{ active: !muteTrackList[0] && !muteTrackList[1] }"
                                @click="playAlongDuetMode('both')"
                            >
                                Play Both
                            </button>
                            <button
                                type="button"
                                class="play-along-chip"
                                :class="{ active: muteTrackList[0] && !muteTrackList[1] }"
                                @click="playAlongDuetMode('play-0')"
                                :title="`Mute ${tracks[0].name} so the app plays ${tracks[1].name}`"
                            >
                                I'll play 1
                            </button>
                            <button
                                type="button"
                                class="play-along-chip"
                                :class="{ active: !muteTrackList[0] && muteTrackList[1] }"
                                @click="playAlongDuetMode('play-1')"
                                :title="`Mute ${tracks[1].name} so the app plays ${tracks[0].name}`"
                            >
                                I'll play 2
                            </button>
                        </div>
                    </div>

                    <div
                        class="track item"
                        v-for="track in tracks"
                        :key="track.id"
                        :class="{ active: showAllTracks || selectedTrack === track.id, muted: muteTrackList[track.id] }"
                    >
                        <div class="name" @click="changeTrack(track.id)" title="Click to display this part">
                            <span class="active-dot" v-if="showAllTracks || selectedTrack === track.id"></span>
                            <span class="track-item-label">{{ track.name }}</span>
                        </div>
                        <div class="track-controls">
                            <button
                                type="button"
                                class="mini-pill mute"
                                @click="toggleMute(track.id)"
                                :class="{ active: muteTrackList[track.id] }"
                                :title='muteTrackList[track.id] ? "Unmute this part" : "Mute this part (so you can play it)"'
                            >
                                <font-awesome-icon :icon='["fas", muteTrackList[track.id] ? "volume-xmark" : "volume-high"]' />
                            </button>
                            <button
                                type="button"
                                class="mini-pill solo"
                                v-if="tracks.length > 1"
                                @click="toggleSolo(track.id)"
                                :class="{ active: soloTrackID === track.id }"
                                title="Solo this part"
                            >
                                S
                            </button>
                            <input
                                type="range"
                                class="track-vol-slider"
                                min="0"
                                max="150"
                                step="5"
                                :value="trackVolumes[track.id] ?? 100"
                                @input="toggleVolume(track.id, $event.target.value)"
                                :title="`Part volume: ${trackVolumes[track.id] ?? 100}%`"
                                aria-label="Part volume"
                            />
                        </div>
                    </div>

                    <!-- Voice Play-Along (Melody vs Bass on polyphonic solo guitar pieces) -->
                    <div class="voices-section" v-if="voiceCount > 1 && currentAudio === 'synth'">
                        <div class="voices-header">
                            <span class="voices-title">Voices (Play Along)</span>
                            <div class="play-along-chips compact">
                                <button
                                    type="button"
                                    class="play-along-chip"
                                    :class="{ active: !mutedVoices[0] && !mutedVoices[1] }"
                                    @click="setVoicePlayAlongMode('all')"
                                >
                                    All
                                </button>
                                <button
                                    type="button"
                                    class="play-along-chip"
                                    :class="{ active: mutedVoices[0] && !mutedVoices[1] }"
                                    @click="setVoicePlayAlongMode('mute-melody')"
                                    title="Mute upper melody so the app plays the bass accompaniment"
                                >
                                    Mute Melody
                                </button>
                                <button
                                    type="button"
                                    class="play-along-chip"
                                    :class="{ active: !mutedVoices[0] && mutedVoices[1] }"
                                    @click="setVoicePlayAlongMode('mute-bass')"
                                    title="Mute lower bass so the app plays the melody"
                                >
                                    Mute Bass
                                </button>
                            </div>
                        </div>
                        <div
                            class="voice-row"
                            v-for="v in voiceLabels"
                            :key="v.id"
                            :class="{ muted: mutedVoices[v.id] }"
                        >
                            <span class="voice-name">{{ v.name }}</span>
                            <button
                                type="button"
                                class="mini-pill mute"
                                :class="{ active: mutedVoices[v.id] }"
                                @click="toggleVoiceMute(v.id)"
                                :title='mutedVoices[v.id] ? `Unmute ${v.name}` : `Mute ${v.name}`'
                            >
                                <font-awesome-icon :icon='["fas", mutedVoices[v.id] ? "volume-xmark" : "volume-high"]' />
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Audio Source Popover -->
            <div class="audio-list list popover-card" v-if="showAudioList" ref="audioList">
                <div class="list-header">
                    <span class="list-title">Audio Source</span>
                    <button type="button" class="popover-close" @click="showAudioList = false" aria-label="Close">
                        <font-awesome-icon :icon='["fas", "xmark"]' />
                    </button>
                </div>

                <div class="popover-body">
                    <div class="audio item" @click="audioSynth" :class='{ active: currentAudio === "synth" }'>
                        <div class="name">
                            <span class="active-dot" v-if='currentAudio === "synth"'></span>
                            {{ synthSourceLabel }}
                        </div>
                    </div>

                    <div
                        class="audio item"
                        @click="audioBackingTrack"
                        :class='{ active: currentAudio === "backingTrack" }'
                        v-if="enableBackingTrack"
                    >
                        <div class="name">
                            <span class="active-dot" v-if='currentAudio === "backingTrack"'></span>
                            Embedded Backing Track
                        </div>
                    </div>

                    <div
                        class="audio item"
                        @click="audioYoutube(youtube.videoID)"
                        v-for="youtube in youtubeList"
                        :key="youtube.id"
                        :class='{ active: currentAudio === "youtube-" + youtube.videoID }'
                    >
                        <div class="name">
                            <span class="active-dot" v-if='currentAudio === "youtube-" + youtube.videoID'></span>
                            YouTube: {{ youtube.videoID }}
                        </div>
                    </div>

                    <div
                        class="audio item"
                        @click="audioFile(audio.filename)"
                        v-for="audio in audioList"
                        :key="audio.filename"
                        :class='{ active: currentAudio === "audio-" + audio.filename }'
                    >
                        <div class="name">
                            <span class="active-dot" v-if='currentAudio === "audio-" + audio.filename'></span>
                            {{ audio.filename }}
                        </div>
                    </div>

                    <div
                        class="audio item"
                        @click='currentAudio = "none"; closeAllList()'
                        :class='{ active: currentAudio === "none" }'
                    >
                        <div class="name">
                            <span class="active-dot" v-if='currentAudio === "none"'></span>
                            No Audio (Mute)
                        </div>
                    </div>
                </div>

                <div class="popover-footer" v-if="isLoggedIn">
                    <router-link :to="`/tab/${tab.id}/edit/audio`" class="popover-footer-link">
                        <font-awesome-icon :icon='["fas", "plus"]' />
                        Add YouTube or Audio File...
                    </router-link>
                </div>
            </div>

            <!-- Tempo (BPM) Popover -->
            <div class="speed-menu tempo-menu list popover-card" v-if="showSpeedMenu" ref="speedMenu" data-testid="tempo-popover">
                <div class="list-header">
                    <span class="list-title">Tempo</span>
                    <div class="d-flex align-items-center gap-2">
                        <button
                            type="button"
                            v-if="isTempoModified"
                            class="reset-offset-btn"
                            @click.stop="resetTempo()"
                            :title="`Reset to score tempo (${scoreTempo} BPM)`"
                        >
                            Reset ({{ scoreTempo }})
                        </button>
                        <button type="button" class="popover-close" @click="showSpeedMenu = false" aria-label="Close">
                            <font-awesome-icon :icon='["fas", "xmark"]' />
                        </button>
                    </div>
                </div>

                <div class="popover-body">
                    <div class="speed-section">
                        <div class="tempo-hero-row">
                            <div class="tempo-hero-readout">
                                <span class="tempo-hero-note">♩ =</span>
                                <input
                                    type="number"
                                    class="tempo-hero-input"
                                    min="20"
                                    max="300"
                                    step="1"
                                    :value="effectiveBpm"
                                    @change="setBpm($event.target.value)"
                                    aria-label="Tempo in BPM"
                                />
                                <span class="tempo-hero-unit">BPM</span>
                            </div>
                            <span class="tempo-pct-pill" :title="`Score marked tempo: ${scoreTempo} BPM`">
                                {{ Math.round(speed) }}%
                            </span>
                        </div>

                        <div class="tempo-step-row">
                            <button type="button" class="tempo-nudge-btn" @click="stepBpm(-5)" :disabled="effectiveBpm <= 20">−5</button>
                            <button type="button" class="tempo-nudge-btn" @click="stepBpm(-1)" :disabled="effectiveBpm <= 20">−1</button>
                            <button
                                type="button"
                                class="tempo-tap-btn"
                                @click="tapTempo()"
                                title="Tap repeatedly to set tempo by feel"
                            >
                                <font-awesome-icon :icon='["fas", "hand-pointer"]' />
                                <span>Tap</span>
                            </button>
                            <button type="button" class="tempo-nudge-btn" @click="stepBpm(1)" :disabled="effectiveBpm >= 300">+1</button>
                            <button type="button" class="tempo-nudge-btn" @click="stepBpm(5)" :disabled="effectiveBpm >= 300">+5</button>
                        </div>

                        <div class="speed-slider-row mt-2">
                            <input
                                type="range"
                                class="form-range speed-slider"
                                min="20"
                                :max="tempoSliderMax"
                                step="1"
                                :value="Math.max(20, Math.min(tempoSliderMax, effectiveBpm))"
                                @input="setBpm($event.target.value)"
                                aria-label="Tempo BPM slider"
                            />
                        </div>
                    </div>

                    <div class="speed-section">
                        <div class="tempo-sub-label">Practice speed (score: ♩ = {{ scoreTempo }})</div>
                        <div class="speed-presets-grid">
                            <button
                                type="button"
                                v-for="p in speedPresets"
                                :key="p"
                                class="speed-preset-chip tempo-preset-chip"
                                :class="{ active: Math.abs(speed - p) < 0.8 }"
                                @click="setSpeed(p)"
                            >
                                <span class="preset-bpm">{{ presetBpm(p) }}</span>
                                <span class="preset-pct">{{ p }}%</span>
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Metronome Popover -->
            <div class="metronome-menu list popover-card" v-if="showMetronomeMenu" ref="metronomeMenu" data-testid="metronome-popover">
                <div class="list-header">
                    <div class="d-flex align-items-center gap-2">
                        <span class="list-title">Metronome</span>
                        <span class="meter-pill" title="Current time signature">{{ currentTimeSignatureLabel }}</span>
                    </div>
                    <div class="d-flex align-items-center gap-2">
                        <button
                            type="button"
                            class="metro-standalone-btn"
                            :class="{ active: standaloneMetronome }"
                            @click="toggleStandaloneMetronome()"
                            :title='standaloneMetronome ? "Stop standalone metronome" : "Run metronome on its own (without score audio)"'
                            data-testid="metronome-standalone-btn"
                        >
                            <font-awesome-icon :icon='["fas", standaloneMetronome ? "pause" : "play"]' />
                            <span>{{ standaloneMetronome ? "Stop" : "Click Only" }}</span>
                        </button>
                        <button type="button" class="popover-close" @click="showMetronomeMenu = false" aria-label="Close">
                            <font-awesome-icon :icon='["fas", "xmark"]' />
                        </button>
                    </div>
                </div>

                <div class="popover-body">
                    <!-- Visual Beat Pulse Indicator -->
                    <div class="metro-section metro-beats-row" aria-label="Beat indicator">
                        <div
                            class="metro-beat-dot"
                            v-for="b in currentBeatsPerBar"
                            :key="b"
                            :class="{
                                accent: b === 1 && metronomeAccent,
                                lit: activeBeatIndex === b - 1 && activeSubIndex === 0,
                                sublit: activeBeatIndex === b - 1 && activeSubIndex > 0,
                            }"
                        >
                            {{ b }}
                        </div>
                    </div>

                    <!-- Sync with playback toggle + BPM quick control -->
                    <div class="metro-section">
                        <div class="metro-row">
                            <span class="metro-label">Click during playback</span>
                            <button
                                type="button"
                                class="toggle-switch"
                                :class="{ active: enableMetronome }"
                                @click="metronome()"
                                role="switch"
                                :aria-checked="enableMetronome"
                            >
                                <span class="toggle-thumb"></span>
                            </button>
                        </div>

                        <div class="metro-row mt-2">
                            <span class="metro-label">Tempo</span>
                            <div class="metro-bpm-inline">
                                <button type="button" class="metro-mini-btn" @click="stepBpm(-5)" :disabled="effectiveBpm <= 20">−5</button>
                                <button type="button" class="metro-mini-btn" @click="stepBpm(-1)" :disabled="effectiveBpm <= 20">−1</button>
                                <span class="metro-bpm-val">♩ {{ effectiveBpm }}</span>
                                <button type="button" class="metro-mini-btn" @click="stepBpm(1)" :disabled="effectiveBpm >= 300">+1</button>
                                <button type="button" class="metro-mini-btn" @click="stepBpm(5)" :disabled="effectiveBpm >= 300">+5</button>
                            </div>
                        </div>
                    </div>

                    <!-- Subdivisions / Subtones & Triplets -->
                    <div class="metro-section">
                        <div class="metro-label mb-1">Subdivision (Subtones)</div>
                        <div class="metro-sub-grid">
                            <button
                                type="button"
                                class="metro-sub-chip"
                                :class="{ active: metronomeSubdivision === 1 }"
                                @click="setMetronomeSubdivision(1)"
                                title="Quarter notes (1 click per beat)"
                            >
                                <span class="sub-glyph">♩</span>
                                <span class="sub-name">Beat</span>
                            </button>
                            <button
                                type="button"
                                class="metro-sub-chip"
                                :class="{ active: metronomeSubdivision === 2 }"
                                @click="setMetronomeSubdivision(2)"
                                title="Eighth notes (2 per beat)"
                            >
                                <span class="sub-glyph">♫</span>
                                <span class="sub-name">Eighths</span>
                            </button>
                            <button
                                type="button"
                                class="metro-sub-chip"
                                :class="{ active: metronomeSubdivision === 3 }"
                                @click="setMetronomeSubdivision(3)"
                                title="Triplets (3 per beat)"
                                data-testid="metro-sub-triplets"
                            >
                                <span class="sub-glyph">♪³</span>
                                <span class="sub-name">Triplets</span>
                            </button>
                            <button
                                type="button"
                                class="metro-sub-chip"
                                :class="{ active: metronomeSubdivision === 4 }"
                                @click="setMetronomeSubdivision(4)"
                                title="Sixteenth notes (4 per beat)"
                            >
                                <span class="sub-glyph">♬</span>
                                <span class="sub-name">16ths</span>
                            </button>
                        </div>
                    </div>

                    <!-- Sound & Accent -->
                    <div class="metro-section">
                        <div class="metro-row mb-2">
                            <span class="metro-label">Sound</span>
                            <div class="segmented-group compact">
                                <button
                                    type="button"
                                    class="display-chip"
                                    :class='{ active: metronomeSound === "woodblock" }'
                                    @click='setMetronomeSound("woodblock")'
                                >
                                    Wood
                                </button>
                                <button
                                    type="button"
                                    class="display-chip"
                                    :class='{ active: metronomeSound === "mechanical" }'
                                    @click='setMetronomeSound("mechanical")'
                                >
                                    Classic
                                </button>
                                <button
                                    type="button"
                                    class="display-chip"
                                    :class='{ active: metronomeSound === "soft" }'
                                    @click='setMetronomeSound("soft")'
                                >
                                    Soft
                                </button>
                            </div>
                        </div>

                        <div class="metro-row">
                            <span class="metro-label">Accent Beat 1</span>
                            <button
                                type="button"
                                class="toggle-switch"
                                :class="{ active: metronomeAccent }"
                                @click="toggleMetronomeAccent()"
                                role="switch"
                                :aria-checked="metronomeAccent"
                            >
                                <span class="toggle-thumb"></span>
                            </button>
                        </div>
                    </div>

                    <!-- Volume & Subtone Level -->
                    <div class="metro-section">
                        <div class="metro-slider-row">
                            <span class="metro-label">Volume</span>
                            <input
                                type="range"
                                class="form-range metro-slider"
                                min="0"
                                max="100"
                                step="2"
                                :value="metronomeVolume"
                                @input="setMetronomeVolume($event.target.value)"
                                aria-label="Metronome volume"
                            />
                            <span class="metro-pct">{{ metronomeVolume }}%</span>
                        </div>
                        <div class="metro-slider-row mt-2" v-if="metronomeSubdivision > 1">
                            <span class="metro-label">Subtones</span>
                            <input
                                type="range"
                                class="form-range metro-slider"
                                min="15"
                                max="100"
                                step="5"
                                :value="metronomeSubtoneVolume"
                                @input="setMetronomeSubtoneVolume($event.target.value)"
                                aria-label="Subtone volume"
                            />
                            <span class="metro-pct">{{ metronomeSubtoneVolume }}%</span>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Compact Display & Sync Inspector -->
            <div class="display-menu list popover-card" v-if="showDisplayMenu" ref="displayMenu">
                <div class="list-header">
                    <span class="list-title">Display &amp; Sync</span>
                    <button type="button" class="popover-close" @click="showDisplayMenu = false" aria-label="Close">
                        <font-awesome-icon :icon='["fas", "xmark"]' />
                    </button>
                </div>

                <div class="popover-body">
                    <div class="display-section">
                        <div class="display-label">Stave</div>
                        <div class="segmented-group">
                            <button
                                type="button"
                                class="display-chip"
                                :class='{ active: setting.scoreStyle === "score-tab" }'
                                @click='setScoreStyle("score-tab")'
                            >
                                Score+Tab
                            </button>
                            <button
                                type="button"
                                class="display-chip"
                                :class='{ active: setting.scoreStyle === "score" }'
                                @click='setScoreStyle("score")'
                            >
                                Score
                            </button>
                            <button
                                type="button"
                                class="display-chip"
                                :class='{ active: setting.scoreStyle === "tab" }'
                                @click='setScoreStyle("tab")'
                            >
                                Tab
                            </button>
                            <button
                                type="button"
                                class="display-chip"
                                :class='{ active: setting.scoreStyle === "horizontal-tab" }'
                                @click='setScoreStyle("horizontal-tab")'
                            >
                                Horiz
                            </button>
                        </div>
                    </div>

                    <div class="display-section display-row">
                        <span class="display-label mb-0">Bars / row</span>
                        <div class="segmented-group compact">
                            <button
                                type="button"
                                v-for="b in [-1, 3, 4, 5, 6]"
                                :key="b"
                                class="display-chip"
                                :class="{ active: (setting.barsPerRow ?? -1) === b }"
                                @click="setBarsPerRow(b)"
                            >
                                {{ b === -1 ? "Auto" : b }}
                            </button>
                        </div>
                    </div>

                    <div class="display-section display-row" v-if='setting.scoreStyle !== "horizontal-tab"'>
                        <span class="display-label mb-0">Page</span>
                        <div class="segmented-group compact">
                            <button
                                type="button"
                                class="display-chip"
                                :class='{ active: (setting.pageLayout || "single") === "single" }'
                                @click='setPageLayout("single")'
                            >
                                Single
                            </button>
                            <button
                                type="button"
                                class="display-chip"
                                :class='{ active: setting.pageLayout === "double" }'
                                :disabled="!canUseDoublePage"
                                :title='canUseDoublePage ? "Side-by-side 2-page book spread" : "Requires a wider screen (≥ 1024px)"'
                                @click='setPageLayout("double")'
                            >
                                2-Page
                            </button>
                        </div>
                    </div>

                    <div
                        class="display-section display-row"
                        v-if='setting.scoreStyle !== "horizontal-tab" && !isDoublePageActive'
                    >
                        <span class="display-label mb-0">Width</span>
                        <div class="segmented-group compact">
                            <button
                                type="button"
                                class="display-chip"
                                :class='{ active: setting.pageWidth === "narrow" }'
                                @click='setPageWidth("narrow")'
                                title="860px"
                            >
                                860
                            </button>
                            <button
                                type="button"
                                class="display-chip"
                                :class='{ active: (setting.pageWidth || "page") === "page" }'
                                @click='setPageWidth("page")'
                                title="1040px (Default)"
                            >
                                1040
                            </button>
                            <button
                                type="button"
                                class="display-chip"
                                :class='{ active: setting.pageWidth === "wide" }'
                                @click='setPageWidth("wide")'
                                title="1280px"
                            >
                                1280
                            </button>
                            <button
                                type="button"
                                class="display-chip"
                                :class='{ active: setting.pageWidth === "full" }'
                                @click='setPageWidth("full")'
                                title="Full window width"
                            >
                                Full
                            </button>
                        </div>
                    </div>

                    <div class="display-section display-row">
                        <span class="display-label mb-0">Spacing</span>
                        <div class="segmented-group compact">
                            <button
                                type="button"
                                class="display-chip"
                                :class="{ active: (setting.stretchForce ?? 1) === 0.75 }"
                                @click="setStretchForce(0.75)"
                            >
                                Tight
                            </button>
                            <button
                                type="button"
                                class="display-chip"
                                :class="{ active: (setting.stretchForce ?? 1) === 1 }"
                                @click="setStretchForce(1)"
                            >
                                Normal
                            </button>
                            <button
                                type="button"
                                class="display-chip"
                                :class="{ active: (setting.stretchForce ?? 1) === 1.25 }"
                                @click="setStretchForce(1.25)"
                            >
                                Wide
                            </button>
                        </div>
                    </div>

                    <div class="display-section display-row">
                        <span class="display-label mb-0">Fingerings</span>
                        <div class="segmented-group compact">
                            <button
                                type="button"
                                class="display-chip"
                                :class='{ active: (setting.fingeringMode || "score") === "score" }'
                                @click='setFingeringMode("score")'
                            >
                                Score
                            </button>
                            <button
                                type="button"
                                class="display-chip"
                                :class='{ active: setting.fingeringMode === "effect-band" }'
                                @click='setFingeringMode("effect-band")'
                            >
                                Band
                            </button>
                            <button
                                type="button"
                                class="display-chip"
                                :class='{ active: setting.fingeringMode === "hidden" }'
                                @click='setFingeringMode("hidden")'
                            >
                                Off
                            </button>
                        </div>
                    </div>

                    <div class="display-section display-row" v-if='setting.fingeringMode !== "hidden"'>
                        <span class="display-label mb-0">Left hand (1–4)</span>
                        <button
                            type="button"
                            role="switch"
                            :aria-checked="setting.showLeftHandFingering !== false"
                            class="toggle-switch"
                            :class="{ active: setting.showLeftHandFingering !== false }"
                            @click="toggleLeftHandFingering"
                        >
                            <span class="toggle-thumb"></span>
                        </button>
                    </div>

                    <div class="display-section display-row" v-if='setting.fingeringMode !== "hidden"'>
                        <span class="display-label mb-0">Right hand (p i m a)</span>
                        <button
                            type="button"
                            role="switch"
                            :aria-checked="setting.showRightHandFingering !== false"
                            class="toggle-switch"
                            :class="{ active: setting.showRightHandFingering !== false }"
                            @click="toggleRightHandFingering"
                        >
                            <span class="toggle-thumb"></span>
                        </button>
                    </div>

                    <div class="display-section display-row">
                        <span class="display-label mb-0">Full-contrast voices</span>
                        <button
                            type="button"
                            role="switch"
                            :aria-checked="setting.fullContrastVoices !== false"
                            class="toggle-switch"
                            :class="{ active: setting.fullContrastVoices !== false }"
                            @click="toggleFullContrastVoices"
                        >
                            <span class="toggle-thumb"></span>
                        </button>
                    </div>

                    <div class="display-section display-row">
                        <span class="display-label mb-0">Theme</span>
                        <div class="segmented-group compact">
                            <button
                                type="button"
                                class="display-chip"
                                :class='{ active: setting.scoreColor === "light" }'
                                @click='setScoreColor("light")'
                            >
                                Light
                            </button>
                            <button
                                type="button"
                                class="display-chip"
                                :class='{ active: setting.scoreColor === "dark" }'
                                @click='setScoreColor("dark")'
                            >
                                Dark
                            </button>
                        </div>
                    </div>

                    <div class="display-section display-row">
                        <span class="display-label mb-0">Cursor</span>
                        <div class="segmented-group compact">
                            <button
                                type="button"
                                class="display-chip"
                                :class="{ active: !animatedCursor }"
                                @click='setCursorMode("snap")'
                            >
                                Snap
                            </button>
                            <button
                                type="button"
                                class="display-chip"
                                :class="{ active: animatedCursor }"
                                @click='setCursorMode("smooth")'
                            >
                                Smooth
                            </button>
                        </div>
                    </div>

                    <div class="display-section">
                        <div class="d-flex align-items-center justify-content-between">
                            <span class="display-label mb-0">Sync Offset</span>
                            <span class="sync-offset-val">
                                {{ (setting.visualSyncOffsetMs || 0) > 0 ? "+" : "" }}{{ setting.visualSyncOffsetMs || 0 }} ms
                                <button
                                    type="button"
                                    v-if="(setting.visualSyncOffsetMs || 0) !== 0"
                                    class="reset-offset-btn"
                                    @click.stop="setVisualSyncOffset(0)"
                                    title="Reset offset to 0 ms"
                                >
                                    Reset
                                </button>
                            </span>
                        </div>
                        <input
                            type="range"
                            class="form-range sync-slider"
                            min="-150"
                            max="350"
                            step="5"
                            :value="setting.visualSyncOffsetMs || 0"
                            @input="setVisualSyncOffset($event.target.value)"
                        />
                        <div class="d-flex justify-content-between sync-hints">
                            <span>−150ms (cursor right)</span>
                            <span>+350ms (all scores)</span>
                        </div>
                    </div>

                    <div class="display-section display-scope-footer">
                        <span class="scope-hint">
                            {{ hasTabOverrides ? "Custom for this score" : "Applies to this score" }}
                        </span>
                        <div class="scope-actions">
                            <button
                                v-if="hasTabOverrides"
                                type="button"
                                class="reset-offset-btn"
                                @click.stop="resetTabOverrides"
                                title="Reset this score to your global defaults"
                            >
                                Reset
                            </button>
                            <button
                                type="button"
                                class="reset-offset-btn"
                                @click.stop="saveAsGlobalDefault"
                                title="Save current display settings as default for all scores"
                            >
                                Set as default
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- USE v-show, because youtube player is not vue -->
            <div v-show='currentAudio.startsWith("youtube-") || currentAudio.startsWith("audio-")' class="player-container">
                <div class="sync-offset" v-if='syncMethod === "simple" && isLoggedIn && setting.showSyncOffset'>
                    <span class="sync-offset-label">Sync</span>
                    <input
                        type="number"
                        class="sync-offset-input"
                        min="-100000"
                        max="100000"
                        step="0.1"
                        v-model="simpleSyncSecond"
                    />
                    <span class="sync-offset-unit">s</span>
                </div>

                <div v-show='currentAudio.startsWith("youtube-")' class="yt-frame-wrap">
                    <div ref="youtube" class="player"></div>
                </div>

                <audio ref="audioPlayer" class="player" controls v-show='currentAudio.startsWith("audio-")' hidden></audio>
            </div>
        </div>
    </div>
</template>

<style scoped lang="scss">
$toolbar-height: 44px;
$youtube-height: 200px;

.tab-page {
    flex: 1;
    width: 100%;
    padding: 0 0 calc(#{$toolbar-height} + 16px + env(safe-area-inset-bottom, 0px));
    color: var(--text-primary);
    background-color: var(--bg-app);

    &.light {
        background-color: #ffffff;
        color: #18181b;

        .song-header {
            border-bottom-color: rgba(0, 0, 0, 0.08);
        }

        .song-title {
            color: #18181b;
        }

        .song-artist,
        .song-divider {
            color: #52525b;
        }

        .key-signature {
            background-color: #f4f4f5;
            border-color: #e4e4e7;
            color: #3f3f46;
        }

        .header-action-btn,
        .header-edit-btn {
            background-color: #f4f4f5;
            border-color: #e4e4e7;
            color: #3f3f46;

            &:hover:not(:disabled) {
                background-color: #e4e4e7;
                color: #18181b;
            }

            &.active {
                background-color: #18181b;
                border-color: #18181b;
                color: #ffffff;
            }
        }
    }
}

// ============================================================
// Minimal Song Strip (Single Line)
// ============================================================
.song-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 6px 14px;
    border-bottom: 1px solid var(--border-subtle);
}

.song-meta {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 6px;
    min-width: 0;
}

.song-title {
    margin: 0;
    font-size: 0.96rem;
    font-weight: 600;
    letter-spacing: -0.015em;
    line-height: 1.25;
    color: var(--text-primary);
}

.song-divider {
    color: var(--text-muted);
    font-size: 0.84rem;
}

.song-artist {
    margin: 0;
    font-size: 0.86rem;
    font-weight: 400;
    color: var(--text-secondary);
    line-height: 1.25;
}

.key-signature {
    display: inline-flex;
    align-items: center;
    padding: 1px 6px;
    border-radius: 3px;
    font-size: 0.72rem;
    font-weight: 600;
    background-color: var(--bg-subtle);
    border: 1px solid var(--border-subtle);
    color: var(--text-secondary);
}

.header-actions {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
}

.spread-pager {
    display: inline-flex;
    align-items: center;
    height: 24px;
    border-radius: var(--radius-sm);
    background-color: var(--bg-subtle);
    border: 1px solid var(--border-subtle);
    overflow: hidden;

    .spread-nav-btn {
        width: 24px;
        height: 100%;
        background: transparent;
        border: none;
        color: var(--text-secondary);
        font-size: 0.92rem;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;

        &:hover:not(:disabled) {
            background-color: var(--bg-hover);
            color: var(--text-primary);
        }

        &:disabled {
            opacity: 0.3;
            cursor: not-allowed;
        }
    }

    .spread-pager-label {
        padding: 0 8px;
        font-size: 0.74rem;
        font-weight: 500;
        color: var(--text-primary);
        font-variant-numeric: tabular-nums;
        border-left: 1px solid var(--border-subtle);
        border-right: 1px solid var(--border-subtle);
        white-space: nowrap;
    }
}

.tab-page.light .spread-pager {
    background-color: #f4f4f5;
    border-color: #e4e4e7;

    .spread-nav-btn {
        color: #3f3f46;

        &:hover:not(:disabled) {
            background-color: #e4e4e7;
            color: #18181b;
        }
    }

    .spread-pager-label {
        color: #18181b;
        border-color: #e4e4e7;
    }
}

.header-action-btn,
.header-edit-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    background: transparent;
    border: 1px solid var(--border-subtle);
    color: var(--text-secondary);
    font-size: 0.76rem;
    font-weight: 500;
    cursor: pointer;
    flex-shrink: 0;
    transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;

    &:hover:not(:disabled) {
        background-color: var(--bg-hover);
        color: var(--text-primary);
    }

    &:disabled {
        opacity: 0.4;
        cursor: not-allowed;
    }

    &.active {
        background-color: var(--btn-primary-bg);
        border-color: var(--btn-primary-bg);
        color: var(--btn-primary-text);
    }
}

// ============================================================
// Score Canvas (Page Width & 2-Page Book Spread)
// ============================================================
.score-canvas {
    width: 100%;
    margin: 0 auto;
    padding: 4px 10px 16px;
}

.spread-stage {
    position: relative;
    width: 100%;
}

.score-canvas.double-page {
    padding: 8px 10px 24px;

    .at-host,
    :deep(.at-viewport),
    :deep(.at-main),
    :deep(.at-surface),
    :deep(.at-cursors) {
        overflow: visible !important;
    }
}

.spread-pages-bg {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 0;
}

.spread-page-card {
    position: absolute;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-subtle);
    background-color: rgba(255, 255, 255, 0.025);
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.14);

    .spread-page-num {
        position: absolute;
        top: 6px;
        right: 11px;
        font-size: 0.7rem;
        font-weight: 500;
        color: var(--text-muted);
        font-variant-numeric: tabular-nums;
    }
}

.tab-page.light {
    .spread-page-card {
        background-color: #ffffff;
        border-color: rgba(0, 0, 0, 0.1);
        box-shadow: 0 1px 6px rgba(0, 0, 0, 0.06);

        .spread-page-num {
            color: #71717a;
        }
    }
}

.tab-page.light .score-canvas.double-page {
    background-color: transparent;
}

.yt-margin {
    width: 1px;
    height: $youtube-height !important;
}

// ============================================================
// Compact 44px Bottom Transport Dock
// ============================================================
.toolbar {
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    padding-bottom: env(safe-area-inset-bottom, 0px);
    z-index: 1000;
    background-color: var(--dock-bg);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    border-top: 1px solid var(--border-strong);

    &.auto-hide {
        transition: transform 0.2s ease;
        transform: translateY(calc(100% - 5px));

        &:hover,
        &:focus-within {
            transform: translateY(0);
        }
    }
}

.dock-inner {
    height: $toolbar-height;
    padding: 0 12px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;

    &::-webkit-scrollbar {
        display: none;
    }

    > * {
        flex-shrink: 0;
    }
}

.dock-group {
    display: inline-flex;
    align-items: center;
    gap: 4px;
}

.dock-divider {
    width: 1px;
    height: 18px;
    background-color: var(--border-strong);
    flex-shrink: 0;
}

.dock-btn {
    height: 28px;
    padding: 0 9px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-subtle);
    background-color: var(--bg-subtle);
    color: var(--text-primary);
    font-size: 0.8rem;
    font-weight: 500;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    white-space: nowrap;
    cursor: pointer;
    user-select: none;
    transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;

    &:hover:not(:disabled) {
        background-color: var(--bg-elevated);
        border-color: var(--border-strong);
    }

    &:disabled,
    &.disabled {
        opacity: 0.38;
        cursor: not-allowed;
    }

    .dock-icon {
        font-size: 0.76rem;
    }

    .dock-caret {
        font-size: 0.64rem;
        opacity: 0.6;
    }
}

.dock-play {
    padding: 0 12px;
    background-color: var(--btn-primary-bg);
    border-color: var(--btn-primary-bg);
    color: var(--btn-primary-text);
    font-weight: 600;

    &:hover:not(:disabled) {
        background-color: var(--btn-primary-hover);
        border-color: var(--btn-primary-hover);
        color: var(--btn-primary-text);
    }

    &.active {
        background-color: var(--accent);
        border-color: var(--accent);
        color: #052e16;
    }
}

.dock-restart {
    background-color: var(--warning-soft);
    border-color: rgba(245, 158, 11, 0.4);
    color: var(--warning);

    &:hover:not(:disabled) {
        background-color: rgba(245, 158, 11, 0.24);
    }
}

.dock-toggle {
    background-color: transparent;
    border-color: transparent;
    color: var(--text-secondary);

    &:hover:not(:disabled) {
        background-color: var(--bg-hover);
        color: var(--text-primary);
    }

    &.active {
        background-color: var(--accent-soft);
        border-color: var(--accent-border);
        color: var(--text-primary);

        .dock-icon {
            color: var(--accent);
        }
    }
}

.dock-select {
    &.active {
        background-color: var(--bg-active);
        border-color: var(--border-strong);
        color: var(--text-primary);
    }
}

.track-selector .track-name {
    max-width: 145px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

// Master volume control pill (matches Speed & Zoom controls)
.volume-control {
    display: inline-flex;
    align-items: center;
    height: 28px;
    padding-right: 7px;
    gap: 5px;
    border-radius: var(--radius-sm);
    background-color: var(--bg-subtle);
    border: 1px solid var(--border-subtle);

    &.disabled {
        opacity: 0.45;
    }

    .volume-mute-btn {
        width: 26px;
        height: 100%;
        background: transparent;
        border: none;
        border-right: 1px solid var(--border-subtle);
        color: var(--text-secondary);
        font-size: 0.74rem;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;

        &:hover:not(:disabled) {
            background-color: var(--bg-hover);
            color: var(--text-primary);
        }

        &:disabled {
            cursor: not-allowed;
        }
    }

    &.muted .volume-mute-btn {
        color: var(--text-muted);
    }

    .volume-slider {
        -webkit-appearance: none;
        appearance: none;
        width: 62px;
        height: 3px;
        border-radius: 2px;
        background: linear-gradient(
            to right,
            var(--text-primary) 0%,
            var(--text-primary) var(--vol-pct, 100%),
            var(--border-strong) var(--vol-pct, 100%),
            var(--border-strong) 100%
        );
        outline: none;
        cursor: pointer;

        &::-webkit-slider-thumb {
            -webkit-appearance: none;
            appearance: none;
            width: 11px;
            height: 11px;
            border-radius: 50%;
            background: var(--text-primary);
            border: 1px solid var(--bg-surface);
            cursor: pointer;
            transition: transform 0.1s ease;
        }

        &:hover::-webkit-slider-thumb {
            transform: scale(1.15);
        }

        &::-moz-range-thumb {
            width: 11px;
            height: 11px;
            border-radius: 50%;
            background: var(--text-primary);
            border: 1px solid var(--bg-surface);
            cursor: pointer;
        }

        &:disabled {
            cursor: not-allowed;
        }
    }

    .volume-value {
        min-width: 30px;
        text-align: right;
        font-size: 0.72rem;
        font-weight: 500;
        color: var(--text-secondary);
        font-variant-numeric: tabular-nums;
    }
}

// Speed stepper pill (matches Zoom control)
.speed-control {
    display: inline-flex;
    align-items: center;
    height: 28px;
    border-radius: var(--radius-sm);
    background-color: var(--bg-subtle);
    border: 1px solid var(--border-subtle);
    overflow: hidden;

    button {
        height: 100%;
        background: transparent;
        border: none;
        color: var(--text-secondary);
        font-size: 0.74rem;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;

        &:hover:not(:disabled) {
            background-color: var(--bg-hover);
            color: var(--text-primary);
        }

        &:disabled {
            opacity: 0.35;
            cursor: not-allowed;
        }
    }

    .speed-step-btn {
        width: 24px;
    }

    .speed-value {
        min-width: 44px;
        padding: 0 5px;
        font-weight: 600;
        color: var(--text-primary);
        font-variant-numeric: tabular-nums;
        border-left: 1px solid var(--border-subtle);
        border-right: 1px solid var(--border-subtle);

        &.active {
            background-color: var(--accent-soft);
            color: var(--text-primary);
        }
    }
}

// Zoom
.zoom-control {
    display: inline-flex;
    align-items: center;
    height: 28px;
    border-radius: var(--radius-sm);
    background-color: var(--bg-subtle);
    border: 1px solid var(--border-subtle);
    overflow: hidden;

    button {
        height: 100%;
        background: transparent;
        border: none;
        color: var(--text-secondary);
        font-size: 0.74rem;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;

        &:hover:not(:disabled) {
            background-color: var(--bg-hover);
            color: var(--text-primary);
        }

        &:disabled {
            opacity: 0.35;
            cursor: not-allowed;
        }
    }

    .zoom-btn {
        width: 24px;
    }

    .zoom-value {
        min-width: 44px;
        padding: 0 5px;
        font-weight: 600;
        color: var(--text-primary);
        font-variant-numeric: tabular-nums;
        border-left: 1px solid var(--border-subtle);
        border-right: 1px solid var(--border-subtle);
    }
}

// ============================================================
// Compact Popover Cards
// ============================================================
.popover-card {
    position: absolute;
    bottom: calc(#{$toolbar-height} + 6px);
    left: 12px;
    min-width: 300px;
    max-width: min(400px, calc(100vw - 24px));
    max-height: calc(100vh - 96px);
    display: flex;
    flex-direction: column;
    background-color: var(--popover-bg);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-lg);
    color: var(--text-primary);
    overflow: hidden;
    z-index: 1010;
}

.list-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 7px 11px;
    border-bottom: 1px solid var(--border-subtle);
    flex-shrink: 0;

    .list-title {
        font-size: 0.78rem;
        font-weight: 600;
        color: var(--text-secondary);
    }

    .popover-close {
        width: 22px;
        height: 22px;
        border-radius: var(--radius-sm);
        background: transparent;
        border: none;
        color: var(--text-muted);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;

        &:hover {
            background-color: var(--bg-hover);
            color: var(--text-primary);
        }
    }
}

.popover-body {
    overflow-y: auto;
    overflow-x: hidden;
}

.popover-footer {
    padding: 8px 11px;
    border-top: 1px solid var(--border-subtle);

    .popover-footer-link {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 0.78rem;
        font-weight: 500;
        color: var(--text-secondary);

        &:hover {
            color: var(--text-primary);
        }
    }

    .display-scope-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        background-color: var(--bg-elevated);

        .scope-hint {
            font-size: 0.7rem;
            color: var(--text-muted);
        }

        .scope-actions {
            display: inline-flex;
            align-items: center;
            gap: 5px;
        }
    }
}

.list .item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 11px;
    border-bottom: 1px solid var(--border-subtle);
    cursor: pointer;

    &:last-child {
        border-bottom: none;
    }

    &:hover {
        background-color: var(--bg-hover);
    }

    &.active {
        background-color: var(--bg-active);
    }

    .name {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 7px;
        font-size: 0.82rem;
        font-weight: 500;
        color: var(--text-primary);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .active-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background-color: var(--accent);
        flex-shrink: 0;
    }
}

.track-controls {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;

    .mini-pill {
        width: 22px;
        height: 22px;
        border-radius: 3px;
        border: 1px solid var(--border-strong);
        background-color: var(--bg-subtle);
        color: var(--text-secondary);
        font-size: 0.7rem;
        font-weight: 700;
        cursor: pointer;

        &.solo.active {
            background-color: var(--warning);
            border-color: var(--warning);
            color: #111;
        }

        &.mute.active {
            background-color: var(--danger);
            border-color: var(--danger);
            color: #fff;
        }
    }

    .vol-wrap {
        display: inline-flex;
        align-items: center;
        height: 22px;
        padding: 0 5px;
        border-radius: 3px;
        background-color: var(--bg-app);
        border: 1px solid var(--border-subtle);
        font-size: 0.72rem;
        color: var(--text-muted);
    }

    .vol-input {
        width: 32px;
        background: transparent;
        border: none;
        outline: none;
        color: var(--text-primary);
        text-align: right;
        font-variant-numeric: tabular-nums;
        padding: 0;
        -moz-appearance: textfield;

        &::-webkit-outer-spin-button,
        &::-webkit-inner-spin-button {
            -webkit-appearance: none;
            margin: 0;
        }
    }

    .track-vol-slider {
        width: 66px;
        height: 14px;
        margin: 0 2px;
        accent-color: var(--btn-primary-bg);
        cursor: pointer;
    }
}

.tempo-control {
    .tempo-value {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        min-width: 56px;
        padding: 0 7px;
        justify-content: center;
    }

    .tempo-note {
        font-size: 0.92rem;
        line-height: 1;
        opacity: 0.85;
    }

    .tempo-unit {
        font-size: 0.66rem;
        font-weight: 600;
        opacity: 0.72;
        letter-spacing: 0.02em;
    }
}

.muted-indicator-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background-color: var(--warning, #f59e0b);
    flex-shrink: 0;
}

.metronome-split {
    display: inline-flex;
    align-items: center;
    border-radius: var(--radius-sm);
    overflow: hidden;

    .metronome-main-btn {
        border-top-right-radius: 0;
        border-bottom-right-radius: 0;
        padding-right: 7px;
    }

    .metronome-menu-btn {
        border-top-left-radius: 0;
        border-bottom-left-radius: 0;
        padding: 0 6px;
        border-left: 1px solid var(--border-subtle);
        min-width: 22px;
    }

    .metro-sub-badge {
        font-size: 0.74rem;
        line-height: 1;
        padding: 1px 4px;
        border-radius: 3px;
        background-color: var(--bg-active);
        font-weight: 600;
    }
}

.parts-popover {
    min-width: 288px;
    max-width: min(340px, calc(100vw - 24px));

    .reset-offset-btn {
        background-color: var(--bg-subtle);
        border: 1px solid var(--border-strong);
        color: var(--text-secondary);
        border-radius: 4px;
        font-size: 0.7rem;
        padding: 2px 7px;
        cursor: pointer;

        &.active {
            background-color: var(--btn-primary-bg);
            border-color: var(--btn-primary-bg);
            color: var(--btn-primary-text);
        }
    }

    .track.item.muted .track-item-label {
        opacity: 0.5;
        text-decoration: line-through;
    }

    .play-along-bar {
        padding: 8px 10px;
        border-bottom: 1px solid var(--border-subtle);
        background-color: var(--bg-elevated);
    }

    .play-along-caption {
        font-size: 0.7rem;
        color: var(--text-muted);
        margin-bottom: 5px;
    }

    .play-along-chips {
        display: flex;
        gap: 4px;

        &.compact {
            gap: 3px;
        }
    }

    .play-along-chip {
        flex: 1;
        height: 24px;
        padding: 0 6px;
        border-radius: var(--radius-sm);
        border: 1px solid var(--border-subtle);
        background-color: var(--bg-app);
        color: var(--text-secondary);
        font-size: 0.7rem;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;

        &:hover {
            background-color: var(--bg-hover);
            color: var(--text-primary);
        }

        &.active {
            background-color: var(--btn-primary-bg);
            border-color: var(--btn-primary-bg);
            color: var(--btn-primary-text);
            font-weight: 600;
        }
    }

    .voices-section {
        border-top: 1px solid var(--border-subtle);
        padding: 8px 10px 6px;
        background-color: var(--bg-elevated);
    }

    .voices-header {
        display: flex;
        flex-direction: column;
        gap: 5px;
        margin-bottom: 6px;
    }

    .voices-title {
        font-size: 0.7rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--text-muted);
    }

    .voice-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 4px 2px;
        font-size: 0.8rem;
        color: var(--text-primary);

        &.muted .voice-name {
            opacity: 0.5;
            text-decoration: line-through;
        }

        .mini-pill {
            width: 24px;
            height: 24px;
            border-radius: 4px;
            border: 1px solid var(--border-strong);
            background-color: var(--bg-subtle);
            color: var(--text-secondary);
            font-size: 0.72rem;
            cursor: pointer;

            &.mute.active {
                background-color: var(--danger);
                border-color: var(--danger);
                color: #fff;
            }
        }
    }
}

// ============================================================
// Tempo (BPM) & Metronome Popovers
// ============================================================
.tempo-menu {
    left: 16px;
    transform: none;
    min-width: 288px;
    max-width: min(320px, calc(100vw - 24px));

    .tempo-hero-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 8px;
    }

    .tempo-hero-readout {
        display: inline-flex;
        align-items: baseline;
        gap: 5px;
    }

    .tempo-hero-note {
        font-size: 1.15rem;
        color: var(--text-secondary);
    }

    .tempo-hero-input {
        width: 58px;
        background-color: var(--bg-app);
        border: 1px solid var(--border-strong);
        border-radius: var(--radius-sm);
        color: var(--text-primary);
        font-size: 1.15rem;
        font-weight: 700;
        text-align: center;
        font-variant-numeric: tabular-nums;
        padding: 1px 4px;
        outline: none;
        -moz-appearance: textfield;

        &::-webkit-outer-spin-button,
        &::-webkit-inner-spin-button {
            -webkit-appearance: none;
            margin: 0;
        }
    }

    .tempo-hero-unit {
        font-size: 0.74rem;
        font-weight: 600;
        color: var(--text-muted);
    }

    .tempo-pct-pill {
        font-size: 0.72rem;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        padding: 2px 7px;
        border-radius: 999px;
        background-color: var(--bg-subtle);
        border: 1px solid var(--border-subtle);
        color: var(--text-secondary);
    }

    .tempo-step-row {
        display: grid;
        grid-template-columns: 1fr 1fr 1.5fr 1fr 1fr;
        gap: 4px;
    }

    .tempo-nudge-btn,
    .tempo-tap-btn {
        height: 28px;
        border-radius: var(--radius-sm);
        border: 1px solid var(--border-subtle);
        background-color: var(--bg-app);
        color: var(--text-secondary);
        font-size: 0.76rem;
        font-weight: 600;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;

        &:hover:not(:disabled) {
            background-color: var(--bg-hover);
            color: var(--text-primary);
        }

        &:disabled {
            opacity: 0.4;
            cursor: default;
        }
    }

    .tempo-tap-btn {
        border-color: var(--border-strong);
        color: var(--text-primary);

        &:active {
            background-color: var(--btn-primary-bg);
            color: var(--btn-primary-text);
        }
    }

    .tempo-sub-label {
        font-size: 0.7rem;
        color: var(--text-muted);
        margin-bottom: 6px;
    }

    .tempo-preset-chip {
        height: auto;
        padding: 4px 4px;
        display: flex;
        flex-direction: column;
        align-items: center;
        line-height: 1.15;

        .preset-bpm {
            font-size: 0.8rem;
            font-weight: 600;
        }

        .preset-pct {
            font-size: 0.64rem;
            opacity: 0.72;
        }
    }
}

.metronome-menu {
    left: 50%;
    transform: translateX(-50%);
    min-width: 304px;
    max-width: min(340px, calc(100vw - 24px));

    .meter-pill {
        font-size: 0.7rem;
        font-weight: 700;
        padding: 1px 6px;
        border-radius: 999px;
        background-color: var(--bg-app);
        border: 1px solid var(--border-strong);
        color: var(--text-secondary);
        font-variant-numeric: tabular-nums;
    }

    .metro-standalone-btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 22px;
        padding: 0 8px;
        border-radius: 999px;
        border: 1px solid var(--border-strong);
        background-color: var(--bg-subtle);
        color: var(--text-primary);
        font-size: 0.7rem;
        font-weight: 600;
        cursor: pointer;

        &:hover {
            background-color: var(--bg-hover);
        }

        &.active {
            background-color: var(--btn-primary-bg);
            border-color: var(--btn-primary-bg);
            color: var(--btn-primary-text);
        }
    }

    .metro-section {
        padding: 8px 11px;
        border-bottom: 1px solid var(--border-subtle);

        &:last-child {
            border-bottom: none;
        }
    }

    .metro-beats-row {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        padding: 10px 11px;
        background-color: var(--bg-elevated);
    }

    .metro-beat-dot {
        width: 28px;
        height: 28px;
        border-radius: 50%;
        border: 1.5px solid var(--border-strong);
        background-color: var(--bg-app);
        color: var(--text-muted);
        font-size: 0.74rem;
        font-weight: 700;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transition: transform 0.07s ease, background-color 0.07s ease, border-color 0.07s ease;

        &.accent {
            border-color: var(--btn-primary-bg);
        }

        &.lit {
            background-color: var(--btn-primary-bg);
            border-color: var(--btn-primary-bg);
            color: var(--btn-primary-text);
            transform: scale(1.14);
        }

        &.sublit {
            background-color: var(--bg-hover);
            border-color: var(--btn-primary-bg);
            color: var(--text-primary);
            transform: scale(1.04);
        }
    }

    .metro-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }

    .metro-label {
        font-size: 0.75rem;
        font-weight: 500;
        color: var(--text-secondary);
        white-space: nowrap;
    }

    .metro-bpm-inline {
        display: inline-flex;
        align-items: center;
        gap: 3px;
    }

    .metro-mini-btn {
        height: 22px;
        padding: 0 5px;
        border-radius: 3px;
        border: 1px solid var(--border-subtle);
        background-color: var(--bg-app);
        color: var(--text-secondary);
        font-size: 0.7rem;
        font-weight: 600;
        cursor: pointer;

        &:hover:not(:disabled) {
            background-color: var(--bg-hover);
            color: var(--text-primary);
        }
    }

    .metro-bpm-val {
        min-width: 48px;
        text-align: center;
        font-size: 0.8rem;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
        color: var(--text-primary);
    }

    .metro-sub-grid {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 4px;
    }

    .metro-sub-chip {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 1px;
        padding: 5px 3px;
        border-radius: var(--radius-sm);
        border: 1px solid var(--border-subtle);
        background-color: var(--bg-app);
        color: var(--text-secondary);
        cursor: pointer;

        .sub-glyph {
            font-size: 1rem;
            line-height: 1.1;
        }

        .sub-name {
            font-size: 0.65rem;
            font-weight: 500;
        }

        &:hover {
            background-color: var(--bg-hover);
            color: var(--text-primary);
        }

        &.active {
            background-color: var(--btn-primary-bg);
            border-color: var(--btn-primary-bg);
            color: var(--btn-primary-text);
            font-weight: 600;
        }
    }

    .segmented-group {
        display: flex;
        gap: 2px;
        padding: 2px;
        background-color: var(--bg-app);
        border: 1px solid var(--border-subtle);
        border-radius: var(--radius-sm);
    }

    .display-chip {
        background: transparent;
        color: var(--text-secondary);
        border: none;
        border-radius: 3px;
        padding: 3px 7px;
        font-size: 0.72rem;
        font-weight: 500;
        cursor: pointer;

        &:hover {
            color: var(--text-primary);
            background-color: var(--bg-hover);
        }

        &.active {
            background-color: var(--btn-primary-bg);
            color: var(--btn-primary-text);
            font-weight: 600;
        }
    }

    .toggle-switch {
        position: relative;
        width: 32px;
        height: 18px;
        border-radius: 999px;
        border: 1px solid var(--border-strong);
        background-color: var(--bg-subtle);
        padding: 0;
        cursor: pointer;
        flex-shrink: 0;

        .toggle-thumb {
            position: absolute;
            top: 2px;
            left: 2px;
            width: 12px;
            height: 12px;
            border-radius: 50%;
            background-color: var(--text-secondary);
            transition: transform 0.14s ease, background-color 0.14s ease;
        }

        &.active {
            background-color: var(--btn-primary-bg);
            border-color: var(--btn-primary-bg);

            .toggle-thumb {
                transform: translateX(14px);
                background-color: var(--btn-primary-text);
            }
        }
    }

    .metro-slider-row {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .metro-slider {
        flex: 1;
        margin: 0;
        height: 16px;
        accent-color: var(--btn-primary-bg);
    }

    .metro-pct {
        width: 34px;
        text-align: right;
        font-size: 0.72rem;
        font-variant-numeric: tabular-nums;
        color: var(--text-muted);
    }
}

// ============================================================
// Speed Popover
// ============================================================
.speed-menu {
    left: 50%;
    transform: translateX(-50%);
    min-width: 268px;
    max-width: min(300px, calc(100vw - 24px));

    .speed-section {
        padding: 9px 11px;
        border-bottom: 1px solid var(--border-subtle);

        &:last-child {
            border-bottom: none;
        }
    }

    .speed-slider-row {
        display: flex;
        align-items: center;
        gap: 10px;
    }

    .speed-slider {
        flex: 1;
        margin: 0;
        height: 16px;
        accent-color: var(--btn-primary-bg);
    }

    .speed-custom-box {
        display: inline-flex;
        align-items: center;
        height: 26px;
        padding: 0 6px;
        gap: 2px;
        border-radius: var(--radius-sm);
        background-color: var(--bg-app);
        border: 1px solid var(--border-strong);
        font-size: 0.78rem;
        color: var(--text-muted);
    }

    .speed-custom-input {
        width: 38px;
        background: transparent;
        border: none;
        outline: none;
        color: var(--text-primary);
        font-weight: 600;
        text-align: right;
        font-variant-numeric: tabular-nums;
        padding: 0;
        -moz-appearance: textfield;

        &::-webkit-outer-spin-button,
        &::-webkit-inner-spin-button {
            -webkit-appearance: none;
            margin: 0;
        }
    }

    .speed-presets-grid {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 4px;
    }

    .speed-preset-chip {
        height: 26px;
        border-radius: var(--radius-sm);
        border: 1px solid var(--border-subtle);
        background-color: var(--bg-app);
        color: var(--text-secondary);
        font-size: 0.76rem;
        font-weight: 500;
        font-variant-numeric: tabular-nums;
        cursor: pointer;

        &:hover {
            background-color: var(--bg-hover);
            color: var(--text-primary);
        }

        &.active {
            background-color: var(--btn-primary-bg);
            border-color: var(--btn-primary-bg);
            color: var(--btn-primary-text);
            font-weight: 600;
        }
    }

    .reset-offset-btn {
        background-color: var(--bg-subtle);
        border: 1px solid var(--border-strong);
        color: var(--text-secondary);
        border-radius: 3px;
        font-size: 0.68rem;
        padding: 1px 6px;
        cursor: pointer;

        &:hover {
            color: var(--text-primary);
        }
    }

    .display-scope-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        background-color: var(--bg-elevated);

        .scope-hint {
            font-size: 0.7rem;
            color: var(--text-muted);
        }

        .scope-actions {
            display: inline-flex;
            align-items: center;
            gap: 5px;
        }
    }
}

// ============================================================
// Compact Display Inspector
// ============================================================
.display-menu {
    left: auto;
    right: 12px;
    min-width: 286px;
    max-width: min(316px, calc(100vw - 24px));

    .display-section {
        padding: 7px 11px;
        border-bottom: 1px solid var(--border-subtle);

        &:last-child {
            border-bottom: none;
        }
    }

    .display-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }

    .display-label {
        font-size: 0.76rem;
        font-weight: 500;
        margin-bottom: 5px;
        color: var(--text-secondary);
        white-space: nowrap;
    }

    .segmented-group {
        display: flex;
        gap: 2px;
        padding: 2px;
        background-color: var(--bg-app);
        border: 1px solid var(--border-subtle);
        border-radius: var(--radius-sm);

        &.compact {
            flex-shrink: 0;
        }
    }

    .display-chip {
        flex: 1 1 auto;
        background: transparent;
        color: var(--text-secondary);
        border: none;
        border-radius: 3px;
        padding: 3px 7px;
        font-size: 0.74rem;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;

        &:hover {
            color: var(--text-primary);
            background-color: var(--bg-hover);
        }

        &.active {
            background-color: var(--btn-primary-bg);
            color: var(--btn-primary-text);
            font-weight: 600;
        }
    }

    .toggle-switch {
        position: relative;
        width: 32px;
        height: 18px;
        border-radius: 999px;
        border: 1px solid var(--border-strong);
        background-color: var(--bg-subtle);
        padding: 0;
        cursor: pointer;
        flex-shrink: 0;

        .toggle-thumb {
            position: absolute;
            top: 2px;
            left: 2px;
            width: 12px;
            height: 12px;
            border-radius: 50%;
            background-color: var(--text-secondary);
            transition: transform 0.14s ease, background-color 0.14s ease;
        }

        &.active {
            background-color: var(--btn-primary-bg);
            border-color: var(--btn-primary-bg);

            .toggle-thumb {
                transform: translateX(14px);
                background-color: var(--btn-primary-text);
            }
        }
    }

    .sync-offset-val {
        font-size: 0.75rem;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        color: var(--text-primary);
        display: inline-flex;
        align-items: center;
        gap: 5px;
    }

    .reset-offset-btn {
        background-color: var(--bg-subtle);
        border: 1px solid var(--border-strong);
        color: var(--text-secondary);
        border-radius: 3px;
        font-size: 0.68rem;
        padding: 0 5px;
        cursor: pointer;

        &:hover {
            color: var(--text-primary);
        }
    }

    .display-scope-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        background-color: var(--bg-elevated);

        .scope-hint {
            font-size: 0.7rem;
            color: var(--text-muted);
        }

        .scope-actions {
            display: inline-flex;
            align-items: center;
            gap: 5px;
        }
    }

    .sync-slider {
        margin: 4px 0 0;
        height: 16px;
        accent-color: var(--btn-primary-bg);
    }

    .sync-hints {
        font-size: 0.68rem;
        color: var(--text-muted);
        margin-top: 2px;
    }
}

// ============================================================
// Floating YouTube / External Audio Player & Sync Offset
// ============================================================
.player-container {
    position: absolute;
    bottom: 100%;
    right: 12px;
    display: flex;
    align-items: flex-end;
    gap: 8px;
    padding-bottom: 6px;
    white-space: nowrap;

    .yt-frame-wrap {
        border-radius: var(--radius-md);
        overflow: hidden;
        border: 1px solid var(--border-strong);
        box-shadow: var(--shadow-lg);
        background: #000;
    }

    .player {
        height: 180px;
        display: block;
    }

    .sync-offset {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 5px 9px;
        border-radius: var(--radius-sm);
        background-color: var(--popover-bg);
        border: 1px solid var(--border-strong);
        box-shadow: var(--shadow-md);
        color: var(--text-secondary);
        font-size: 0.78rem;

        .sync-offset-input {
            width: 60px;
            height: 24px;
            padding: 0 6px;
            border-radius: 3px;
            background-color: var(--bg-app);
            border: 1px solid var(--border-strong);
            color: var(--text-primary);
            font-variant-numeric: tabular-nums;
            font-size: 0.78rem;
            outline: none;
        }
    }
}

// ============================================================
// Responsive Breakpoints (720px, 850px, 960px, 1280px, 1440px)
// ============================================================
@media (max-width: 1060px) {
    .compact-hide {
        display: none;
    }

    .dock-toggle {
        width: 28px;
        padding: 0;
    }

    .track-selector .track-name {
        max-width: 125px;
    }
}

@media (max-width: 780px) {
    .dock-inner {
        justify-content: flex-start;
        padding: 0 8px;
        gap: 6px;
    }

    .narrow-hide {
        display: none;
    }

    .track-selector .track-name {
        max-width: 82px;
    }

    .volume-control {
        padding-right: 5px;
        gap: 4px;

        .volume-mute-btn {
            width: 24px;
        }

        .volume-slider {
            width: 44px;
        }
    }

    .speed-control .speed-value,
    .zoom-control .zoom-value {
        min-width: 38px;
    }

    .speed-control .speed-step-btn,
    .zoom-control .zoom-btn {
        width: 22px;
    }
}

.mobile {
    .header-action-btn .action-label,
    .header-edit-btn .edit-label {
        display: none;
    }

    .popover-card {
        left: 8px;
        right: 8px;
        min-width: 0;
        max-width: none;
    }

    .player-container .sync-offset {
        display: none;
    }
}

// ============================================================
// Inline AlphaTex Quick-Editor Drawer
// ============================================================
.tex-editor-drawer {
    position: fixed;
    top: calc(var(--nav-height, 42px) + 37px);
    right: 0;
    bottom: calc(#{$toolbar-height} + env(safe-area-inset-bottom, 0px));
    width: min(440px, 44vw);
    z-index: 950;
    display: flex;
    flex-direction: column;
    background-color: var(--bg-surface);
    border-left: 1px solid var(--border-strong);
    box-shadow: var(--shadow-lg);
    color: var(--text-primary);
}

.tex-drawer-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 10px;
    border-bottom: 1px solid var(--border-subtle);
    flex-shrink: 0;
}

.tex-drawer-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--text-primary);
    min-width: 0;
}

.tex-dirty-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background-color: var(--warning, #f59e0b);
    flex-shrink: 0;
}

.tex-status {
    font-size: 0.7rem;
    font-weight: 500;
    color: var(--text-muted);
    white-space: nowrap;
}

.tex-drawer-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
}

.tex-btn {
    height: 24px;
    padding: 0 8px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-strong);
    background-color: var(--bg-subtle);
    color: var(--text-primary);
    font-size: 0.73rem;
    font-weight: 500;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;

    &:hover:not(:disabled) {
        background-color: var(--bg-hover);
    }

    &:disabled {
        opacity: 0.4;
        cursor: not-allowed;
    }

    &.tex-btn-primary {
        background-color: var(--btn-primary-bg);
        border-color: var(--btn-primary-bg);
        color: var(--btn-primary-text);
        font-weight: 600;

        &:hover:not(:disabled) {
            background-color: var(--btn-primary-hover);
            border-color: var(--btn-primary-hover);
        }
    }
}

.tex-close-btn {
    width: 24px;
    height: 24px;
    border-radius: var(--radius-sm);
    border: none;
    background: transparent;
    color: var(--text-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;

    &:hover {
        background-color: var(--bg-hover);
        color: var(--text-primary);
    }
}

.tex-error-banner {
    padding: 7px 10px;
    font-size: 0.74rem;
    line-height: 1.35;
    color: var(--danger);
    background-color: var(--danger-soft);
    border-bottom: 1px solid rgba(239, 68, 68, 0.3);
    word-break: break-word;
    flex-shrink: 0;
}

.tex-loading {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 0.8rem;
    color: var(--text-muted);
}

.tex-textarea {
    flex: 1;
    width: 100%;
    padding: 10px 12px;
    border: none;
    outline: none;
    resize: none;
    background-color: var(--bg-app);
    color: var(--text-primary);
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.78rem;
    line-height: 1.5;
    tab-size: 2;
    white-space: pre;
    overflow: auto;
}

.tex-drawer-footer {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    padding: 6px 10px;
    border-top: 1px solid var(--border-subtle);
    background-color: var(--bg-surface);
    font-size: 0.69rem;
    color: var(--text-muted);
    flex-shrink: 0;

    code {
        padding: 1px 4px;
        border-radius: 3px;
        background-color: var(--bg-subtle);
        color: var(--text-secondary);
        font-size: 0.68rem;
    }

    .tex-shortcut {
        margin-left: auto;
        font-weight: 500;
    }
}

@media (max-width: 960px) {
    .tex-editor-drawer {
        top: auto;
        left: 0;
        right: 0;
        width: 100%;
        height: 44vh;
        border-left: none;
        border-top: 1px solid var(--border-strong);
    }
}

// ============================================================
// Touch / Tablet (iPad Music Stand) Hit-Target Ergonomics
// ============================================================
@media (pointer: coarse) {
    .spread-pager {
        height: 34px;

        .spread-nav-btn {
            width: 36px;
            font-size: 1.1rem;
        }
    }

    .header-action-btn,
    .header-edit-btn {
        height: 32px;
        padding: 0 10px;
    }

    .dock-inner {
        height: 50px;
    }

    .dock-btn,
    .volume-control,
    .speed-control,
    .zoom-control {
        height: 36px;
    }

    .volume-control .volume-mute-btn,
    .speed-control .speed-step-btn,
    .zoom-control .zoom-btn {
        width: 34px;
    }
}

// ============================================================
// Print / PDF Fallback (@media print)
// ============================================================
@media print {
    .tab-page {
        padding: 0 !important;
        background-color: #ffffff !important;
        color: #000000 !important;
    }

    .song-header,
    .toolbar,
    .tex-editor-drawer,
    .spread-pages-bg,
    .yt-margin,
    .player-container,
    :deep(.at-cursors),
    :deep(.at-selection-handles) {
        display: none !important;
    }

    .score-canvas,
    .score-canvas.double-page {
        max-width: 100% !important;
        min-height: 0 !important;
        padding: 0 !important;
        margin: 0 !important;
    }

    .at-host,
    :deep(.at-main),
    :deep(.at-viewport),
    :deep(.at-surface) {
        width: 100% !important;
        height: auto !important;
        overflow: visible !important;
    }

    :deep(.at-surface > div) {
        display: block !important;
        position: relative !important;
        left: auto !important;
        top: auto !important;
        break-inside: avoid;
        page-break-inside: avoid;
    }
}
</style>
