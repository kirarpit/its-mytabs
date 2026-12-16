<script>
import { defineComponent } from "vue";
import { notify } from "@kyvg/vue3-notification";
import { baseURL } from "../app.js";

export default defineComponent({
    props: {
        tab: {
            type: Object,
            required: true,
        },
        showArtist: {
            type: Boolean,
            default: true,
        },
        showFolder: {
            type: Boolean,
            default: false,
        },
    },

    emits: ["delete", "favToggled"],

    methods: {
        handleEdit() {
            this.$router.push(`/tab/${this.tab.id}/edit/info`);
        },

        handleDelete() {
            this.$emit("delete", this.tab.id, this.tab.title, this.tab.artist);
        },

        async toggleFav() {
            const newFavStatus = !this.tab.fav;

            try {
                const res = await fetch(baseURL + `/api/tab/${this.tab.id}/fav`, {
                    method: "POST",
                    credentials: "include",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                        fav: newFavStatus,
                    }),
                });

                if (res.status === 200) {
                    this.tab.fav = newFavStatus;
                    this.$emit("favToggled");
                } else {
                    const data = await res.json();
                    throw new Error(data.message || "Failed to update favorite status");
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
    <div class="tab-item">
        <button
            type="button"
            class="fav-btn"
            @click="toggleFav"
            :class='{ "fav-active": tab.fav }'
            :aria-label='tab.fav ? "Remove from favorites" : "Add to favorites"'
            :title='tab.fav ? "Unfavorite" : "Favorite"'
        >
            <font-awesome-icon :icon='tab.fav ? "star" : ["far", "star"]' />
        </button>

        <router-link class="info" :to="`/tab/${tab.id}`">
            <span class="title">{{ tab.title || "Untitled" }}</span>
            <span class="artist" v-if="showArtist && tab.artist">{{ tab.artist }}</span>
            <span class="folder-badge" v-if="showFolder && tab.folder">
                <font-awesome-icon :icon='["fas", "folder"]' class="folder-badge-icon" />
                {{ tab.folder }}
            </span>
        </router-link>

        <div class="action-buttons" role="group" aria-label="Tab actions">
            <button type="button" class="icon-btn" @click="handleEdit" aria-label="Edit" title="Edit">
                <font-awesome-icon icon="pen" />
            </button>
            <button type="button" class="icon-btn danger" @click="handleDelete" aria-label="Delete" title="Delete">
                <font-awesome-icon icon="trash" />
            </button>
        </div>
    </div>
</template>

<style scoped lang="scss">
.tab-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    border-bottom: 1px solid var(--border-subtle);
    transition: background-color 0.1s ease;

    &:last-child {
        border-bottom: none;
    }

    &:hover {
        background-color: var(--bg-hover);

        .action-buttons {
            opacity: 1;
        }
    }

    .fav-btn {
        background: none;
        border: none;
        width: 22px;
        height: 22px;
        border-radius: 3px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 0.76rem;
        color: var(--text-muted);
        cursor: pointer;
        flex-shrink: 0;

        &:hover,
        &.fav-active {
            color: var(--warning);
        }
    }

    .info {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: baseline;
        gap: 8px;
        text-decoration: none;

        &:hover {
            text-decoration: none;
        }

        .title {
            font-size: 0.86rem;
            font-weight: 500;
            color: var(--text-primary);
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        .artist {
            font-size: 0.78rem;
            color: var(--text-muted);
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            flex-shrink: 1;
        }

        .folder-badge {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            font-size: 0.7rem;
            color: var(--text-secondary);
            background-color: var(--bg-subtle);
            border: 1px solid var(--border-subtle);
            border-radius: 999px;
            padding: 1px 7px;
            white-space: nowrap;
            flex-shrink: 0;
        }

        .folder-badge-icon {
            font-size: 0.64rem;
            color: var(--text-muted);
        }
    }

    .action-buttons {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        flex-shrink: 0;
        opacity: 0;
        transition: opacity 0.12s ease;
    }

    .icon-btn {
        width: 24px;
        height: 24px;
        border-radius: 3px;
        border: none;
        background: transparent;
        color: var(--text-muted);
        font-size: 0.72rem;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;

        &:hover {
            background-color: var(--bg-subtle);
            color: var(--text-primary);
        }

        &.danger:hover {
            background-color: var(--danger-soft);
            color: var(--danger);
        }
    }
}

.mobile .tab-item .action-buttons {
    opacity: 0.85;
}
</style>
