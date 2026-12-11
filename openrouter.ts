// OpenRouter's public model catalog and server-side request helpers.
import { createHash } from "node:crypto";
import { z } from "zod";
import { keyUsageTotalsSchema, reasoningEffortSchema, type CatalogKind, type ReasoningEffort, type ServiceConfig } from "./contract.js";

export const OPENROUTER_API_BASE = "https://openrouter.ai/api/v1";

const REQUEST_HEADERS = {
  "HTTP-Referer": "https://getbb.app",
  "X-Title": "BB",
};

export async function fetchKeyUsage(apiKey: string, signal: AbortSignal) {
  const response = await fetch(`${OPENROUTER_API_BASE}/key`, {
    headers: { ...REQUEST_HEADERS, Authorization: `Bearer ${apiKey}` },
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error(`OpenRouter key usage request failed (HTTP ${response.status}).`);
  const { data } = z.object({
    data: keyUsageTotalsSchema.extend({ label: z.string().nullish() }),
  }).parse(await response.json());
  const label = data.label && !data.label.includes(apiKey) ? data.label : null;
  return { ...data, label, keyHash: createHash("sha256").update(apiKey).digest("hex") };
}

const rawModelSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  context_length: z.number().nullish(),
  pricing: z
    .object({ prompt: z.string().nullish(), completion: z.string().nullish(), audio: z.string().nullish() })
    .nullish(),
  architecture: z
    .object({ output_modalities: z.array(z.string()).nullish() })
    .nullish(),
  supported_parameters: z.array(z.string()).nullish(),
  reasoning: z
    .object({
      mandatory: z.boolean().nullish(),
      supported_efforts: z.array(z.string()).nullish(),
    })
    .nullish(),
});
type RawModel = z.infer<typeof rawModelSchema>;

export interface OpenRouterModel {
  id: string;
  name: string;
  contextLength: number | null;
  /** USD per million tokens, or null when OpenRouter does not publish a fixed price. */
  promptPrice: number | null;
  completionPrice: number | null;
  audioTokenPrice: number | null;
  audioSecondPrice: number | null;
  reasoningEfforts: ReasoningEffort[];
}

/** The catalog's `output_modalities` filter for each kind; it lists only text models by default. */
const OUTPUT_MODALITIES: Record<CatalogKind, string> = {
  inference: "text",
  voice: "transcription",
};

// The public catalog puts STT pricing in "prompt" without a unit. The unit
// for each of these models comes from its pricing page on openrouter.ai.
// Rates themselves always come from the catalog.
const STT_SECONDS_PER_UNIT = new Map([
  ["assemblyai/universal-3-5-pro", 1],
  ["assemblyai/universal-3-6-pro", 1],
  ["deepgram/nova-3", 1],
  ["elevenlabs/scribe-v2", 1],
  ["elevenlabs/scribe-v2-medical", 1],
  ["fish-audio/transcribe-1", 1],
  ["fish-audio/transcribe-1-pro", 1],
  ["google/chirp-3", 1],
  ["meta/muse-voice-transcribe-1.0", 1],
  ["microsoft/mai-transcribe-1.5", 3_600],
  ["microsoft/mai-transcribe-2", 3_600],
  ["mistralai/voxtral-mini-3b-2507", 1],
  ["mistralai/voxtral-mini-transcribe", 1],
  ["mistralai/voxtral-mini-transcribe-3-0", 1],
  ["mistralai/voxtral-small-24b-2507-stt", 1],
  ["mistralai/voxtral-small-transcribe-3-0", 1],
  ["moondream/parakeet-ultra", 1],
  ["nvidia/nemotron-3.5-asr-streaming-multilingual-0.6b", 1],
  ["nvidia/nemotron-3.5-transcribe", 1],
  ["nvidia/parakeet-tdt-0.6b-v3", 1],
  ["openai/gpt-transcribe", 1],
  ["openai/whisper-1", 1],
  ["openai/whisper-large-v3", 1],
  ["openai/whisper-large-v3-turbo", 1],
  ["qwen/qwen3-asr-0.6b", 1],
  ["qwen/qwen3-asr-1.7b", 1],
  ["x-ai/grok-stt-2.0", 1],
]);
const TOKEN_PRICED_STT = new Set([
  "google/gemini-3.5-transcribe",
  "openai/gpt-4o-mini-transcribe",
  "openai/gpt-4o-transcribe",
]);

/** Fetch OpenRouter's public catalog and keep the models that serve `kind`. */
export async function fetchOpenRouterModels(
  kind: CatalogKind,
  signal?: AbortSignal,
): Promise<OpenRouterModel[]> {
  const modality = OUTPUT_MODALITIES[kind];
  const response = await fetch(`${OPENROUTER_API_BASE}/models?output_modalities=${modality}`, {
    headers: REQUEST_HEADERS,
    signal,
  });
  if (!response.ok) {
    throw new Error(`OpenRouter model list failed with HTTP ${response.status}`);
  }
  const body = z
    .object({ data: z.array(z.unknown()) })
    .parse(await response.json());
  const models: OpenRouterModel[] = [];
  for (const entry of body.data) {
    const parsed = rawModelSchema.safeParse(entry);
    if (!parsed.success) continue;
    const outputs = parsed.data.architecture?.output_modalities;
    if (outputs && !outputs.includes(modality)) continue;
    models.push(toModel(parsed.data, kind));
  }
  return models.sort((a, b) => a.name.localeCompare(b.name));
}

function toModel(raw: RawModel, kind: CatalogKind): OpenRouterModel {
  const voice = kind === "voice";
  const tokenPricing = !voice || TOKEN_PRICED_STT.has(raw.id);
  const secondsPerUnit = voice ? STT_SECONDS_PER_UNIT.get(raw.id) : undefined;
  const prompt = readRate(raw.pricing?.prompt);
  return {
    id: raw.id,
    name: raw.name ?? raw.id,
    contextLength: raw.context_length || null,
    promptPrice: tokenPricing ? readRate(raw.pricing?.prompt, 1_000_000) : null,
    completionPrice: tokenPricing ? readRate(raw.pricing?.completion, 1_000_000) : null,
    audioTokenPrice: readRate(raw.pricing?.audio, 1_000_000),
    audioSecondPrice: secondsPerUnit && prompt !== null ? prompt / secondsPerUnit : null,
    reasoningEfforts: voice ? [] : reasoningOptions(raw),
  };
}

function reasoningOptions(raw: RawModel): ReasoningEffort[] {
  if (!raw.supported_parameters?.includes("reasoning")) return [];
  const efforts = reasoningEffortSchema.options.filter(
    (effort) => effort !== "off" && raw.reasoning?.supported_efforts?.includes(effort),
  );
  return raw.reasoning?.mandatory === false && !efforts.includes("none") ? ["off", ...efforts] : efforts;
}

function readRate(value: string | null | undefined, scale = 1): number | null {
  if (!value?.trim()) return null;
  const rate = Number(value) * scale;
  // The auto router publishes -1: its price depends on the routed model.
  return Number.isFinite(rate) && rate >= 0 ? rate : null;
}

export function buildCompletionRequest(
  prompt: string,
  config: Pick<ServiceConfig, "model" | "reasoningEffort">,
): Record<string, unknown> {
  const effort = config.reasoningEffort;
  const reasoning = effort === "off" ? { enabled: false } : { effort };
  return {
    model: config.model,
    messages: [{ role: "user", content: prompt }],
    ...(effort === null ? {} : { reasoning }),
    stream: false,
  };
}

/** OpenRouter's `input_audio.format` names, keyed by file extension or MIME subtype. */
const AUDIO_FORMATS = new Map([
  ["aac", "aac"],
  ["flac", "flac"],
  ["m4a", "m4a"],
  ["mp3", "mp3"],
  ["mp4", "m4a"],
  ["mpeg", "mp3"],
  ["mpga", "mp3"],
  ["oga", "ogg"],
  ["ogg", "ogg"],
  ["opus", "ogg"],
  ["wav", "wav"],
  ["wave", "wav"],
  ["weba", "webm"],
  ["webm", "webm"],
]);

/**
 * The file extension wins over the MIME type: `bb voice transcribe` labels
 * every file audio/webm unless given --type, while browser recordings
 * (recording.webm, .mp4, .ogg) agree on both. Anything unrecognized is sent
 * as webm, BB's usual recording format.
 */
export function audioFormatFor(filename: string, mimeType: string): string {
  const extension = filename.includes(".") ? filename.split(".").at(-1)?.toLowerCase() : undefined;
  const [type, subtype] = (mimeType.split(";")[0] ?? "").trim().toLowerCase().split("/");
  const mimeFormat = type === "audio" || type === "video"
    ? AUDIO_FORMATS.get(subtype?.startsWith("x-") ? subtype.slice(2) : subtype ?? "")
    : undefined;
  return (extension && AUDIO_FORMATS.get(extension)) || mimeFormat || "webm";
}

/** Whisper reads only the last 224 tokens of a prompt, and longer ones bill more input tokens. */
const MAX_TRANSCRIPTION_PROMPT_CHARS = 1_000;

/** BB's transcription context is the composer text before the cursor; keep its end, from a word boundary. */
export function transcriptionPromptTail(prompt: string | null): string | null {
  const trimmed = prompt?.trim() ?? "";
  if (trimmed === "") return null;
  if (trimmed.length <= MAX_TRANSCRIPTION_PROMPT_CHARS) return trimmed;
  const tail = trimmed.slice(-MAX_TRANSCRIPTION_PROMPT_CHARS);
  const boundary = [...tail].findIndex((character) => character.trim() === "");
  return (boundary === -1 ? tail : tail.slice(boundary)).trim();
}

/**
 * OpenRouter's JSON transcription body has no prompt field, so the context
 * goes under `provider.options` for the providers whose transcription APIs
 * take one. OpenRouter forwards only the serving provider's options.
 */
export function buildTranscriptionRequest(
  input: { base64: string; filename: string; mimeType: string; hint: string | null },
  config: Pick<ServiceConfig, "transcriptionModel">,
): Record<string, unknown> {
  const prompt = transcriptionPromptTail(input.hint);
  return {
    model: config.transcriptionModel,
    input_audio: { data: input.base64, format: audioFormatFor(input.filename, input.mimeType) },
    ...(prompt === null ? {} : { provider: { options: { openai: { prompt }, groq: { prompt } } } }),
  };
}

const errorBodySchema = z.object({
  error: z.object({ code: z.union([z.number(), z.string()]).nullish() }),
});

function openRouterError(status: number): string {
  if (status === 401 || status === 403) return "OpenRouter rejected the API key or denied access to the model.";
  if (status === 402) return "The OpenRouter account has insufficient credits.";
  if (status === 429) return "OpenRouter rate limit reached. Try again shortly.";
  return `OpenRouter request failed (HTTP ${status}).`;
}

async function postToOpenRouter(
  path: string,
  request: Record<string, unknown>,
  apiKey: string,
  signal: AbortSignal,
): Promise<unknown> {
  signal.throwIfAborted();
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(`${OPENROUTER_API_BASE}${path}`, {
      method: "POST",
      headers: {
        ...REQUEST_HEADERS,
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(request),
      signal,
    });
    body = await response.text();
  } catch {
    signal.throwIfAborted();
    throw new Error("Could not reach OpenRouter. Try again.");
  }
  signal.throwIfAborted();
  if (!response.ok) throw new Error(openRouterError(response.status));
  try {
    body = JSON.parse(String(body));
  } catch {
    throw new Error("OpenRouter returned an invalid response.");
  }
  const embeddedError = errorBodySchema.safeParse(body);
  if (embeddedError.success) {
    const status = Number(embeddedError.data.error.code);
    throw new Error(status >= 400 && status < 600 ? openRouterError(status) : "The OpenRouter provider returned an error.");
  }
  return body;
}

const completionResponseSchema = z.object({
  choices: z.array(z.object({
    message: z.object({ content: z.string().nullish() }).nullish(),
  })),
});
const transcriptionResponseSchema = z.object({ text: z.string() });
const usageCostSchema = z.object({ usage: z.object({ cost: z.number().nonnegative() }) });

function costFromResponse(body: unknown): number | null {
  return usageCostSchema.safeParse(body).data?.usage.cost ?? null;
}

export async function completeWithOpenRouter(prompt: string, config: ServiceConfig, signal: AbortSignal) {
  const body = await postToOpenRouter("/chat/completions", buildCompletionRequest(prompt, config), config.apiKey, signal);
  const text = completionResponseSchema.safeParse(body).data?.choices[0]?.message?.content?.trim();
  if (!text) throw new Error("The selected model did not return any text.");
  return { text, cost: costFromResponse(body) };
}

export async function transcribeWithOpenRouter(
  audio: File,
  hint: string | null,
  config: ServiceConfig,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const base64 = Buffer.from(await audio.arrayBuffer()).toString("base64");
  const request = buildTranscriptionRequest({ base64, filename: audio.name, mimeType: audio.type, hint }, config);
  const body = await postToOpenRouter("/audio/transcriptions", request, config.apiKey, signal);
  const parsed = transcriptionResponseSchema.safeParse(body);
  if (!parsed.success) throw new Error("The selected model did not return a transcript.");
  return { text: parsed.data.text.trim(), cost: costFromResponse(body) };
}
