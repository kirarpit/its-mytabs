import { betterAuth } from "better-auth";
import { db, hasUser } from "./db.ts";
import * as fs from "@std/fs";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { devOriginList } from "./util.ts";
import { createAuthMiddleware } from "better-auth/api";
import * as path from "@std/path";
import { dataDir } from "./util.ts";
import { Context } from "@hono/hono";
import type { TabInfo } from "./zod.ts";

export const GUEST_COOKIE_NAME = "mytabs_guest";

export interface Actor {
    role: "owner" | "user" | "guest";
    id: string;
    settingsKey: string;
    user?: {
        id: string;
        name: string;
        email: string;
    };
}

const configJSONPath = path.join(dataDir, "config.json");

export const auth = betterAuth({
    database: db,
    secret: await getSecretKey(),
    // Hono take care of this
    trustedOrigins: ["*"],
    emailAndPassword: {
        enabled: true,
        disableSignUp: isDisableSignUp(),
    },
    hooks: {
        after: createAuthMiddleware(async (ctx) => {
            if (ctx.path.startsWith("/sign-up")) {
                const newSession = ctx.context.newSession;
                if (newSession) {
                    console.log("First user created: " + newSession.user.email);
                    console.log("Disable sign up after first user created");
                    disableSignUp();
                }
            }
        }),
    },
});

async function getSecretKey() {
    // Read AUTH_SECRET
    let secret = Deno.env.get("AUTH_SECRET");

    if (secret) {
        return secret;
    }

    // Read config.json
    if (await fs.exists(configJSONPath)) {
        const configText = await Deno.readTextFile(configJSONPath);
        const config = JSON.parse(configText);
        if (config.authSecret) {
            return config.authSecret;
        }
    }

    // Generate a random secret
    secret = await generateRandomSecret();

    // Save to config.json
    let config = {
        authSecret: secret,
    };
    await Deno.writeTextFile(configJSONPath, JSON.stringify(config, null, 4));

    return secret;
}

export function isFinishSetup() {
    return hasUser();
}

export function isDisableSignUp() {
    return hasUser();
}

export function disableSignUp() {
    auth.options.emailAndPassword.disableSignUp = true;
}

export function getPrimaryOwnerUserId(): string | null {
    const row = db.prepare("SELECT id FROM user ORDER BY createdAt ASC LIMIT 1").get() as { id?: string } | undefined;
    return row?.id || null;
}

export function listAllUsers(): Array<{ id: string; name: string; email: string; createdAt: string; role: "owner" | "user" }> {
    const ownerId = getPrimaryOwnerUserId();
    const rows = db.prepare("SELECT id, name, email, createdAt FROM user ORDER BY createdAt ASC").all() as Array<{
        id: string;
        name: string;
        email: string;
        createdAt: string;
    }>;
    return rows.map((r) => ({
        ...r,
        role: r.id === ownerId ? "owner" : "user",
    }));
}

export async function createUserAccount(params: { name: string; email: string; password: string }) {
    const prev = auth.options.emailAndPassword.disableSignUp;
    auth.options.emailAndPassword.disableSignUp = false;
    try {
        const res = await auth.api.signUpEmail({
            body: {
                name: params.name.trim(),
                email: params.email.trim().toLowerCase(),
                password: params.password,
            },
        });
        return res;
    } finally {
        auth.options.emailAndPassword.disableSignUp = prev || hasUser();
    }
}

function safeEqual(a: string, b: string): boolean {
    const bufA = Buffer.from(a, "utf8");
    const bufB = Buffer.from(b, "utf8");
    if (bufA.length !== bufB.length) {
        return false;
    }
    return timingSafeEqual(bufA, bufB);
}

function getCookieValue(cookieHeader: string | undefined, name: string): string | null {
    if (!cookieHeader) return null;
    for (const part of cookieHeader.split(";")) {
        const idx = part.indexOf("=");
        if (idx === -1) continue;
        const key = part.slice(0, idx).trim();
        if (key === name) {
            try {
                return decodeURIComponent(part.slice(idx + 1).trim());
            } catch {
                return part.slice(idx + 1).trim();
            }
        }
    }
    return null;
}

/**
 * Parse MYTABS_GUEST_TOKENS env var (comma-separated "guestId:token" pairs, e.g. "teacher:abc123").
 */
function parseGuestTokens(): Array<{ guestId: string; token: string }> {
    const raw = (Deno.env.get("MYTABS_GUEST_TOKENS") || "").trim();
    if (!raw) return [];
    const entries: Array<{ guestId: string; token: string }> = [];
    for (const item of raw.split(",")) {
        const trimmed = item.trim();
        if (!trimmed) continue;
        const colon = trimmed.indexOf(":");
        if (colon <= 0 || colon === trimmed.length - 1) continue;
        const guestId = trimmed.slice(0, colon).trim();
        const token = trimmed.slice(colon + 1).trim();
        if (guestId && token && guestId !== "owner") {
            entries.push({ guestId, token });
        }
    }
    return entries;
}

export function resolveGuestToken(token: string | null | undefined): string | null {
    if (!token) return null;
    for (const entry of parseGuestTokens()) {
        if (safeEqual(token, entry.token)) {
            return entry.guestId;
        }
    }
    return null;
}

/**
 * Parse MYTABS_GUEST_SLUGS env var (comma-separated "slug:guestId" pairs, e.g. "try:teacher")
 * and resolve each slug to the corresponding guest token from MYTABS_GUEST_TOKENS.
 */
export function getGuestSlugEntries(): Array<{ slug: string; guestId: string; token: string }> {
    const raw = (Deno.env.get("MYTABS_GUEST_SLUGS") || "").trim();
    if (!raw) return [];
    const tokensByGuest = new Map<string, string>();
    for (const entry of parseGuestTokens()) {
        tokensByGuest.set(entry.guestId, entry.token);
    }
    const reserved = new Set(["api", "guest", "login", "register", "qr-login", "new-tab", "settings", "tab", "assets", "font", "robots.txt"]);
    const result: Array<{ slug: string; guestId: string; token: string }> = [];
    for (const item of raw.split(",")) {
        const trimmed = item.trim();
        if (!trimmed) continue;
        const colon = trimmed.indexOf(":");
        if (colon <= 0 || colon === trimmed.length - 1) continue;
        const slug = trimmed.slice(0, colon).trim().toLowerCase().replace(/^\/+|\/+$/g, "");
        const guestId = trimmed.slice(colon + 1).trim();
        const token = tokensByGuest.get(guestId);
        if (slug && !slug.includes("/") && !reserved.has(slug) && token) {
            result.push({ slug, guestId, token });
        }
    }
    return result;
}

export function buildGuestCookie(token: string, isHttps: boolean, maxAgeSeconds = 60 * 60 * 24 * 30): string {
    const parts = [
        `${GUEST_COOKIE_NAME}=${encodeURIComponent(token)}`,
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        `Max-Age=${maxAgeSeconds}`,
    ];
    if (isHttps) {
        parts.push("Secure");
    }
    return parts.join("; ");
}

export async function getOptionalActor(c: Context): Promise<Actor | null> {
    const session = await auth.api.getSession(c.req.raw);
    if (session) {
        const primaryOwnerId = getPrimaryOwnerUserId();
        const isPrimaryOwner = !primaryOwnerId || session.user.id === primaryOwnerId;
        return {
            role: isPrimaryOwner ? "owner" : "user",
            id: isPrimaryOwner ? "owner" : `user:${session.user.id}`,
            settingsKey: session.user.id,
            user: {
                id: session.user.id,
                name: session.user.name || session.user.email,
                email: session.user.email,
            },
        };
    }

    const guestToken = getCookieValue(c.req.header("cookie"), GUEST_COOKIE_NAME);
    const guestId = resolveGuestToken(guestToken);
    if (guestId) {
        return {
            role: "guest",
            id: guestId,
            settingsKey: `guest:${guestId}`,
        };
    }

    return null;
}

export async function requireActor(c: Context): Promise<Actor> {
    const actor = await getOptionalActor(c);
    if (!actor) {
        throw new Error("Not logged in");
    }
    return actor;
}

export async function requireTabAccess(c: Context, tab: TabInfo, mode: "read" | "write"): Promise<Actor | null> {
    if (mode === "read" && tab.public) {
        return await getOptionalActor(c);
    }
    const actor = await requireActor(c);
    const tabOwner = tab.owner || "owner";
    if (tabOwner !== actor.id) {
        throw new Error(mode === "read" ? "Tab not found" : "Forbidden");
    }
    return actor;
}

export function verifyWorkerSecret(c: Context): void {
    const expected = (Deno.env.get("MYTABS_WORKER_SECRET") || "").trim();
    if (!expected) {
        throw new Error("Worker secret not configured");
    }
    const provided = (c.req.header("x-worker-secret") || "").trim();
    if (!provided || !safeEqual(provided, expected)) {
        throw new Error("Unauthorized worker");
    }
}

export async function checkLogin(c: Context) {
    await requireActor(c);
}

export async function isLoggedIn(c: Context) {
    return (await getOptionalActor(c)) !== null;
}

/**
 * Get current Better-Auth owner session, throw error if not logged in as owner
 * @param c
 */
export async function getCurrentSession(c: Context) {
    const session = await auth.api.getSession(c.req.raw);
    if (!session) {
        throw new Error("Not logged in");
    }
    return session;
}

async function generateRandomSecret() {
    return Buffer.from(randomBytes(54)).toString("hex");
}

// ---------------------------------------------------------------------------
// QR Code Device Sign-In (short-lived, single-use, pollSecret-bound)
// ---------------------------------------------------------------------------

export interface QrLoginEntry {
    token: string;
    pollSecret: string;
    status: "pending" | "approved" | "denied";
    deviceLabel: string;
    createdAt: number;
    expiresAt: number;
    approvedUserId?: string;
    shortLived?: boolean;
}

const QR_LOGIN_TTL_MS = 3 * 60 * 1000; // 3 minutes
const QR_LOGIN_MAX_ENTRIES = 200;
const qrLoginStore = new Map<string, QrLoginEntry>();

function pruneExpiredQrLogins() {
    const now = Date.now();
    for (const [k, v] of qrLoginStore.entries()) {
        if (v.expiresAt <= now) {
            qrLoginStore.delete(k);
        }
    }
}

export function describeUserAgent(ua: string | undefined): string {
    const raw = (ua || "").trim();
    if (!raw) return "Unknown browser";

    let browser = "Browser";
    if (/Edg\//i.test(raw)) browser = "Edge";
    else if (/Chrome\//i.test(raw) && !/Chromium/i.test(raw)) browser = "Chrome";
    else if (/Firefox\//i.test(raw)) browser = "Firefox";
    else if (/Safari\//i.test(raw) && !/Chrome\//i.test(raw)) browser = "Safari";

    let os = "";
    if (/iPad/i.test(raw)) os = "iPad";
    else if (/iPhone/i.test(raw)) os = "iPhone";
    else if (/Android/i.test(raw)) os = "Android";
    else if (/Windows/i.test(raw)) os = "Windows";
    else if (/Macintosh|Mac OS X/i.test(raw)) os = "macOS";
    else if (/Linux/i.test(raw)) os = "Linux";

    return os ? `${browser} on ${os}` : browser;
}

export function createQrLoginChallenge(userAgent: string | undefined): QrLoginEntry {
    pruneExpiredQrLogins();
    // Evict oldest entry if at capacity
    if (qrLoginStore.size >= QR_LOGIN_MAX_ENTRIES) {
        const oldestKey = qrLoginStore.keys().next().value;
        if (oldestKey) qrLoginStore.delete(oldestKey);
    }
    const now = Date.now();
    const entry: QrLoginEntry = {
        token: Buffer.from(randomBytes(24)).toString("base64url"),
        pollSecret: Buffer.from(randomBytes(24)).toString("base64url"),
        status: "pending",
        deviceLabel: describeUserAgent(userAgent),
        createdAt: now,
        expiresAt: now + QR_LOGIN_TTL_MS,
    };
    qrLoginStore.set(entry.token, entry);
    return entry;
}

export function getQrLoginChallenge(token: string): QrLoginEntry | null {
    pruneExpiredQrLogins();
    const entry = qrLoginStore.get(token);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
        qrLoginStore.delete(token);
        return null;
    }
    return entry;
}

export function approveQrLoginChallenge(token: string, userId: string, shortLived = true): "ok" | "not_found" | "not_pending" {
    const entry = getQrLoginChallenge(token);
    if (!entry) return "not_found";
    if (entry.status !== "pending") return "not_pending";
    entry.status = "approved";
    entry.approvedUserId = userId;
    entry.shortLived = shortLived;
    return "ok";
}

export function denyQrLoginChallenge(token: string): "ok" | "not_found" {
    const entry = getQrLoginChallenge(token);
    if (!entry) return "not_found";
    entry.status = "denied";
    return "ok";
}

export function verifyAndPollQrLogin(
    token: string,
    pollSecret: string,
): { status: "expired" | "pending" | "denied" | "approved"; entry?: QrLoginEntry } {
    const entry = getQrLoginChallenge(token);
    if (!entry || !pollSecret || !safeEqual(entry.pollSecret, pollSecret)) {
        return { status: "expired" };
    }
    if (entry.status === "denied") {
        qrLoginStore.delete(token);
        return { status: "denied" };
    }
    if (entry.status === "approved" && entry.approvedUserId) {
        // Single-use: remove immediately so it can never be replayed
        qrLoginStore.delete(token);
        return { status: "approved", entry };
    }
    return { status: "pending", entry };
}

/**
 * Create a genuine BetterAuth session in SQLite for `userId` and return the
 * properly HMAC-signed `Set-Cookie` header value.
 */
export async function issueBetterAuthSessionCookie(
    userId: string,
    req: Request,
    isHttps: boolean,
    shortLived = true,
): Promise<string> {
    const ctx = await auth.$context;
    const sess = await ctx.internalAdapter.createSession(
        userId,
        { request: req, headers: req.headers, context: ctx },
        shortLived,
    );
    const sig = createHmac("sha256", ctx.secret).update(sess.token).digest("base64");
    const signedValue = encodeURIComponent(`${sess.token}.${sig}`);
    const cookieCfg = ctx.authCookies.sessionToken;
    const maxAgeSec = shortLived ? 60 * 60 * 24 : (cookieCfg.options?.maxAge ?? 60 * 60 * 24 * 7);
    const parts = [
        `${cookieCfg.name}=${signedValue}`,
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        `Max-Age=${maxAgeSec}`,
    ];
    if (isHttps) {
        parts.push("Secure");
    }
    return parts.join("; ");
}
