import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { alphaTab } from "@coderline/alphatab-vite";
import { classicalGuitarFingeringPlugin } from "./vite-plugin-classical-fingering";
import viteCompression from "vite-plugin-compression";
import { visualizer } from "rollup-plugin-visualizer";

const viteCompressionFilter = /\.(js|mjs|json|css|html|svg)$/i;

// Parse version from ../deno.jsonc (compatible with both Node and Deno)
const denoJSONCText = readFileSync("../deno.jsonc", "utf8");
const versionMatch = denoJSONCText.match(/"version"\s*:\s*"([^"]+)"/);
const appVersion: string = versionMatch ? versionMatch[1] : "0.0.0";

// https://vite.dev/config/
export default defineConfig({
    define: {
        appVersion: JSON.stringify(appVersion),
    },
    build: {
        outDir: "../dist",
        emptyOutDir: true,
    },
    plugins: [
        classicalGuitarFingeringPlugin(),
        vue(),
        alphaTab(),
        viteCompression({
            algorithm: "gzip",
            filter: viteCompressionFilter,
        }),
        // https://github.com/denoland/deno/issues/30430
        // Deno 2.4.4 issue, temporarily disable brotli
        /* viteCompression({
            algorithm: "brotliCompress",
            filter: viteCompressionFilter,
        }),*/
        visualizer({
            filename: "../data/stats.html",
        }),
    ],

    worker: {
        plugins: () => [classicalGuitarFingeringPlugin()],
    },

    server: {
        host: "0.0.0.0",
    },
});
