<script lang="ts">
import { defineComponent } from "vue";
import { SettingSchema } from "../zod.ts";
import { baseURL, checkFetch, generalError, getSetting, successMessage } from "../app.js";
import { ScrollMode } from "@coderline/alphatab";

export default defineComponent({
    computed: {
        ScrollMode() {
            return ScrollMode;
        },
    },
    data() {
        return {
            setting: {
                scoreColor: "dark",
                noteColor: "rocksmith",
                cursor: "instant",
                scoreStyle: "tab",
                groupByArtist: false,
                showKeySignature: false,
                showSyncOffset: true,
                scrollMode: ScrollMode.Continuous,
                scale: 1,
                toolbarAutoHide: false,
                preferredInstrument: "none",
                fullContrastVoices: true,
                barsPerRow: -1,
                stretchForce: 1,
                fingeringMode: "score",
                visualSyncOffsetMs: 0,
            },
            isProcessing: false,
        };
    },
    mounted() {
        this.setting = getSetting();
    },
    methods: {
        /**
         * Load the setting from the server
         */
        async loadFromServer() {
            const ok = window.confirm("This will overwrite your local settings. Are you sure?");
            if (!ok) {
                return;
            }

            try {
                this.isProcessing = true;
                const res = await fetch(baseURL + `/api/settings`, {
                    credentials: "include",
                });
                await checkFetch(res);
                const data = await res.json();
                const serverSetting = data.setting || {};
                const parsed = SettingSchema.parse(serverSetting);
                this.setting = parsed;
                localStorage.setItem("userSetting", JSON.stringify(parsed));
                successMessage("Settings loaded from server");
            } catch (e) {
                generalError(e);
            } finally {
                this.isProcessing = false;
            }
        },

        /**
         * Save the current setting to the server.
         */
        async saveToServer() {
            const ok = window.confirm("This will overwrite the settings stored on the server. Are you sure?");
            if (!ok) {
                return;
            }

            try {
                this.isProcessing = true;
                const parsedSetting = SettingSchema.parse(this.setting);
                const res = await fetch(baseURL + `/api/settings`, {
                    method: "POST",
                    credentials: "include",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify(parsedSetting),
                });
                await checkFetch(res);
                successMessage("Settings saved to server");
            } catch (e) {
                generalError(e);
            } finally {
                this.isProcessing = false;
            }
        },

        /**
         * Reset local/client settings to default values
         */
        async resetToDefault() {
            const ok = window.confirm(
                "Are you sure you want to reset your local settings? This will not affect the settings stored on the server.",
            );
            if (!ok) {
                return;
            }

            try {
                const defaults = SettingSchema.parse({});
                this.setting = defaults;
                localStorage.setItem("userSetting", JSON.stringify(defaults));
                successMessage("Reset to default settings successfully");
            } catch (e) {
                generalError(e);
            }
        },
    },
    watch: {
        setting: {
            handler(newSetting) {
                const parsedSetting = SettingSchema.parse(newSetting);
                localStorage.setItem("userSetting", JSON.stringify(parsedSetting));
            },
            deep: true,
        },
    },
});
</script>

<template>
    <div class="settings-page">
        <div class="page-header">
            <h1 class="page-title">Settings</h1>
            <p class="page-subtitle">Preferences are saved locally automatically and can be synced to your account.</p>
        </div>

        <!-- Section 1: Appearance & Score Reading -->
        <section class="settings-card">
            <div class="card-section-header">
                <h2>Appearance &amp; Score Reading</h2>
                <p>Default notation layout, contrast, and typography for the sheet music canvas.</p>
            </div>

            <div class="setting-row">
                <div class="setting-info">
                    <label for="scoreStyle" class="setting-label">Stave Mode</label>
                    <span class="setting-desc">Choose between tab, standard notation, or combined view.</span>
                </div>
                <select id="scoreStyle" class="form-select setting-control" v-model="setting.scoreStyle">
                    <option value="tab">Tab</option>
                    <option value="score">Score</option>
                    <option value="score-tab">Tab + Score</option>
                    <option value="horizontal-tab">Horizontal Tab</option>
                </select>
            </div>

            <div class="setting-row">
                <div class="setting-info">
                    <label for="scoreColor" class="setting-label">Score Theme</label>
                    <span class="setting-desc">Paper-white light sheet music or low-glare dark canvas.</span>
                </div>
                <select id="scoreColor" class="form-select setting-control" v-model="setting.scoreColor">
                    <option value="light">Light</option>
                    <option value="dark">Dark</option>
                </select>
            </div>

            <div class="setting-row">
                <div class="setting-info">
                    <label for="scale" class="setting-label">Display Scale</label>
                    <span class="setting-desc">Default zoom level when opening a tab (50%–150%).</span>
                </div>
                <select id="scale" class="form-select setting-control" v-model.number="setting.scale">
                    <option :value="0.5">50%</option>
                    <option :value="0.6">60%</option>
                    <option :value="0.7">70%</option>
                    <option :value="0.75">75%</option>
                    <option :value="0.8">80%</option>
                    <option :value="0.9">90%</option>
                    <option :value="1">100%</option>
                    <option :value="1.1">110%</option>
                    <option :value="1.2">120%</option>
                    <option :value="1.3">130%</option>
                    <option :value="1.4">140%</option>
                    <option :value="1.5">150%</option>
                </select>
            </div>

            <div class="setting-row">
                <div class="setting-info">
                    <label for="barsPerRow" class="setting-label">Bars per Row</label>
                    <span class="setting-desc">Fixed measure count per line or automatic layout.</span>
                </div>
                <select id="barsPerRow" class="form-select setting-control" v-model.number="setting.barsPerRow">
                    <option :value="-1">Auto</option>
                    <option :value="3">3 bars</option>
                    <option :value="4">4 bars</option>
                    <option :value="5">5 bars</option>
                    <option :value="6">6 bars</option>
                </select>
            </div>

            <div class="setting-row">
                <div class="setting-info">
                    <label for="stretchForce" class="setting-label">Measure Spacing</label>
                    <span class="setting-desc">Horizontal breathing room between beats.</span>
                </div>
                <select id="stretchForce" class="form-select setting-control" v-model.number="setting.stretchForce">
                    <option :value="0.75">Compact</option>
                    <option :value="1">Normal</option>
                    <option :value="1.25">Relaxed</option>
                </select>
            </div>

            <div class="setting-row">
                <div class="setting-info">
                    <label for="fingeringMode" class="setting-label">Fingerings</label>
                    <span class="setting-desc">Display right/left hand fingering annotations.</span>
                </div>
                <select id="fingeringMode" class="form-select setting-control" v-model="setting.fingeringMode">
                    <option value="score">On Score</option>
                    <option value="effect-band">Effect Band</option>
                    <option value="hidden">Hidden</option>
                </select>
            </div>

            <div class="setting-row">
                <div class="setting-info">
                    <label for="fullContrastVoices" class="setting-label">Full-Contrast Voices</label>
                    <span class="setting-desc">Render bass and secondary voices at full contrast.</span>
                </div>
                <div class="form-check form-switch setting-switch">
                    <input
                        id="fullContrastVoices"
                        class="form-check-input"
                        type="checkbox"
                        role="switch"
                        v-model="setting.fullContrastVoices"
                    />
                </div>
            </div>

            <div class="setting-row">
                <div class="setting-info">
                    <label for="showKeySignature" class="setting-label">Show Key Signature</label>
                    <span class="setting-desc">Display the detected key signature badge in the song header.</span>
                </div>
                <div class="form-check form-switch setting-switch">
                    <input
                        id="showKeySignature"
                        class="form-check-input"
                        type="checkbox"
                        role="switch"
                        v-model="setting.showKeySignature"
                    />
                </div>
            </div>
        </section>

        <!-- Section 2: Playback & Sync -->
        <section class="settings-card">
            <div class="card-section-header">
                <h2>Playback &amp; Sync</h2>
                <p>Cursor tracking, auto-scrolling, note colors, and toolbar behavior.</p>
            </div>

            <div class="setting-row">
                <div class="setting-info">
                    <label for="preferredInstrument" class="setting-label">Preferred Instrument</label>
                    <span class="setting-desc">Automatically select a matching track when opening a tab.</span>
                </div>
                <select id="preferredInstrument" class="form-select setting-control" v-model="setting.preferredInstrument">
                    <option value="none">None</option>
                    <option value="bass">Bass</option>
                    <option value="guitar">Guitar</option>
                </select>
            </div>

            <div class="setting-row">
                <div class="setting-info">
                    <label for="scrollMode" class="setting-label">Auto-Scroll</label>
                    <span class="setting-desc">
                        How the viewport follows the playhead.
                        <template v-if='setting.scoreStyle === "horizontal-tab"'> (Smooth required in Horizontal Tab)</template>
                    </span>
                </div>
                <select
                    id="scrollMode"
                    class="form-select setting-control"
                    v-model="setting.scrollMode"
                    :disabled='setting.scoreStyle === "horizontal-tab"'
                >
                    <option :value="ScrollMode.Continuous">Scroll</option>
                    <option :value="ScrollMode.Off">Off</option>
                    <option :value="ScrollMode.Smooth">Smooth Scroll</option>
                </select>
            </div>

            <div class="setting-row">
                <div class="setting-info">
                    <label for="cursor" class="setting-label">Cursor Style</label>
                    <span class="setting-desc">Instant snap is ideal for checking sync accuracy.</span>
                </div>
                <select id="cursor" class="form-select setting-control" v-model="setting.cursor">
                    <option value="invisible">No Cursor</option>
                    <option value="animated">Cursor (Smooth)</option>
                    <option value="instant">Cursor (Instant)</option>
                    <option value="bar">Bar Highlight</option>
                </select>
            </div>

            <div class="setting-row">
                <div class="setting-info">
                    <label for="noteColor" class="setting-label">Tab Number Color</label>
                    <span class="setting-desc">Color-code strings for faster sight-reading.</span>
                </div>
                <select id="noteColor" class="form-select setting-control" v-model="setting.noteColor">
                    <option value="none">No Color</option>
                    <option value="rocksmith">Rocksmith 2014</option>
                    <option value="louis-bass-v">Louis' 5-string Bass</option>
                </select>
            </div>

            <div class="setting-row">
                <div class="setting-info">
                    <label for="showSyncOffset" class="setting-label">Show Sync Offset in Tab View</label>
                    <span class="setting-desc">Display quick simple-sync adjustment next to external players.</span>
                </div>
                <div class="form-check form-switch setting-switch">
                    <input
                        id="showSyncOffset"
                        class="form-check-input"
                        type="checkbox"
                        role="switch"
                        v-model="setting.showSyncOffset"
                    />
                </div>
            </div>

            <div class="setting-row">
                <div class="setting-info">
                    <label for="toolbarAutoHide" class="setting-label">Auto-hide Bottom Transport Bar</label>
                    <span class="setting-desc">Collapse the dock until hovered to maximize score height.</span>
                </div>
                <div class="form-check form-switch setting-switch">
                    <input
                        id="toolbarAutoHide"
                        class="form-check-input"
                        type="checkbox"
                        role="switch"
                        v-model="setting.toolbarAutoHide"
                    />
                </div>
            </div>
        </section>

        <!-- Section 3: Library -->
        <section class="settings-card">
            <div class="card-section-header">
                <h2>Library</h2>
                <p>Control how your tabs are organized on the home page.</p>
            </div>

            <div class="setting-row">
                <div class="setting-info">
                    <label for="groupByArtist" class="setting-label">Group Tabs by Artist</label>
                    <span class="setting-desc">Organize the All Tabs list under alphabetical artist headers.</span>
                </div>
                <div class="form-check form-switch setting-switch">
                    <input
                        id="groupByArtist"
                        class="form-check-input"
                        type="checkbox"
                        role="switch"
                        v-model="setting.groupByArtist"
                    />
                </div>
            </div>
        </section>

        <!-- Section 4: Cloud Sync & Reset -->
        <section class="settings-card">
            <div class="card-section-header">
                <h2>Sync &amp; Reset</h2>
                <p>Back up your settings to the server or restore factory defaults locally.</p>
            </div>

            <div class="setting-actions">
                <button type="button" class="btn btn-secondary" :disabled="isProcessing" @click.prevent="loadFromServer">
                    Load from Server
                </button>
                <button type="button" class="btn btn-primary" :disabled="isProcessing" @click.prevent="saveToServer">
                    Save to Server
                </button>
                <button type="button" class="btn btn-outline-danger ms-auto" :disabled="isProcessing" @click.prevent="resetToDefault">
                    Reset Local
                </button>
            </div>
        </section>
    </div>
</template>

<style scoped lang="scss">
.settings-page {
    max-width: 780px;
    margin: 0 auto;
    padding: 28px 20px 48px;
}

.page-header {
    margin-bottom: 24px;
}

.page-title {
    margin: 0 0 6px;
    font-size: 1.5rem;
    font-weight: 650;
    letter-spacing: -0.025em;
    color: var(--text-primary);
}

.page-subtitle {
    margin: 0;
    font-size: 0.88rem;
    color: var(--text-muted);
}

.settings-card {
    background-color: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-sm);
    margin-bottom: 20px;
    overflow: hidden;
}

.card-section-header {
    padding: 16px 20px;
    border-bottom: 1px solid var(--border-subtle);

    h2 {
        margin: 0 0 3px;
        font-size: 0.96rem;
        font-weight: 650;
        color: var(--text-primary);
    }

    p {
        margin: 0;
        font-size: 0.8rem;
        color: var(--text-muted);
    }
}

.setting-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 14px 20px;
    border-bottom: 1px solid var(--border-subtle);

    &:last-child {
        border-bottom: none;
    }
}

.setting-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.setting-label {
    font-size: 0.88rem;
    font-weight: 550;
    color: var(--text-primary);
    margin: 0;
    cursor: pointer;
}

.setting-desc {
    font-size: 0.78rem;
    color: var(--text-muted);
}

.setting-control {
    width: 210px;
    flex-shrink: 0;
    font-size: 0.86rem;
}

.setting-switch {
    margin: 0;
    padding: 0;

    .form-check-input {
        width: 2.5rem;
        height: 1.35rem;
        margin: 0;
        cursor: pointer;
    }
}

.setting-actions {
    padding: 16px 20px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
}

@media (max-width: 640px) {
    .setting-row {
        flex-direction: column;
        align-items: flex-start;
    }

    .setting-control {
        width: 100%;
    }
}
</style>
