<script>
import { defineComponent } from "vue";
import { authClient, isLoggedIn } from "../auth-client.ts";
import Logo from "../components/Logo.vue";

export default defineComponent({
    components: {
        Logo,
    },
    data() {
        return {
            isLoggedIn: false,
            ready: false,
            fixedNavbar: false,
        };
    },
    async mounted() {
        this.isLoggedIn = await isLoggedIn();
        this.ready = true;
    },
    watch: {
        $route() {
            this.fixedNavbar = false;
        },
    },
    methods: {
        async signOut() {
            await authClient.signOut();
            this.$router.push("/login");
        },
        onSetFixedHeader(val) {
            this.fixedNavbar = val;
        },
    },
});
</script>

<template>
    <div
        class="dashboard-root"
        :class='{
            "fixed-navbar": fixedNavbar,
        }'
    >
        <header class="my-navbar">
            <div class="navbar-inner">
                <Logo />

                <nav class="toolbar" aria-label="Primary navigation">
                    <div class="nav-group left" v-show="ready">
                        <router-link to="/" exact-active-class="active" class="nav-pill" v-if="isLoggedIn">
                            <font-awesome-icon :icon='["fas", "folder"]' class="nav-icon" />
                            <span class="nav-label">Tabs</span>
                        </router-link>

                        <router-link to="/new-tab" class="nav-pill" v-if="isLoggedIn">
                            <font-awesome-icon :icon='["fas", "plus"]' class="nav-icon" />
                            <span class="nav-label">New Tab</span>
                        </router-link>

                        <router-link to="/settings" class="nav-pill">
                            <font-awesome-icon :icon='["fas", "gear"]' class="nav-icon" />
                            <span class="nav-label">Settings</span>
                        </router-link>
                    </div>

                    <div class="nav-group right" v-show="ready">
                        <a href="#" class="nav-pill nav-action" @click.prevent="signOut()" v-if="isLoggedIn" title="Log out">
                            <font-awesome-icon :icon='["fas", "arrow-right-from-bracket"]' class="nav-icon" />
                            <span class="nav-label">Log out</span>
                        </a>

                        <router-link to="/login" class="nav-pill nav-action" v-else title="Log in">
                            <font-awesome-icon :icon='["fas", "arrow-right-to-bracket"]' class="nav-icon" />
                            <span class="nav-label">Log in</span>
                        </router-link>
                    </div>
                </nav>
            </div>
        </header>

        <main class="dashboard-content">
            <router-view v-slot="{ Component }">
                <component :is="Component" @setFixedHeader="onSetFixedHeader" />
            </router-view>
        </main>
    </div>
</template>

<style lang="scss" scoped>
.dashboard-root {
    flex: 1;
    display: flex;
    flex-direction: column;
}

.fixed-navbar {
    padding-top: var(--nav-height);

    .my-navbar {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        z-index: 1000;
        width: 100%;
    }
}

.my-navbar {
    height: var(--nav-height);
    background-color: var(--bg-surface);
    border-bottom: 1px solid var(--border-subtle);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    display: flex;
    align-items: center;

    .navbar-inner {
        width: 100%;
        padding: 0 20px;
        display: flex;
        align-items: center;
        gap: 24px;
    }

    .toolbar {
        flex: 1;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        min-width: 0;
    }

    .nav-group {
        display: flex;
        align-items: center;
        gap: 4px;
    }

    .nav-pill {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        height: 32px;
        padding: 0 11px;
        border-radius: var(--radius-sm);
        font-size: 0.86rem;
        font-weight: 500;
        color: var(--text-secondary);
        transition: background-color 0.15s ease, color 0.15s ease;
        white-space: nowrap;

        .nav-icon {
            font-size: 0.82rem;
            opacity: 0.82;
        }

        &:hover {
            background-color: var(--bg-hover);
            color: var(--text-primary);

            .nav-icon {
                opacity: 1;
            }
        }

        &.active {
            background-color: var(--accent-soft);
            color: var(--text-primary);

            .nav-icon {
                color: var(--accent);
                opacity: 1;
            }
        }
    }

    .nav-action {
        color: var(--text-muted);

        &:hover {
            color: var(--text-primary);
        }
    }
}

.dashboard-content {
    flex: 1;
}

@media (max-width: 640px) {
    .my-navbar {
        .navbar-inner {
            padding: 0 12px;
            gap: 10px;
        }

        .nav-pill {
            padding: 0 9px;
            gap: 5px;
            font-size: 0.82rem;
        }

        .nav-action .nav-label {
            display: none;
        }
    }
}
</style>
