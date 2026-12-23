<script>
import { defineComponent } from "vue";
import { authClient } from "../auth-client.ts";
import { notify } from "@kyvg/vue3-notification";
import { baseURL } from "../app.js";
import Logo from "../components/Logo.vue";

export default defineComponent({
    components: { Logo },
    data() {
        return {
            processing: false,
            email: "",
            password: "",
            rememberMe: true,
            error: "",
        };
    },
    async mounted() {
        const res = await fetch(baseURL + "/api/is-finish-setup");
        const isFinishSetup = await res.json();
        if (!isFinishSetup) {
            this.$router.push("/register");
        }
    },
    methods: {
        async submit() {
            this.processing = true;
            this.error = "";

            const { data, error } = await authClient.signIn.email({
                email: this.email,
                password: this.password,
                rememberMe: this.rememberMe,
            });

            if (error) {
                this.error = error.message;
                notify({
                    title: error.message,
                    type: "error",
                });
            } else {
                // Clear any legacy guest cookie so only the private account session is active
                fetch(baseURL + "/api/guest/logout", {
                    method: "POST",
                    credentials: "include",
                }).catch(() => {});
                this.$router.push("/");
                notify({
                    title: "Logged in successfully",
                });
            }

            this.processing = false;
        },
    },
});
</script>

<template>
    <div class="auth-page" data-cy="setup-form">
        <div class="auth-card surface-card">
            <div class="auth-header">
                <Logo />
                <h1 class="auth-title">Welcome back</h1>
                <p class="auth-subtitle">Sign in to your private score library</p>
            </div>

            <form @submit.prevent="submit" class="auth-form">
                <div class="mb-3">
                    <label for="floatingInput" class="form-label">{{ $t("Email") }}</label>
                    <input
                        id="floatingInput"
                        v-model="email"
                        type="email"
                        class="form-control"
                        placeholder="you@example.com"
                        autocomplete="email"
                        required
                    />
                </div>

                <div class="mb-3">
                    <label for="floatingPassword" class="form-label">{{ $t("Password") }}</label>
                    <input
                        id="floatingPassword"
                        v-model="password"
                        type="password"
                        class="form-control"
                        :placeholder='$t("Password")'
                        autocomplete="current-password"
                        required
                    />
                </div>

                <div class="form-check mb-3">
                    <input class="form-check-input" id="rememberMe" type="checkbox" v-model="rememberMe" />
                    <label class="form-check-label" for="rememberMe">
                        {{ $t("Remember me") }}
                    </label>
                </div>

                <button class="w-100 btn btn-primary auth-submit" type="submit" :disabled="processing">
                    {{ processing ? "Signing in..." : $t("Log in") }}
                </button>

                <div class="auth-error" v-if="error">
                    {{ error }}
                </div>
            </form>
        </div>
    </div>
</template>

<style scoped lang="scss">
.auth-page {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 40px 16px;
}

.auth-card {
    width: 100%;
    max-width: 380px;
    padding: 32px 28px;
}

.auth-header {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    margin-bottom: 24px;
}

.auth-title {
    margin: 14px 0 4px;
    font-size: 1.25rem;
    font-weight: 650;
    letter-spacing: -0.02em;
    color: var(--text-primary);
}

.auth-subtitle {
    margin: 0;
    font-size: 0.84rem;
    color: var(--text-muted);
}

.auth-form {
    .form-check-label {
        font-size: 0.84rem;
        color: var(--text-secondary);
    }
}

.auth-submit {
    height: 40px;
    font-size: 0.9rem;
}

.auth-error {
    margin-top: 14px;
    padding: 10px 12px;
    border-radius: var(--radius-sm);
    background-color: var(--danger-soft);
    border: 1px solid rgba(239, 68, 68, 0.3);
    color: var(--danger);
    font-size: 0.84rem;
    text-align: center;
}
</style>
