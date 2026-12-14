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
            // The API can return { ok: false } without a tabs array (e.g. an
            // expired session), so guard against assigning undefined.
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

        // Tabs the user opened most recently (tracked via lastAccessAt in KV).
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

                // Normalize for grouping (ignore case + trim)
                const key = rawArtist.trim().toLowerCase();

                if (!groups[key]) {
                    groups[key] = {
                        displayName: rawArtist.trim() || "Unknown Artist",
                        tabs: [],
                    };
                }

                groups[key].tabs.push(tab);
            }

            // Sort artists alphabetically
            const sortedArtists = Object.values(groups).sort((a, b) => a.displayName.localeCompare(b.displayName));

            // Sort songs alphabetically inside each artist
            sortedArtists.forEach((group) => {
                group.tabs.sort((a, b) => (a.title || "").localeCompare(b.title || ""));
            });

            return sortedArtists;
        },
    },

    methods: {
        handleFavToggled() {
            // Force re-render by creating a new array reference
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
        <!-- Page Header -->
        <div class="library-header">
            <div class="library-title-group">
                <h1 class="library-title">Library</h1>
                <span class="count-badge">{{ tabList.length }}</span>
            </div>

            <div class="library-actions">
                <div class="search-box">
                    <font-awesome-icon icon="magnifying-glass" class="search-icon" />
                    <input
                        type="text"
                        class="search-input"
                        v-model="searchQuery"
                        placeholder="Search by title or artist..."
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

                <router-link to="/new-tab" class="btn btn-primary add-tab-btn">
                    <font-awesome-icon :icon='["fas", "plus"]' />
                    <span>Add Tab</span>
                </router-link>
            </div>
        </div>

        <!-- 3-Column Library Grid -->
        <div class="library-grid">
            <!-- Column 1: All Tabs -->
            <section class="library-panel main-panel home-col-tablist">
                <div class="panel-header">
                    <h2 class="panel-title">All Tabs</h2>
                    <span class="panel-meta">
                        <template v-if="searchQuery">
                            {{ filteredTabList.length }} of {{ tabList.length }}
                        </template>
                        <template v-else>
                            {{ tabList.length }} {{ tabList.length === 1 ? "tab" : "tabs" }}
                        </template>
                    </span>
                </div>

                <div class="panel-body">
                    <template v-if="this.setting.groupByArtist && groupedTabs.length > 0">
                        <div v-for="group in groupedTabs" :key="group.displayName" class="artist-group">
                            <div class="artist-header">
                                <span class="artist-name">{{ group.displayName }}</span>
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
                        <p class="empty-title">No tabs matching "{{ searchQuery }}"</p>
                        <button type="button" class="btn btn-sm btn-outline-secondary" @click='searchQuery = ""'>
                            Clear search
                        </button>
                    </div>

                    <div v-else class="empty-state">
                        <font-awesome-icon :icon='["fas", "music"]' class="empty-icon" />
                        <p class="empty-title">Your library is empty</p>
                        <router-link to="/new-tab" class="btn btn-sm btn-primary">
                            <font-awesome-icon :icon='["fas", "plus"]' class="me-1" />
                            Upload your first tab
                        </router-link>
                    </div>
                </div>
            </section>

            <!-- Column 2: Recent Tabs -->
            <section class="library-panel side-panel">
                <div class="panel-header">
                    <h2 class="panel-title">Recent</h2>
                    <span class="panel-meta">{{ recentTabs.length }}</span>
                </div>

                <div class="panel-body">
                    <div v-if="recentTabs.length === 0" class="empty-state compact">
                        <p class="empty-title">No recently played tabs</p>
                    </div>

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

            <!-- Column 3: Favorite Tabs -->
            <section class="library-panel side-panel">
                <div class="panel-header">
                    <h2 class="panel-title">Favorites</h2>
                    <span class="panel-meta">{{ favoritedTabs.length }}</span>
                </div>

                <div class="panel-body">
                    <div v-if="favoritedTabs.length === 0" class="empty-state compact">
                        <p class="empty-title">Star tabs to pin them here</p>
                    </div>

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
        </div>
    </div>
</template>

<style scoped lang="scss">
.home-page {
    max-width: 1440px;
    margin: 0 auto;
    padding: 24px 24px 40px;
}

.library-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 16px;
    margin-bottom: 22px;
}

.library-title-group {
    display: flex;
    align-items: center;
    gap: 10px;
}

.library-title {
    margin: 0;
    font-size: 1.45rem;
    font-weight: 650;
    letter-spacing: -0.025em;
    color: var(--text-primary);
}

.count-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 26px;
    height: 22px;
    padding: 0 8px;
    border-radius: var(--radius-pill);
    background-color: var(--bg-subtle);
    border: 1px solid var(--border-subtle);
    color: var(--text-secondary);
    font-size: 0.76rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
}

.library-actions {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: 1;
    justify-content: flex-end;
    min-width: 260px;
}

.search-box {
    position: relative;
    display: flex;
    align-items: center;
    width: 100%;
    max-width: 340px;

    .search-icon {
        position: absolute;
        left: 12px;
        font-size: 0.82rem;
        color: var(--text-muted);
        pointer-events: none;
    }

    .search-input {
        width: 100%;
        height: 36px;
        padding: 0 32px 0 34px;
        border-radius: var(--radius-sm);
        background-color: var(--bg-surface);
        border: 1px solid var(--border-strong);
        color: var(--text-primary);
        font-size: 0.88rem;
        outline: none;
        transition: border-color 0.15s ease, box-shadow 0.15s ease;

        &::placeholder {
            color: var(--text-muted);
        }

        &:focus {
            border-color: var(--accent);
            box-shadow: 0 0 0 3px var(--accent-soft);
        }
    }

    .search-clear {
        position: absolute;
        right: 6px;
        width: 24px;
        height: 24px;
        border-radius: 50%;
        border: none;
        background: transparent;
        color: var(--text-muted);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 0.78rem;
        cursor: pointer;

        &:hover {
            background-color: var(--bg-hover);
            color: var(--text-primary);
        }
    }
}

.add-tab-btn {
    height: 36px;
    padding: 0 14px;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    white-space: nowrap;
}

.library-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr) minmax(0, 1fr);
    gap: 18px;
    align-items: start;
}

.library-panel {
    background-color: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-sm);
    display: flex;
    flex-direction: column;
    overflow: hidden;
}

.side-panel {
    position: sticky;
    top: 20px;
    max-height: calc(100vh - 130px);
}

.panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 13px 16px;
    border-bottom: 1px solid var(--border-subtle);
    flex-shrink: 0;
}

.panel-title {
    margin: 0;
    font-size: 0.84rem;
    font-weight: 650;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-secondary);
}

.panel-meta {
    font-size: 0.76rem;
    font-weight: 500;
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
}

.panel-body {
    padding: 8px;
    overflow-y: auto;
}

.artist-group {
    margin-bottom: 14px;

    &:last-child {
        margin-bottom: 0;
    }
}

.artist-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 10px 4px;
    margin-bottom: 2px;
    border-bottom: 1px solid var(--border-subtle);

    .artist-name {
        font-size: 0.78rem;
        font-weight: 650;
        color: var(--text-secondary);
        letter-spacing: 0.01em;
    }

    .artist-count {
        font-size: 0.72rem;
        color: var(--text-muted);
        font-variant-numeric: tabular-nums;
    }
}

.empty-state {
    padding: 40px 16px;
    text-align: center;
    color: var(--text-muted);

    &.compact {
        padding: 28px 16px;
    }

    .empty-icon {
        font-size: 1.5rem;
        opacity: 0.35;
        margin-bottom: 10px;
    }

    .empty-title {
        margin: 0 0 12px;
        font-size: 0.88rem;
        color: var(--text-muted);
    }
}

@media (max-width: 1024px) {
    .library-grid {
        grid-template-columns: 1fr;
    }

    .side-panel {
        position: static;
        max-height: none;
    }
}

@media (max-width: 640px) {
    .home-page {
        padding: 16px 12px 28px;
    }

    .library-actions {
        width: 100%;
    }

    .search-box {
        max-width: none;
    }
}
</style>
