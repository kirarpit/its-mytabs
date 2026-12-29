import { serve, ServerType } from "@hono/node-server";
import { Context, Hono } from "@hono/hono";
import * as fs from "@std/fs";
import {
    approveQrLoginChallenge,
    auth,
    buildGuestCookie,
    createQrLoginChallenge,
    createUserAccount,
    denyQrLoginChallenge,
    getCurrentSession,
    getGuestSlugEntries,
    getOptionalActor,
    getQrLoginChallenge,
    isFinishSetup,
    issueBetterAuthSessionCookie,
    listAllUsers,
    requireActor,
    requireTabAccess,
    resolveGuestToken,
    verifyAndPollQrLogin,
    verifyWorkerSecret,
} from "./auth.ts";
import { SignUpSchema, SyncRequestSchema, UpdateTabFavSchema, UpdateTabFolderSchema, UpdateTabInfoSchema, YoutubeAddDataSchema } from "./zod.ts";
import { db, hasUser, isInitDB, kv, migrate } from "./db.ts";
import { cors } from "@hono/hono/cors";
import { serveStatic } from "@hono/hono/deno";
import { appVersion, checkFilename, dataDir, devOriginList, getFrontendDir, getSourceDir, host, isDemoMode, isDev, port, start, tabDir } from "./util.ts";
import * as path from "@std/path";
import { supportedAudioFormatList, supportedFormatList, supportedImportSheetFormatList } from "./common.ts";
import {
    claimNextImportJob,
    createImportJob,
    deleteImportJob,
    getImportJob,
    getImportJobFilePath,
    listImportJobs,
    updateImportJob,
} from "./import-jobs.ts";
import {
    addAudio,
    addYoutube,
    checkTabExists,
    createTab,
    deleteTab,
    fixMissingTab,
    getAllTabs,
    getConfigJSON,
    getTab,
    getTabFilePath,
    getTabFolderPath,
    getTabFullFilePath,
    recordTabAccess,
    removeAudio,
    removeYoutube,
    replaceTab,
    updateAudio,
    updateConfigJSON,
    updateTab,
    updateTabFav,
    updateTabFolder,
    updateYoutube,
} from "./tab.ts";
import { ZodError } from "zod";
import sanitize from "sanitize-filename";
import "@std/dotenv/load";
import { socketIO } from "./socket.ts";
import * as cheerio from "cheerio";
import { getSeparateJob, isModelInstalled, isOrtInstalled, isSeparateBusy, startMute, startSeparate } from "./separate.ts";

let httpServer: ServerType;

export async function main() {
    console.log(`It's MyTabs v${appVersion}`);

    if (isInitDB()) {
        console.log("Database initialized.");
    }

    await migrate();

    const frontendDir = getFrontendDir();

    if (!Deno.build.standalone) {
        // Check if the frontend directory exists
        // If dev, allow not to exist, but create it
        // If prod, check if it exists, if not, exit
        if (!fs.existsSync(frontendDir)) {
            if (isDev()) {
                console.error("You need to build the frontend first. Run `deno task build`.");
            } else {
                console.error(`${frontendDir} does not exist.`);
                console.error(`Please run \`deno task setup\` to build ${frontendDir}`);
            }
            Deno.exit(1);
        }
    }

    // Read index.html content
    const indexHTMLContent = await Deno.readTextFile(path.join(frontendDir, "index.html"));

    // Inject demo mode flag using cheerio
    const $ = cheerio.load(indexHTMLContent);
    $("head").append(`<script id="app-config" type="application/json">${JSON.stringify({ isDemo: isDemoMode })}</script>`);
    const indexHTML = $.html();

    if (isDemoMode) {
        console.warn("Running in DEMO MODE.");
    }

    const app = new Hono();

    httpServer = serve({
        fetch: app.fetch,
        port,
        hostname: host,
    }, (info) => {
        let address = info.address;
        if (address == "0.0.0.0") {
            address = "localhost";
        }

        // Print DATA_DIR so it's visible on startup
        console.log(`Data Dir:`, dataDir);

        const url = `http://${address}:${info.port}`;
        console.log(`Server running on ${url}`);

        const launchBrowser = Deno.env.get("MYTABS_LAUNCH_BROWSER");

        if (Deno.build.standalone) {
            if (launchBrowser !== "false") {
                start(url);
            }
        }
    });

    // Socket Controller
    const io = socketIO(httpServer);

    // CORS for development
    if (isDev()) {
        app.use(
            "/api/*",
            cors({
                credentials: true,
                origin: devOriginList,
            }),
        );
    }

    // Prevent search engines from indexing personal/guest spaces
    app.use("*", async (c, next) => {
        await next();
        c.header("X-Robots-Tag", "noindex, nofollow");
    });

    app.get("/robots.txt", (c) => {
        return c.text("User-agent: *\nDisallow: /\n");
    });

    // Better-Auth routes
    app.all("/api/auth/*", (c) => {
        return auth.handler(c.req.raw);
    });

    // Helper to issue guest session cookie and redirect to /
    const issueGuestRedirect = (c: Context, token: string) => {
        const proto = c.req.header("x-forwarded-proto") || (c.req.url.startsWith("https:") ? "https" : "http");
        const isHttps = proto.split(",")[0].trim().toLowerCase() === "https";
        c.header("Set-Cookie", buildGuestCookie(token, isHttps));
        return c.redirect("/", 302);
    };

    // Magic-link guest entry (sets HttpOnly guest cookie and lands directly on /)
    app.get("/guest/:token", (c) => {
        const token = c.req.param("token");
        const guestId = resolveGuestToken(token);
        if (!guestId) {
            return c.redirect("/login?error=invalid_link", 302);
        }
        return issueGuestRedirect(c, token);
    });

    // Short human-typable guest slugs (configured via MYTABS_GUEST_SLUGS, e.g. "try:teacher")
    const guestSlugs = getGuestSlugEntries();
    for (const entry of guestSlugs) {
        app.get(`/${entry.slug}`, (c) => issueGuestRedirect(c, entry.token));
        app.get(`/${entry.slug}/`, (c) => issueGuestRedirect(c, entry.token));
    }
    // If /try is no longer configured as an open guest slug, redirect old bookmarks cleanly to /login
    if (!guestSlugs.some((e) => e.slug === "try")) {
        app.get("/try", (c) => c.redirect("/login", 302));
        app.get("/try/", (c) => c.redirect("/login", 302));
    }

    // Current auth actor (owner, user, or guest)
    app.get("/api/whoami", async (c) => {
        try {
            const actor = await getOptionalActor(c);
            return c.json({
                ok: true,
                loggedIn: !!actor,
                role: actor?.role || null,
                actorId: actor?.id || null,
                user: actor?.user || null,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Admin (primary owner only): list and create private user accounts
    app.get("/api/admin/users", async (c) => {
        try {
            const actor = await requireActor(c);
            if (actor.role !== "owner") {
                return c.json({ ok: false, msg: "Forbidden" }, 403);
            }
            return c.json({
                ok: true,
                users: listAllUsers(),
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    app.post("/api/admin/users", async (c) => {
        try {
            const actor = await requireActor(c);
            if (actor.role !== "owner") {
                return c.json({ ok: false, msg: "Forbidden" }, 403);
            }
            const body = SignUpSchema.parse(await c.req.json());
            const created = await createUserAccount({
                name: body.name,
                email: body.email,
                password: body.password,
            });
            return c.json({
                ok: true,
                user: {
                    id: created.user.id,
                    name: created.user.name,
                    email: created.user.email,
                    actorId: `user:${created.user.id}`,
                },
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Worker-secret-authenticated user provisioning (for local host admin ops)
    app.post("/api/worker/create-user", async (c) => {
        try {
            verifyWorkerSecret(c);
            const body = SignUpSchema.parse(await c.req.json());
            const created = await createUserAccount({
                name: body.name,
                email: body.email,
                password: body.password,
            });
            return c.json({
                ok: true,
                user: {
                    id: created.user.id,
                    name: created.user.name,
                    email: created.user.email,
                    actorId: `user:${created.user.id}`,
                },
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Clear guest session cookie
    app.post("/api/guest/logout", (c) => {
        const proto = c.req.header("x-forwarded-proto") || (c.req.url.startsWith("https:") ? "https" : "http");
        const isHttps = proto.split(",")[0].trim().toLowerCase() === "https";
        c.header("Set-Cookie", buildGuestCookie("", isHttps, 0));
        return c.json({ ok: true });
    });

    // -----------------------------------------------------------------------
    // QR Code Device Sign-In endpoints (passwordless login on another device)
    // -----------------------------------------------------------------------
    const isHttpsRequest = (c: Context) => {
        const proto = c.req.header("x-forwarded-proto") || (c.req.url.startsWith("https:") ? "https" : "http");
        return proto.split(",")[0].trim().toLowerCase() === "https";
    };

    app.post("/api/qr-login/create", (c) => {
        c.header("Cache-Control", "no-store");
        const entry = createQrLoginChallenge(c.req.header("user-agent"));
        return c.json({
            ok: true,
            token: entry.token,
            pollSecret: entry.pollSecret,
            expiresAt: entry.expiresAt,
            expiresInSec: Math.max(1, Math.round((entry.expiresAt - Date.now()) / 1000)),
        });
    });

    app.get("/api/qr-login/info/:token", async (c) => {
        c.header("Cache-Control", "no-store");
        try {
            const token = c.req.param("token");
            const entry = getQrLoginChallenge(token);
            const session = await auth.api.getSession(c.req.raw);
            return c.json({
                ok: true,
                status: entry ? entry.status : "expired",
                deviceLabel: entry?.deviceLabel || null,
                expiresAt: entry?.expiresAt || null,
                loggedIn: !!session,
                currentUser: session
                    ? {
                        name: session.user.name || session.user.email,
                        email: session.user.email,
                    }
                    : null,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    app.post("/api/qr-login/approve/:token", async (c) => {
        c.header("Cache-Control", "no-store");
        try {
            const session = await getCurrentSession(c);
            const token = c.req.param("token");
            let shortLived = true;
            try {
                const body = await c.req.json();
                if (typeof body?.shortLived === "boolean") {
                    shortLived = body.shortLived;
                }
            } catch {
                // Default shortLived = true
            }
            const result = approveQrLoginChallenge(token, session.user.id, shortLived);
            if (result === "not_found") {
                return c.json({ ok: false, msg: "This QR code has expired. Please scan a fresh code." }, 410);
            }
            if (result === "not_pending") {
                return c.json({ ok: false, msg: "This QR sign-in request has already been handled." }, 409);
            }
            return c.json({ ok: true, status: "approved" });
        } catch (e) {
            return generalError(c, e);
        }
    });

    app.post("/api/qr-login/deny/:token", async (c) => {
        c.header("Cache-Control", "no-store");
        try {
            await getCurrentSession(c);
            const token = c.req.param("token");
            const result = denyQrLoginChallenge(token);
            if (result === "not_found") {
                return c.json({ ok: false, msg: "This QR code has already expired." }, 410);
            }
            return c.json({ ok: true, status: "denied" });
        } catch (e) {
            return generalError(c, e);
        }
    });

    app.post("/api/qr-login/poll", async (c) => {
        c.header("Cache-Control", "no-store");
        try {
            const body = await c.req.json();
            const token = typeof body?.token === "string" ? body.token : "";
            const pollSecret = typeof body?.pollSecret === "string" ? body.pollSecret : "";
            const result = verifyAndPollQrLogin(token, pollSecret);

            if (result.status === "approved" && result.entry?.approvedUserId) {
                const isHttps = isHttpsRequest(c);
                const sessionCookie = await issueBetterAuthSessionCookie(
                    result.entry.approvedUserId,
                    c.req.raw,
                    isHttps,
                    result.entry.shortLived !== false,
                );
                c.header("Set-Cookie", sessionCookie, { append: true });
                // Clear any legacy guest cookie so only the signed-in account session is active
                c.header("Set-Cookie", buildGuestCookie("", isHttps, 0), { append: true });
                return c.json({ ok: true, status: "claimed" });
            }

            return c.json({ ok: true, status: result.status });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Is Disable Sign Up
    app.get("/api/is-finish-setup", (c) => {
        return c.json(isFinishSetup());
    });

    // Register Admin account
    app.post("/register", async (c) => {
        try {
            if (hasUser()) {
                return c.json({ error: "User already exists" }, 400);
            }

            const body = SignUpSchema.parse(await c.req.json());

            const data = await auth.api.signUpEmail({
                body,
            });

            return c.json(data);
        } catch (e) {
            if (e instanceof Error) {
                return c.json({ error: e.message }, 400);
            } else {
                return c.json({ error: "Unknown error" }, 400);
            }
        }
    });

    // New Tab
    app.post("/api/new-tab", async (c) => {
        try {
            const actor = await requireActor(c);

            const form = await c.req.formData();
            const file = form.get("file");

            if (!(file instanceof File)) {
                throw new Error("No file uploaded");
            }

            // Check file ext if in supportedFormatList
            const fileName = file.name;
            const ext = fileName.split(".").pop()?.toLowerCase();
            if (!ext) {
                throw new Error("File has no extension");
            }

            if (!supportedFormatList.includes(ext)) {
                throw new Error("Unsupported file format: " + ext);
            }

            let title = form.get("title") || fileName;
            let artist = form.get("artist") || "";
            let folder = form.get("folder") || "";

            // Check title, artist, folder types
            if (typeof title !== "string" || typeof artist !== "string" || typeof folder !== "string") {
                throw new Error("Invalid title, artist, or folder");
            }

            title = title.trim();
            artist = artist.trim();
            folder = folder.trim();

            const arrayBuffer = await file.arrayBuffer();
            let id = await createTab(new Uint8Array(arrayBuffer), ext, title, artist, fileName, folder, actor.id);

            return c.json({
                ok: true,
                id,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // AI Sheet Music Import (PDF / image -> queued transcription job)
    app.post("/api/import-sheet", async (c) => {
        try {
            const actor = await requireActor(c);

            // Safety rate limit for guest spaces (max 8 AI sheet transcriptions per rolling hour)
            if (actor.role === "guest") {
                const recentJobs = await listImportJobs(actor.id);
                const oneHourAgo = Date.now() - 60 * 60 * 1000;
                const countLastHour = recentJobs.filter(
                    (j) => new Date(j.createdAt).getTime() >= oneHourAgo,
                ).length;
                if (countLastHour >= 8) {
                    throw new Error("Hourly sheet upload limit reached (8/hour). Please try again shortly.");
                }
            }

            const form = await c.req.formData();
            const file = form.get("file");

            if (!(file instanceof File)) {
                throw new Error("No file uploaded");
            }

            const fileName = file.name;
            const ext = fileName.split(".").pop()?.toLowerCase();
            if (!ext || !supportedImportSheetFormatList.includes(ext)) {
                throw new Error("Unsupported sheet format: " + (ext || "unknown"));
            }

            const title = typeof form.get("title") === "string" ? (form.get("title") as string) : "";
            const artist = typeof form.get("artist") === "string" ? (form.get("artist") as string) : "";
            const folder = typeof form.get("folder") === "string" ? (form.get("folder") as string) : "";
            const notes = typeof form.get("notes") === "string" ? (form.get("notes") as string) : "";

            const bytes = new Uint8Array(await file.arrayBuffer());
            const job = await createImportJob({
                owner: actor.id,
                fileBytes: bytes,
                originalFilename: fileName,
                ext,
                titleHint: title,
                artistHint: artist,
                folder,
                notes,
            });

            return c.json({
                ok: true,
                job,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // List current actor's AI sheet import jobs
    app.get("/api/import-jobs", async (c) => {
        try {
            const actor = await requireActor(c);
            const jobs = await listImportJobs(actor.id);
            return c.json({
                ok: true,
                jobs,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Get a single AI sheet import job
    app.get("/api/import-jobs/:jobId", async (c) => {
        try {
            const actor = await requireActor(c);
            const jobId = c.req.param("jobId");
            const job = await getImportJob(jobId);
            if (!job || job.owner !== actor.id) {
                throw new Error("Import job not found");
            }
            return c.json({
                ok: true,
                job,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Dismiss a finished/failed AI sheet import job
    app.delete("/api/import-jobs/:jobId", async (c) => {
        try {
            const actor = await requireActor(c);
            const jobId = c.req.param("jobId");
            await deleteImportJob(jobId, actor.id);
            return c.json({ ok: true });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Internal worker endpoints (guarded by X-Worker-Secret)
    app.post("/api/internal/import-jobs/claim", async (c) => {
        try {
            verifyWorkerSecret(c);
            const job = await claimNextImportJob();
            return c.json({
                ok: true,
                job,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    app.get("/api/internal/import-jobs/:jobId/file", async (c) => {
        try {
            verifyWorkerSecret(c);
            const jobId = c.req.param("jobId");
            const job = await getImportJob(jobId);
            if (!job) {
                throw new Error("Import job not found");
            }
            const filePath = await getImportJobFilePath(job);
            if (!await fs.exists(filePath)) {
                throw new Error("Import job file not found");
            }
            const file = await Deno.open(filePath, { read: true });
            return c.body(file.readable, 200, {
                "Content-Type": "application/octet-stream",
                "Content-Disposition": `attachment; filename="${encodeURIComponent(job.originalFilename)}"`,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    app.post("/api/internal/import-jobs/:jobId/status", async (c) => {
        try {
            verifyWorkerSecret(c);
            const jobId = c.req.param("jobId");
            const body = await c.req.json();
            const job = await updateImportJob(jobId, {
                status: body.status,
                stage: body.stage,
                progress: typeof body.progress === "number" ? body.progress : undefined,
                step: typeof body.step === "number" ? body.step : undefined,
                error: body.error,
            });
            return c.json({ ok: true, job });
        } catch (e) {
            return generalError(c, e);
        }
    });

    app.post("/api/internal/import-jobs/:jobId/complete", async (c) => {
        try {
            verifyWorkerSecret(c);
            const jobId = c.req.param("jobId");
            const existing = await getImportJob(jobId);
            if (!existing) {
                throw new Error("Import job not found");
            }

            const form = await c.req.formData();
            const file = form.get("file");
            if (!(file instanceof File)) {
                throw new Error("No transcribed file uploaded");
            }

            const fileName = file.name || "transcribed.tex";
            const ext = fileName.split(".").pop()?.toLowerCase() || "tex";
            if (!supportedFormatList.includes(ext)) {
                throw new Error("Unsupported output format: " + ext);
            }

            const title = (typeof form.get("title") === "string" ? (form.get("title") as string).trim() : "") ||
                existing.titleHint ||
                existing.originalFilename.replace(/\.[^.]+$/, "");
            const artist = (typeof form.get("artist") === "string" ? (form.get("artist") as string).trim() : "") ||
                existing.artistHint || "";
            const folder = (typeof form.get("folder") === "string" ? (form.get("folder") as string).trim() : "") ||
                existing.folder || "";

            const bytes = new Uint8Array(await file.arrayBuffer());
            const tabId = await createTab(bytes, ext, title, artist, fileName, folder, existing.owner);

            const job = await updateImportJob(jobId, {
                status: "done",
                stage: "Ready to play!",
                progress: 100,
                step: 4,
                tabId,
                tabTitle: title,
                tabArtist: artist,
                error: undefined,
            });

            return c.json({
                ok: true,
                tabId,
                job,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Create Empty Tab
    app.post("/api/new-tab/template/:type", async (c) => {
        try {
            const actor = await requireActor(c);

            const templateTypeList: Record<string, string> = {
                bass: "./extra/empty-bass.gp",
                guitar: "./extra/empty-guitar.gp",
            };

            const type = c.req.param("type");
            const srcDir = getSourceDir();
            const rel = templateTypeList[type];
            if (!rel) {
                return c.json({
                    ok: false,
                    msg: "Template not found",
                }, 400);
            }

            const templatePath = path.join(srcDir, rel);
            const bytes = await Deno.readFile(templatePath);
            const ext = templatePath.split(".").pop()?.toLowerCase() || "gp";
            const title = "Empty Tab";
            const artist = "";

            const id = await createTab(bytes, ext, title, artist, path.basename(templatePath), "", actor.id);

            // Append the id to the title
            await updateConfigJSON(id, async (config) => {
                config.tab.title += " #" + id;
            });

            return c.json({
                ok: true,
                id,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Get Tab List
    app.get("/api/tabs", async (c) => {
        try {
            const actor = await requireActor(c);

            const tabList = await getAllTabs(actor.id);

            return c.json({
                ok: true,
                tabs: tabList,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Get Tab
    app.get("/api/tab/:id", async (c) => {
        try {
            const id = c.req.param("id");

            let config = await getConfigJSON(id);
            if (!config) {
                throw new Error("Config.json not found");
            }

            const actor = await requireTabAccess(c, config.tab, "read");

            config = await fixMissingTab(config);

            const filePath = actor?.role === "owner" ? getTabFullFilePath(config.tab) : "";

            // Record the last time this tab was opened so the home page can show
            // a "recent tabs" list.
            await recordTabAccess(id);

            return c.json({
                ok: true,
                showOpenButtons: Deno.build.standalone && Deno.build.os === "windows",
                tab: config.tab,
                youtubeList: config.youtube,
                audioList: config.audio,
                filePath,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Edit Tab
    app.post("/api/tab/:id", async (c) => {
        try {
            const id = c.req.param("id");

            const body = await c.req.json();
            const data = UpdateTabInfoSchema.parse(body);

            const tab = await getTab(id);
            await requireTabAccess(c, tab, "write");
            await updateTab(tab, data);
            return c.json({
                ok: true,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Update Tab Favorite Status
    app.post("/api/tab/:id/fav", async (c) => {
        try {
            const id = c.req.param("id");

            const body = await c.req.json();
            const data = UpdateTabFavSchema.parse(body);

            const tab = await getTab(id);
            await requireTabAccess(c, tab, "write");
            await updateTabFav(tab, data);
            return c.json({
                ok: true,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Update Tab Folder
    app.post("/api/tab/:id/folder", async (c) => {
        try {
            const id = c.req.param("id");

            const body = await c.req.json();
            const data = UpdateTabFolderSchema.parse(body);

            const tab = await getTab(id);
            await requireTabAccess(c, tab, "write");
            await updateTabFolder(tab, data);
            return c.json({
                ok: true,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Replace Tab File
    app.post("/api/tab/:id/replace", async (c) => {
        try {
            const id = c.req.param("id");

            const tab = await getTab(id);
            await requireTabAccess(c, tab, "write");

            const form = await c.req.formData();
            const file = form.get("file");

            if (!(file instanceof File)) {
                throw new Error("No file uploaded");
            }

            // Check file ext if in supportedFormatList
            const fileName = file.name;
            const ext = fileName.split(".").pop()?.toLowerCase();
            if (!ext) {
                throw new Error("File has no extension");
            }

            if (!supportedFormatList.includes(ext)) {
                throw new Error("Unsupported file format: " + ext);
            }

            const arrayBuffer = await file.arrayBuffer();
            await replaceTab(tab, new Uint8Array(arrayBuffer), ext, fileName);

            return c.json({
                ok: true,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Delete Tab
    app.delete("/api/tab/:id", async (c) => {
        try {
            const id = c.req.param("id");
            const tab = await getTab(id);
            await requireTabAccess(c, tab, "write");

            await deleteTab(id);

            return c.json({
                ok: true,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Add Audio
    app.post("/api/tab/:id/audio", async (c) => {
        try {
            const id = c.req.param("id");

            const tab = await getTab(id);
            await requireTabAccess(c, tab, "write");

            const form = await c.req.formData();
            const file = form.get("file");

            if (!(file instanceof File)) {
                throw new Error("No file uploaded");
            }

            const fileName = file.name;
            const ext = fileName.split(".").pop()?.toLowerCase();
            if (!ext) {
                throw new Error("File has no extension");
            }

            if (!supportedAudioFormatList.includes(ext)) {
                throw new Error("Unsupported file format: " + ext);
            }

            const arrayBuffer = await file.arrayBuffer();
            await addAudio(tab, new Uint8Array(arrayBuffer), fileName);

            return c.json({
                ok: true,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Save Audio (Metadata only)
    app.post("/api/tab/:id/audio/:filename", async (c) => {
        try {
            const id = c.req.param("id");

            const body = await c.req.json();
            const data = SyncRequestSchema.parse(body);

            const tab = await getTab(id);
            await requireTabAccess(c, tab, "write");
            const filename = c.req.param("filename");

            await updateAudio(tab, filename, data);

            return c.json({
                ok: true,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Remove Audio
    app.delete("/api/tab/:id/audio/:filename", async (c) => {
        try {
            const id = c.req.param("id");
            const tab = await getTab(id);
            await requireTabAccess(c, tab, "write");
            const filename = c.req.param("filename");
            await removeAudio(tab, filename);

            return c.json({
                ok: true,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Separate Audio into Stems (bass / drums / guitar)
    app.post("/api/tab/:id/audio/:filename/separate", async (c) => {
        try {
            const id = c.req.param("id");
            const filename = c.req.param("filename");
            checkFilename(filename);

            const tab = await getTab(id);
            await requireTabAccess(c, tab, "write");
            const sourcePath = path.join(tabDir, id, filename);

            if (!await fs.exists(sourcePath)) {
                throw new Error("Audio file not found");
            }

            let downloadModel = false;
            const body = await c.req.json().catch(() => ({}));
            if (typeof body === "object" && body !== null) {
                downloadModel = (body as { downloadModel?: unknown }).downloadModel === true;
            }

            startSeparate(tab.id, filename, sourcePath, downloadModel);

            return c.json({
                ok: true,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Mute a stem in an audio file (produce a mix with bass / guitar removed)
    app.post("/api/tab/:id/audio/:filename/mute", async (c) => {
        try {
            const id = c.req.param("id");
            const filename = c.req.param("filename");
            checkFilename(filename);

            const tab = await getTab(id);
            await requireTabAccess(c, tab, "write");
            const sourcePath = path.join(tabDir, id, filename);

            if (!await fs.exists(sourcePath)) {
                throw new Error("Audio file not found");
            }

            const body = await c.req.json().catch(() => ({}));
            const stem = typeof body === "object" && body !== null ? (body as { stem?: unknown }).stem : undefined;
            if (stem !== "bass" && stem !== "drums" && stem !== "guitar") {
                throw new Error("Invalid stem");
            }
            const downloadModel = typeof body === "object" && body !== null ? (body as { downloadModel?: unknown }).downloadModel === true : false;

            // Avoid overwriting an existing file, e.g. a previous mute output.
            const base = path.parse(filename).name;
            let outputPath = path.join(tabDir, id, `${base}_muted-${stem}.ogg`);
            while (await fs.exists(outputPath)) {
                const parsed = path.parse(outputPath);
                outputPath = path.join(parsed.dir, `new_${parsed.name}${parsed.ext}`);
            }

            startMute(tab.id, filename, sourcePath, stem, outputPath, downloadModel);

            return c.json({
                ok: true,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Separate Audio Status (used by the UI to poll progress)
    app.get("/api/separate/status", async (c) => {
        try {
            await requireActor(c);
            const job = getSeparateJob();
            return c.json({
                ok: true,
                busy: isSeparateBusy(),
                modelInstalled: isModelInstalled(),
                ortInstalled: isOrtInstalled(),
                job,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Serve audio file
    app.get("/api/tab/:id/audio/:filename", async (c) => {
        try {
            const id = c.req.param("id");
            const tab = await getTab(id);
            await requireTabAccess(c, tab, "read");

            const filename = c.req.param("filename");
            checkFilename(filename);
            const filePath = path.join(tabDir, id, filename);

            // Check if file exists
            if (!await fs.exists(filePath)) {
                throw new Error("Audio file not found");
            }

            // serve the file
            const stat = await Deno.stat(filePath);
            const size = stat.size;
            const rangeHeader = c.req.header("range");

            // HTML audio/video needs HTTP range support to seek (e.g. jumping
            // the cursor to a highlighted bar), so serve partial content when
            // a Range header is present.
            const encodedFilename = encodeURIComponent(filename);
            let mime = "application/octet-stream";
            let mimeList: Record<string, string> = {
                "mp3": "audio/mpeg",
                "ogg": "audio/ogg",
            };

            const ext = filename.split(".").pop()?.toLowerCase();
            if (ext && mimeList[ext]) {
                mime = mimeList[ext];
            }

            const baseHeaders = {
                "Content-Type": mime,
                "Accept-Ranges": "bytes",
                "Content-Disposition": `attachment; filename="${encodedFilename}"`,
            };

            if (rangeHeader) {
                const m = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
                if (m) {
                    let start = m[1] ? parseInt(m[1], 10) : 0;
                    let end = m[2] ? parseInt(m[2], 10) : size - 1;
                    if (isNaN(start)) {
                        start = 0;
                    }
                    if (isNaN(end) || end >= size) {
                        end = size - 1;
                    }
                    if (start > end || start >= size) {
                        return c.body(null, 416, { "Content-Range": `bytes */${size}` });
                    }
                    // Read only the requested slice instead of the whole file
                    const file = await Deno.open(filePath, { read: true });
                    const length = end - start + 1;
                    const buf = new Uint8Array(length);
                    await file.seek(start, Deno.SeekMode.Start);
                    const bytesRead = await file.read(buf);
                    file.close();
                    return c.body(bytesRead !== null ? buf.subarray(0, bytesRead) : buf, 206, {
                        ...baseHeaders,
                        "Content-Range": `bytes ${start}-${end}/${size}`,
                        "Content-Length": String(length),
                    });
                }
            }

            // No Range header: serve the whole file
            const file = await Deno.open(filePath, {
                read: true,
            });

            return c.body(file.readable, 200, {
                ...baseHeaders,
                "Content-Length": String(size),
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Add Youtube (/api/tab/${tabID}/youtube)
    app.post("/api/tab/:id/youtube", async (c) => {
        try {
            const id = c.req.param("id");

            const body = await c.req.json();
            const data = YoutubeAddDataSchema.parse(body);

            const tab = await getTab(id);
            await requireTabAccess(c, tab, "write");
            await addYoutube(id, data.videoID);

            return c.json({
                ok: true,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Save Youtube config (POST /api/tab/${tabID}/youtube/${videoID})
    app.post("/api/tab/:id/youtube/:videoID", async (c) => {
        try {
            const id = c.req.param("id");
            const videoID = c.req.param("videoID");

            const body = await c.req.json();
            const data = SyncRequestSchema.parse(body);

            const tab = await getTab(id);
            await requireTabAccess(c, tab, "write");
            await updateYoutube(id, videoID, data);

            return c.json({
                ok: true,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Remove Youtube (DELETE /api/tab/${tabID}/youtube/${videoID})
    app.delete("/api/tab/:id/youtube/:videoID", async (c) => {
        try {
            const id = c.req.param("id");
            const videoID = c.req.param("videoID");

            const tab = await getTab(id);
            await requireTabAccess(c, tab, "write");
            await removeYoutube(id, videoID);

            return c.json({
                ok: true,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Serve tab file
    app.get("/api/tab/:id/file", async (c) => {
        try {
            const id = c.req.param("id");

            // Unfortunately AlphaTab does not support cookie auth, we need a short lived temp token to auth via query param
            const tempToken = c.req.query("tempToken");
            const tab = await getTab(id);

            // Check kv for temp token
            if (tempToken) {
                const tokenData = await kv.get(["temp_token", tempToken]);
                if (!tokenData.value) {
                    throw new Error("Invalid or expired temp token");
                }

                if (tokenData.value !== id) {
                    throw new Error("Temp token does not match tab ID");
                }

                // Delete the token after use
                await kv.delete(["temp_token", tempToken]);
            } else {
                await requireTabAccess(c, tab, "read");
            }

            const filePath = getTabFilePath(tab);

            // Check if file exists
            if (!await fs.exists(filePath)) {
                throw new Error("Tab file not found");
            }

            // serve the file
            const file = await Deno.open(filePath, {
                read: true,
            });

            const encodedOriginalFilename = encodeURIComponent(tab.originalFilename);

            return c.body(file.readable, 200, {
                "Content-Type": "application/octet-stream",
                "Content-Disposition": `attachment; filename="${encodedOriginalFilename}"`,
            });
        } catch (e) {
            console.error(e);
            return generalError(c, e);
        }
    });

    // Generate temp token for tab file access
    app.get("/api/tab/:id/temp-token", async (c) => {
        try {
            const id = c.req.param("id");

            const tab = await getTab(id);
            await requireTabAccess(c, tab, "read");

            const token = crypto.randomUUID();

            // expireIn 20 seconds

            await kv.set(["temp_token", token], tab.id, { expireIn: 20 * 1000 });
            return c.json({
                ok: true,
                token,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    app.get("/api/settings", async (c) => {
        try {
            const actor = await requireActor(c);
            const entry = await kv.get(["user_setting", actor.settingsKey]);
            const setting = entry.value;
            if (!setting) {
                throw new Error("Settings not found on server");
            }
            return c.json({
                ok: true,
                setting,
            });
        } catch (e) {
            return generalError(c, e);
        }
    });

    app.post("/api/settings", async (c) => {
        try {
            const actor = await requireActor(c);
            const body = await c.req.json();
            await kv.set(["user_setting", actor.settingsKey], body);
            return c.json({ ok: true });
        } catch (e) {
            return generalError(c, e);
        }
    });

    // Open folder and Open external (Windows only)
    app.post("/api/tab/:id/open-folder", async (c) => {
        try {
            const id = c.req.param("id");
            const tab = await getTab(id);
            const actor = await requireTabAccess(c, tab, "write");
            if (actor?.role !== "owner") {
                throw new Error("Forbidden");
            }

            if (!Deno.build.standalone || Deno.build.os !== "windows") {
                throw new Error("Open folder is only supported on Windows");
            }
            const folder = getTabFolderPath(tab);
            const child = new Deno.Command("explorer.exe", {
                args: [folder],
                stdout: "null",
                stderr: "null",
            }).spawn();
            await child.status;
            return c.json({ ok: true });
        } catch (e) {
            return generalError(c, e);
        }
    });

    app.post("/api/tab/:id/open-external", async (c) => {
        try {
            const id = c.req.param("id");
            const tab = await getTab(id);
            const actor = await requireTabAccess(c, tab, "write");
            if (actor?.role !== "owner") {
                throw new Error("Forbidden");
            }

            if (!Deno.build.standalone || Deno.build.os !== "windows") {
                throw new Error("Open external is only supported on Windows");
            }

            const fullPath = getTabFullFilePath(tab);
            const child = new Deno.Command("cmd", {
                args: ["/c", "start", "", fullPath],
                stdout: "null",
                stderr: "null",
            }).spawn();
            await child.status;
            return c.json({ ok: true });
        } catch (e) {
            return generalError(c, e);
        }
    });

    app.get("/", (c) => {
        return c.html(indexHTML);
    });

    // Cache large static soundfont files so repeat score opens are instant
    app.use("*", async (c, next) => {
        await next();
        if (c.req.path.endsWith(".sf2") && c.res.status === 200) {
            c.res.headers.set("Cache-Control", "public, max-age=604800");
        }
    });

    // Serve static files
    // @ts-ignore No idea why ts is complaining here
    app.get(
        "*",
        serveStatic({
            root: path.join(frontendDir),
        }),
    );

    // if /api/* not found, return 404
    app.all("/api/*", (c) => {
        return c.json({
            ok: false,
            msg: "Page Not found",
        }, 404);
    });

    // For SPA, always return index.html
    app.notFound((c) => {
        return c.html(indexHTML, 200);
    });

    const signalHandler = () => {
        closeServer();
        Deno.exit();
    };

    // Close Server event
    Deno.addSignalListener("SIGINT", signalHandler);

    if (Deno.build.os === "linux") {
        Deno.addSignalListener("SIGTERM", signalHandler);
    }

    // Unhandled Rejection
    globalThis.addEventListener("unhandledrejection", (e) => {
        console.log("unhandled rejection at:", e.promise, "reason:", e.reason);
        e.preventDefault();
    });
}

export function closeServer() {
    if (httpServer) {
        httpServer.close();
    }
    kv.close();
    db.close();
    console.log("Server closed");
}

function generalError(c: Context, e: unknown) {
    if (e instanceof ZodError) {
        let message = "";
        for (const issue of e.issues) {
            message += `${issue.path.join(".")}: ${issue.message}\n`;
        }
        return c.json({
            ok: false,
            msg: message,
        }, 400);
    } else if (e instanceof Error) {
        return c.json({
            ok: false,
            msg: e.message,
        }, 400);
    } else {
        return c.json({
            ok: false,
            msg: "Unknown error",
        }, 400);
    }
}

if (import.meta.main) {
    await main();
}
