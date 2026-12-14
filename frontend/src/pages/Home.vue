<script>
import { defineComponent } from "vue";
import { notify } from "@kyvg/vue3-notification";
import { baseURL, getSetting } from "../app.js";
import { isLoggedIn } from "../auth-client.js";
import TabItem from "../components/TabItem.vue";

export default defineComponent({
    components: {
        TabItem,
    },

    data() {
        return {
            tabList: [],
            ready: false,
            isLoggedIn: false,
            searchQuery: "",
            setting: {},
            recentLimit: 20,
        };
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
            this.ready = true;

            await this.$nextTick();
            this.$refs.searchInput?.focus();
        } catch (error) {
            notify({
                text: error.message,
                type: "error",
            });
        }
    },

    computed: {
        filteredTabList() {
            if (!this.searchQuery.trim()) return this.tabList;

            const query = this.searchQuery.trim().toLowerCase();

            return this.tabList.filter((tab) => {
                const title = (tab.title || "").toLowerCase();
                const artist = (tab.artist || "").toLowerCase();
                return title.includes(query) || artist.includes(query);
            });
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
        handleFavToggled() {
            this.tabList = [...this.tabList];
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
                    placeholder="Filter tabs by title or artist..."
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
                    <template v-if="searchQuery">{{ filteredTabList.length }} / </template>{{ tabList.length }} tabs
                </span>
                <router-link to="/new-tab" class="btn btn-primary btn-sm add-tab-btn">
                    <font-awesome-icon :icon='["fas", "plus"]' />
                    Add Tab
                </router-link>
            </div>
        </div>

        <!-- 2-Column Space-Efficient Layout: Wide Main List + Stacked Recent/Favorites Sidebar -->
        <div class="library-grid">
            <section class="library-panel home-col-tablist">
                <div class="panel-header">
                    <span class="panel-title">All Tabs</span>
                </div>

                <div class="panel-body">
                    <template v-if="this.setting.groupByArtist && groupedTabs.length > 0">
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
                    <div class="panel-body">
                        <div v-if="recentTabs.length === 0" class="empty-state compact">No recent tabs</div>
                        <TabItem
                            v-for="tab in recentTabs"
                            :key="`recent-${tab.id}`"
                            :tab="tab"
                            :show-artist="true"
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
                    <div class="panel-body">
                        <div v-if="favoritedTabs.length === 0" class="empty-state compact">No favorites yet</div>
                        <TabItem
                            v-for="tab in favoritedTabs"
                            :key="`fav-${tab.id}`"
                            :tab="tab"
                            :show-artist="true"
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

.empty-state {
    padding: 24px 12px;
    text-align: center;
    font-size: 0.82rem;
    color: var(--text-muted);

    &.compact {
        padding: 16px 12px;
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
