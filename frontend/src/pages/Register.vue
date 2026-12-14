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
            repeatPassword: "",
        };
    },
    async mounted() {
        const res = await fetch(baseURL + "/api/is-finish-setup");
        const isFinishSetup = await res.json();
        if (isFinishSetup) {
            this.$router.push("/");
        }
    },
    methods: {
        async submit() {
            if (this.password !== this.repeatPassword) {
                notify({
                    title: "Passwords do not match",
                    type: "error",
                });
                return;
            }

            this.processing = true;
            const { data, error } = await authClient.signUp.email({
                email: this.email,
                name: "Admin",
                password: this.password,
            });

            if (error) {
                notify({
                    title: error.message,
                    type: "error",
                });
            } else {
                this.$router.push("/");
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
                <h1 class="auth-title">Initial Setup</h1>
                <p class="auth-subtitle">{{ $t("Create your admin account") }}</p>
            </div>

            <form @submit.prevent="submit" class="auth-form">
                <div class="mb-3">
                    <label for="floatingInput" class="form-label">{{ $t("Email") }}</label>
                    <input
                        id="floatingInput"
                        v-model="email"
                        type="email"
                        class="form-control"
                        :placeholder='$t("Username")'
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
                        autocomplete="new-password"
                        required
                    />
                </div>

                <div class="mb-4">
                    <label for="repeat" class="form-label">{{ $t("Repeat Password") }}</label>
                    <input
                        id="repeat"
                        v-model="repeatPassword"
                        type="password"
                        class="form-control"
                        :placeholder='$t("Repeat Password")'
                        autocomplete="new-password"
                        required
                    />
                </div>

                <button class="w-100 btn btn-primary auth-submit" type="submit" :disabled="processing">
                    {{ processing ? "Creating..." : $t("Create") }}
                </button>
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

.auth-submit {
    height: 40px;
    font-size: 0.9rem;
}
</style>
