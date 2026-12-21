import * as fs from "@std/fs";
import * as path from "@std/path";
import { checkFilename, dataDir } from "./util.ts";
import { supportedImportSheetFormatList } from "./common.ts";

export type ImportJobStatus = "queued" | "processing" | "done" | "error";

export interface ImportJob {
    id: string;
    owner: string;
    status: ImportJobStatus;
    stage: string;
    progress: number;
    step: number;
    originalFilename: string;
    storedFilename: string;
    ext: string;
    titleHint: string;
    artistHint: string;
    folder: string;
    notes: string;
    createdAt: string;
    updatedAt: string;
    attempts: number;
    tabId?: string;
    tabTitle?: string;
    tabArtist?: string;
    error?: string;
}

export const MAX_IMPORT_SHEET_BYTES = 50 * 1024 * 1024; // 50 MB
const STALE_PROCESSING_MS = 25 * 60 * 1000; // 25 minutes
const MAX_ATTEMPTS = 2;

const importJobsDir = path.join(dataDir, "import-jobs");

function getJobDir(jobId: string): string {
    checkFilename(jobId);
    return path.join(importJobsDir, jobId);
}

function getJobJSONPath(jobId: string): string {
    return path.join(getJobDir(jobId), "job.json");
}

async function writeJob(job: ImportJob): Promise<void> {
    const jsonPath = getJobJSONPath(job.id);
    const tmpPath = jsonPath + ".tmp";
    await Deno.writeTextFile(tmpPath, JSON.stringify(job, null, 2));
    await Deno.rename(tmpPath, jsonPath);
}

export async function getImportJob(jobId: string): Promise<ImportJob | null> {
    const jsonPath = getJobJSONPath(jobId);
    if (!await fs.exists(jsonPath)) {
        return null;
    }
    try {
        const raw = await Deno.readTextFile(jsonPath);
        return JSON.parse(raw) as ImportJob;
    } catch (e) {
        console.error(`Failed to read import job ${jobId}:`, e);
        return null;
    }
}

export async function getImportJobFilePath(job: ImportJob): Promise<string> {
    checkFilename(job.storedFilename);
    return path.join(getJobDir(job.id), job.storedFilename);
}

export async function createImportJob(params: {
    owner: string;
    fileBytes: Uint8Array;
    originalFilename: string;
    ext: string;
    titleHint?: string;
    artistHint?: string;
    folder?: string;
    notes?: string;
}): Promise<ImportJob> {
    const ext = params.ext.toLowerCase();
    if (!supportedImportSheetFormatList.includes(ext)) {
        throw new Error("Unsupported sheet format: " + ext);
    }
    if (params.fileBytes.byteLength === 0) {
        throw new Error("Uploaded file is empty");
    }
    if (params.fileBytes.byteLength > MAX_IMPORT_SHEET_BYTES) {
        throw new Error("File is too large (max 50 MB)");
    }

    const id = crypto.randomUUID();
    const dir = getJobDir(id);
    await fs.ensureDir(dir);

    const storedFilename = `input.${ext}`;
    await Deno.writeFile(path.join(dir, storedFilename), params.fileBytes);

    const now = new Date().toISOString();
    const job: ImportJob = {
        id,
        owner: params.owner,
        status: "queued",
        stage: "Queued for conversion...",
        progress: 5,
        step: 0,
        originalFilename: params.originalFilename,
        storedFilename,
        ext,
        titleHint: (params.titleHint || "").trim(),
        artistHint: (params.artistHint || "").trim(),
        folder: (params.folder || "").trim(),
        notes: (params.notes || "").trim(),
        createdAt: now,
        updatedAt: now,
        attempts: 0,
    };

    await writeJob(job);
    return job;
}

export async function listImportJobs(owner?: string): Promise<ImportJob[]> {
    if (!await fs.exists(importJobsDir)) {
        return [];
    }

    const jobs: ImportJob[] = [];
    for await (const entry of Deno.readDir(importJobsDir)) {
        if (!entry.isDirectory) {
            continue;
        }
        try {
            const job = await getImportJob(entry.name);
            if (job && (!owner || job.owner === owner)) {
                jobs.push(job);
            }
        } catch {
            // ignore malformed directory names
        }
    }

    jobs.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return jobs.slice(0, 30);
}

let claimLock: Promise<void> = Promise.resolve();

export function claimNextImportJob(): Promise<ImportJob | null> {
    const run = claimLock.then(async () => {
        if (!await fs.exists(importJobsDir)) {
            return null;
        }

        const all = await listImportJobs();
        // Oldest first for FIFO processing
        all.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

        const now = Date.now();
        for (const job of all) {
            if (job.status === "queued") {
                job.status = "processing";
                job.stage = "Preparing score pages...";
                job.progress = 10;
                job.step = 1;
                job.attempts = (job.attempts || 0) + 1;
                job.updatedAt = new Date().toISOString();
                job.error = undefined;
                await writeJob(job);
                return job;
            }

            // Recover stale processing jobs if worker crashed
            if (job.status === "processing") {
                const age = now - new Date(job.updatedAt).getTime();
                if (age > STALE_PROCESSING_MS) {
                    if ((job.attempts || 0) < MAX_ATTEMPTS) {
                        job.stage = "Retrying AI sheet transcription...";
                        job.attempts = (job.attempts || 0) + 1;
                        job.updatedAt = new Date().toISOString();
                        await writeJob(job);
                        return job;
                    } else {
                        job.status = "error";
                        job.stage = "Transcription timed out";
                        job.error = "Transcription worker timed out after retrying. Please try uploading again.";
                        job.updatedAt = new Date().toISOString();
                        await writeJob(job);
                    }
                }
            }
        }

        return null;
    });

    claimLock = run.then(() => undefined, () => undefined);
    return run;
}

export async function updateImportJob(
    jobId: string,
    patch: Partial<Pick<ImportJob, "status" | "stage" | "progress" | "step" | "error" | "tabId" | "tabTitle" | "tabArtist">>,
): Promise<ImportJob> {
    const job = await getImportJob(jobId);
    if (!job) {
        throw new Error("Import job not found");
    }

    if (patch.status !== undefined) job.status = patch.status;
    if (patch.stage !== undefined) job.stage = patch.stage;
    if (patch.progress !== undefined) job.progress = Math.max(0, Math.min(100, Math.round(patch.progress)));
    if (patch.step !== undefined) job.step = patch.step;
    if (patch.error !== undefined) job.error = patch.error;
    if (patch.tabId !== undefined) job.tabId = patch.tabId;
    if (patch.tabTitle !== undefined) job.tabTitle = patch.tabTitle;
    if (patch.tabArtist !== undefined) job.tabArtist = patch.tabArtist;
    job.updatedAt = new Date().toISOString();

    await writeJob(job);
    return job;
}

export async function deleteImportJob(jobId: string, owner: string): Promise<void> {
    const job = await getImportJob(jobId);
    if (!job || job.owner !== owner) {
        throw new Error("Import job not found");
    }
    if (job.status === "processing") {
        throw new Error("Cannot dismiss a job while it is currently processing");
    }
    const dir = getJobDir(jobId);
    await Deno.remove(dir, { recursive: true });
}
