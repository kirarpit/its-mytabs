<script>
import { defineComponent } from "vue";

export default defineComponent({
    props: {
        syncMethod: {
            type: String,
            default: null,
        },
        simpleSync: {
            type: Number,
            default: 0,
        },
        advancedSync: {
            type: String,
            default: "",
        },
    },
    emits: ["update:syncMethod", "update:simpleSync", "update:advancedSync"],
    data() {
        return {
            syncMethodInternal: null,
            simpleSyncInternal: 0,
            simpleSyncSecond: 0,
            advancedSyncInternal: "",
        };
    },
    watch: {
        syncMethodInternal(newMethod) {
            this.$emit("update:syncMethod", newMethod);
        },
        simpleSyncInternal(newSimpleSync) {
            this.$emit("update:simpleSync", newSimpleSync);
        },
        advancedSyncInternal(newAdvancedSync) {
            this.$emit("update:advancedSync", newAdvancedSync);
        },
        simpleSyncSecond(newSecond) {
            this.simpleSyncInternal = newSecond * 1000;
        },
    },
    mounted() {
        this.syncMethodInternal = this.syncMethod;
        this.simpleSyncInternal = this.simpleSync;
        this.advancedSyncInternal = this.advancedSync;

        this.simpleSyncSecond = this.simpleSyncInternal / 1000;
    },
});
</script>

<template>
    <div class="sync-options">
        <div class="sync-method-row">
            <label class="form-label mb-1">Sync Method</label>
            <div class="segmented-control">
                <button
                    type="button"
                    class="seg-btn"
                    :class='{ active: syncMethodInternal === "simple" }'
                    @click='syncMethodInternal = "simple"'
                >
                    Simple Sync
                </button>
                <button
                    type="button"
                    class="seg-btn"
                    :class='{ active: syncMethodInternal === "advanced" }'
                    @click='syncMethodInternal = "advanced"'
                >
                    Advanced Sync
                </button>
            </div>
        </div>

        <div v-if='syncMethodInternal === "simple"' class="sync-body">
            <label class="form-label">
                1st Bar Start Point
                <span class="sync-badge">{{ simpleSyncSecond }}s</span>
            </label>
            <p class="sync-hint">
                Best for songs with a steady tempo where the tab BPM matches the recording.
            </p>
            <div class="input-group sync-input-group">
                <input
                    type="number"
                    class="form-control"
                    step="0.1"
                    v-model="simpleSyncSecond"
                />
                <span class="input-group-text">sec</span>
            </div>
        </div>

        <div v-if='syncMethodInternal === "advanced"' class="sync-body">
            <label class="form-label">Advanced Sync Points</label>

            <div class="sync-hint-card">
                <p class="mb-2">Sync the song bar by bar using alphaTex directives:</p>
                <code>\sync {Bar} {Occurrence} {Offset}</code>
                <ul class="mt-2 mb-2">
                    <li><strong>Bar</strong>: 0 is the first bar</li>
                    <li><strong>Offset</strong>: Milliseconds (1000ms = 1s)</li>
                </ul>
                <p class="mb-0">
                    Visual tool:
                    <a href="https://alphatab.net/docs/playground" target="_blank" rel="noopener">
                        alphatab.net/docs/playground
                    </a>
                </p>
            </div>

            <textarea
                class="form-control sync-textarea"
                rows="8"
                v-model="advancedSyncInternal"
                :placeholder='"Example:\n\\sync 0 0 36\n\\sync 16 0 35425"'
            ></textarea>
        </div>
    </div>
</template>

<style scoped lang="scss">
.sync-options {
    display: flex;
    flex-direction: column;
    gap: 14px;
    margin-bottom: 16px;
}

.sync-method-row {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
}

.segmented-control {
    display: inline-flex;
    padding: 3px;
    background-color: var(--bg-subtle);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-sm);
    gap: 2px;

    .seg-btn {
        background: transparent;
        border: none;
        color: var(--text-secondary);
        font-size: 0.82rem;
        font-weight: 500;
        padding: 5px 12px;
        border-radius: 5px;
        cursor: pointer;
        transition: background-color 0.15s ease, color 0.15s ease;

        &:hover {
            color: var(--text-primary);
        }

        &.active {
            background-color: var(--accent);
            color: #fff;
            box-shadow: var(--shadow-sm);
        }
    }
}

.sync-body {
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.sync-badge {
    display: inline-block;
    margin-left: 6px;
    padding: 1px 7px;
    border-radius: var(--radius-pill);
    background-color: var(--accent-soft);
    color: var(--accent);
    font-size: 0.78rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
}

.sync-hint {
    margin: 0 0 4px;
    font-size: 0.82rem;
    color: var(--text-muted);
}

.sync-input-group {
    max-width: 200px;
}

.sync-hint-card {
    padding: 12px 14px;
    background-color: var(--bg-subtle);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    font-size: 0.82rem;
    color: var(--text-secondary);
    margin-bottom: 6px;

    code {
        display: inline-block;
        padding: 2px 7px;
        border-radius: 4px;
        background-color: var(--bg-app);
        color: var(--text-primary);
        font-size: 0.8rem;
    }

    ul {
        padding-left: 18px;
    }
}

.sync-textarea {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.84rem;
    line-height: 1.5;
}
</style>
