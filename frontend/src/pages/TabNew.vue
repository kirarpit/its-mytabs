<script>
import { defineComponent } from "vue";
import Vue3Dropzone from "@jaxtheprime/vue3-dropzone";
import "@jaxtheprime/vue3-dropzone/dist/style.css";
import { notify } from "@kyvg/vue3-notification";
import { baseURL } from "../app.js";
import { supportedFormatCommaString } from "../../../backend/common.js";

const alphaTab = await import("@coderline/alphatab");

export default defineComponent({
    components: { Vue3Dropzone },
    data() {
        return {
            files: [],
            folder: "",
            existingFolders: [],
            supportedFormatCommaString,
            isUploading: false,
        };
    },
    async mounted() {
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
    },
    methods: {
        async upload() {
            if (this.files.length === 0) {
                notify({ text: "Please select at least one file to upload", type: "error" });
                return;
            }

            this.isUploading = true;

            const uploadPromises = this.files.map(async (f) => {
                try {
                    const file = f.file;
                    // Try to parse the file with AlphaTab to ensure it's valid
                    const data = await file.arrayBuffer();

                    const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(
                        new Uint8Array(data),
                        new alphaTab.Settings(),
                    );

                    // Upload to /api/new-tab
                    const formData = new FormData();
                    formData.append("file", file);
                    formData.append("title", score.title);
                    formData.append("artist", score.artist);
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
                    notify({ text: `Uploaded: ${score.artist} - ${score.title}`, type: "success" });
                    return respData.id;
                } catch (err) {
                    notify({ text: `Error with ${f.name}: ${err.message}`, type: "error" });
                    return null;
                }
            });

            const results = await Promise.all(uploadPromises);

            const firstId = results.find((id) => id !== null);
            if (firstId) {
                this.$router.push(`/tab/${firstId}`);
            }

            // Reset Dropzone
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
            <h1 class="page-title">Add New Tab</h1>
            <p class="page-subtitle">Upload Guitar Pro or MusicXML files, or start from a blank template.</p>
        </div>

        <section class="surface-card upload-card">
            <Vue3Dropzone
                v-model="files"
                :maxFileSize="500"
                :multiple="true"
                :maxFiles="10"
                @error="dropzoneError"
            >
                <template #title>Drop your tab files here</template>
                <template #description>Supports {{ supportedFormatCommaString }} (up to 10 files)</template>
            </Vue3Dropzone>

            <div class="mt-3">
                <label for="newTabFolder" class="form-label">Folder (optional)</label>
                <input
                    type="text"
                    class="form-control"
                    id="newTabFolder"
                    list="newTabFoldersList"
                    v-model="folder"
                    placeholder="e.g. 2026-12-07 — Dec 7"
                />
                <datalist id="newTabFoldersList">
                    <option v-for="f in existingFolders" :key="f" :value="f" />
                </datalist>
            </div>

            <button
                type="button"
                @click="upload"
                class="btn btn-primary w-100 mt-3 upload-btn"
                :disabled="isUploading"
            >
                <font-awesome-icon :icon='["fas", "cloud-arrow-up"]' class="me-2" />
                {{ isUploading ? "Uploading..." : "Upload Tabs" }}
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
