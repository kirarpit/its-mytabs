import { createAuthClient } from "better-auth/vue";
import { baseURL } from "./app.ts";

export const authClient = createAuthClient({
    baseURL: baseURL,
});

export interface AuthStatus {
    loggedIn: boolean;
    role: "owner" | "guest" | null;
    actorId: string | null;
}

export async function getAuthStatus(): Promise<AuthStatus> {
    try {
        const res = await fetch(baseURL + "/api/whoami", {
            credentials: "include",
        });
        if (res.ok) {
            const data = await res.json();
            return {
                loggedIn: Boolean(data.loggedIn),
                role: data.role || null,
                actorId: data.actorId || null,
            };
        }
    } catch {
        // Fallback to better-auth session check
    }
    const session = await authClient.getSession();
    if (session.data !== null) {
        return { loggedIn: true, role: "owner", actorId: "owner" };
    }
    return { loggedIn: false, role: null, actorId: null };
}

export async function isLoggedIn(): Promise<boolean> {
    const status = await getAuthStatus();
    return status.loggedIn;
}

export async function signOutCurrent(role?: "owner" | "guest" | null): Promise<void> {
    if (role === "guest") {
        await fetch(baseURL + "/api/guest/logout", {
            method: "POST",
            credentials: "include",
        });
    } else {
        await authClient.signOut();
    }
}
