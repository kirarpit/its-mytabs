<script>
import { defineComponent } from "vue";
import Vue3Dropzone from "@jaxtheprime/vue3-dropzone";
import "@jaxtheprime/vue3-dropzone/dist/style.css";
import { notify } from "@kyvg/vue3-notification";
import { baseURL } from "../app.js";
import { isLoggedIn } from "../auth-client.js";
import {
    supportedFormatCommaString,
    supportedFormatList,
    supportedImportSheetFormatCommaString,
    supportedImportSheetFormatList,
} from "../../../backend/common.js";

const alphaTab = await import("@coderline/alphatab");

export default defineComponent({
    components: { Vue3Dropzone },
    data() {
        return {
            files: [],
            folder: "",
            notes: "",
            existingFolders: [],
            supportedFormatCommaString,
            supportedImportSheetFormatCommaString,
            isUploading: false,
            importJobs: [],
            pollTimer: null,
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
        if (!(await isLoggedIn())) {
            this.$router.push("/login");
            return;
        }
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

        await this.fetchImportJobs();
        this.ensurePolling();
    },
    beforeUnmount() {
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
    },
    methods: {
        async fetchImportJobs() {
            try {
                const res = await fetch(baseURL + "/api/import-jobs", { credentials: "include" });
                if (!res.ok) return;
                const data = await res.json();
                if (data.ok && Array.isArray(data.jobs)) {
                    this.importJobs = data.jobs;
                }
            } catch {
                // ignore transient polling errors
            }
        },

        ensurePolling() {
            if (this.hasActiveJobs && !this.pollTimer) {
                this.pollTimer = setInterval(async () => {
                    await this.fetchImportJobs();
                    if (!this.hasActiveJobs && this.pollTimer) {
                        clearInterval(this.pollTimer);
                        this.pollTimer = null;
                    }
                }, 3000);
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
                }
            } catch {
                // ignore
            }
        },

        async upload() {
            if (this.files.length === 0) {
                notify({ text: "Please select at least one file to upload", type: "error" });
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
                            throw new Error(respData.msg || "Sheet import upload failed");
                        }

                        queuedSheetCount++;
                        notify({
                            text: `Queued "${file.name}" for AI transcription`,
                            type: "success",
                        });
                        return { type: "sheet", job: respData.job };
                    }

                    if (!supportedFormatList.includes(ext)) {
                        throw new Error(
                            `Unsupported format .${ext}. Use PDF/images or ${supportedFormatCommaString}`,
                        );
                    }

                    // Instant digital score upload (Guitar Pro / MusicXML / AlphaTex)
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
                        text: `Uploaded: ${score.artist ? score.artist + " - " : ""}${score.title || file.name}`,
                        type: "success",
                    });
                    return { type: "tab", id: respData.id };
                } catch (err) {
                    notify({ text: `Error with ${f.file?.name || f.name}: ${err.message}`, type: "error" });
                    return null;
                }
            });

            const results = await Promise.all(uploadPromises);
            const firstTab = results.find((r) => r && r.type === "tab" && r.id);

            if (queuedSheetCount > 0) {
                this.files = [];
                this.notes = "";
                await this.fetchImportJobs();
                this.ensurePolling();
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
            <h1 class="page-title">Add New Score</h1>
            <p class="page-subtitle">
                Drop a sheet music PDF/photo for automatic AI transcription, or upload Guitar Pro, MusicXML, or AlphaTex files.
            </p>
        </div>

        <section class="surface-card upload-card">
            <Vue3Dropzone
                v-model="files"
                :maxFileSize="500"
                :multiple="true"
                :maxFiles="10"
                @error="dropzoneError"
            >
                <template #title>Drop your score or sheet music here</template>
                <template #description>
                    Sheet music: {{ supportedImportSheetFormatCommaString }} (AI transcription) &bull; Digital tabs: {{ supportedFormatCommaString }}
                </template>
            </Vue3Dropzone>

            <div class="mt-3">
                <label for="newTabFolder" class="form-label">Folder (optional)</label>
                <input
                    type="text"
                    class="form-control"
                    id="newTabFolder"
                    list="newTabFoldersList"
                    v-model="folder"
                    placeholder="e.g. Lesson 1, Etudes, or leave blank"
                />
                <datalist id="newTabFoldersList">
                    <option v-for="f in existingFolders" :key="f" :value="f" />
                </datalist>
            </div>

            <div class="mt-3" v-if="hasSheetFilesSelected">
                <label for="sheetNotes" class="form-label">Sheet transcription hint (optional)</label>
                <input
                    type="text"
                    class="form-control"
                    id="sheetNotes"
                    v-model="notes"
                    placeholder='e.g. "Page 2 only" or piece title / composer'
                />
                <div class="sheet-hint-text">
                    PDFs and photos are automatically transcribed into playable scores with fingerings (typically 1–3 minutes). You can browse or play other scores while it works.
                </div>
            </div>

            <button
                type="button"
                @click="upload"
                class="btn btn-primary w-100 mt-3 upload-btn"
                :disabled="isUploading"
            >
                <font-awesome-icon :icon='["fas", "cloud-arrow-up"]' class="me-2" />
                {{ isUploading ? "Uploading..." : (hasSheetFilesSelected ? "Upload & Transcribe" : "Upload Score") }}
            </button>

            <div class="templates-bar">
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

        <!-- AI Sheet Music Transcription Queue -->
        <section class="surface-card jobs-card" v-if="importJobs.length > 0">
            <div class="jobs-header">
                <h2 class="section-title mb-0">AI Sheet Music Imports</h2>
                <span class="jobs-sub" v-if="hasActiveJobs">Auto-updating...</span>
            </div>

            <div class="jobs-list">
                <div v-for="job in importJobs" :key="job.id" class="job-row" :class="`job-${job.status}`">
                    <div class="job-main">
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
                                        ? "Transcribing"
                                        : job.status === "done"
                                        ? "Ready"
                                        : "Failed"
                                }}
                            </span>
                        </div>
                        <div class="job-stage">
                            {{ job.error || job.stage }}
                        </div>
                    </div>

                    <div class="job-actions">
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
            </div>
        </section>

        <section class="surface-card resources-card">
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
    max-width: 760px;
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
    font-size: 0.88rem;
    color: var(--text-muted);
}

.upload-card {
    padding: 22px;
    margin-bottom: 20px;
}

.sheet-hint-text {
    margin-top: 6px;
    font-size: 0.78rem;
    color: var(--text-muted);
}

.upload-btn {
    height: 42px;
    font-size: 0.92rem;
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
    margin-bottom: 12px;
}

.jobs-sub {
    font-size: 0.76rem;
    color: var(--text-muted);
}

.jobs-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.job-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 12px;
    border-radius: var(--radius-md);
    background-color: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
}

.job-main {
    min-width: 0;
    flex: 1;
}

.job-title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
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
    font-size: 0.86rem;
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

.job-stage {
    margin-top: 3px;
    font-size: 0.78rem;
    color: var(--text-muted);
}

.job-actions {
    display: flex;
    align-items: center;
    gap: 6px;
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
