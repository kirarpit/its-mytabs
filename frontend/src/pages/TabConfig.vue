<script>
import { defineComponent } from "vue";
import { baseURL, checkFetch, convertAlphaTexSyncPoint, generalError } from "../app.js";
import { notify } from "@kyvg/vue3-notification";
import Vue3Dropzone from "@jaxtheprime/vue3-dropzone";
import { supportedAudioFormatCommaString, supportedFormatCommaString } from "../../../backend/common.js";
import SyncOptions from "../components/SyncOptions.vue";
import { FontAwesomeIcon } from "../icon.ts";

const alphaTab = await import("@coderline/alphatab");

export default defineComponent({
    components: { SyncOptions, Vue3Dropzone, FontAwesomeIcon },
    data() {
        return {
            tabID: -1,
            tab: {},
            existingFolders: [],
            page: "",
            youtubeURL: "",
            youtubeList: [],
            audioList: [],
            // isLocalIP: false,
            supportedFormatCommaString,
            supportedAudioFormatCommaString,
            filePath: "",
            tabFiles: [],
            audioFiles: [],
            isLoading: true,
            isUploading: false,
            showOpenButtons: false,
            separateBusy: false,
            separateJob: null,
            separatePollTimer: null,
        };
    },
    async mounted() {
        this.tabID = this.$route.params.id;
        this.page = this.$route.path.split("/").pop();

        try {
            await this.load();
        } catch (e) {
            generalError(e);
        }

        // Resume polling if a separation job is already running (e.g. page reload)
        try {
            const status = await this.getSeparateStatus();
            if (status.busy) {
                this.startSeparatePolling();
            }
        } catch (e) {
            // Ignore, the user can still press the button
        }

        //this.isLocalIP = !!isPrivateIP(window.location.hostname);
    },
    beforeUnmount() {
        this.stopSeparatePolling();
    },
    methods: {
        async load() {
            this.isLoading = true;
            try {
                const res = await fetch(baseURL + `/api/tab/${this.tabID}`, {
                    credentials: "include",
                });
                await checkFetch(res);
                const data = await res.json();
                this.tab = data.tab;
                if (this.tab.folder === undefined) this.tab.folder = "";
                this.youtubeList = data.youtubeList;
                this.audioList = data.audioList;
                this.filePath = data.filePath;
                this.showOpenButtons = data.showOpenButtons;
                try {
                    const listRes = await fetch(baseURL + "/api/tabs", { credentials: "include" });
                    if (listRes.ok) {
                        const listData = await listRes.json();
                        const folders = new Set(
                            (listData.tabs || []).map((t) => (t.folder || "").trim()).filter(Boolean),
                        );
                        this.existingFolders = Array.from(folders).sort((a, b) => b.localeCompare(a));
                    }
                } catch {
                    // ignore
                }
            } finally {
                this.isLoading = false;
            }
        },

        async submitInfo() {
            try {
                const tabID = this.$route.params.id;
                const res = await fetch(baseURL + `/api/tab/${tabID}`, {
                    method: "POST",
                    credentials: "include",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                        title: this.tab.title,
                        artist: this.tab.artist,
                        folder: (this.tab.folder || "").trim(),
                        public: this.tab.public,
                    }),
                });

                await checkFetch(res);

                notify({
                    text: "Tab info updated successfully",
                    type: "success",
                });
            } catch (e) {
                generalError(e);
            }
        },
        async addYoutube() {
            try {
                // Validate URL
                const url = this.youtubeURL;

                const obj = new URL(url);

                if (obj.hostname !== "www.youtube.com" && obj.hostname !== "music.youtube.com") {
                    throw new Error("Invalid YouTube URL");
                }

                // Get ?v
                const videoID = obj.searchParams.get("v");
                if (!videoID) {
                    throw new Error("Invalid YouTube URL, no ?v= params?");
                }

                // Send to api (/tab/:id/youtube)
                const tabID = this.tab.id;

                const res = await fetch(baseURL + `/api/tab/${tabID}/youtube`, {
                    method: "POST",
                    credentials: "include",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                        videoID,
                    }),
                });

                await checkFetch(res);
                this.youtubeURL = "";

                await this.load();
            } catch (e) {
                generalError(e);
            }
        },

        async saveYoutube(video) {
            let res;
            try {
                const tabID = this.tab.id;
                res = await fetch(baseURL + `/api/tab/${tabID}/youtube/${video.videoID}`, {
                    method: "POST",
                    credentials: "include",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                        syncMethod: video.syncMethod,
                        simpleSync: video.simpleSync,
                        advancedSync: video.advancedSync,
                    }),
                });

                await checkFetch(res);

                notify({
                    text: "YouTube video updated successfully",
                    type: "success",
                });
            } catch (e) {
                generalError(e);
            }
        },

        async removeYoutube(video) {
            try {
                if (!confirm("Are you sure you want to remove this YouTube video?")) {
                    return;
                }

                const tabID = this.tab.id;

                const res = await fetch(baseURL + `/api/tab/${tabID}/youtube/${video.videoID}`, {
                    method: "DELETE",
                    credentials: "include",
                });

                await checkFetch(res);

                notify({
                    text: "YouTube video removed successfully",
                    type: "success",
                });

                await this.load();
            } catch (e) {
                generalError(e);
            }
        },

        async uploadTab() {
            this.isUploading = true;
            try {
                if (this.tabFiles.length === 0) {
                    throw new Error("Please select a file to upload");
                }

                const file = this.tabFiles[0].file;

                // Try to parse the file with AlphaTab to ensure it's valid
                const data = await file.arrayBuffer();

                const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(
                    new Uint8Array(data),
                    new alphaTab.Settings(),
                );

                const formData = new FormData();
                formData.append("file", file);

                const response = await fetch(baseURL + `/api/tab/${this.tabID}/replace`, {
                    method: "POST",
                    credentials: "include",
                    body: formData,
                });

                await checkFetch(response);
                notify({
                    text: "Tab file uploaded and replaced successfully",
                    type: "success",
                });
                this.$router.push(`/tab/${this.tabID}`);
            } catch (error) {
                notify({
                    text: error.message,
                    type: "error",
                });
            } finally {
                this.isUploading = false;
            }
        },

        async uploadAudio() {
            this.isUploading = true;
            try {
                if (this.audioFiles.length === 0) {
                    throw new Error("Please select a file to upload");
                }

                const file = this.audioFiles[0].file;
                const formData = new FormData();
                formData.append("file", file);

                const response = await fetch(baseURL + `/api/tab/${this.tabID}/audio`, {
                    method: "POST",
                    credentials: "include",
                    body: formData,
                });

                await checkFetch(response);
                notify({
                    text: "Upload audio successfully",
                    type: "success",
                });
                this.$refs.audioDropzone.clearFiles();
                await this.load();
            } catch (error) {
                notify({
                    text: error.message,
                    type: "error",
                });
            } finally {
                this.isUploading = false;
            }
        },

        async saveAudio(audio) {
            let res;
            try {
                const tabID = this.tab.id;
                const encoded = encodeURIComponent(audio.filename);
                res = await fetch(baseURL + `/api/tab/${tabID}/audio/${encoded}`, {
                    method: "POST",
                    credentials: "include",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                        syncMethod: audio.syncMethod,
                        simpleSync: audio.simpleSync,
                        advancedSync: audio.advancedSync,
                    }),
                });

                await checkFetch(res);

                notify({
                    text: "Updated successfully",
                    type: "success",
                });
            } catch (e) {
                generalError(e);
            }
        },

        async removeAudio(audio) {
            try {
                if (!confirm("Are you sure you want to remove this audio file?")) {
                    return;
                }

                const tabID = this.tab.id;
                const encoded = encodeURIComponent(audio.filename);

                const res = await fetch(baseURL + `/api/tab/${tabID}/audio/${encoded}`, {
                    method: "DELETE",
                    credentials: "include",
                });

                await checkFetch(res);

                notify({
                    text: "The audio file has been removed successfully",
                    type: "success",
                });

                await this.load();
            } catch (e) {
                generalError(e);
            }
        },

        async getSeparateStatus() {
            const res = await fetch(baseURL + "/api/separate/status", {
                credentials: "include",
            });
            await checkFetch(res);
            return await res.json();
        },

        /**
         * Whether the filename is already a separated stem (e.g. song_bass.ogg)
         * or a muted mix (e.g. song_muted-bass.ogg). Those are outputs of the
         * separation feature and cannot be separated again.
         */
        isSeparatedStem(filename) {
            return /_(bass|guitar|drums|muted-(bass|guitar|drums))(\.[^.]+)?$/.test(filename);
        },

        async separateAudio(audio) {
            await this.startSeparationJob(
                audio,
                "Separate this audio into bass, drums and guitar tracks?",
                "separate",
                {},
            );
        },

        async muteAudio(audio, stem) {
            await this.startSeparationJob(
                audio,
                `Mute the ${stem} track? This creates a new audio file without it.`,
                "mute",
                { stem },
            );
        },

        /**
         * Common flow for starting a separation (or mute) job: confirm, check
         * the server is not busy, ask for the AI model download consent, then
         * POST to the matching endpoint and begin polling.
         */
        async startSeparationJob(audio, confirmText, operation, extraBody) {
            if (this.separateBusy) {
                return;
            }

            const confirmed = confirm(
                confirmText + "\n\nThis may take a few minutes and will use high CPU/RAM while running.",
            );
            if (!confirmed) {
                return;
            }

            let status;
            try {
                status = await this.getSeparateStatus();
            } catch (e) {
                generalError(e);
                return;
            }

            if (status.busy) {
                notify({
                    text: "Another separation task is already in progress. Please wait for it to finish.",
                    type: "error",
                });
                return;
            }

            let downloadModel = false;
            const missing = [];
            if (!status.modelInstalled) {
                missing.push("- htdemucs_6s_fp16weights.onnx (~136 MB)");
            }
            if (!status.ortInstalled) {
                missing.push("- onnxruntime-node v1.27.0 (~96 MB)");
            }
            if (missing.length > 0) {
                const agree = confirm(
                    "The AI model / runtime is not downloaded yet.\n\n" +
                        "Files to download:\n" +
                        missing.join("\n") +
                        "\n\nDownload them now?",
                );
                if (!agree) {
                    return;
                }
                downloadModel = true;
            }

            try {
                const tabID = this.tab.id;
                const encoded = encodeURIComponent(audio.filename);
                const res = await fetch(baseURL + `/api/tab/${tabID}/audio/${encoded}/${operation}`, {
                    method: "POST",
                    credentials: "include",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({ downloadModel, ...extraBody }),
                });
                await checkFetch(res);
                this.startSeparatePolling();
            } catch (e) {
                generalError(e);
            }
        },

        startSeparatePolling() {
            this.separateBusy = true;
            this.separateJob = null;

            const poll = async () => {
                let status;
                try {
                    status = await this.getSeparateStatus();
                } catch (e) {
                    this.stopSeparatePolling();
                    generalError(e);
                    return;
                }
                this.separateJob = status.job;
                if (status.busy) {
                    return;
                }
                this.stopSeparatePolling();

                const job = status.job;
                if (job && job.phase === "done") {
                    const names = Object.values(job.result || {}).map((p) => p.split(/[\\/]/).pop());
                    const isMute = job.operation === "mute";
                    notify({
                        text: (isMute ? "Mute completed: " : "Separation completed: ") + names.join(", "),
                        type: "success",
                    });
                    await this.load();
                } else if (job && job.phase === "error") {
                    notify({
                        text: (job.operation === "mute" ? "Mute failed: " : "Separation failed: ") + (job.error || "Unknown error"),
                        type: "error",
                    });
                }
            };

            poll();
            this.separatePollTimer = setInterval(poll, 5000);
        },

        stopSeparatePolling() {
            if (this.separatePollTimer) {
                clearInterval(this.separatePollTimer);
                this.separatePollTimer = null;
            }
            this.separateBusy = false;
        },

        separatePhaseLabel() {
            if (!this.separateJob) {
                return "";
            }
            const isMute = this.separateJob.operation === "mute";
            switch (this.separateJob.phase) {
                case "download":
                    return "Downloading AI model";
                case "decode":
                    return "Decoding";
                case "separate":
                    return isMute ? `Muting ${this.separateJob.stem} track` : "Separating tracks";
                case "encode":
                    return "Encoding";
                case "done":
                    return "Done";
                case "error":
                    return "Failed";
                default:
                    return this.separateJob.phase;
            }
        },

        separatePercent() {
            const job = this.separateJob;
            if (!job) {
                return 100;
            }
            if (typeof job.overall === "number") {
                return Math.min(100, Math.max(0, Math.round(job.overall)));
            }
            if (job.total <= 0) {
                return 100;
            }
            return Math.min(100, Math.round((job.current / job.total) * 100));
        },

        formatEta(ms) {
            if (!ms || ms <= 0) {
                return "";
            }
            const totalSeconds = Math.round(ms / 1000);
            const minutes = Math.floor(totalSeconds / 60);
            const seconds = totalSeconds % 60;
            return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
        },

        dropzoneError(err) {
            console.log(err);
            let error = err.type;
            notify({
                text: error,
                type: "error",
            });
        },

        getAudioURL(tabID, filename) {
            return baseURL + `/api/tab/${tabID}/audio/${encodeURIComponent(filename)}`;
        },

        async openFolder() {
            try {
                const res = await fetch(baseURL + `/api/tab/${this.tabID}/open-folder`, {
                    method: "POST",
                    credentials: "include",
                });
                await checkFetch(res);
                notify({ text: "Opened folder in file manager", type: "success" });
            } catch (e) {
                notify({ text: e.message || e, type: "error" });
            }
        },

        async openExternal() {
            try {
                const res = await fetch(baseURL + `/api/tab/${this.tabID}/open-external`, {
                    method: "POST",
                    credentials: "include",
                });
                await checkFetch(res);
                notify({ text: "Opened with external application", type: "success" });
            } catch (e) {
                notify({ text: e.message || e, type: "error" });
            }
        },
    },
});
</script>

<template>
    <div class="tab-config-page" v-if="!isLoading">
        <!-- Top Header Bar -->
        <div class="config-header">
            <div class="config-header-left">
                <router-link :to="`/tab/${tab.id}`" class="btn btn-secondary btn-sm back-btn">
                    <font-awesome-icon :icon='["fas", "arrow-left"]' />
                    <span>Back to Tab</span>
                </router-link>
                <div class="config-title-wrap">
                    <h1 class="config-title">{{ tab.title || "Untitled" }}</h1>
                    <span v-if="tab.artist" class="config-artist">{{ tab.artist }}</span>
                </div>
            </div>

            <div class="config-header-actions" v-if="showOpenButtons">
                <button type="button" class="btn btn-secondary btn-sm" @click.prevent="openFolder">
                    <font-awesome-icon :icon='["fas", "folder"]' class="me-1" />
                    Open Folder
                </button>
                <button type="button" class="btn btn-secondary btn-sm" @click.prevent="openExternal">
                    <font-awesome-icon :icon='["fas", "file"]' class="me-1" />
                    Edit Externally...
                </button>
            </div>
        </div>

        <!-- Segmented Sub-Navigation -->
        <nav class="config-tabs" aria-label="Tab settings sections">
            <router-link :to="`/tab/${tab.id}/edit/info`" class="config-tab">Info</router-link>
            <router-link :to="`/tab/${tab.id}/edit/audio`" class="config-tab">YouTube &amp; Audio</router-link>
            <router-link :to="`/tab/${tab.id}/edit/tab-file`" class="config-tab">Tab File</router-link>
        </nav>

        <!-- Info Page -->
        <section v-if='this.page === "info"' class="surface-card config-card">
            <div class="card-header-block">
                <h2>Tab Information</h2>
                <p>Update the title, artist metadata, and sharing visibility.</p>
            </div>

            <form class="card-body-block">
                <div class="mb-3">
                    <label for="tabName" class="form-label">Name</label>
                    <input type="text" class="form-control" id="tabName" v-model="tab.title" />
                </div>

                <div class="mb-3">
                    <label for="tabArtist" class="form-label">Artist</label>
                    <input type="text" class="form-control" id="tabArtist" v-model="tab.artist" />
                </div>

                <div class="mb-3">
                    <label for="tabFolder" class="form-label">Folder</label>
                    <input
                        type="text"
                        class="form-control"
                        id="tabFolder"
                        list="existingFoldersList"
                        v-model="tab.folder"
                        placeholder="e.g. 2026-12-07 — Dec 7 (leave blank for Unfiled)"
                    />
                    <datalist id="existingFoldersList">
                        <option v-for="f in existingFolders" :key="f" :value="f" />
                    </datalist>
                </div>

                <div class="mb-4">
                    <label for="tabPublic" class="form-label">Visibility</label>
                    <select class="form-select" id="tabPublic" v-model="tab.public">
                        <option :value="false">Private</option>
                        <option :value="true">Public</option>
                    </select>
                </div>

                <button type="submit" class="btn btn-primary" @click.prevent="submitInfo()">Save Changes</button>
            </form>
        </section>

        <!-- Audio Page -->
        <div v-else-if='this.page === "audio"' class="config-stack">
            <!-- YouTube Section -->
            <section class="surface-card config-card">
                <div class="card-header-block">
                    <h2>YouTube Backing Tracks</h2>
                    <p>Attach a YouTube video and sync its playback timing with your score.</p>
                </div>

                <div class="card-body-block">
                    <div class="alert alert-info mb-3" role="alert">
                        Tip: YouTube embeds may not play on a private IP (such as 127.0.0.1). Use <strong>localhost</strong> or a hostname.
                    </div>

                    <div class="mb-4">
                        <label for="basic-url" class="form-label">YouTube URL</label>
                        <div class="input-group">
                            <input
                                type="text"
                                class="form-control"
                                id="basic-url"
                                placeholder="https://www.youtube.com/watch?v=..."
                                v-model="youtubeURL"
                            />
                            <button class="btn btn-primary" type="button" @click.prevent="addYoutube()">Add</button>
                        </div>
                    </div>

                    <div v-if="youtubeList.length > 0" class="media-list">
                        <div v-for="video in youtubeList" :key="video.id" class="media-item youtube-item">
                            <div class="media-preview">
                                <iframe
                                    width="320"
                                    height="180"
                                    :src="`https://www.youtube.com/embed/${video.videoID}`"
                                    title="YouTube video player"
                                    frameborder="0"
                                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                                    allowfullscreen
                                    class="yt-embed"
                                ></iframe>
                                <div class="media-caption">
                                    Video ID:
                                    <a :href="`https://www.youtube.com/watch?v=${video.videoID}`" target="_blank" rel="noopener">
                                        {{ video.videoID }}
                                    </a>
                                </div>
                            </div>

                            <div class="info">
                                <SyncOptions
                                    :syncMethod="video.syncMethod"
                                    :simpleSync="video.simpleSync"
                                    :advancedSync="video.advancedSync"
                                    @update:syncMethod="video.syncMethod = $event"
                                    @update:simpleSync="video.simpleSync = $event"
                                    @update:advancedSync="video.advancedSync = $event"
                                />

                                <div class="item-actions">
                                    <button type="button" class="btn btn-primary btn-sm" @click.prevent="saveYoutube(video)">Save Sync</button>
                                    <button type="button" class="btn btn-outline-danger btn-sm" @click="removeYoutube(video)">Remove</button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </section>

            <!-- Audio Files Section -->
            <section class="surface-card config-card">
                <div class="card-header-block">
                    <h2>Audio Files</h2>
                    <p>Upload local MP3, OGG, or FLAC tracks and optionally separate instrument stems.</p>
                </div>

                <div class="card-body-block">
                    <div v-if="audioList.length > 0" class="media-list mb-4">
                        <div v-for="audio in audioList" class="media-item audio-item" :key="audio.id">
                            <div class="media-preview">
                                <audio :src="getAudioURL(tabID, audio.filename)" controls class="audio-player"></audio>
                                <div class="media-caption">
                                    <a :href="getAudioURL(tabID, audio.filename)" target="_blank" rel="noopener">{{ audio.filename }}</a>
                                </div>
                            </div>

                            <div class="info">
                                <SyncOptions
                                    :syncMethod="audio.syncMethod"
                                    :simpleSync="audio.simpleSync"
                                    :advancedSync="audio.advancedSync"
                                    @update:syncMethod="audio.syncMethod = $event"
                                    @update:simpleSync="audio.simpleSync = $event"
                                    @update:advancedSync="audio.advancedSync = $event"
                                />

                                <div v-if="!isSeparatedStem(audio.filename)" class="stem-tools">
                                    <div class="stem-btn-row">
                                        <button
                                            type="button"
                                            class="btn btn-sm btn-outline-secondary"
                                            @click.prevent="separateAudio(audio)"
                                            :disabled="separateBusy"
                                        >
                                            Separate Bass/Drums/Guitar
                                        </button>
                                        <button
                                            type="button"
                                            class="btn btn-sm btn-outline-secondary"
                                            @click.prevent="muteAudio(audio, 'bass')"
                                            :disabled="separateBusy"
                                        >
                                            Mute Bass
                                        </button>
                                        <button
                                            type="button"
                                            class="btn btn-sm btn-outline-secondary"
                                            @click.prevent="muteAudio(audio, 'guitar')"
                                            :disabled="separateBusy"
                                        >
                                            Mute Guitar
                                        </button>
                                    </div>

                                    <div
                                        v-if="separateBusy && separateJob && separateJob.filename === audio.filename"
                                        class="mt-3 separate-progress"
                                    >
                                        <div class="progress-label mb-1">
                                            {{ separatePhaseLabel() }}<template v-if="typeof separateJob.overall === 'number'"> ({{ separatePercent() }}%)</template>
                                        </div>
                                        <div class="progress">
                                            <div
                                                class="progress-bar progress-bar-striped progress-bar-animated"
                                                :style="{ width: separatePercent() + '%' }"
                                            ></div>
                                        </div>
                                        <div class="text-muted small mt-1" v-if="separateJob.etaMs > 0">
                                            Estimated time remaining: {{ formatEta(separateJob.etaMs) }}
                                        </div>
                                    </div>
                                </div>

                                <div class="item-actions">
                                    <button type="button" class="btn btn-primary btn-sm" @click.prevent="saveAudio(audio)">Save Sync</button>
                                    <button type="button" class="btn btn-outline-danger btn-sm" @click="removeAudio(audio)">Remove</button>
                                </div>
                            </div>
                        </div>
                    </div>

                    <Vue3Dropzone
                        ref="audioDropzone"
                        v-model="audioFiles"
                        :maxFileSize="100"
                        @error="dropzoneError"
                    >
                        <template #placeholder-img>&nbsp;</template>
                        <template #title>Drop your audio file here</template>
                        <template #description>Formats: mp3, ogg, flac (flac will be converted to ogg)</template>
                    </Vue3Dropzone>

                    <button
                        type="button"
                        @click="uploadAudio"
                        class="btn btn-primary w-100 mt-3"
                        :disabled="isUploading"
                    >
                        <font-awesome-icon :icon='["fas", "cloud-arrow-up"]' class="me-2" />
                        {{ isUploading ? "Uploading..." : "Upload Audio" }}
                    </button>
                </div>
            </section>
        </div>

        <!-- Tab File Page -->
        <div v-else-if='this.page === "tab-file"' class="config-stack">
            <section class="surface-card config-card">
                <div class="card-header-block">
                    <h2>Method 1: Direct Edit</h2>
                    <p>If you have filesystem access, you can edit or replace the tab file directly at this path:</p>
                </div>
                <div class="card-body-block">
                    <code class="file-path-box">{{ filePath }}</code>
                </div>
            </section>

            <section class="surface-card config-card">
                <div class="card-header-block">
                    <h2>Method 2: Upload &amp; Replace</h2>
                    <p>Replace the existing score file while keeping all metadata, audio tracks, and sync points.</p>
                </div>
                <div class="card-body-block">
                    <Vue3Dropzone
                        v-model="tabFiles"
                        :maxFileSize="500"
                        @error="dropzoneError"
                    >
                        <template #title>Drop your replacement tab here</template>
                        <template #description>Supports {{ supportedFormatCommaString }}</template>
                    </Vue3Dropzone>

                    <button
                        type="button"
                        @click="uploadTab"
                        class="btn btn-primary w-100 mt-3"
                        :disabled="isUploading"
                    >
                        <font-awesome-icon :icon='["fas", "cloud-arrow-up"]' class="me-2" />
                        {{ isUploading ? "Uploading..." : "Upload &amp; Replace" }}
                    </button>
                </div>
            </section>
        </div>
    </div>
</template>

<style scoped lang="scss">
.tab-config-page {
    max-width: 920px;
    margin: 0 auto;
    padding: 24px 20px 48px;
}

.config-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 14px;
    margin-bottom: 18px;
}

.config-header-left {
    display: flex;
    align-items: center;
    gap: 14px;
    min-width: 0;
}

.back-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
}

.config-title-wrap {
    display: flex;
    flex-direction: column;
    min-width: 0;
}

.config-title {
    margin: 0;
    font-size: 1.25rem;
    font-weight: 650;
    letter-spacing: -0.02em;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.config-artist {
    font-size: 0.84rem;
    color: var(--text-muted);
}

.config-header-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
}

.config-tabs {
    display: inline-flex;
    padding: 4px;
    background-color: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    gap: 4px;
    margin-bottom: 20px;

    .config-tab {
        padding: 7px 14px;
        border-radius: var(--radius-sm);
        font-size: 0.86rem;
        font-weight: 500;
        color: var(--text-secondary);
        transition: background-color 0.15s ease, color 0.15s ease;

        &:hover {
            color: var(--text-primary);
            background-color: var(--bg-hover);
        }

        &.active {
            background-color: var(--btn-primary-bg);
            color: var(--btn-primary-text);
        }
    }
}

.config-stack {
    display: flex;
    flex-direction: column;
    gap: 20px;
}

.config-card {
    overflow: hidden;
}

.card-header-block {
    padding: 16px 20px;
    border-bottom: 1px solid var(--border-subtle);

    h2 {
        margin: 0 0 3px;
        font-size: 0.98rem;
        font-weight: 650;
        color: var(--text-primary);
    }

    p {
        margin: 0;
        font-size: 0.82rem;
        color: var(--text-muted);
    }
}

.card-body-block {
    padding: 20px;
}

.media-list {
    display: flex;
    flex-direction: column;
    gap: 16px;
}

.media-item {
    display: flex;
    gap: 20px;
    align-items: flex-start;
    padding: 16px;
    border-radius: var(--radius-md);
    background-color: var(--bg-elevated);
    border: 1px solid var(--border-subtle);

    .media-preview {
        flex-shrink: 0;
        width: 320px;
        max-width: 100%;
    }

    .yt-embed {
        width: 100%;
        border-radius: var(--radius-sm);
        display: block;
    }

    .audio-player {
        width: 100%;
        margin-bottom: 8px;
    }

    .media-caption {
        margin-top: 8px;
        font-size: 0.8rem;
        color: var(--text-muted);
        word-break: break-all;
    }

    .info {
        flex: 1;
        min-width: 0;
    }
}

.stem-tools {
    margin-bottom: 16px;
    padding-top: 12px;
    border-top: 1px solid var(--border-subtle);
}

.stem-btn-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.progress-label {
    font-size: 0.82rem;
    font-weight: 500;
    color: var(--text-secondary);
}

.item-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    padding-top: 12px;
    border-top: 1px solid var(--border-subtle);
}

.file-path-box {
    display: block;
    padding: 12px 14px;
    border-radius: var(--radius-sm);
    background-color: var(--bg-app);
    border: 1px solid var(--border-subtle);
    color: var(--text-primary);
    font-size: 0.84rem;
    word-break: break-all;
}

@media (max-width: 768px) {
    .media-item {
        flex-direction: column;

        .media-preview {
            width: 100%;
        }
    }
}
</style>
