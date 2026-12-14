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
            <div class="title">{{ tab.title || "Untitled" }}</div>
            <div class="artist" v-if="showArtist && tab.artist">{{ tab.artist }}</div>
        </router-link>

        <div class="action-buttons" role="group" aria-label="Tab actions">
            <button type="button" class="icon-btn" @click="handleEdit" aria-label="Edit" title="Edit tab">
                <font-awesome-icon icon="pen" />
            </button>
            <button type="button" class="icon-btn danger" @click="handleDelete" aria-label="Delete" title="Delete tab">
                <font-awesome-icon icon="trash" />
            </button>
        </div>
    </div>
</template>

<style scoped lang="scss">
.tab-item {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 11px;
    border-radius: var(--radius-md);
    border: 1px solid transparent;
    transition: background-color 0.14s ease, border-color 0.14s ease;

    &:hover {
        background-color: var(--bg-hover);
        border-color: var(--border-subtle);

        .action-buttons {
            opacity: 1;
        }
    }

    .fav-btn {
        background: none;
        border: none;
        width: 26px;
        height: 26px;
        border-radius: var(--radius-sm);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 0.82rem;
        color: var(--text-muted);
        cursor: pointer;
        flex-shrink: 0;
        transition: color 0.15s ease, background-color 0.15s ease;

        &:hover {
            color: var(--warning);
            background-color: var(--warning-soft);
        }

        &.fav-active {
            color: var(--warning);
        }
    }

    .info {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        justify-content: center;
        text-decoration: none;

        .title {
            font-size: 0.9rem;
            font-weight: 550;
            color: var(--text-primary);
            line-height: 1.3;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }

        .artist {
            font-size: 0.78rem;
            color: var(--text-muted);
            margin-top: 1px;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
    }

    .action-buttons {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
        opacity: 0.45;
        transition: opacity 0.15s ease;
    }

    .icon-btn {
        width: 28px;
        height: 28px;
        border-radius: var(--radius-sm);
        border: 1px solid transparent;
        background: transparent;
        color: var(--text-muted);
        font-size: 0.76rem;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;

        &:hover {
            background-color: var(--bg-subtle);
            border-color: var(--border-subtle);
            color: var(--text-primary);
        }

        &.danger:hover {
            background-color: var(--danger-soft);
            border-color: rgba(239, 68, 68, 0.3);
            color: var(--danger);
        }
    }
}

.mobile .tab-item .action-buttons {
    opacity: 0.85;
}
</style>
