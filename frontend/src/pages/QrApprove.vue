<script>
import { defineComponent } from "vue";
import { notify } from "@kyvg/vue3-notification";
import { baseURL } from "../app.js";
import Logo from "../components/Logo.vue";

export default defineComponent({
    components: { Logo },
    data() {
        return {
            loading: true,
            submitting: false,
            status: "loading", // loading | pending | approved | denied | expired | error
            loggedIn: false,
            deviceLabel: "",
            currentUser: null,
            expiresAt: 0,
            secondsLeft: 0,
            shortLived: true,
            error: "",
            countdownTimer: null,
        };
    },
    computed: {
        token() {
            return String(this.$route.params.token || "");
        },
        formattedCountdown() {
            const s = Math.max(0, this.secondsLeft);
            const mins = Math.floor(s / 60);
            const secs = s % 60;
            return `${mins}:${secs.toString().padStart(2, "0")}`;
        },
    },
    async mounted() {
        await this.loadInfo();
    },
    beforeUnmount() {
        this.stopCountdown();
    },
    methods: {
        stopCountdown() {
            if (this.countdownTimer) {
                clearInterval(this.countdownTimer);
                this.countdownTimer = null;
            }
        },
        startCountdown() {
            this.stopCountdown();
            const update = () => {
                const left = Math.max(0, Math.ceil((this.expiresAt - Date.now()) / 1000));
                this.secondsLeft = left;
                if (left <= 0 && this.status === "pending") {
                    this.status = "expired";
                    this.stopCountdown();
                }
            };
            update();
            this.countdownTimer = setInterval(update, 1000);
        },
        async loadInfo() {
            this.loading = true;
            this.error = "";
            try {
                const res = await fetch(baseURL + `/api/qr-login/info/${encodeURIComponent(this.token)}`, {
                    credentials: "include",
                });
                const data = await res.json();
                if (!res.ok || !data.ok) {
                    throw new Error(data.msg || "Could not load sign-in request");
                }
                this.status = data.status || "expired";
                this.loggedIn = !!data.loggedIn;
                this.deviceLabel = data.deviceLabel || "Another device";
                this.currentUser = data.currentUser || null;
                this.expiresAt = data.expiresAt || 0;

                if (this.status === "pending" && this.expiresAt > Date.now()) {
                    this.startCountdown();
                }
            } catch (e) {
                this.status = "error";
                this.error = e?.message || "Could not verify QR code.";
            } finally {
                this.loading = false;
            }
        },
        goToLogin() {
            this.$router.push({
                path: "/login",
                query: { redirect: this.$route.fullPath },
            });
        },
        async approve() {
            if (this.submitting) return;
            this.submitting = true;
            this.error = "";
            try {
                const res = await fetch(baseURL + `/api/qr-login/approve/${encodeURIComponent(this.token)}`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    credentials: "include",
                    body: JSON.stringify({ shortLived: this.shortLived }),
                });
                const data = await res.json();
                if (!res.ok || !data.ok) {
                    if (res.status === 410) {
                        this.status = "expired";
                    }
                    throw new Error(data.msg || "Approval failed");
                }
                this.stopCountdown();
                this.status = "approved";
                notify({ title: "Device signed in" });
            } catch (e) {
                this.error = e?.message || "Could not approve sign-in";
                notify({ title: this.error, type: "error" });
            } finally {
                this.submitting = false;
            }
        },
        async deny() {
            if (this.submitting) return;
            this.submitting = true;
            this.error = "";
            try {
                const res = await fetch(baseURL + `/api/qr-login/deny/${encodeURIComponent(this.token)}`, {
                    method: "POST",
                    credentials: "include",
                });
                const data = await res.json();
                if (!res.ok || !data.ok) {
                    if (res.status === 410) {
                        this.status = "expired";
                        return;
                    }
                    throw new Error(data.msg || "Could not deny request");
                }
                this.stopCountdown();
                this.status = "denied";
            } catch (e) {
                this.error = e?.message || "Could not deny request";
            } finally {
                this.submitting = false;
            }
        },
    },
});
</script>

<template>
    <div class="auth-page">
        <div class="auth-card surface-card">
            <div class="auth-header">
                <Logo />
                <h1 class="auth-title">Approve Device Sign-In</h1>
                <p class="auth-subtitle" v-if="status === 'pending' && loggedIn">
                    Confirm you want to sign in on another device
                </p>
            </div>

            <div v-if="loading" class="qr-state">
                <div class="spinner-border spinner-border-sm text-secondary mb-2" role="status"></div>
                <p class="qr-state-text">Checking sign-in request…</p>
            </div>

            <div v-else-if="status === 'expired'" class="qr-state">
                <div class="status-pill status-pill-muted">Expired</div>
                <p class="qr-state-text">
                    This QR code has expired or was already used. Refresh the code on the other device and scan again.
                </p>
                <router-link to="/" class="btn btn-outline-secondary w-100 mt-2">
                    Go to MyTabs
                </router-link>
            </div>

            <div v-else-if="status === 'approved'" class="qr-state">
                <div class="status-pill status-pill-success">Approved</div>
                <p class="qr-state-title">You're signed in!</p>
                <p class="qr-state-text">
                    {{ deviceLabel }} now has access to your MyTabs library. You can safely close this page.
                </p>
                <router-link to="/" class="btn btn-primary w-100 mt-2">
                    Open MyTabs
                </router-link>
            </div>

            <div v-else-if="status === 'denied'" class="qr-state">
                <div class="status-pill status-pill-danger">Denied</div>
                <p class="qr-state-text">
                    The sign-in request from {{ deviceLabel }} was declined.
                </p>
                <router-link to="/" class="btn btn-outline-secondary w-100 mt-2">
                    Go to MyTabs
                </router-link>
            </div>

            <div v-else-if="status === 'pending' && !loggedIn" class="qr-state">
                <div class="info-box">
                    <div class="info-row">
                        <span class="info-label">Device</span>
                        <span class="info-value">{{ deviceLabel }}</span>
                    </div>
                    <div class="info-row">
                        <span class="info-label">Expires in</span>
                        <span class="info-value mono">{{ formattedCountdown }}</span>
                    </div>
                </div>
                <p class="qr-state-text">
                    Sign in to your MyTabs account on this device first — you'll be brought right back here to approve.
                </p>
                <button type="button" class="btn btn-primary w-100 auth-submit" @click="goToLogin">
                    Sign in to continue
                </button>
            </div>

            <div v-else-if="status === 'pending' && loggedIn" class="qr-approve-body">
                <div class="info-box">
                    <div class="info-row">
                        <span class="info-label">Device</span>
                        <span class="info-value">{{ deviceLabel }}</span>
                    </div>
                    <div class="info-row" v-if="currentUser">
                        <span class="info-label">Account</span>
                        <span class="info-value">{{ currentUser.email }}</span>
                    </div>
                    <div class="info-row">
                        <span class="info-label">Expires in</span>
                        <span class="info-value mono">{{ formattedCountdown }}</span>
                    </div>
                </div>

                <label class="temp-session-box" for="shortLivedCheck">
                    <input
                        id="shortLivedCheck"
                        v-model="shortLived"
                        type="checkbox"
                        class="form-check-input mt-0"
                    />
                    <span class="temp-session-copy">
                        <span class="temp-session-title">Temporary 24-hour session</span>
                        <span class="temp-session-hint">Recommended on a shared or teacher's device</span>
                    </span>
                </label>

                <button
                    type="button"
                    class="btn btn-primary w-100 auth-submit mb-2"
                    :disabled="submitting"
                    @click="approve"
                >
                    {{ submitting ? "Approving..." : "Approve Sign-In" }}
                </button>

                <button
                    type="button"
                    class="btn btn-outline-secondary w-100 auth-secondary"
                    :disabled="submitting"
                    @click="deny"
                >
                    Deny
                </button>

                <div class="auth-error" v-if="error">
                    {{ error }}
                </div>
            </div>

            <div v-else class="qr-state">
                <div class="auth-error">{{ error || "Something went wrong." }}</div>
                <router-link to="/" class="btn btn-outline-secondary w-100 mt-3">
                    Go to MyTabs
                </router-link>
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
    max-width: 400px;
    padding: 32px 28px;
}

.auth-header {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    margin-bottom: 22px;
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

.qr-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
}

.qr-state-title {
    margin: 10px 0 4px;
    font-size: 1.02rem;
    font-weight: 600;
    color: var(--text-primary);
}

.qr-state-text {
    margin: 8px 0 14px;
    font-size: 0.86rem;
    color: var(--text-secondary);
    line-height: 1.45;
}

.status-pill {
    display: inline-flex;
    align-items: center;
    padding: 4px 12px;
    border-radius: 999px;
    font-size: 0.78rem;
    font-weight: 600;
    letter-spacing: 0.01em;
}

.status-pill-success {
    background-color: var(--accent-soft);
    border: 1px solid var(--accent-border);
    color: var(--accent);
}

.status-pill-danger {
    background-color: var(--danger-soft);
    border: 1px solid rgba(239, 68, 68, 0.35);
    color: var(--danger);
}

.status-pill-muted {
    background-color: var(--bg-subtle);
    border: 1px solid var(--border-subtle);
    color: var(--text-secondary);
}

.info-box {
    width: 100%;
    padding: 12px 14px;
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
    border: 1px solid var(--border-subtle);
    margin-bottom: 16px;
    text-align: left;
}

.info-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    font-size: 0.84rem;
    padding: 4px 0;

    & + & {
        border-top: 1px solid var(--border-subtle);
        padding-top: 7px;
        margin-top: 3px;
    }
}

.info-label {
    color: var(--text-muted);
    flex-shrink: 0;
}

.info-value {
    color: var(--text-primary);
    font-weight: 550;
    text-align: right;
    word-break: break-word;
}

.mono {
    font-variant-numeric: tabular-nums;
}

.temp-session-box {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 11px 12px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-subtle);
    background-color: var(--bg-surface);
    margin-bottom: 16px;
    cursor: pointer;

    .form-check-input {
        margin-top: 2px !important;
        flex-shrink: 0;
    }
}

.temp-session-copy {
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.temp-session-title {
    font-size: 0.85rem;
    font-weight: 550;
    color: var(--text-primary);
}

.temp-session-hint {
    font-size: 0.77rem;
    color: var(--text-muted);
}

.auth-submit {
    height: 40px;
    font-size: 0.9rem;
}

.auth-secondary {
    height: 38px;
    font-size: 0.88rem;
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
    width: 100%;
}
</style>
