<script lang="ts">
import { defineComponent } from "vue";
import { SettingSchema } from "../zod.ts";
import { applyAppTheme, baseURL, checkFetch, generalError, getSetting, successMessage } from "../app.js";
import { authClient, getAuthStatus } from "../auth-client.ts";
import type { AuthUser } from "../auth-client.ts";
import { ScrollMode } from "@coderline/alphatab";

export default defineComponent({
    computed: {
        ScrollMode() {
            return ScrollMode;
        },
    },
    data() {
        return {
            setting: {
                appTheme: "light",
                scoreColor: "light",
                noteColor: "rocksmith",
                cursor: "instant",
                scoreStyle: "score",
                groupByArtist: false,
                showKeySignature: false,
                showSyncOffset: true,
                scrollMode: ScrollMode.Continuous,
                scale: 1,
                toolbarAutoHide: false,
                preferredInstrument: "none",
                fullContrastVoices: true,
                barsPerRow: -1,
                stretchForce: 1,
                fingeringMode: "score",
                showLeftHandFingering: true,
                showRightHandFingering: true,
                visualSyncOffsetMs: 0,
            },
            isProcessing: false,
            authRole: null as "owner" | "user" | "guest" | null,
            authUser: null as AuthUser | null,
            currentPassword: "",
            newPassword: "",
            confirmPassword: "",
            changingPassword: false,
            passwordError: "",
            passwordSuccess: "",
            adminUsers: [] as Array<{ id: string; name: string; email: string; role: string }>,
            newUserName: "",
            newUserEmail: "",
            newUserPassword: "",
            creatingUser: false,
            createUserError: "",
        };
    },
    async mounted() {
        this.setting = getSetting();
        const status = await getAuthStatus();
        this.authRole = status.role;
        this.authUser = status.user;
        if (this.authRole === "owner") {
            await this.loadAdminUsers();
        }
    },
    methods: {
        async loadFromServer() {
            const ok = window.confirm("This will overwrite your local settings. Are you sure?");
            if (!ok) {
                return;
            }

            try {
                this.isProcessing = true;
                const res = await fetch(baseURL + `/api/settings`, {
                    credentials: "include",
                });
                await checkFetch(res);
                const data = await res.json();
                const serverSetting = data.setting || {};
                const parsed = SettingSchema.parse(serverSetting);
                this.setting = parsed;
                localStorage.setItem("userSetting", JSON.stringify(parsed));
                successMessage("Settings loaded from server");
            } catch (e) {
                generalError(e);
            } finally {
                this.isProcessing = false;
            }
        },

        async saveToServer() {
            const ok = window.confirm("This will overwrite the settings stored on the server. Are you sure?");
            if (!ok) {
                return;
            }

            try {
                this.isProcessing = true;
                const parsedSetting = SettingSchema.parse(this.setting);
                const res = await fetch(baseURL + `/api/settings`, {
                    method: "POST",
                    credentials: "include",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify(parsedSetting),
                });
                await checkFetch(res);
                successMessage("Settings saved to server");
            } catch (e) {
                generalError(e);
            } finally {
                this.isProcessing = false;
            }
        },

        async resetToDefault() {
            const ok = window.confirm(
                "Are you sure you want to reset your local settings? This will not affect the settings stored on the server.",
            );
            if (!ok) {
                return;
            }

            try {
                const defaults = SettingSchema.parse({});
                this.setting = defaults;
                localStorage.setItem("userSetting", JSON.stringify(defaults));
                successMessage("Reset to default settings successfully");
            } catch (e) {
                generalError(e);
            }
        },

        async changePassword() {
            this.passwordError = "";
            this.passwordSuccess = "";

            if (this.newPassword.length < 8) {
                this.passwordError = "New password must be at least 8 characters.";
                return;
            }
            if (this.newPassword !== this.confirmPassword) {
                this.passwordError = "New passwords do not match.";
                return;
            }

            this.changingPassword = true;
            try {
                const { error } = await authClient.changePassword({
                    currentPassword: this.currentPassword,
                    newPassword: this.newPassword,
                    revokeOtherSessions: true,
                });
                if (error) {
                    this.passwordError = error.message || "Failed to change password.";
                } else {
                    this.currentPassword = "";
                    this.newPassword = "";
                    this.confirmPassword = "";
                    this.passwordSuccess = "Password updated successfully.";
                    successMessage("Password updated successfully");
                }
            } catch (e) {
                this.passwordError = e instanceof Error ? e.message : "Failed to change password.";
            } finally {
                this.changingPassword = false;
            }
        },

        async loadAdminUsers() {
            try {
                const res = await fetch(baseURL + "/api/admin/users", {
                    credentials: "include",
                });
                if (res.ok) {
                    const data = await res.json();
                    if (data.ok && Array.isArray(data.users)) {
                        this.adminUsers = data.users;
                    }
                }
            } catch {
                // ignore
            }
        },

        async createUser() {
            this.createUserError = "";
            if (!this.newUserName.trim() || !this.newUserEmail.trim() || this.newUserPassword.length < 8) {
                this.createUserError = "Provide name, valid email, and a password of at least 8 characters.";
                return;
            }
            this.creatingUser = true;
            try {
                const res = await fetch(baseURL + "/api/admin/users", {
                    method: "POST",
                    credentials: "include",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        name: this.newUserName.trim(),
                        email: this.newUserEmail.trim(),
                        password: this.newUserPassword,
                    }),
                });
                const data = await res.json();
                if (!res.ok || !data.ok) {
                    this.createUserError = data.msg || data.error || "Failed to create account.";
                } else {
                    this.newUserName = "";
                    this.newUserEmail = "";
                    this.newUserPassword = "";
                    successMessage(`Created account for ${data.user.email}`);
                    await this.loadAdminUsers();
                }
            } catch (e) {
                this.createUserError = e instanceof Error ? e.message : "Failed to create account.";
            } finally {
                this.creatingUser = false;
            }
        },
    },
    watch: {
        setting: {
            handler(newSetting) {
                const parsedSetting = SettingSchema.parse(newSetting);
                localStorage.setItem("userSetting", JSON.stringify(parsedSetting));
                applyAppTheme(parsedSetting.appTheme);
            },
            deep: true,
        },
    },
});
</script>

<template>
    <div class="settings-page">
        <h1 class="page-title">Settings</h1>

        <!-- Account & Change Password (for any signed-in user) -->
        <section class="settings-card" v-if='authUser && (authRole === "owner" || authRole === "user")' data-testid="account-card">
            <div class="card-section-header">Account &amp; Security</div>

            <div class="setting-row">
                <span class="setting-label">Signed in as</span>
                <span class="account-identity">
                    <strong>{{ authUser.name }}</strong>
                    <span class="account-email">{{ authUser.email }}</span>
                </span>
            </div>

            <form class="password-form" @submit.prevent="changePassword">
                <div class="password-form-title">Change Password</div>
                <div class="password-grid">
                    <input
                        v-model="currentPassword"
                        type="password"
                        class="form-control form-control-sm"
                        placeholder="Current password"
                        autocomplete="current-password"
                        required
                        data-testid="current-password-input"
                    />
                    <input
                        v-model="newPassword"
                        type="password"
                        class="form-control form-control-sm"
                        placeholder="New password (8+ chars)"
                        autocomplete="new-password"
                        minlength="8"
                        required
                        data-testid="new-password-input"
                    />
                    <input
                        v-model="confirmPassword"
                        type="password"
                        class="form-control form-control-sm"
                        placeholder="Confirm new password"
                        autocomplete="new-password"
                        minlength="8"
                        required
                        data-testid="confirm-password-input"
                    />
                </div>
                <div class="password-form-footer">
                    <span class="form-msg error" v-if="passwordError" data-testid="password-error">{{ passwordError }}</span>
                    <span class="form-msg success" v-else-if="passwordSuccess" data-testid="password-success">{{ passwordSuccess }}</span>
                    <span v-else></span>
                    <button
                        type="submit"
                        class="btn btn-primary btn-sm"
                        :disabled="changingPassword"
                        data-testid="change-password-btn"
                    >
                        {{ changingPassword ? "Updating..." : "Update Password" }}
                    </button>
                </div>
            </form>
        </section>

        <!-- Admin User Management (primary owner only) -->
        <section class="settings-card" v-if='authRole === "owner"' data-testid="admin-users-card">
            <div class="card-section-header">User Accounts (Admin)</div>

            <div class="setting-row" v-for="u in adminUsers" :key="u.id">
                <span class="setting-label">
                    <strong>{{ u.name }}</strong>
                    <span class="account-email ms-2">{{ u.email }}</span>
                </span>
                <span class="role-pill">{{ u.role === "owner" ? "Admin" : "Private User" }}</span>
            </div>

            <form class="password-form" @submit.prevent="createUser">
                <div class="password-form-title">Add Private Account</div>
                <div class="password-grid">
                    <input
                        v-model="newUserName"
                        type="text"
                        class="form-control form-control-sm"
                        placeholder="Name"
                        required
                    />
                    <input
                        v-model="newUserEmail"
                        type="email"
                        class="form-control form-control-sm"
                        placeholder="Email"
                        required
                    />
                    <input
                        v-model="newUserPassword"
                        type="password"
                        class="form-control form-control-sm"
                        placeholder="Initial password (8+ chars)"
                        minlength="8"
                        required
                    />
                </div>
                <div class="password-form-footer">
                    <span class="form-msg error" v-if="createUserError">{{ createUserError }}</span>
                    <span v-else></span>
                    <button type="submit" class="btn btn-secondary btn-sm" :disabled="creatingUser">
                        {{ creatingUser ? "Creating..." : "Create Account" }}
                    </button>
                </div>
            </form>
        </section>

        <section class="settings-card">
            <div class="card-section-header">Score &amp; Display</div>

            <div class="setting-row">
                <label for="appTheme" class="setting-label">App Theme</label>
                <select id="appTheme" class="form-select setting-control" v-model="setting.appTheme">
                    <option value="light">Light</option>
                    <option value="system">System</option>
                    <option value="dark">Dark</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="scoreStyle" class="setting-label">Stave Mode</label>
                <select id="scoreStyle" class="form-select setting-control" v-model="setting.scoreStyle">
                    <option value="tab">Tab</option>
                    <option value="score">Score</option>
                    <option value="score-tab">Tab + Score</option>
                    <option value="horizontal-tab">Horizontal Tab</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="scoreColor" class="setting-label">Score Theme</label>
                <select id="scoreColor" class="form-select setting-control" v-model="setting.scoreColor">
                    <option value="light">Light</option>
                    <option value="dark">Dark</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="scale" class="setting-label">Display Scale</label>
                <select id="scale" class="form-select setting-control" v-model.number="setting.scale">
                    <option :value="0.5">50%</option>
                    <option :value="0.6">60%</option>
                    <option :value="0.7">70%</option>
                    <option :value="0.75">75%</option>
                    <option :value="0.8">80%</option>
                    <option :value="0.9">90%</option>
                    <option :value="1">100%</option>
                    <option :value="1.1">110%</option>
                    <option :value="1.2">120%</option>
                    <option :value="1.3">130%</option>
                    <option :value="1.4">140%</option>
                    <option :value="1.5">150%</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="barsPerRow" class="setting-label">Bars per Row</label>
                <select id="barsPerRow" class="form-select setting-control" v-model.number="setting.barsPerRow">
                    <option :value="-1">Auto</option>
                    <option :value="3">3</option>
                    <option :value="4">4</option>
                    <option :value="5">5</option>
                    <option :value="6">6</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="stretchForce" class="setting-label">Measure Spacing</label>
                <select id="stretchForce" class="form-select setting-control" v-model.number="setting.stretchForce">
                    <option :value="0.75">Compact</option>
                    <option :value="1">Normal</option>
                    <option :value="1.25">Relaxed</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="fingeringMode" class="setting-label">Fingerings</label>
                <select id="fingeringMode" class="form-select setting-control" v-model="setting.fingeringMode">
                    <option value="score">On Score</option>
                    <option value="effect-band">Effect Band</option>
                    <option value="hidden">Hidden</option>
                </select>
            </div>

            <div class="setting-row" v-if='setting.fingeringMode !== "hidden"'>
                <label for="showLeftHandFingering" class="setting-label">Left-Hand Fingerings (1–4)</label>
                <div class="form-check form-switch setting-switch">
                    <input
                        id="showLeftHandFingering"
                        class="form-check-input"
                        type="checkbox"
                        role="switch"
                        v-model="setting.showLeftHandFingering"
                    />
                </div>
            </div>

            <div class="setting-row" v-if='setting.fingeringMode !== "hidden"'>
                <label for="showRightHandFingering" class="setting-label">Right-Hand Fingerings (p i m a)</label>
                <div class="form-check form-switch setting-switch">
                    <input
                        id="showRightHandFingering"
                        class="form-check-input"
                        type="checkbox"
                        role="switch"
                        v-model="setting.showRightHandFingering"
                    />
                </div>
            </div>

            <div class="setting-row">
                <label for="fullContrastVoices" class="setting-label">Full-Contrast Voices</label>
                <div class="form-check form-switch setting-switch">
                    <input
                        id="fullContrastVoices"
                        class="form-check-input"
                        type="checkbox"
                        role="switch"
                        v-model="setting.fullContrastVoices"
                    />
                </div>
            </div>

            <div class="setting-row">
                <label for="showKeySignature" class="setting-label">Show Key Signature</label>
                <div class="form-check form-switch setting-switch">
                    <input
                        id="showKeySignature"
                        class="form-check-input"
                        type="checkbox"
                        role="switch"
                        v-model="setting.showKeySignature"
                    />
                </div>
            </div>
        </section>

        <section class="settings-card">
            <div class="card-section-header">Playback &amp; Sync</div>

            <div class="setting-row">
                <label for="preferredInstrument" class="setting-label">Preferred Instrument</label>
                <select id="preferredInstrument" class="form-select setting-control" v-model="setting.preferredInstrument">
                    <option value="none">None</option>
                    <option value="bass">Bass</option>
                    <option value="guitar">Guitar</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="scrollMode" class="setting-label">Auto-Scroll</label>
                <select
                    id="scrollMode"
                    class="form-select setting-control"
                    v-model="setting.scrollMode"
                    :disabled='setting.scoreStyle === "horizontal-tab"'
                >
                    <option :value="ScrollMode.Continuous">Scroll</option>
                    <option :value="ScrollMode.Off">Off</option>
                    <option :value="ScrollMode.Smooth">Smooth Scroll</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="cursor" class="setting-label">Cursor Style</label>
                <select id="cursor" class="form-select setting-control" v-model="setting.cursor">
                    <option value="invisible">No Cursor</option>
                    <option value="animated">Cursor (Smooth)</option>
                    <option value="instant">Cursor (Instant)</option>
                    <option value="bar">Bar</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="noteColor" class="setting-label">Tab Number Color</label>
                <select id="noteColor" class="form-select setting-control" v-model="setting.noteColor">
                    <option value="none">No Color</option>
                    <option value="rocksmith">Rocksmith 2014</option>
                    <option value="louis-bass-v">Louis' 5-string Bass</option>
                </select>
            </div>

            <div class="setting-row">
                <label for="showSyncOffset" class="setting-label">Show Sync Offset in Tab View</label>
                <div class="form-check form-switch setting-switch">
                    <input
                        id="showSyncOffset"
                        class="form-check-input"
                        type="checkbox"
                        role="switch"
                        v-model="setting.showSyncOffset"
                    />
                </div>
            </div>

            <div class="setting-row">
                <label for="toolbarAutoHide" class="setting-label">Auto-hide Bottom Bar</label>
                <div class="form-check form-switch setting-switch">
                    <input
                        id="toolbarAutoHide"
                        class="form-check-input"
                        type="checkbox"
                        role="switch"
                        v-model="setting.toolbarAutoHide"
                    />
                </div>
            </div>
        </section>

        <section class="settings-card">
            <div class="card-section-header">Library &amp; Sync</div>

            <div class="setting-row">
                <label for="groupByArtist" class="setting-label">Group Tabs by Artist</label>
                <div class="form-check form-switch setting-switch">
                    <input
                        id="groupByArtist"
                        class="form-check-input"
                        type="checkbox"
                        role="switch"
                        v-model="setting.groupByArtist"
                    />
                </div>
            </div>

            <div class="setting-actions">
                <button type="button" class="btn btn-secondary btn-sm" :disabled="isProcessing" @click.prevent="loadFromServer">
                    Load from Server
                </button>
                <button type="button" class="btn btn-primary btn-sm" :disabled="isProcessing" @click.prevent="saveToServer">
                    Save to Server
                </button>
                <button type="button" class="btn btn-outline-danger btn-sm ms-auto" :disabled="isProcessing" @click.prevent="resetToDefault">
                    Reset Local
                </button>
            </div>
        </section>
    </div>
</template>

<style scoped lang="scss">
.settings-page {
    max-width: 680px;
    width: 100%;
    margin: 0 auto;
    padding: 18px 16px 36px;
}

.page-title {
    margin: 0 0 14px;
    font-size: 1.15rem;
    font-weight: 600;
    color: var(--text-primary);
}

.settings-card {
    background-color: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    margin-bottom: 14px;
    overflow: hidden;
}

.card-section-header {
    padding: 8px 14px;
    background-color: var(--bg-elevated);
    border-bottom: 1px solid var(--border-subtle);
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--text-secondary);
}

.setting-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--border-subtle);

    &:last-child {
        border-bottom: none;
    }
}

.setting-label {
    font-size: 0.84rem;
    font-weight: 450;
    color: var(--text-primary);
    margin: 0;
    cursor: pointer;
}

.setting-control {
    width: 190px;
    flex-shrink: 0;
    font-size: 0.82rem;
    padding: 0.28rem 0.55rem;
}

.setting-switch {
    margin: 0;
    padding: 0;

    .form-check-input {
        width: 2.2rem;
        height: 1.15rem;
        margin: 0;
        cursor: pointer;
    }
}

.setting-actions {
    padding: 10px 14px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
}

.account-identity {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 0.84rem;
    color: var(--text-primary);
}

.account-email {
    font-size: 0.8rem;
    color: var(--text-muted);
}

.role-pill {
    font-size: 0.72rem;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    background-color: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    color: var(--text-secondary);
}

.password-form {
    padding: 10px 14px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.password-form-title {
    font-size: 0.76rem;
    font-weight: 600;
    color: var(--text-secondary);
}

.password-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
}

@media (max-width: 640px) {
    .password-grid {
        grid-template-columns: 1fr;
    }
}

.password-form-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}

.form-msg {
    font-size: 0.78rem;

    &.error {
        color: var(--danger);
    }

    &.success {
        color: var(--accent, #22c55e);
    }
}
</style>
