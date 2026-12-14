<script>
export default {
    props: {
        inline: {
            type: Boolean,
            default: false,
        },
        showWordmark: {
            type: Boolean,
            default: true,
        },
    },
};
</script>

<template>
    <router-link
        :class='{
            "navbar-brand": true,
            "inline": inline,
        }'
        to="/"
    >
        <img src="/icon.png" alt="It's MyTabs" class="brand-icon" />
        <span v-if="showWordmark" class="brand-wordmark">It's MyTabs</span>
    </router-link>
</template>

<style scoped lang="scss">
.navbar-brand {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    text-decoration: none;
    color: var(--text-primary);
    padding: 0;

    .brand-icon {
        width: 22px;
        height: 22px;
        border-radius: 5px;
        object-fit: contain;
        flex-shrink: 0;
    }

    .brand-wordmark {
        font-size: 0.9rem;
        font-weight: 600;
        letter-spacing: -0.02em;
        color: var(--text-primary);
        white-space: nowrap;
    }

    &:hover {
        opacity: 0.85;
        text-decoration: none;
    }
}
</style>
