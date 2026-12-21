<script>
import { defineComponent } from "vue";
import { notify } from "@kyvg/vue3-notification";
import { baseURL, getSetting } from "../app.js";
import { isLoggedIn } from "../auth-client.js";
import TabItem from "../components/TabItem.vue";

const HOME_STATE_KEY = "mytabs:homeState";

function loadHomeState() {
    try {
        const raw = sessionStorage.getItem(HOME_STATE_KEY);
        if (!raw) return null;
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

export default defineComponent({
    components: {
        TabItem,
    },

    data() {
        const saved = loadHomeState();
        return {
            tabList: [],
            ready: false,
            isLoggedIn: false,
            searchQuery: typeof saved?.searchQuery === "string" ? saved.searchQuery : "",
            selectedFolder: typeof saved?.selectedFolder === "string" ? saved.selectedFolder : "__ALL__",
            viewMode: saved?.viewMode === "list" ? "list" : "folders",
            collapsedFolders: (saved?.collapsedFolders && typeof saved.collapsedFolders === "object")
                ? saved.collapsedFolders
                : {},
            savedScroll: saved?.scroll || null,
            scrollRaf: null,
            hasLeftRoute: false,
            setting: {},
            recentLimit: 20,
            importJobs: [],
            importPollTimer: null,
            importClockTimer: null,
            importNowMs: Date.now(),
        };
    },

    watch: {
        searchQuery() {
            this.persistState();
        },
        selectedFolder() {
            this.persistState();
        },
        viewMode() {
            this.persistState();
        },
        collapsedFolders: {
            deep: true,
            handler() {
                this.persistState();
            },
        },
    },

    beforeRouteLeave() {
        this.persistState();
        this.hasLeftRoute = true;
    },

    beforeUnmount() {
        if (!this.hasLeftRoute) {
            this.persistState();
        }
        window.removeEventListener("scroll", this.scheduleScrollPersist);
        if (this.scrollRaf) {
            cancelAnimationFrame(this.scrollRaf);
            this.scrollRaf = null;
        }
        if (this.importPollTimer) {
            clearInterval(this.importPollTimer);
            this.importPollTimer = null;
        }
        if (this.importClockTimer) {
            clearInterval(this.importClockTimer);
            this.importClockTimer = null;
        }
    },

    async mounted() {
        this.isLoggedIn = await isLoggedIn();
        this.setting = getSetting();

        if (!this.isLoggedIn) {
            this.$router.push("/login");
            return;
        }

        try {
            const res = await fetch(baseURL + "/api/tabs", { credentials: "include" });
            const data = await res.json();
            this.tabList = Array.isArray(data.tabs) ? data.tabs : [];

            // Reset selectedFolder only if that folder no longer exists
            if (this.selectedFolder !== "__ALL__" && this.selectedFolder !== "__UNFILED__") {
                const exists = this.tabList.some((t) => (t.folder || "").trim() === this.selectedFolder);
                if (!exists) {
                    this.selectedFolder = "__ALL__";
                }
            } else if (this.selectedFolder === "__UNFILED__") {
                const hasUnfiled = this.tabList.some((t) => !(t.folder || "").trim());
                if (!hasUnfiled) {
                    this.selectedFolder = "__ALL__";
                }
            }

            this.ready = true;

            await this.$nextTick();

            const restoredScroll = this.restoreScroll();
            window.addEventListener("scroll", this.scheduleScrollPersist, { passive: true });

            if (!restoredScroll && !this.searchQuery) {
                this.$refs.searchInput?.focus({ preventScroll: true });
            }

            await this.fetchImportJobs();
            this.ensureImportPolling();
        } catch (error) {
            notify({
                text: error.message,
                type: "error",
            });
        }
    },

    computed: {
        folderList() {
            const counts = new Map();
            let unfiledCount = 0;
            for (const tab of this.tabList) {
                const f = (tab.folder || "").trim();
                if (f) {
                    counts.set(f, (counts.get(f) || 0) + 1);
                } else {
                    unfiledCount++;
                }
            }
            const sorted = Array.from(counts.entries())
                .sort((a, b) => b[0].localeCompare(a[0]))
                .map(([name, count]) => ({ name, count }));
            return { folders: sorted, unfiledCount, hasFolders: sorted.length > 0 };
        },

        filteredTabList() {
            const query = this.searchQuery.trim().toLowerCase();

            return this.tabList.filter((tab) => {
                const folder = (tab.folder || "").trim();
                if (this.selectedFolder === "__UNFILED__" && folder) return false;
                if (this.selectedFolder !== "__ALL__" && this.selectedFolder !== "__UNFILED__" && folder !== this.selectedFolder) {
                    return false;
                }
                if (!query) return true;
                const title = (tab.title || "").toLowerCase();
                const artist = (tab.artist || "").toLowerCase();
                return title.includes(query) || artist.includes(query) || folder.toLowerCase().includes(query);
            });
        },

        groupedByFolder() {
            const groups = new Map();
            const unfiled = [];

            for (const tab of this.filteredTabList) {
                const f = (tab.folder || "").trim();
                if (!f) {
                    unfiled.push(tab);
                    continue;
                }
                if (!groups.has(f)) {
                    groups.set(f, { name: f, tabs: [] });
                }
                groups.get(f).tabs.push(tab);
            }

            const result = Array.from(groups.values()).sort((a, b) => b.name.localeCompare(a.name));
            for (const g of result) {
                g.tabs.sort((a, b) => (a.title || "").localeCompare(b.title || ""));
            }
            if (unfiled.length > 0) {
                unfiled.sort((a, b) => (a.title || "").localeCompare(b.title || ""));
                result.push({ name: "Unfiled", key: "__UNFILED__", tabs: unfiled });
            }
            return result;
        },

        favoritedTabs() {
            return this.tabList.filter((tab) => tab.fav);
        },

        recentTabs() {
            const opened = this.tabList
                .filter((tab) => tab.lastAccessAt)
                .sort((a, b) => new Date(b.lastAccessAt).getTime() - new Date(a.lastAccessAt).getTime());
            return opened.slice(0, this.recentLimit);
        },

        groupedTabs() {
            const groups = {};

            for (const tab of this.filteredTabList) {
                const rawArtist = tab.artist || "Unknown Artist";
                const key = rawArtist.trim().toLowerCase();

                if (!groups[key]) {
                    groups[key] = {
                        displayName: rawArtist.trim() || "Unknown Artist",
                        tabs: [],
                    };
                }

                groups[key].tabs.push(tab);
            }

            const sortedArtists = Object.values(groups).sort((a, b) => a.displayName.localeCompare(b.displayName));
            sortedArtists.forEach((group) => {
                group.tabs.sort((a, b) => (a.title || "").localeCompare(b.title || ""));
            });

            return sortedArtists;
        },
    },

    methods: {
        persistState() {
            if (this.hasLeftRoute) return;
            try {
                const prev = loadHomeState();
                const scroll = this.ready
                    ? {
                        windowY: window.scrollY || 0,
                        listScrollTop: this.$refs.tabListBody?.scrollTop || 0,
                        recentScrollTop: this.$refs.recentBody?.scrollTop || 0,
                        favScrollTop: this.$refs.favBody?.scrollTop || 0,
                    }
                    : (prev?.scroll || this.savedScroll || {
                        windowY: 0,
                        listScrollTop: 0,
                        recentScrollTop: 0,
                        favScrollTop: 0,
                    });

                sessionStorage.setItem(HOME_STATE_KEY, JSON.stringify({
                    searchQuery: this.searchQuery,
                    selectedFolder: this.selectedFolder,
                    viewMode: this.viewMode,
                    collapsedFolders: this.collapsedFolders,
                    scroll,
                }));
            } catch {
                // ignore storage quota/privacy errors
            }
        },

        scheduleScrollPersist() {
            if (this.scrollRaf) return;
            this.scrollRaf = requestAnimationFrame(() => {
                this.scrollRaf = null;
                this.persistState();
            });
        },

        restoreScroll() {
            const s = this.savedScroll;
            if (!s) return false;
            const hasAny = (s.windowY || 0) > 0
                || (s.listScrollTop || 0) > 0
                || (s.recentScrollTop || 0) > 0
                || (s.favScrollTop || 0) > 0;
            if (!hasAny) return false;

            const apply = () => {
                if (this.$refs.tabListBody && s.listScrollTop) {
                    this.$refs.tabListBody.scrollTop = s.listScrollTop;
                }
                if (this.$refs.recentBody && s.recentScrollTop) {
                    this.$refs.recentBody.scrollTop = s.recentScrollTop;
                }
                if (this.$refs.favBody && s.favScrollTop) {
                    this.$refs.favBody.scrollTop = s.favScrollTop;
                }
                if (s.windowY) {
                    window.scrollTo({ top: s.windowY, left: 0, behavior: "instant" });
                }
            };

            apply();
            requestAnimationFrame(apply);
            return true;
        },

        toggleFolderCollapse(folderKey) {
            this.collapsedFolders = {
                ...this.collapsedFolders,
                [folderKey]: !this.collapsedFolders[folderKey],
            };
        },

        handleFavToggled() {
            this.tabList = [...this.tabList];
        },

        async reloadTabs() {
            try {
                const res = await fetch(baseURL + "/api/tabs", { credentials: "include" });
                if (!res.ok) return;
                const data = await res.json();
                if (Array.isArray(data.tabs)) {
                    this.tabList = data.tabs;
                }
            } catch {
                // ignore
            }
        },

        async fetchImportJobs() {
            try {
                const res = await fetch(baseURL + "/api/import-jobs", { credentials: "include" });
                if (!res.ok) return;
                const data = await res.json();
                if (!data.ok || !Array.isArray(data.jobs)) return;

                const prevDoneIds = new Set(
                    this.importJobs.filter((j) => j.status === "done").map((j) => j.id),
                );
                this.importJobs = data.jobs;

                const newlyDone = this.importJobs.some(
                    (j) => j.status === "done" && !prevDoneIds.has(j.id),
                );
                if (newlyDone) {
                    await this.reloadTabs();
                }
            } catch {
                // ignore
            }
        },

        formatJobElapsed(job) {
            if (!job.createdAt) return "";
            const sec = Math.max(0, Math.floor((this.importNowMs - new Date(job.createdAt).getTime()) / 1000));
            return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
        },

        ensureImportPolling() {
            const hasActive = this.importJobs.some((j) => j.status === "queued" || j.status === "processing");
            if (hasActive) {
                if (!this.importPollTimer) {
                    this.importPollTimer = setInterval(async () => {
                        await this.fetchImportJobs();
                        const stillActive = this.importJobs.some(
                            (j) => j.status === "queued" || j.status === "processing",
                        );
                        if (!stillActive) {
                            clearInterval(this.importPollTimer);
                            this.importPollTimer = null;
                            if (this.importClockTimer) {
                                clearInterval(this.importClockTimer);
                                this.importClockTimer = null;
                            }
                        }
                    }, 2000);
                }
                if (!this.importClockTimer) {
                    this.importClockTimer = setInterval(() => {
                        this.importNowMs = Date.now();
                    }, 1000);
                }
            }
        },

        async dismissImportJob(jobId) {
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

        async deleteTab(id, title, artist) {
            if (!confirm(`Are you sure you want to delete ${artist} - ${title}?`)) return;

            try {
                const res = await fetch(baseURL + `/api/tab/${id}`, {
                    method: "DELETE",
                    credentials: "include",
                });

                if (res.status === 200) {
                    this.tabList = this.tabList.filter((tab) => tab.id !== id);

                    notify({
                        text: "Tab deleted successfully",
                        type: "success",
                    });
                } else {
                    const data = await res.json();
                    throw new Error(data.message || "Failed to delete tab");
                }
            } catch (error) {
                notify({
                    text: error.message,
                    type: "error",
                });
            }
        },
    },
});
</script>

<template>
    <div class="home-page" v-if="ready">
        <!-- Compact Single-Row Library Bar -->
        <div class="library-bar">
            <div class="search-box">
                <font-awesome-icon icon="magnifying-glass" class="search-icon" />
                <input
                    type="text"
                    class="search-input"
                    v-model="searchQuery"
                    placeholder="Filter tabs by title, artist, or folder..."
                    ref="searchInput"
                    aria-label="Search tabs"
                />
                <button
                    v-if="searchQuery"
                    type="button"
                    class="search-clear"
                    @click='searchQuery = ""'
                    aria-label="Clear search"
                >
                    <font-awesome-icon icon="xmark" />
                </button>
            </div>

            <div class="library-bar-right">
                <span class="total-count">
                    <template v-if='searchQuery || selectedFolder !== "__ALL__"'>{{ filteredTabList.length }} / </template>{{ tabList.length }} tabs
                </span>
                <router-link to="/new-tab" class="btn btn-primary btn-sm add-tab-btn">
                    <font-awesome-icon :icon='["fas", "plus"]' />
                    Add Tab
                </router-link>
            </div>
        </div>

        <!-- Folder Filter Bar -->
        <div class="folder-bar" v-if="folderList.hasFolders">
            <button
                type="button"
                class="folder-pill"
                :class='{ active: selectedFolder === "__ALL__" }'
                @click='selectedFolder = "__ALL__"'
            >
                All <span class="pill-count">{{ tabList.length }}</span>
            </button>
            <button
                v-for="f in folderList.folders"
                :key="f.name"
                type="button"
                class="folder-pill"
                :class="{ active: selectedFolder === f.name }"
                @click="selectedFolder = f.name"
            >
                <font-awesome-icon :icon='["fas", "folder"]' class="pill-icon" />
                {{ f.name }}
                <span class="pill-count">{{ f.count }}</span>
            </button>
            <button
                v-if="folderList.unfiledCount > 0"
                type="button"
                class="folder-pill"
                :class='{ active: selectedFolder === "__UNFILED__" }'
                @click='selectedFolder = "__UNFILED__"'
            >
                Unfiled <span class="pill-count">{{ folderList.unfiledCount }}</span>
            </button>
        </div>

        <!-- Active / Recent AI Sheet Music Imports Banner -->
        <div class="import-jobs-banner" v-if="importJobs.length > 0">
            <div v-for="job in importJobs.slice(0, 4)" :key="job.id" class="import-job-pill">
                <span class="import-dot" :class="`dot-${job.status}`" />
                <span class="import-name">{{ job.tabTitle || job.titleHint || job.originalFilename }}</span>
                <span class="import-stage">{{ job.error || job.stage }}</span>
                <span class="import-pct" v-if='job.status === "processing"'>
                    {{ typeof job.progress === "number" ? job.progress + "%" : "" }} &middot; {{ formatJobElapsed(job) }}
                </span>
                <router-link
                    v-if='job.status === "done" && job.tabId'
                    :to="`/tab/${job.tabId}`"
                    class="btn btn-sm btn-primary import-open-btn"
                >
                    Open
                </router-link>
                <button
                    v-if='job.status !== "processing"'
                    type="button"
                    class="import-dismiss-btn"
                    @click="dismissImportJob(job.id)"
                    aria-label="Dismiss"
                >
                    <font-awesome-icon icon="xmark" />
                </button>
            </div>
        </div>

        <!-- 2-Column Space-Efficient Layout: Wide Main List + Stacked Recent/Favorites Sidebar -->
        <div class="library-grid">
            <section class="library-panel home-col-tablist">
                <div class="panel-header">
                    <span class="panel-title">
                        <template v-if='selectedFolder === "__ALL__"'>All Tabs</template>
                        <template v-else-if='selectedFolder === "__UNFILED__"'>Unfiled Tabs</template>
                        <template v-else>{{ selectedFolder }}</template>
                    </span>
                    <div class="view-toggle" v-if='folderList.hasFolders && selectedFolder === "__ALL__"'>
                        <button
                            type="button"
                            class="view-toggle-btn"
                            :class='{ active: viewMode === "folders" }'
                            @click='viewMode = "folders"'
                        >
                            Folders
                        </button>
                        <button
                            type="button"
                            class="view-toggle-btn"
                            :class='{ active: viewMode === "list" }'
                            @click='viewMode = "list"'
                        >
                            List
                        </button>
                    </div>
                </div>

                <div class="panel-body" ref="tabListBody" @scroll.passive="scheduleScrollPersist">
                    <template v-if='folderList.hasFolders && selectedFolder === "__ALL__" && viewMode === "folders" && groupedByFolder.length > 0'>
                        <div v-for="group in groupedByFolder" :key="group.key || group.name" class="artist-group">
                            <button
                                type="button"
                                class="artist-header folder-group-header"
                                @click="toggleFolderCollapse(group.key || group.name)"
                            >
                                <span class="folder-group-title">
                                    <font-awesome-icon :icon='["fas", "folder"]' class="folder-group-icon" />
                                    {{ group.name }}
                                </span>
                                <span class="artist-count">{{ group.tabs.length }}</span>
                            </button>

                            <template v-if="!collapsedFolders[group.key || group.name]">
                                <TabItem
                                    v-for="tab in group.tabs"
                                    :key="tab.id"
                                    :tab="tab"
                                    :show-artist="true"
                                    :show-folder="false"
                                    @delete="deleteTab"
                                    @favToggled="handleFavToggled"
                                />
                            </template>
                        </div>
                    </template>

                    <template v-else-if="this.setting.groupByArtist && groupedTabs.length > 0">
                        <div v-for="group in groupedTabs" :key="group.displayName" class="artist-group">
                            <div class="artist-header">
                                <span>{{ group.displayName }}</span>
                                <span class="artist-count">{{ group.tabs.length }}</span>
                            </div>

                            <TabItem
                                v-for="tab in group.tabs"
                                :key="tab.id"
                                :tab="tab"
                                :show-artist="false"
                                :show-folder='selectedFolder === "__ALL__"'
                                @delete="deleteTab"
                                @favToggled="handleFavToggled"
                            />
                        </div>
                    </template>

                    <template v-else-if="filteredTabList.length > 0">
                        <TabItem
                            v-for="tab in filteredTabList"
                            :key="tab.id"
                            :tab="tab"
                            :show-artist="true"
                            :show-folder='selectedFolder === "__ALL__"'
                            @delete="deleteTab"
                            @favToggled="handleFavToggled"
                        />
                    </template>

                    <div v-else-if="searchQuery" class="empty-state">
                        No tabs found for "{{ searchQuery }}"
                        <button type="button" class="btn btn-sm btn-outline-secondary ms-2" @click='searchQuery = ""'>
                            Clear
                        </button>
                    </div>

                    <div v-else class="empty-state">
                        No tabs yet.
                        <router-link to="/new-tab" class="ms-1">Upload one</router-link>
                    </div>
                </div>
            </section>

            <aside class="library-sidebar">
                <section class="library-panel">
                    <div class="panel-header">
                        <span class="panel-title">Recent</span>
                        <span class="panel-meta">{{ recentTabs.length }}</span>
                    </div>
                    <div class="panel-body" ref="recentBody" @scroll.passive="scheduleScrollPersist">
                        <div v-if="recentTabs.length === 0" class="empty-state compact">No recent tabs</div>
                        <TabItem
                            v-for="tab in recentTabs"
                            :key="`recent-${tab.id}`"
                            :tab="tab"
                            :show-artist="true"
                            :show-folder="true"
                            @delete="deleteTab"
                            @favToggled="handleFavToggled"
                        />
                    </div>
                </section>

                <section class="library-panel">
                    <div class="panel-header">
                        <span class="panel-title">Favorites</span>
                        <span class="panel-meta">{{ favoritedTabs.length }}</span>
                    </div>
                    <div class="panel-body" ref="favBody" @scroll.passive="scheduleScrollPersist">
                        <div v-if="favoritedTabs.length === 0" class="empty-state compact">No favorites yet</div>
                        <TabItem
                            v-for="tab in favoritedTabs"
                            :key="`fav-${tab.id}`"
                            :tab="tab"
                            :show-artist="true"
                            :show-folder="true"
                            @delete="deleteTab"
                            @favToggled="handleFavToggled"
                        />
                    </div>
                </section>
            </aside>
        </div>
    </div>
</template>

<style scoped lang="scss">
.home-page {
    max-width: 1360px;
    width: 100%;
    margin: 0 auto;
    padding: 14px 16px 28px;
}

.library-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 12px;
}

.search-box {
    position: relative;
    display: flex;
    align-items: center;
    flex: 1;
    max-width: 420px;

    .search-icon {
        position: absolute;
        left: 10px;
        font-size: 0.78rem;
        color: var(--text-muted);
        pointer-events: none;
    }

    .search-input {
        width: 100%;
        height: 30px;
        padding: 0 28px 0 30px;
        border-radius: var(--radius-sm);
        background-color: var(--bg-surface);
        border: 1px solid var(--border-strong);
        color: var(--text-primary);
        font-size: 0.84rem;
        outline: none;

        &::placeholder {
            color: var(--text-muted);
        }

        &:focus {
            border-color: var(--text-secondary);
        }
    }

    .search-clear {
        position: absolute;
        right: 4px;
        width: 22px;
        height: 22px;
        border: none;
        background: transparent;
        color: var(--text-muted);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 0.75rem;
        cursor: pointer;

        &:hover {
            color: var(--text-primary);
        }
    }
}

.library-bar-right {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
}

.total-count {
    font-size: 0.78rem;
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
}

.add-tab-btn {
    height: 30px;
    padding: 0 11px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.8rem;
}

.library-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.75fr) minmax(280px, 1fr);
    gap: 14px;
    align-items: start;
}

.library-sidebar {
    display: flex;
    flex-direction: column;
    gap: 14px;
    position: sticky;
    top: 14px;
}

.library-panel {
    background-color: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    overflow: hidden;
}

.panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 7px 12px;
    border-bottom: 1px solid var(--border-subtle);
    background-color: var(--bg-elevated);
}

.panel-title {
    font-size: 0.76rem;
    font-weight: 600;
    color: var(--text-secondary);
}

.panel-meta {
    font-size: 0.74rem;
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
}

.panel-body {
    max-height: calc(100vh - 140px);
    overflow-y: auto;
}

.library-sidebar .panel-body {
    max-height: 320px;
}

.artist-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 5px 10px;
    background-color: var(--bg-app);
    border-bottom: 1px solid var(--border-subtle);
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--text-secondary);

    .artist-count {
        color: var(--text-muted);
        font-weight: 400;
    }
}

.folder-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    margin-bottom: 12px;
}

.folder-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid var(--border-subtle);
    background-color: var(--bg-surface);
    color: var(--text-secondary);
    font-size: 0.76rem;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 0.1s ease, border-color 0.1s ease, color 0.1s ease;

    &:hover {
        background-color: var(--bg-hover);
        color: var(--text-primary);
    }

    &.active {
        background-color: var(--text-primary);
        border-color: var(--text-primary);
        color: var(--bg-app);

        .pill-count,
        .pill-icon {
            color: var(--bg-app);
            opacity: 0.85;
        }
    }

    .pill-icon {
        font-size: 0.68rem;
        color: var(--text-muted);
    }

    .pill-count {
        font-size: 0.7rem;
        color: var(--text-muted);
        font-variant-numeric: tabular-nums;
    }
}

.view-toggle {
    display: inline-flex;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-sm);
    overflow: hidden;
}

.view-toggle-btn {
    border: none;
    background: transparent;
    color: var(--text-muted);
    font-size: 0.7rem;
    font-weight: 500;
    padding: 2px 8px;
    cursor: pointer;

    &.active {
        background-color: var(--bg-subtle);
        color: var(--text-primary);
    }
}

.folder-group-header {
    width: 100%;
    border: none;
    border-bottom: 1px solid var(--border-subtle);
    cursor: pointer;
    text-align: left;

    &:hover {
        background-color: var(--bg-hover);
        color: var(--text-primary);
    }
}

.folder-group-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
}

.folder-group-icon {
    font-size: 0.72rem;
    color: var(--text-muted);
}

.empty-state {
    padding: 24px 12px;
    text-align: center;
    font-size: 0.82rem;
    color: var(--text-muted);

    &.compact {
        padding: 16px 12px;
    }
}

.import-jobs-banner {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-bottom: 12px;
}

.import-job-pill {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 12px;
    border-radius: var(--radius-md);
    background-color: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    font-size: 0.82rem;
}

.import-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;

    &.dot-queued {
        background-color: #f59e0b;
    }

    &.dot-processing {
        background-color: #3b82f6;
        animation: import-pulse 1.2s ease-in-out infinite;
    }

    &.dot-done {
        background-color: #10b981;
    }

    &.dot-error {
        background-color: #ef4444;
    }
}

@keyframes import-pulse {
    0%, 100% {
        opacity: 1;
    }
    50% {
        opacity: 0.35;
    }
}

.import-name {
    font-weight: 600;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 240px;
}

.import-stage {
    flex: 1;
    min-width: 0;
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.import-open-btn {
    padding: 2px 10px;
    font-size: 0.76rem;
    flex-shrink: 0;
}

.import-dismiss-btn {
    background: none;
    border: none;
    color: var(--text-muted);
    cursor: pointer;
    padding: 2px 4px;
    line-height: 1;
    flex-shrink: 0;

    &:hover {
        color: var(--text-primary);
    }
}

@media (max-width: 900px) {
    .library-grid {
        grid-template-columns: 1fr;
    }

    .library-sidebar {
        position: static;
    }
}
</style>
