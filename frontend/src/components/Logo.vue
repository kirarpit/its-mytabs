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
    gap: 10px;
    text-decoration: none;
    color: var(--text-primary);
    padding: 4px 2px;
    transition: opacity 0.15s ease;

    .brand-icon {
        width: 28px;
        height: 28px;
        border-radius: 7px;
        object-fit: contain;
        flex-shrink: 0;
    }

    .brand-wordmark {
        font-size: 0.96rem;
        font-weight: 650;
        letter-spacing: -0.02em;
        color: var(--text-primary);
        white-space: nowrap;
    }

    &:hover {
        opacity: 0.88;
        color: var(--text-primary);
    }
}
</style>
