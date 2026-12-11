import { z } from "zod";

export const keyUsageTotalsSchema = z.object({
  usage_daily: z.number().nonnegative(),
  usage_weekly: z.number().nonnegative(),
  usage_monthly: z.number().nonnegative(),
  usage: z.number().nonnegative(),
});
export const keyUsageSchema = keyUsageTotalsSchema.extend({ label: z.string().nullable(), keyHash: z.hash("sha256") });
export type KeyUsage = z.infer<typeof keyUsageSchema>;

export const PLUGIN_ID = "openrouter-ai-services";
export const COMMIT_SERVICE_ID = "openrouter-commit-messages";
export const VOICE_SERVICE_ID = "openrouter-voice-transcription";
export const DEFAULT_MODEL = "google/gemini-2.5-flash-lite";
export const DEFAULT_TRANSCRIPTION_MODEL = "openai/gpt-4o-mini-transcribe";

// BB uses descriptor labels as the anchors for native configuration rows.
export const MODEL_FIELDS = {
  inference: { model: "Thread title model", effort: "Thread title reasoning effort" },
  commit: { model: "Commit message model", effort: "Commit message reasoning effort" },
  voice: { model: "Voice transcription model" },
} as const;

// Runtime budgets enforced by this plugin and used for latency comparisons.
export const REQUEST_LIMIT_MS = { inference: 8_000, commit: 8_000, voice: 70_000 };
export const TEST_REQUEST_LIMIT_MS = { inference: 30_000, commit: 30_000, voice: 100_000 };
export const MAX_TEST_AUDIO_BYTES = 25 * 1024 * 1024;
export const testAudioMimeSchema = z.enum(["audio/webm", "audio/mp4", "audio/ogg"]);
export const testAudioSchema = z.object({
  base64: z.base64().min(1).max(4 * Math.ceil(MAX_TEST_AUDIO_BYTES / 3)),
  mimeType: testAudioMimeSchema,
}).strict();
export type TestAudio = z.infer<typeof testAudioSchema>;

export const textKindSchema = z.enum(["inference", "commit"]);
export const serviceKindSchema = z.enum([...textKindSchema.options, "voice"]);
export type ServiceKind = z.infer<typeof serviceKindSchema>;
export type CatalogKind = Exclude<ServiceKind, "commit">;

export const reasoningEffortSchema = z.enum([
  "off", "none", "minimal", "low", "medium", "high", "xhigh", "max",
]);
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;

export interface ServiceConfig {
  apiKey: string;
  model: string;
  transcriptionModel: string;
  reasoningEffort: ReasoningEffort | null;
}
