<script>
import { defineComponent } from "vue";
import { getAuthStatus, signOutCurrent } from "../auth-client.ts";
import Logo from "../components/Logo.vue";

export default defineComponent({
    components: {
        Logo,
    },
    data() {
        return {
            isLoggedIn: false,
            authRole: null,
            authUser: null,
            ready: false,
            fixedNavbar: false,
        };
    },
    async mounted() {
        await this.refreshAuth();
    },
    watch: {
        async $route() {
            this.fixedNavbar = false;
            await this.refreshAuth();
        },
    },
    methods: {
        async refreshAuth() {
            const status = await getAuthStatus();
            this.isLoggedIn = status.loggedIn;
            this.authRole = status.role;
            this.authUser = status.user;
            this.ready = true;
        },
        async signOut() {
            await signOutCurrent(this.authRole);
            this.isLoggedIn = false;
            this.authRole = null;
            this.authUser = null;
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
                        <router-link to="/" exact-active-class="active" class="nav-item" v-if="isLoggedIn">
                            Tabs
                        </router-link>

                        <router-link to="/new-tab" class="nav-item" v-if="isLoggedIn">
                            New Tab
                        </router-link>

                        <router-link to="/settings" class="nav-item">
                            Settings
                        </router-link>
                    </div>

                    <div class="nav-group right" v-show="ready">
                        <span class="guest-badge" v-if='isLoggedIn && authRole === "guest"' title="Shared preview space">
                            Guest Space
                        </span>

                        <template v-else-if="isLoggedIn">
                            <span class="user-badge" v-if="authUser" :title="authUser.email">
                                {{ authUser.name }}
                            </span>
                            <a href="#" class="nav-item nav-action" @click.prevent="signOut()" title="Log out" data-testid="logout-btn">
                                <font-awesome-icon :icon='["fas", "arrow-right-from-bracket"]' class="nav-icon" />
                                <span class="nav-label">Log out</span>
                            </a>
                        </template>

                        <router-link to="/login" class="nav-item nav-action" v-else title="Log in">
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
    display: flex;
    align-items: center;

    .navbar-inner {
        width: 100%;
        padding: 0 14px;
        display: flex;
        align-items: center;
        gap: 18px;
    }

    .toolbar {
        flex: 1;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-width: 0;
    }

    .nav-group {
        display: flex;
        align-items: center;
        gap: 2px;
    }

    .nav-item {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 28px;
        padding: 0 9px;
        border-radius: var(--radius-sm);
        font-size: 0.84rem;
        font-weight: 500;
        color: var(--text-secondary);
        white-space: nowrap;
        text-decoration: none;
        transition: background-color 0.12s ease, color 0.12s ease;

        .nav-icon {
            font-size: 0.78rem;
        }

        &:hover {
            background-color: var(--bg-hover);
            color: var(--text-primary);
            text-decoration: none;
        }

        &.active {
            background-color: var(--bg-active);
            color: var(--text-primary);
        }
    }

    .nav-action {
        color: var(--text-muted);

        &:hover {
            color: var(--text-primary);
        }
    }

    .guest-badge,
    .user-badge {
        display: inline-flex;
        align-items: center;
        height: 24px;
        padding: 0 9px;
        border-radius: 999px;
        font-size: 0.74rem;
        font-weight: 600;
        color: var(--text-secondary);
        background-color: var(--bg-elevated);
        border: 1px solid var(--border-subtle);
        white-space: nowrap;
        margin-right: 4px;
    }
}

.dashboard-content {
    flex: 1;
    display: flex;
    flex-direction: column;
}

@media (max-width: 640px) {
    .my-navbar {
        .navbar-inner {
            padding: 0 10px;
            gap: 10px;
        }

        .nav-item {
            padding: 0 7px;
            font-size: 0.8rem;
        }

        .nav-action .nav-label {
            display: none;
        }
    }
}

@media print {
    .my-navbar {
        display: none !important;
    }

    .fixed-navbar {
        padding-top: 0 !important;
    }
}
</style>
