import * as z from "zod";
import { ScrollMode } from "@coderline/alphatab";

export const SettingSchema = z.object({
    appTheme: z.enum(["light", "dark", "system"]).default("light"),
    scoreStyle: z.enum(["tab", "score-tab", "score", "auto", "horizontal-tab"]).default("score"),
    scoreColor: z.enum(["light", "dark"]).default("light"),
    noteColor: z.enum(["rocksmith", "louis-bass-v", "none"]).default("rocksmith"),
    cursor: z.enum(["animated", "instant", "bar", "invisible"]).default(
        "instant",
    ),
    scrollMode: z.enum(ScrollMode).default(ScrollMode.Continuous),
    groupByArtist: z.boolean().default(false),
    showKeySignature: z.boolean().default(false),
    showSyncOffset: z.boolean().default(true),
    scale: z.number().min(0.5).max(3).default(1),
    toolbarAutoHide: z.boolean().default(false),
    preferredInstrument: z.enum(["none", "bass", "guitar"]).default("none"),
    fullContrastVoices: z.boolean().default(true),
    barsPerRow: z.number().int().min(-1).max(16).default(-1),
    stretchForce: z.number().min(0.5).max(2).default(1),
    fingeringMode: z.enum(["score", "effect-band", "hidden"]).default("score"),
    showLeftHandFingering: z.boolean().default(true),
    showRightHandFingering: z.boolean().default(true),
    visualSyncOffsetMs: z.number().min(-150).max(350).default(0),
    pageWidth: z.enum(["narrow", "page", "wide", "full"]).default("page"),
    pageLayout: z.enum(["single", "double"]).default("single"),
});
export type Setting = z.infer<typeof SettingSchema>;
