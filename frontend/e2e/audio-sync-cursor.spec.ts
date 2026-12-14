import { expect, test } from "./fixtures.ts";
import { openTab, waitForDemoTab } from "./helpers.ts";

test.describe("synth audio continuity, A/V cursor sync, and flicker-free smooth cursor", () => {
    test("synth playback advances continuously without buffer deadlock or half-frame silence chopping", async ({ page, request }) => {
        await waitForDemoTab(request);

        await page.addInitScript(() => {
            (window as unknown as Record<string, unknown>).__audioCheck = { frames: [] };
            const origCreateSP = AudioContext.prototype.createScriptProcessor;
            if (!origCreateSP) return;
            AudioContext.prototype.createScriptProcessor = function (...args) {
                const node = origCreateSP.apply(this, args);
                const origDesc = Object.getOwnPropertyDescriptor(ScriptProcessorNode.prototype, "onaudioprocess");
                if (!origDesc?.set) return node;
                Object.defineProperty(node, "onaudioprocess", {
                    set(fn) {
                        origDesc.set!.call(this, function (e: AudioProcessingEvent) {
                            const out = (window as unknown as { api?: { player?: { output?: { _circularBuffer?: { count: number } } } } }).api?.player?.output;
                            const circBefore = out?._circularBuffer?.count ?? -1;
                            fn.call(this, e);
                            const L = e.outputBuffer.getChannelData(0);
                            const half = L.length >> 1;
                            let e1 = 0;
                            let e2 = 0;
                            for (let i = 0; i < half; i++) e1 += L[i] * L[i];
                            for (let i = half; i < L.length; i++) e2 += L[i] * L[i];
                            const store = (window as unknown as { __audioCheck: { frames: Array<{ circBefore: number; e1: number; e2: number }> } }).__audioCheck;
                            if (store.frames.length < 30) {
                                store.frames.push({
                                    circBefore,
                                    e1: Math.sqrt(e1 / half),
                                    e2: Math.sqrt(e2 / half),
                                });
                            }
                        });
                    },
                    get() {
                        return origDesc.get!.call(this);
                    },
                });
                return node;
            };
        });

        await openTab(page, "synth");
        await page.getByRole("button", { name: "Play" }).click();
        await page.waitForTimeout(1800);

        const state = await page.evaluate(() => ({
            playerState: window.api.playerState,
            tick: window.api.tickPosition,
            time: window.api.timePosition,
            frames: (window as unknown as { __audioCheck: { frames: Array<{ circBefore: number; e1: number; e2: number }> } }).__audioCheck.frames,
        }));

        await page.getByRole("button", { name: "Pause" }).click();

        expect(state.playerState).toBe(1);
        expect(state.tick).toBeGreaterThan(500);
        expect(state.time).toBeGreaterThan(800);

        // If ScriptProcessor fallback was used (non-HTTPS), ensure every audible callback
        // had full 8192 stereo samples (never 46ms sound / 46ms silence chopping).
        const audible = state.frames.filter((f) => f.e1 > 0.005);
        for (const f of audible) {
            expect(f.circBefore).toBeGreaterThanOrEqual(8192);
            expect(f.e2).toBeGreaterThan(0.001);
        }
    });

    test("smooth cursor moves monotonically without beat-boundary flicker or backward jumps", async ({ page, request }) => {
        await waitForDemoTab(request);
        await openTab(page, "synth");

        // Enable Smooth cursor mode via Display popover
        await page.click(".display-selector .button");
        await page.locator(".display-menu button", { hasText: "Smooth" }).click();
        await page.click(".display-menu .popover-close");

        // Sample rendered cursor rect on every rAF frame across multiple beat boundaries
        await page.evaluate(() => {
            const w = window as unknown as Record<string, unknown>;
            const cursor = document.querySelector(".at-cursor-beat") as HTMLElement;
            const samples: Array<{ x: number; y: number; t: number }> = [];
            w.__cursorSamples = samples;
            w.__cursorPoll = true;
            const poll = () => {
                if (window.api?.playerState === 1 && cursor) {
                    const r = cursor.getBoundingClientRect();
                    samples.push({ x: r.left, y: r.top, t: performance.now() });
                }
                if (w.__cursorPoll) requestAnimationFrame(poll);
            };
            requestAnimationFrame(poll);
        });

        await page.getByRole("button", { name: "Play" }).click();
        await page.waitForTimeout(2600);
        await page.getByRole("button", { name: "Pause" }).click();

        const samples = await page.evaluate(() => {
            const w = window as unknown as { __cursorPoll: boolean; __cursorSamples: Array<{ x: number; y: number; t: number }> };
            w.__cursorPoll = false;
            return w.__cursorSamples;
        });

        expect(samples.length).toBeGreaterThan(40);

        let backwardJumps = 0;
        let intraLineSpikes = 0;
        let movedFrames = 0;

        for (let i = 1; i < samples.length; i++) {
            const prev = samples[i - 1];
            const cur = samples[i];
            // Ignore system line-wraps (different vertical staff row)
            if (Math.abs(cur.y - prev.y) > 10) continue;
            const dx = cur.x - prev.x;
            if (dx > 0.1) movedFrames++;
            if (dx < -0.5) backwardJumps++;
            if (dx > 25) intraLineSpikes++;
        }

        expect(movedFrames).toBeGreaterThan(20);
        expect(backwardJumps).toBe(0);
        expect(intraLineSpikes).toBe(0);
    });

    test("speed stepper, presets popover, and 720px transport dock work without overflow", async ({ page, request }) => {
        await waitForDemoTab(request);
        await openTab(page, "synth");

        // Stepper -5%
        await page.locator('button[aria-label="Decrease speed 5%"]').click();
        await expect.poll(() => page.evaluate(() => window.api.playbackSpeed)).toBeCloseTo(0.95);

        // Presets popover must be inside viewport and clickable
        await page.locator(".speed-control .speed-value").click();
        await expect(page.locator(".speed-menu")).toBeVisible();
        await page.locator(".speed-preset-chip", { hasText: "75%" }).click();
        await expect.poll(() => page.evaluate(() => window.api.playbackSpeed)).toBeCloseTo(0.75);

        await page.locator(".speed-menu .reset-offset-btn").click();
        await expect.poll(() => page.evaluate(() => window.api.playbackSpeed)).toBeCloseTo(1.0);

        // 720px viewport must not clip or horizontally overflow the transport dock
        await page.setViewportSize({ width: 720, height: 800 });
        await page.waitForTimeout(150);
        const dock = await page.evaluate(() => {
            const el = document.querySelector(".dock-inner")!;
            return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
        });
        expect(dock.scrollWidth).toBeLessThanOrEqual(dock.clientWidth);
    });

    test("master volume slider, mute toggle, and persistence across reload", async ({ page, request }) => {
        await waitForDemoTab(request);
        await openTab(page, "synth");

        const slider = page.locator(".volume-control .volume-slider");
        await expect(slider).toBeVisible();

        // Set volume to 40%
        await slider.fill("40");
        await slider.dispatchEvent("input");
        await expect.poll(() => page.evaluate(() => window.api.masterVolume)).toBeCloseTo(0.4, 2);

        // Mute via button -> masterVolume becomes 0
        await page.locator(".volume-control .volume-mute-btn").click();
        await expect.poll(() => page.evaluate(() => window.api.masterVolume)).toBeCloseTo(0, 2);

        // Unmute via 'M' hotkey -> restores 40%
        await page.keyboard.press("KeyM");
        await expect.poll(() => page.evaluate(() => window.api.masterVolume)).toBeCloseTo(0.4, 2);

        // Reload and confirm 40% volume persists after playerReady
        await page.reload();
        await page.waitForFunction(
            () => (window as any).api?.score && (window as any).api?.player?.isReadyForPlayback,
            { timeout: 15000 },
        );
        await expect.poll(() => page.evaluate(() => window.api.masterVolume)).toBeCloseTo(0.4, 2);

        // Restore 100%
        await slider.fill("100");
        await slider.dispatchEvent("input");
    });

    test("default GP dynamics are auto-hidden and Fingerings Off hides score fingerings", async ({ page, request }) => {
        await waitForDemoTab(request);
        await openTab(page, "synth");

        // Uniform untouched GP default F dynamics should be auto-hidden
        const hideDyn = await page.evaluate(() => window.api.score.stylesheet.hideDynamics);
        expect(hideDyn).toBe(true);

        // Fingerings: Off must switch alphaTab away from ScoreDefault AND disable EffectFingering
        await page.locator(".display-selector .button").click();
        await page.locator(".display-menu .display-row", { hasText: "Fingerings" }).locator("button", { hasText: "Off" }).click();
        const offState = await page.evaluate(() => ({
            fingeringMode: window.api.settings.notation.fingeringMode,
            effectFingering: window.api.settings.notation.elements.get(21), // NotationElement.EffectFingering
        }));
        expect(offState.fingeringMode).not.toBe(0); // Not ScoreDefault
        expect(offState.effectFingering).toBe(false);

        // Restore Score fingerings
        await page.locator(".display-menu .display-row", { hasText: "Fingerings" }).locator("button", { hasText: "Score" }).click();
        await page.locator(".display-menu .popover-close").click();
    });

    test("page width controls and paginated 2-page book spread work across stave switches, flips, and selection", async ({ page, request }) => {
        await waitForDemoTab(request);
        await page.setViewportSize({ width: 1440, height: 900 });
        await openTab(page, "synth");

        // Default Page width is 1040px
        const defaultW = await page.evaluate(() => Math.round(document.querySelector(".score-canvas")!.getBoundingClientRect().width));
        expect(defaultW).toBeLessThanOrEqual(1050);

        // Switch to 860px narrow width
        await page.locator(".display-selector .button").click();
        await page.locator(".display-menu .display-row", { hasText: "Width" }).locator("button", { hasText: "860" }).click();
        await page.waitForTimeout(300);
        const narrowW = await page.evaluate(() => Math.round(document.querySelector(".score-canvas")!.getBoundingClientRect().width));
        expect(narrowW).toBeLessThanOrEqual(870);

        const countOverlaps = () => page.evaluate(() => {
            const divs = [...document.querySelectorAll(".at-surface > div")]
                .filter((d) => getComputedStyle(d).display !== "none")
                .map((d) => d.getBoundingClientRect())
                .filter((r) => r.height > 30);
            let overlaps = 0;
            for (let i = 0; i < divs.length; i++) {
                for (let j = i + 1; j < divs.length; j++) {
                    const a = divs[i], b = divs[j];
                    const xOv = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                    const yOv = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                    if (xOv > 12 && yOv > 12) overlaps++;
                }
            }
            return { overlaps, docH: document.documentElement.scrollHeight };
        });

        // Switch to 2-Page Spread and verify Score <-> Score+Tab <-> Horiz switches with zero overlaps & no extra vertical scroll
        await page.locator(".display-menu .display-row", { hasText: "Page" }).locator("button", { hasText: "2-Page" }).click();
        await page.waitForTimeout(500);
        for (const stave of ["Score+Tab", "Tab", "Horiz", "Score+Tab"]) {
            await page.locator(".display-menu button", { hasText: new RegExp(`^\\s*${stave.replace("+", "\\+")}\\s*$`) }).first().click();
            await page.waitForTimeout(500);
            const res = await countOverlaps();
            expect(res.overlaps).toBe(0);
            if (stave !== "Horiz") {
                expect(res.docH).toBeLessThanOrEqual(1050);
            }
        }

        const spreadInfo = await page.evaluate(() => {
            const cards = [...document.querySelectorAll(".spread-page-card")].map((el) => {
                const r = el.getBoundingClientRect();
                return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width) };
            });
            return { isDouble: document.querySelector(".score-canvas")?.classList.contains("double-page"), cards };
        });
        expect(spreadInfo.isDouble).toBe(true);
        expect(spreadInfo.cards.length).toBeGreaterThanOrEqual(1);
        expect(spreadInfo.cards.length).toBeLessThanOrEqual(2);
        if (spreadInfo.cards.length === 2) {
            expect(spreadInfo.cards[1].left).toBeGreaterThan(spreadInfo.cards[0].left + spreadInfo.cards[0].width);
            expect(spreadInfo.cards[1].top).toBe(spreadInfo.cards[0].top);
        }

        // Restore Single + 1040 default
        await page.locator(".display-menu .display-row", { hasText: "Page" }).locator("button", { hasText: "Single" }).click();
        await page.locator(".display-menu .display-row", { hasText: "Width" }).locator("button", { hasText: "1040" }).click();
        await page.locator(".display-menu .popover-close").click();
    });

    test("resume last bar position persists across reload and Home key resets to bar 1", async ({ page, request }) => {
        await waitForDemoTab(request);
        await openTab(page, "synth");

        // Jump forward 6 bars via ArrowRight
        for (let i = 0; i < 6; i++) {
            await page.keyboard.press("ArrowRight");
        }
        const savedTick = await page.evaluate(() => window.api.tickPosition);
        expect(savedTick).toBeGreaterThan(0);

        // Reload and verify position resumes at the saved tick
        await page.reload();
        await page.waitForFunction(
            () => (window as any).api?.score && (window as any).api?.player?.isReadyForPlayback,
            { timeout: 15000 },
        );
        await expect.poll(() => page.evaluate(() => window.api.tickPosition)).toBeGreaterThanOrEqual(savedTick - 10);

        // Home key jumps cleanly back to bar 1 and persists 0
        await page.keyboard.press("Home");
        await expect.poll(() => page.evaluate(() => window.api.tickPosition)).toBeLessThanOrEqual(1);
    });

    test("PDF/Print export invokes vector light-ink print and @media print hides chrome", async ({ page, request }) => {
        await waitForDemoTab(request);
        await openTab(page, "synth");

        // Intercept api.print to verify vector SVG + black-on-white settings
        await page.evaluate(() => {
            const w = window as unknown as Record<string, unknown>;
            w.__printArgs = null;
            window.api.print = (width: string, settings: unknown) => {
                w.__printArgs = { width, settings };
            };
        });

        await page.locator('[data-testid="print-pdf-btn"]').click();
        const printCall = await page.evaluate(() => (window as any).__printArgs);
        expect(printCall).not.toBeNull();
        expect(printCall.width).toBe("210mm");
        expect(printCall.settings.core.engine).toBe("svg");
        expect(printCall.settings.display.resources.mainGlyphColor).toBe("#000000");

        // Verify @media print CSS hides navbar, song header, and bottom dock
        await page.emulateMedia({ media: "print" });
        const hidden = await page.evaluate(() => ({
            nav: getComputedStyle(document.querySelector(".my-navbar")!).display,
            header: getComputedStyle(document.querySelector(".song-header")!).display,
            dock: getComputedStyle(document.querySelector(".tab-page .toolbar")!).display,
        }));
        expect(hidden.nav).toBe("none");
        expect(hidden.header).toBe("none");
        expect(hidden.dock).toBe("none");
        await page.emulateMedia({ media: "screen" });
    });

    test("PWA manifest is served and touch swipe flips 2-page spreads on tablet landscape", async ({ page, request }) => {
        const res = await request.get("/manifest.webmanifest");
        expect(res.ok()).toBe(true);
        const manifest = await res.json();
        expect(manifest.display).toBe("standalone");
        expect(manifest.icons.length).toBeGreaterThanOrEqual(1);

        await waitForDemoTab(request);
        await page.setViewportSize({ width: 1024, height: 768 });
        await openTab(page, "synth");

        await page.locator(".display-selector .button").click();
        await page.locator(".display-menu .display-row", { hasText: "Page" }).locator("button", { hasText: "2-Page" }).click();
        await page.locator(".display-menu .popover-close").click();
        await page.waitForTimeout(400);

        const initialLabel = await page.locator(".spread-pager-label").textContent();
        if (initialLabel && !initialLabel.includes("/ 1") && !initialLabel.includes("/ 2")) {
            // Simulate horizontal swipe left -> next spread
            await page.evaluate(() => {
                const el = document.querySelector(".score-canvas")!;
                const t1 = new Touch({ identifier: 1, target: el, clientX: 700, clientY: 350 });
                const t2 = new Touch({ identifier: 1, target: el, clientX: 520, clientY: 355 });
                el.dispatchEvent(new TouchEvent("touchstart", { touches: [t1], changedTouches: [t1], bubbles: true }));
                el.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [t2], bubbles: true }));
            });
            await expect(page.locator(".spread-pager-label")).not.toHaveText(initialLabel);

            // Simulate horizontal swipe right -> back to first spread
            await page.evaluate(() => {
                const el = document.querySelector(".score-canvas")!;
                const t1 = new Touch({ identifier: 2, target: el, clientX: 300, clientY: 350 });
                const t2 = new Touch({ identifier: 2, target: el, clientX: 520, clientY: 355 });
                el.dispatchEvent(new TouchEvent("touchstart", { touches: [t1], changedTouches: [t1], bubbles: true }));
                el.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [t2], bubbles: true }));
            });
            await expect(page.locator(".spread-pager-label")).toHaveText(initialLabel);
        }

        // Restore Single page layout
        await page.locator(".display-selector .button").click();
        await page.locator(".display-menu .display-row", { hasText: "Page" }).locator("button", { hasText: "Single" }).click();
        await page.locator(".display-menu .popover-close").click();
    });
});
