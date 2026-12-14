<script setup lang="ts">
import { useRoute } from "vue-router";
import { Notifications } from "@kyvg/vue3-notification";
import { computed, ref } from "vue";
const route = useRoute();

// @ts-ignore
const version = ref(appVersion);
const hideFooter = computed(() => route.meta?.hideFooter);
</script>

<template>
    <div class="app-shell">
        <!-- Add :key to disable vue router re-use the same component -->
        <router-view :key="route.fullPath" />

        <footer v-if="!hideFooter" class="app-footer">
            <div class="footer-inner">
                <span class="footer-brand">It's MyTabs</span>
                <span class="footer-sep">·</span>
                <span class="version">{{ version }}</span>
                <span class="footer-sep">·</span>
                <a href="https://github.com/louislam/its-mytabs" target="_blank" rel="noopener">GitHub</a>
            </div>
        </footer>

        <notifications position="bottom right" />
    </div>
</template>

<style lang="scss" scoped>
.app-shell {
    min-height: 100vh;
    display: flex;
    flex-direction: column;
}

.app-footer {
    margin-top: auto;
    padding: 16px 16px 20px;
    text-align: center;
    font-size: 0.78rem;
    color: var(--text-muted);

    .footer-inner {
        display: inline-flex;
        align-items: center;
        gap: 8px;
    }

    .footer-brand {
        font-weight: 500;
        color: var(--text-secondary);
    }

    .footer-sep {
        opacity: 0.4;
    }

    a {
        color: var(--text-muted);

        &:hover {
            color: var(--text-primary);
        }
    }
}

@media print {
    .app-footer,
    :deep(.vue-notification-group) {
        display: none !important;
    }
}
</style>
