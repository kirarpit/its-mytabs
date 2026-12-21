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
                scoreStyle: "score",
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
                showLeftHandFingering: true,
                showRightHandFingering: true,
                visualSyncOffsetMs: 0,
            },
            isProcessing: false,
        };
    },
    mounted() {
        this.setting = getSetting();
    },
    methods: {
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
        <h1 class="page-title">Settings</h1>

        <section class="settings-card">
            <div class="card-section-header">Score &amp; Display</div>

            <div class="setting-row">
                <label for="scoreStyle" class="setting-label">Stave Mode</label>
                <select id="scoreStyle" class="form-select setting-control" v-model="setting.scoreStyle">
                    <option value="tab">Tab</option>
                    <option value="score">Score</option>
                    <option value="score-tab">Tab + Score</option>
                    <option value="horizontal-tab">Horizontal Tab</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="scoreColor" class="setting-label">Score Theme</label>
                <select id="scoreColor" class="form-select setting-control" v-model="setting.scoreColor">
                    <option value="light">Light</option>
                    <option value="dark">Dark</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="scale" class="setting-label">Display Scale</label>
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
                <label for="barsPerRow" class="setting-label">Bars per Row</label>
                <select id="barsPerRow" class="form-select setting-control" v-model.number="setting.barsPerRow">
                    <option :value="-1">Auto</option>
                    <option :value="3">3</option>
                    <option :value="4">4</option>
                    <option :value="5">5</option>
                    <option :value="6">6</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="stretchForce" class="setting-label">Measure Spacing</label>
                <select id="stretchForce" class="form-select setting-control" v-model.number="setting.stretchForce">
                    <option :value="0.75">Compact</option>
                    <option :value="1">Normal</option>
                    <option :value="1.25">Relaxed</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="fingeringMode" class="setting-label">Fingerings</label>
                <select id="fingeringMode" class="form-select setting-control" v-model="setting.fingeringMode">
                    <option value="score">On Score</option>
                    <option value="effect-band">Effect Band</option>
                    <option value="hidden">Hidden</option>
                </select>
            </div>

            <div class="setting-row" v-if='setting.fingeringMode !== "hidden"'>
                <label for="showLeftHandFingering" class="setting-label">Left-Hand Fingerings (1–4)</label>
                <div class="form-check form-switch setting-switch">
                    <input
                        id="showLeftHandFingering"
                        class="form-check-input"
                        type="checkbox"
                        role="switch"
                        v-model="setting.showLeftHandFingering"
                    />
                </div>
            </div>

            <div class="setting-row" v-if='setting.fingeringMode !== "hidden"'>
                <label for="showRightHandFingering" class="setting-label">Right-Hand Fingerings (p i m a)</label>
                <div class="form-check form-switch setting-switch">
                    <input
                        id="showRightHandFingering"
                        class="form-check-input"
                        type="checkbox"
                        role="switch"
                        v-model="setting.showRightHandFingering"
                    />
                </div>
            </div>

            <div class="setting-row">
                <label for="fullContrastVoices" class="setting-label">Full-Contrast Voices</label>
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
                <label for="showKeySignature" class="setting-label">Show Key Signature</label>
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

        <section class="settings-card">
            <div class="card-section-header">Playback &amp; Sync</div>

            <div class="setting-row">
                <label for="preferredInstrument" class="setting-label">Preferred Instrument</label>
                <select id="preferredInstrument" class="form-select setting-control" v-model="setting.preferredInstrument">
                    <option value="none">None</option>
                    <option value="bass">Bass</option>
                    <option value="guitar">Guitar</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="scrollMode" class="setting-label">Auto-Scroll</label>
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
                <label for="cursor" class="setting-label">Cursor Style</label>
                <select id="cursor" class="form-select setting-control" v-model="setting.cursor">
                    <option value="invisible">No Cursor</option>
                    <option value="animated">Cursor (Smooth)</option>
                    <option value="instant">Cursor (Instant)</option>
                    <option value="bar">Bar</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="noteColor" class="setting-label">Tab Number Color</label>
                <select id="noteColor" class="form-select setting-control" v-model="setting.noteColor">
                    <option value="none">No Color</option>
                    <option value="rocksmith">Rocksmith 2014</option>
                    <option value="louis-bass-v">Louis' 5-string Bass</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="showSyncOffset" class="setting-label">Show Sync Offset in Tab View</label>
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
                <label for="toolbarAutoHide" class="setting-label">Auto-hide Bottom Bar</label>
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

        <section class="settings-card">
            <div class="card-section-header">Library &amp; Sync</div>

            <div class="setting-row">
                <label for="groupByArtist" class="setting-label">Group Tabs by Artist</label>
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

            <div class="setting-actions">
                <button type="button" class="btn btn-secondary btn-sm" :disabled="isProcessing" @click.prevent="loadFromServer">
                    Load from Server
                </button>
                <button type="button" class="btn btn-primary btn-sm" :disabled="isProcessing" @click.prevent="saveToServer">
                    Save to Server
                </button>
                <button type="button" class="btn btn-outline-danger btn-sm ms-auto" :disabled="isProcessing" @click.prevent="resetToDefault">
                    Reset Local
                </button>
            </div>
        </section>
    </div>
</template>

<style scoped lang="scss">
.settings-page {
    max-width: 680px;
    width: 100%;
    margin: 0 auto;
    padding: 18px 16px 36px;
}

.page-title {
    margin: 0 0 14px;
    font-size: 1.15rem;
    font-weight: 600;
    color: var(--text-primary);
}

.settings-card {
    background-color: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    margin-bottom: 14px;
    overflow: hidden;
}

.card-section-header {
    padding: 8px 14px;
    background-color: var(--bg-elevated);
    border-bottom: 1px solid var(--border-subtle);
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--text-secondary);
}

.setting-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--border-subtle);

    &:last-child {
        border-bottom: none;
    }
}

.setting-label {
    font-size: 0.84rem;
    font-weight: 450;
    color: var(--text-primary);
    margin: 0;
    cursor: pointer;
}

.setting-control {
    width: 190px;
    flex-shrink: 0;
    font-size: 0.82rem;
    padding: 0.28rem 0.55rem;
}

.setting-switch {
    margin: 0;
    padding: 0;

    .form-check-input {
        width: 2.2rem;
        height: 1.15rem;
        margin: 0;
        cursor: pointer;
    }
}

.setting-actions {
    padding: 10px 14px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
}
</style>
