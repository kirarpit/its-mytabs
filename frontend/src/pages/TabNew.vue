<script>
import { defineComponent } from "vue";
import Vue3Dropzone from "@jaxtheprime/vue3-dropzone";
import "@jaxtheprime/vue3-dropzone/dist/style.css";
import { notify } from "@kyvg/vue3-notification";
import { baseURL } from "../app.js";
import { getAuthStatus } from "../auth-client.js";
import {
    supportedFormatList,
    supportedImportSheetFormatList,
} from "../../../backend/common.js";

const alphaTab = await import("@coderline/alphatab");

const PIPELINE_STEPS = [
    { idx: 1, label: "Prepare" },
    { idx: 2, label: "Read Notes" },
    { idx: 3, label: "Verify" },
    { idx: 4, label: "Ready" },
];

export default defineComponent({
    components: { Vue3Dropzone },
    data() {
        return {
            files: [],
            dropzoneKey: 0,
            folder: "",
            notes: "",
            showOptions: false,
            autoOpenWhenReady: true,
            existingFolders: [],
            authRole: null,
            isUploading: false,
            importJobs: [],
            trackedJobIds: new Set(),
            pollTimer: null,
            clockTimer: null,
            nowMs: Date.now(),
            pipelineSteps: PIPELINE_STEPS,
        };
    },
    computed: {
        hasSheetFilesSelected() {
            return this.files.some((f) => {
                const name = f?.file?.name || f?.name || "";
                const ext = name.split(".").pop()?.toLowerCase() || "";
                return supportedImportSheetFormatList.includes(ext);
            });
        },
        hasActiveJobs() {
            return this.importJobs.some((j) => j.status === "queued" || j.status === "processing");
        },
    },
    async mounted() {
        const status = await getAuthStatus();
        if (!status.loggedIn) {
            this.$router.push("/login");
            return;
        }
        this.authRole = status.role;

        try {
            const res = await fetch(baseURL + "/api/tabs", { credentials: "include" });
            if (res.ok) {
                const data = await res.json();
                const folders = new Set(
                    (data.tabs || []).map((t) => (t.folder || "").trim()).filter(Boolean),
                );
                this.existingFolders = Array.from(folders).sort((a, b) => b.localeCompare(a));
            }
        } catch {
            // ignore
        }

        await this.fetchImportJobs(false);
        this.ensureTimers();
    },
    beforeUnmount() {
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
        if (this.clockTimer) {
            clearInterval(this.clockTimer);
            this.clockTimer = null;
        }
    },
    methods: {
        jobProgress(job) {
            if (job.status === "done") return 100;
            if (job.status === "error") return 100;
            if (typeof job.progress === "number" && job.progress > 0) {
                return Math.min(96, job.progress);
            }
            if (job.status === "queued") return 8;
            // Smooth fallback estimate based on elapsed seconds
            const sec = Math.max(0, (this.nowMs - new Date(job.createdAt).getTime()) / 1000);
            return Math.min(90, Math.round(15 + (sec / 90) * 70));
        },

        jobStep(job) {
            if (job.status === "done") return 4;
            if (typeof job.step === "number" && job.step > 0) return job.step;
            return job.status === "processing" ? 2 : 1;
        },

        formatElapsed(job) {
            if (!job.createdAt) return "";
            const end = (job.status === "done" || job.status === "error") && job.updatedAt
                ? new Date(job.updatedAt).getTime()
                : this.nowMs;
            const sec = Math.max(0, Math.floor((end - new Date(job.createdAt).getTime()) / 1000));
            const m = Math.floor(sec / 60);
            const s = sec % 60;
            return `${m}:${String(s).padStart(2, "0")}`;
        },

        async fetchImportJobs(allowAutoOpen = true) {
            try {
                const res = await fetch(baseURL + "/api/import-jobs", { credentials: "include" });
                if (!res.ok) return;
                const data = await res.json();
                if (!data.ok || !Array.isArray(data.jobs)) return;

                const prevById = new Map(this.importJobs.map((j) => [j.id, j]));
                this.importJobs = data.jobs;

                if (allowAutoOpen && this.autoOpenWhenReady) {
                    for (const job of this.importJobs) {
                        const prev = prevById.get(job.id);
                        const wasActive = prev && (prev.status === "queued" || prev.status === "processing");
                        const tracked = this.trackedJobIds.has(job.id);
                        if (job.status === "done" && job.tabId && (wasActive || tracked)) {
                            this.trackedJobIds.delete(job.id);
                            notify({
                                text: `"${job.tabTitle || job.originalFilename}" is ready!`,
                                type: "success",
                            });
                            this.$router.push(`/tab/${job.tabId}`);
                            return;
                        }
                    }
                }
            } catch {
                // ignore transient polling errors
            }
        },

        ensureTimers() {
            if (this.hasActiveJobs) {
                if (!this.pollTimer) {
                    this.pollTimer = setInterval(async () => {
                        await this.fetchImportJobs(true);
                        if (!this.hasActiveJobs) {
                            this.stopTimers();
                        }
                    }, 2000);
                }
                if (!this.clockTimer) {
                    this.clockTimer = setInterval(() => {
                        this.nowMs = Date.now();
                    }, 1000);
                }
            } else {
                this.stopTimers();
            }
        },

        stopTimers() {
            if (this.pollTimer) {
                clearInterval(this.pollTimer);
                this.pollTimer = null;
            }
            if (this.clockTimer) {
                clearInterval(this.clockTimer);
                this.clockTimer = null;
            }
        },

        async dismissJob(jobId) {
            try {
                const res = await fetch(baseURL + `/api/import-jobs/${encodeURIComponent(jobId)}`, {
                    method: "DELETE",
                    credentials: "include",
                });
                if (res.ok) {
                    this.importJobs = this.importJobs.filter((j) => j.id !== jobId);
                    this.trackedJobIds.delete(jobId);
                }
            } catch {
                // ignore
            }
        },

        async upload() {
            if (this.files.length === 0) {
                notify({ text: "Please select a score to upload", type: "error" });
                return;
            }

            this.isUploading = true;
            let queuedSheetCount = 0;

            const uploadPromises = this.files.map(async (f) => {
                try {
                    const file = f.file;
                    const ext = (file.name.split(".").pop() || "").toLowerCase();

                    if (supportedImportSheetFormatList.includes(ext)) {
                        const formData = new FormData();
                        formData.append("file", file);
                        if (this.folder.trim()) {
                            formData.append("folder", this.folder.trim());
                        }
                        if (this.notes.trim()) {
                            formData.append("notes", this.notes.trim());
                        }

                        const res = await fetch(baseURL + "/api/import-sheet", {
                            method: "POST",
                            credentials: "include",
                            body: formData,
                        });

                        const respData = await res.json();
                        if (!res.ok || !respData.ok) {
                            throw new Error(respData.msg || "Upload failed");
                        }

                        queuedSheetCount++;
                        if (respData.job?.id) {
                            this.trackedJobIds.add(respData.job.id);
                        }
                        return { type: "sheet", job: respData.job };
                    }

                    if (!supportedFormatList.includes(ext)) {
                        throw new Error(`Sorry, .${ext} files aren't supported yet — try a PDF, photo, or tab file.`);
                    }

                    // Instant digital score upload
                    const data = await file.arrayBuffer();
                    const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(
                        new Uint8Array(data),
                        new alphaTab.Settings(),
                    );

                    const formData = new FormData();
                    formData.append("file", file);
                    formData.append("title", score.title || file.name.replace(/\.[^.]+$/, ""));
                    formData.append("artist", score.artist || "");
                    if (this.folder.trim()) {
                        formData.append("folder", this.folder.trim());
                    }

                    const res = await fetch(baseURL + "/api/new-tab", {
                        method: "POST",
                        credentials: "include",
                        body: formData,
                    });

                    if (!res.ok) {
                        const errorData = await res.json();
                        throw new Error(errorData.msg || "Upload failed");
                    }

                    const respData = await res.json();
                    notify({
                        text: `Added: ${score.artist ? score.artist + " - " : ""}${score.title || file.name}`,
                        type: "success",
                    });
                    return { type: "tab", id: respData.id };
                } catch (err) {
                    notify({ text: `Could not add ${f.file?.name || f.name}: ${err.message}`, type: "error" });
                    return null;
                }
            });

            const results = await Promise.all(uploadPromises);
            const firstTab = results.find((r) => r && r.type === "tab" && r.id);

            if (queuedSheetCount > 0) {
                this.files = [];
                this.dropzoneKey++;
                this.notes = "";
                this.nowMs = Date.now();
                await this.fetchImportJobs(false);
                this.ensureTimers();
            } else if (firstTab) {
                this.$router.push(`/tab/${firstTab.id}`);
            }

            this.isUploading = false;
        },

        dropzoneError(err) {
            console.log(err);
            notify({ text: err.type || "Dropzone error", type: "error" });
        },

        async createEmpty(type) {
            this.isUploading = true;
            try {
                const res = await fetch(baseURL + `/api/new-tab/template/${type}`, {
                    method: "POST",
                    credentials: "include",
                });

                if (!res.ok) {
                    const err = await res.json().catch(() => ({}));
                    throw new Error(err.msg || "Failed to create tab from template");
                }

                const data = await res.json();
                notify({ text: `Created ${type} tab`, type: "success" });
                if (data.id) {
                    this.$router.push(`/tab/${data.id}`);
                }
            } catch (e) {
                notify({ text: e.message || "Unknown error", type: "error" });
            } finally {
                this.isUploading = false;
            }
        },
    },
});
</script>

<template>
    <div class="tab-new-page">
        <div class="page-header">
            <h1 class="page-title">Add a Score</h1>
            <p class="page-subtitle">
                Drop any sheet music, photo, PDF, or tab file — everything is handled automatically.
            </p>
        </div>

        <!-- Live Sheet Music Conversion Queue (shown prominently at top when active/recent) -->
        <section class="surface-card jobs-card" v-if="importJobs.length > 0">
            <div class="jobs-header">
                <h2 class="section-title mb-0">
                    {{ hasActiveJobs ? "Converting Your Score" : "Recent Uploads" }}
                </h2>
                <label class="auto-open-toggle" v-if="hasActiveJobs">
                    <input type="checkbox" v-model="autoOpenWhenReady" />
                    <span>Open automatically when ready</span>
                </label>
            </div>

            <div class="jobs-list">
                <div v-for="job in importJobs" :key="job.id" class="job-card" :class="`job-${job.status}`">
                    <div class="job-top-row">
                        <div class="job-title-row">
                            <span class="job-status-dot" :class="`dot-${job.status}`" />
                            <span class="job-name">
                                {{ job.tabTitle || job.titleHint || job.originalFilename }}
                            </span>
                            <span class="job-badge" :class="`badge-${job.status}`">
                                {{
                                    job.status === "queued"
                                        ? "Queued"
                                        : job.status === "processing"
                                        ? `${jobProgress(job)}%`
                                        : job.status === "done"
                                        ? "Ready"
                                        : "Failed"
                                }}
                            </span>
                        </div>

                        <div class="job-actions">
                            <span class="job-timer" v-if='job.status === "queued" || job.status === "processing"'>
                                {{ formatElapsed(job) }}
                            </span>
                            <router-link
                                v-if='job.status === "done" && job.tabId'
                                :to="`/tab/${job.tabId}`"
                                class="btn btn-sm btn-primary"
                            >
                                Open Score
                            </router-link>
                            <button
                                v-if='job.status === "done" || job.status === "error" || job.status === "queued"'
                                type="button"
                                class="btn btn-sm btn-outline-secondary job-dismiss"
                                @click="dismissJob(job.id)"
                                title="Dismiss"
                            >
                                <font-awesome-icon icon="xmark" />
                            </button>
                        </div>
                    </div>

                    <!-- Progress bar + step tracker for active jobs -->
                    <template v-if='job.status === "queued" || job.status === "processing"'>
                        <div class="progress-track">
                            <div
                                class="progress-fill"
                                :class="{ animated: job.status === 'processing' }"
                                :style="{ width: jobProgress(job) + '%' }"
                            />
                        </div>

                        <div class="pipeline-steps">
                            <span
                                v-for="s in pipelineSteps"
                                :key="s.idx"
                                class="pipeline-step"
                                :class="{
                                    done: jobStep(job) > s.idx,
                                    active: jobStep(job) === s.idx,
                                }"
                            >
                                {{ s.label }}
                            </span>
                        </div>
                    </template>

                    <div class="job-stage">
                        {{ job.error || job.stage }}
                    </div>
                </div>
            </div>
        </section>

        <section class="surface-card upload-card">
            <Vue3Dropzone
                :key="dropzoneKey"
                v-model="files"
                :maxFileSize="500"
                :multiple="true"
                :maxFiles="10"
                @error="dropzoneError"
            >
                <template #title>Drop any score here</template>
                <template #description>
                    PDF, photo, or tab file — click to browse or drag and drop
                </template>
            </Vue3Dropzone>

            <div class="sheet-hint-text mt-2" v-if="hasSheetFilesSelected">
                PDFs and photos are converted into playable scores automatically (~1–2 minutes). You can browse other scores while it runs.
            </div>

            <button
                type="button"
                @click="upload"
                class="btn btn-primary w-100 mt-3 upload-btn"
                :disabled="isUploading || files.length === 0"
            >
                <font-awesome-icon :icon='["fas", "cloud-arrow-up"]' class="me-2" />
                {{ isUploading ? "Uploading..." : "Add Score" }}
            </button>

            <div class="options-toggle-row">
                <button
                    type="button"
                    class="options-toggle-btn"
                    @click="showOptions = !showOptions"
                >
                    {{ showOptions ? "Hide optional details" : "Add folder or page note (optional)" }}
                </button>
            </div>

            <div class="optional-fields" v-if="showOptions">
                <div class="mt-2">
                    <label for="newTabFolder" class="form-label">Folder (optional)</label>
                    <input
                        type="text"
                        class="form-control"
                        id="newTabFolder"
                        list="newTabFoldersList"
                        v-model="folder"
                        placeholder="e.g. Etudes, Beginner Pieces, or leave blank"
                    />
                    <datalist id="newTabFoldersList">
                        <option v-for="f in existingFolders" :key="f" :value="f" />
                    </datalist>
                </div>

                <div class="mt-3">
                    <label for="sheetNotes" class="form-label">Note or page hint (optional)</label>
                    <input
                        type="text"
                        class="form-control"
                        id="sheetNotes"
                        v-model="notes"
                        placeholder='e.g. "Page 2 only" or piece title'
                    />
                </div>
            </div>

            <div class="templates-bar" v-if='authRole === "owner"'>
                <span class="templates-label">Or start blank:</span>
                <div class="template-actions">
                    <button
                        type="button"
                        class="btn btn-sm btn-secondary"
                        :disabled="isUploading"
                        @click.prevent='createEmpty("bass")'
                    >
                        <font-awesome-icon :icon='["fas", "plus"]' class="me-1" />
                        Empty Bass Tab
                    </button>
                    <button
                        type="button"
                        class="btn btn-sm btn-secondary"
                        :disabled="isUploading"
                        @click.prevent='createEmpty("guitar")'
                    >
                        <font-awesome-icon :icon='["fas", "plus"]' class="me-1" />
                        Empty Guitar Tab
                    </button>
                </div>
            </div>
        </section>

        <section class="surface-card resources-card" v-if='authRole === "owner"'>
            <h2 class="section-title">Free Tab Resources</h2>
            <div class="resources-grid">
                <a href="https://www.ultimate-guitar.com/" target="_blank" rel="noopener" class="resource-item">
                    <span class="resource-name">Ultimate Guitar</span>
                    <span class="resource-desc">Free tabs in *.gp format</span>
                </a>
                <a href="https://www.911tabs.com/" target="_blank" rel="noopener" class="resource-item">
                    <span class="resource-name">911Tabs</span>
                    <span class="resource-desc">Search engine for guitar &amp; bass tabs</span>
                </a>
                <a
                    href="https://musescore.com/sheetmusic?instrument=72%2C73&recording_type=free-download"
                    target="_blank"
                    rel="noopener"
                    class="resource-item"
                >
                    <span class="resource-name">MuseScore</span>
                    <span class="resource-desc">Free downloadable MusicXML scores</span>
                </a>
                <a href="https://gprotab.net/" target="_blank" rel="noopener" class="resource-item">
                    <span class="resource-name">GProTab</span>
                    <span class="resource-desc">Free Guitar Pro tabs in *.gp format</span>
                </a>
            </div>
        </section>
    </div>
</template>

<style scoped lang="scss">
.tab-new-page {
    max-width: 720px;
    margin: 0 auto;
    padding: 28px 20px 48px;
}

.page-header {
    margin-bottom: 22px;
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
    font-size: 0.9rem;
    color: var(--text-muted);
}

.upload-card {
    padding: 22px;
    margin-bottom: 20px;
}

.sheet-hint-text {
    font-size: 0.8rem;
    color: var(--text-muted);
}

.upload-btn {
    height: 44px;
    font-size: 0.94rem;
    font-weight: 600;
}

.options-toggle-row {
    margin-top: 12px;
    text-align: center;
}

.options-toggle-btn {
    background: none;
    border: none;
    padding: 4px 8px;
    font-size: 0.8rem;
    color: var(--text-muted);
    cursor: pointer;

    &:hover {
        color: var(--text-primary);
        text-decoration: underline;
    }
}

.optional-fields {
    margin-top: 10px;
    padding-top: 12px;
    border-top: 1px solid var(--border-subtle);
}

.templates-bar {
    margin-top: 18px;
    padding-top: 16px;
    border-top: 1px solid var(--border-subtle);
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
}

.templates-label {
    font-size: 0.82rem;
    color: var(--text-muted);
}

.template-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
}

.jobs-card {
    padding: 18px 22px;
    margin-bottom: 20px;
}

.jobs-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    margin-bottom: 12px;
}

.auto-open-toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.78rem;
    color: var(--text-secondary);
    cursor: pointer;
    user-select: none;

    input {
        margin: 0;
        cursor: pointer;
    }
}

.jobs-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.job-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 14px;
    border-radius: var(--radius-md);
    background-color: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
}

.job-top-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
}

.job-title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: 1;
}

.job-status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;

    &.dot-queued {
        background-color: #f59e0b;
    }

    &.dot-processing {
        background-color: #3b82f6;
        animation: pulse-dot 1.2s ease-in-out infinite;
    }

    &.dot-done {
        background-color: #10b981;
    }

    &.dot-error {
        background-color: #ef4444;
    }
}

@keyframes pulse-dot {
    0%, 100% {
        opacity: 1;
    }
    50% {
        opacity: 0.35;
    }
}

.job-name {
    font-size: 0.88rem;
    font-weight: 600;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.job-badge {
    font-size: 0.7rem;
    font-weight: 600;
    padding: 1px 7px;
    border-radius: 999px;
    flex-shrink: 0;

    &.badge-queued {
        background-color: rgba(245, 158, 11, 0.16);
        color: #f59e0b;
    }

    &.badge-processing {
        background-color: rgba(59, 130, 246, 0.16);
        color: #60a5fa;
    }

    &.badge-done {
        background-color: rgba(16, 185, 129, 0.16);
        color: #34d399;
    }

    &.badge-error {
        background-color: rgba(239, 68, 68, 0.16);
        color: #f87171;
    }
}

.job-timer {
    font-size: 0.78rem;
    font-variant-numeric: tabular-nums;
    color: var(--text-muted);
}

.progress-track {
    width: 100%;
    height: 6px;
    border-radius: 999px;
    background-color: var(--bg-surface);
    overflow: hidden;
}

.progress-fill {
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, #3b82f6, #60a5fa);
    transition: width 0.5s ease;

    &.animated {
        background: linear-gradient(90deg, #3b82f6 0%, #60a5fa 50%, #3b82f6 100%);
        background-size: 200% 100%;
        animation: shimmer-bar 1.8s linear infinite;
    }
}

@keyframes shimmer-bar {
    0% {
        background-position: 200% 0;
    }
    100% {
        background-position: -200% 0;
    }
}

.pipeline-steps {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
}

.pipeline-step {
    font-size: 0.72rem;
    color: var(--text-muted);
    opacity: 0.55;

    &.done {
        color: #34d399;
        opacity: 0.9;
    }

    &.active {
        color: #60a5fa;
        font-weight: 600;
        opacity: 1;
    }
}

.job-stage {
    font-size: 0.78rem;
    color: var(--text-muted);
}

.job-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
}

.job-dismiss {
    padding: 2px 8px;
}

.resources-card {
    padding: 20px 22px;
}

.section-title {
    margin: 0 0 14px;
    font-size: 0.9rem;
    font-weight: 650;
    color: var(--text-secondary);
}

.resources-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
}

.resource-item {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 12px 14px;
    border-radius: var(--radius-md);
    background-color: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    transition: border-color 0.15s ease, background-color 0.15s ease;

    &:hover {
        border-color: var(--border-strong);
        background-color: var(--bg-hover);
    }

    .resource-name {
        font-size: 0.88rem;
        font-weight: 600;
        color: var(--text-primary);
    }

    .resource-desc {
        font-size: 0.78rem;
        color: var(--text-muted);
    }
}

@media (max-width: 600px) {
    .resources-grid {
        grid-template-columns: 1fr;
    }
}
</style>

<style lang="scss">
.img-details {
    opacity: 1 !important;
    visibility: visible !important;
}
</style>
