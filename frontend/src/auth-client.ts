import { createAuthClient } from "better-auth/vue";
import { baseURL } from "./app.ts";

export const authClient = createAuthClient({
    baseURL: baseURL,
});

export interface AuthUser {
    id: string;
    name: string;
    email: string;
}

export interface AuthStatus {
    loggedIn: boolean;
    role: "owner" | "user" | "guest" | null;
    actorId: string | null;
    user: AuthUser | null;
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
                user: data.user || null,
            };
        }
    } catch {
        // Fallback to better-auth session check
    }
    const session = await authClient.getSession();
    if (session.data !== null) {
        return {
            loggedIn: true,
            role: "owner",
            actorId: "owner",
            user: session.data.user
                ? {
                      id: session.data.user.id,
                      name: session.data.user.name || session.data.user.email,
                      email: session.data.user.email,
                  }
                : null,
        };
    }
    return { loggedIn: false, role: null, actorId: null, user: null };
}

export async function isLoggedIn(): Promise<boolean> {
    const status = await getAuthStatus();
    return status.loggedIn;
}

export async function signOutCurrent(role?: "owner" | "user" | "guest" | null): Promise<void> {
    try {
        await fetch(baseURL + "/api/guest/logout", {
            method: "POST",
            credentials: "include",
        });
    } catch {
        // ignore
    }
    if (role !== "guest") {
        await authClient.signOut();
    }
}
