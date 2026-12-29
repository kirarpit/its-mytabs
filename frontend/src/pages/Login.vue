<script>
import { defineComponent } from "vue";
import { authClient } from "../auth-client.ts";
import { notify } from "@kyvg/vue3-notification";
import { baseURL } from "../app.js";
import Logo from "../components/Logo.vue";
import QRCode from "qrcode";

export default defineComponent({
    components: { Logo },
    data() {
        return {
            mode: "password", // "password" | "qr"
            processing: false,
            email: "",
            password: "",
            rememberMe: true,
            error: "",

            // QR login state
            qrLoading: false,
            qrDataUrl: "",
            qrToken: "",
            qrPollSecret: "",
            qrExpiresAt: 0,
            qrSecondsLeft: 0,
            qrStatus: "idle", // idle | pending | denied | expired | error
            qrError: "",
            qrPollTimer: null,
            qrCountdownTimer: null,
            qrPollInFlight: false,
        };
    },
    computed: {
        qrFormattedCountdown() {
            const s = Math.max(0, this.qrSecondsLeft);
            const mins = Math.floor(s / 60);
            const secs = s % 60;
            return `${mins}:${secs.toString().padStart(2, "0")}`;
        },
    },
    async mounted() {
        const res = await fetch(baseURL + "/api/is-finish-setup");
        const isFinishSetup = await res.json();
        if (!isFinishSetup) {
            this.$router.push("/register");
            return;
        }
        if (this.$route.query.mode === "qr") {
            this.switchMode("qr");
        }
    },
    beforeUnmount() {
        this.stopQrTimers();
    },
    methods: {
        getSafeRedirect() {
            const raw = this.$route.query.redirect;
            if (typeof raw === "string" && raw.startsWith("/") && !raw.startsWith("//")) {
                return raw;
            }
            return "/";
        },
        switchMode(nextMode) {
            if (this.mode === nextMode) return;
            this.mode = nextMode;
            this.error = "";
            if (nextMode === "qr") {
                this.startQrLogin();
            } else {
                this.stopQrTimers();
            }
        },
        stopQrTimers() {
            if (this.qrPollTimer) {
                clearInterval(this.qrPollTimer);
                this.qrPollTimer = null;
            }
            if (this.qrCountdownTimer) {
                clearInterval(this.qrCountdownTimer);
                this.qrCountdownTimer = null;
            }
            this.qrPollInFlight = false;
        },
        async startQrLogin() {
            this.stopQrTimers();
            this.qrLoading = true;
            this.qrError = "";
            this.qrStatus = "pending";
            this.qrDataUrl = "";
            try {
                const res = await fetch(baseURL + "/api/qr-login/create", {
                    method: "POST",
                    credentials: "include",
                });
                const data = await res.json();
                if (!res.ok || !data.ok || !data.token || !data.pollSecret) {
                    throw new Error(data.msg || "Could not generate QR code");
                }
                this.qrToken = data.token;
                this.qrPollSecret = data.pollSecret;
                this.qrExpiresAt = data.expiresAt || (Date.now() + 180000);

                const approveUrl = `${window.location.origin}/qr-login/${encodeURIComponent(data.token)}`;
                this.qrDataUrl = await QRCode.toDataURL(approveUrl, {
                    width: 224,
                    margin: 2,
                    color: {
                        dark: "#111111",
                        light: "#ffffff",
                    },
                });

                const updateCountdown = () => {
                    const left = Math.max(0, Math.ceil((this.qrExpiresAt - Date.now()) / 1000));
                    this.qrSecondsLeft = left;
                    if (left <= 0 && this.qrStatus === "pending") {
                        this.qrStatus = "expired";
                        this.stopQrTimers();
                    }
                };
                updateCountdown();
                this.qrCountdownTimer = setInterval(updateCountdown, 1000);
                this.qrPollTimer = setInterval(() => this.pollQrLogin(), 1500);
            } catch (e) {
                this.qrStatus = "error";
                this.qrError = e?.message || "Could not generate QR code";
            } finally {
                this.qrLoading = false;
            }
        },
        async pollQrLogin() {
            if (this.qrPollInFlight || this.qrStatus !== "pending" || !this.qrToken) return;
            this.qrPollInFlight = true;
            try {
                const res = await fetch(baseURL + "/api/qr-login/poll", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    credentials: "include",
                    body: JSON.stringify({
                        token: this.qrToken,
                        pollSecret: this.qrPollSecret,
                    }),
                });
                const data = await res.json();
                if (!res.ok || !data.ok) return;

                if (data.status === "claimed") {
                    this.stopQrTimers();
                    notify({ title: "Signed in successfully" });
                    this.$router.push(this.getSafeRedirect());
                } else if (data.status === "denied") {
                    this.stopQrTimers();
                    this.qrStatus = "denied";
                } else if (data.status === "expired") {
                    this.stopQrTimers();
                    this.qrStatus = "expired";
                }
            } catch {
                // Transient network blip — keep polling until expiry
            } finally {
                this.qrPollInFlight = false;
            }
        },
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
                this.$router.push(this.getSafeRedirect());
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

            <div class="auth-mode-tabs" role="tablist" aria-label="Sign-in method">
                <button
                    type="button"
                    role="tab"
                    class="auth-mode-tab"
                    :class="{ active: mode === 'password' }"
                    :aria-selected="mode === 'password'"
                    @click="switchMode('password')"
                >
                    Password
                </button>
                <button
                    type="button"
                    role="tab"
                    class="auth-mode-tab"
                    :class="{ active: mode === 'qr' }"
                    :aria-selected="mode === 'qr'"
                    @click="switchMode('qr')"
                >
                    QR Code
                </button>
            </div>

            <form v-if="mode === 'password'" @submit.prevent="submit" class="auth-form">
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

            <div v-else class="qr-panel">
                <div v-if="qrLoading" class="qr-placeholder">
                    <div class="spinner-border spinner-border-sm text-secondary" role="status"></div>
                    <span>Generating QR code…</span>
                </div>

                <div v-else-if="qrStatus === 'pending' && qrDataUrl" class="qr-active">
                    <div class="qr-frame">
                        <img :src="qrDataUrl" alt="Scan to sign in" class="qr-image" width="212" height="212" />
                    </div>
                    <p class="qr-instructions">
                        Scan with your phone's camera to sign in without typing your password.
                    </p>
                    <div class="qr-meta">
                        <span class="qr-waiting-dot"></span>
                        <span>Expires in <strong class="mono">{{ qrFormattedCountdown }}</strong></span>
                        <span class="qr-meta-sep">·</span>
                        <button type="button" class="qr-refresh-link" @click="startQrLogin">
                            Refresh
                        </button>
                    </div>
                </div>

                <div v-else class="qr-ended">
                    <p class="qr-ended-msg" v-if="qrStatus === 'denied'">
                        Sign-in request was declined on your phone.
                    </p>
                    <p class="qr-ended-msg" v-else-if="qrStatus === 'expired'">
                        This QR code has expired.
                    </p>
                    <p class="qr-ended-msg" v-else>
                        {{ qrError || "Could not load QR code." }}
                    </p>
                    <button type="button" class="btn btn-primary w-100 auth-submit" @click="startQrLogin">
                        Generate new QR code
                    </button>
                </div>
            </div>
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
    margin-bottom: 20px;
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

.auth-mode-tabs {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px;
    padding: 4px;
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
    border: 1px solid var(--border-subtle);
    margin-bottom: 20px;
}

.auth-mode-tab {
    border: none;
    background: transparent;
    color: var(--text-secondary);
    font-size: 0.84rem;
    font-weight: 550;
    padding: 7px 10px;
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition: background-color 0.12s ease, color 0.12s ease, box-shadow 0.12s ease;

    &:hover:not(.active) {
        color: var(--text-primary);
    }

    &.active {
        background-color: var(--bg-surface);
        color: var(--text-primary);
        box-shadow: var(--shadow-sm);
    }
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

.qr-panel {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
}

.qr-placeholder {
    width: 236px;
    height: 236px;
    border-radius: var(--radius-lg);
    background-color: var(--bg-subtle);
    border: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    color: var(--text-muted);
    font-size: 0.84rem;
}

.qr-active {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 100%;
}

.qr-frame {
    background-color: #ffffff;
    padding: 12px;
    border-radius: 10px;
    border: 1px solid var(--border-subtle);
    box-shadow: var(--shadow-sm);
    display: inline-flex;
    align-items: center;
    justify-content: center;
}

.qr-image {
    display: block;
    width: 212px;
    height: 212px;
    border-radius: 4px;
}

.qr-instructions {
    margin: 14px 0 10px;
    font-size: 0.84rem;
    color: var(--text-secondary);
    line-height: 1.45;
    max-width: 280px;
}

.qr-meta {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.8rem;
    color: var(--text-muted);
}

.qr-waiting-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background-color: var(--accent);
    display: inline-block;
    animation: qr-pulse 1.8s ease-in-out infinite;
}

@keyframes qr-pulse {
    0%,
    100% {
        opacity: 1;
    }
    50% {
        opacity: 0.35;
    }
}

.qr-meta-sep {
    opacity: 0.5;
}

.qr-refresh-link {
    border: none;
    background: none;
    padding: 0;
    font-size: 0.8rem;
    font-weight: 550;
    color: var(--text-primary);
    cursor: pointer;

    &:hover {
        text-decoration: underline;
    }
}

.qr-ended {
    width: 100%;
    padding: 20px 0 4px;
}

.qr-ended-msg {
    margin: 0 0 16px;
    font-size: 0.86rem;
    color: var(--text-secondary);
}

.mono {
    font-variant-numeric: tabular-nums;
}
</style>
