#!/usr/bin/env node
// Assigns all 18 Google Classroom lesson tabs (#4–#21) to their lesson folders.
// Run this after rebuilding/restarting its-mytabs with the Folders feature:
//   node skills/mytabs-import/scripts/apply_classroom_folders.mjs

import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(__dirname, "mytabs_cli.mjs");

const mapping = [
    { id: "4", title: "Gran Vals", folder: "2026-11-16 Nov 16" },
    { id: "5", title: "What If a Day, a Month, or a Year", folder: "2026-12-07 Dec 7" },
    { id: "6", title: "Mi Fa Sol Song", folder: "2026-09-21 Sept 21" },
    { id: "7", title: "Danse des îles", folder: "2026-10-05 Oct 5-20" },
    { id: "8", title: "Bransle de Poitou", folder: "2026-10-05 Oct 5-20" },
    { id: "9", title: "Study No. 1", folder: "2026-10-26 Oct 26" },
    { id: "10", title: "Prelude No. 1", folder: "2026-10-26 Oct 26" },
    { id: "11", title: "Prelude No. 2", folder: "2026-10-26 Oct 26" },
    { id: "12", title: "Prelude No. 4", folder: "2026-11-09 Nov 9" },
    { id: "13", title: "Fantasia", folder: "2026-11-09 Nov 9" },
    { id: "14", title: "Study No. 13", folder: "2026-11-09 Nov 9" },
    { id: "15", title: "Study No. 14", folder: "2026-11-09 Nov 9" },
    { id: "16", title: "Waltz", folder: "2026-11-09 Nov 9" },
    { id: "17", title: "Estudio in A Minor", folder: "2026-11-09 Nov 9" },
    { id: "18", title: "Malagueña", folder: "2026-11-09 Nov 9" },
    { id: "19", title: "Andante", folder: "2026-11-30 Nov 30" },
    { id: "20", title: "Chanson vieillotte", folder: "2026-12-07 Dec 7" },
    { id: "21", title: "Souvenir d'automne", folder: "2026-12-07 Dec 7" },
];

for (const item of mapping) {
    execFileSync("node", [cli, "set-folder", item.id, item.folder], { stdio: "inherit" });
    console.log(`Assigned #${item.id} (${item.title}) -> ${item.folder}`);
}
