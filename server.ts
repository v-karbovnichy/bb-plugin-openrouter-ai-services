import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  COMMIT_SERVICE_ID,
  DEFAULT_MODEL,
  DEFAULT_TRANSCRIPTION_MODEL,
  MAX_TEST_AUDIO_BYTES,
  MODEL_FIELDS,
  REQUEST_LIMIT_MS,
  TEST_REQUEST_LIMIT_MS,
  PLUGIN_ID,
  VOICE_SERVICE_ID,
  keyUsageSchema,
  reasoningEffortSchema,
  serviceKindSchema,
  testAudioSchema,
  textKindSchema,
  type CatalogKind,
  type ReasoningEffort,
  type ServiceKind,
} from "./contract.js";
import {
  completeWithOpenRouter,
  fetchOpenRouterModels,
  fetchKeyUsage,
  transcribeWithOpenRouter,
  type OpenRouterModel,
} from "./openrouter.js";
import { TEST_COMMIT_PROMPT, TEST_TITLE_PROMPT } from "./test-prompts.js";
import { TEST_CLIP } from "./test-audio.js";

const MODEL_CACHE_MS = 10 * 60_000;
const NOT_CONFIGURED = "Add an OpenRouter API key in the plugin settings.";
const STATE_CHANGED = "state-changed";

class RequestTimeoutError extends Error {
  constructor(readonly limitMs: number) {
    super(`OpenRouter did not respond within ${limitMs / 1000} seconds.`);
  }
}
const modelId = z.string().trim().min(1).max(200);

const modelSchema = z.object({
  id: z.string(),
  name: z.string(),
  contextLength: z.number().nullable(),
  promptPrice: z.number().nullable(),
  completionPrice: z.number().nullable(),
  audioSecondPrice: z.number().nullable(),
  audioTokenPrice: z.number().nullable(),
  reasoningEfforts: z.array(reasoningEffortSchema),
});
export type ModelOption = z.infer<typeof modelSchema>;

const statusSchema = z.object({
  hasApiKey: z.boolean(),
  titleModel: z.string(),
  commitModel: z.string(),
  transcriptionModel: z.string(),
  titleReasoningEffort: reasoningEffortSchema.nullable(),
  commitReasoningEffort: reasoningEffortSchema.nullable(),
});
export type Status = z.infer<typeof statusSchema>;

export const rpcContract = defineRpcContract({
  status: { input: z.null(), output: statusSchema },
  keyUsage: { input: z.null(), output: keyUsageSchema.nullable() },
  models: {
    input: z.object({ kind: serviceKindSchema, refresh: z.boolean() }).strict(),
    output: z.object({ models: z.array(modelSchema) }),
  },
  setModel: {
    input: z.discriminatedUnion("kind", [
      z.object({ kind: textKindSchema, model: modelId, effort: reasoningEffortSchema.nullable().optional() }).strict(),
      z.object({ kind: z.literal("voice"), model: modelId }).strict(),
    ]),
    output: statusSchema,
  },
  test: {
    input: z.discriminatedUnion("kind", [
      z.object({ kind: textKindSchema, model: modelId.optional(), effort: reasoningEffortSchema.nullable().optional() }).strict(),
      z.object({ kind: z.literal("voice"), model: modelId.optional(), audio: testAudioSchema.optional() }).strict(),
    ]),
    output: z.union([
      z.object({
        text: z.string(),
        model: z.string(),
        reasoningEffort: reasoningEffortSchema.nullable(),
        durationMs: z.number(),
        cost: z.number().nonnegative().nullable(),
      }),
      z.object({ timeoutMs: z.number().positive() }),
    ]),
  },
});

export default async function plugin(bb: BbPluginApi) {
  const catalogs = new Map<CatalogKind, { models: OpenRouterModel[]; fetchedAt: number }>();
  // BB validates descriptor defaults synchronously, before a catalog is available.
  let definingSettings = true;
  const modelField = (label: string, defaultModel: string, kind: CatalogKind) => ({
    type: "string" as const, label, default: defaultModel,
    experimental_schema: modelId.refine(
      id => definingSettings || catalogs.get(kind)?.models.some(model => model.id === id),
      "Choose a model from the OpenRouter catalog for this service.",
    ),
  });
  const effortField = (label: string) => ({
    type: "select" as const, label, default: "low",
    options: ["default", ...reasoningEffortSchema.options],
    experimental_optionLabels: { default: "Model default" },
  });
  const settings = bb.settings.define({
    apiKey: {
      type: "string",
      label: "OpenRouter API key",
      description: "Create a key at https://openrouter.ai/keys.",
      secret: true,
    },
    titleModel: modelField(MODEL_FIELDS.title.model, DEFAULT_MODEL, "title"),
    titleReasoningEffort: effortField(MODEL_FIELDS.title.effort),
    commitModel: modelField(MODEL_FIELDS.commit.model, DEFAULT_MODEL, "title"),
    commitReasoningEffort: effortField(MODEL_FIELDS.commit.effort),
    transcriptionModel: modelField(MODEL_FIELDS.voice.model, DEFAULT_TRANSCRIPTION_MODEL, "voice"),
  });
  definingSettings = false;

  const pendingCatalogs = new Map<CatalogKind, Promise<OpenRouterModel[]>>();

  async function listModels(kind: ServiceKind, refresh = false) {
    const catalogKind = kind === "voice" ? "voice" : "title";
    const cached = catalogs.get(catalogKind);
    if (!refresh && cached && Date.now() - cached.fetchedAt < MODEL_CACHE_MS) return cached.models;
    const pending = pendingCatalogs.get(catalogKind);
    if (pending) return pending;
    const request = fetchOpenRouterModels(catalogKind, AbortSignal.timeout(15_000))
      .then((models) => {
        catalogs.set(catalogKind, { models, fetchedAt: Date.now() });
        return models;
      })
      .finally(() => pendingCatalogs.delete(catalogKind));
    pendingCatalogs.set(catalogKind, request);
    return request;
  }

  async function readKeyUsage(signal: AbortSignal) {
    const key = (await settings.get()).apiKey?.trim();
    if (!key) return null;
    return fetchKeyUsage(key, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
  }

  async function getConfig() {
    const values = await settings.get();
    return {
      apiKey: values.apiKey?.trim() ?? "",
      titleModel: values.titleModel,
      titleReasoningEffort: reasoningEffortSchema.safeParse(values.titleReasoningEffort).data ?? null,
      commitModel: values.commitModel,
      commitReasoningEffort: reasoningEffortSchema.safeParse(values.commitReasoningEffort).data ?? null,
      transcriptionModel: values.transcriptionModel,
    };
  }

  let textSettingsWrite = Promise.resolve();
  function writeTextSettings(write: () => Promise<void>) {
    const result = textSettingsWrite.then(write);
    textSettingsWrite = result.catch(() => {});
    return result;
  }

  async function status(): Promise<Status> {
    const { apiKey, ...config } = await getConfig();
    return {
      ...config,
      hasApiKey: apiKey !== "",
    };
  }

  function compatibleReasoning(model: string, effort: ReasoningEffort | null) {
    const options = catalogs.get("title")?.models.find((entry) => entry.id === model)?.reasoningEfforts;
    return effort && options?.includes(effort) ? effort : null;
  }

  async function checkReasoning(model: string, effort: ReasoningEffort | null) {
    if (effort === null) return;
    await listModels("title");
    if (!compatibleReasoning(model, effort)) {
      throw new Error("The selected model does not support this reasoning effort.");
    }
  }

  async function run(
    kind: ServiceKind,
    input: string | File | undefined,
    hint: string | null,
    callerSignal: AbortSignal,
    limit: number,
    testSelection?: { model?: string; effort?: ReasoningEffort | null },
  ) {
    const start = performance.now();
    const timeout = AbortSignal.timeout(limit);
    const signal = AbortSignal.any([callerSignal, timeout]);
    try {
      const saved = await getConfig();
      signal.throwIfAborted();
      if (!saved.apiKey) throw new Error(NOT_CONFIGURED);
      const voice = kind === "voice";
      const config = {
        apiKey: saved.apiKey,
        model: kind === "commit" ? saved.commitModel : saved.titleModel,
        reasoningEffort: kind === "commit" ? saved.commitReasoningEffort : saved.titleReasoningEffort,
        transcriptionModel: saved.transcriptionModel,
      };
      const testModel = testSelection?.model;
      if (testModel && voice) config.transcriptionModel = testModel;
      if (testModel && !voice && testModel !== config.model) {
        config.model = testModel;
        config.reasoningEffort = compatibleReasoning(testModel, config.reasoningEffort);
      }
      if (!voice && testSelection?.effort !== undefined) {
        await checkReasoning(config.model, testSelection.effort);
        config.reasoningEffort = testSelection.effort;
      }
      const sample = input ?? (voice ? new File(
        [Buffer.from(TEST_CLIP.base64, "base64")],
        TEST_CLIP.filename,
        { type: TEST_CLIP.mimeType },
      ) : kind === "commit" ? TEST_COMMIT_PROMPT : TEST_TITLE_PROMPT);
      const result = typeof sample === "string"
        ? await completeWithOpenRouter(sample, config, signal)
        : await transcribeWithOpenRouter(sample, hint, config, signal);
      signal.throwIfAborted();
      return {
        ...result,
        model: voice ? config.transcriptionModel : config.model,
        reasoningEffort: voice ? null : config.reasoningEffort,
        durationMs: Math.round(performance.now() - start),
      };
    } catch (error) {
      if (timeout.aborted) throw new RequestTimeoutError(limit);
      throw error;
    }
  }

  async function serviceStatus() {
    const { apiKey } = await settings.get();
    return apiKey?.trim() ? { ready: true as const } : { ready: false as const, message: NOT_CONFIGURED };
  }

  bb.experimental_aiServices.register({
    id: PLUGIN_ID,
    displayName: "OpenRouter (Titles)",
    status: serviceStatus,
    complete: async (prompt, { signal }) => (await run("title", prompt, null, signal, REQUEST_LIMIT_MS.title)).text,
  });
  bb.experimental_aiServices.register({
    id: COMMIT_SERVICE_ID,
    displayName: "OpenRouter (Commit messages)",
    status: serviceStatus,
    complete: async (prompt, { signal }) => (await run("commit", prompt, null, signal, REQUEST_LIMIT_MS.commit)).text,
  });
  bb.experimental_aiServices.register({
    id: VOICE_SERVICE_ID,
    displayName: "OpenRouter (Voice transcription)",
    status: serviceStatus,
    transcribe: async (audio, { signal, hint }) => (await run("voice", audio, hint, signal, REQUEST_LIMIT_MS.voice)).text,
  });

  settings.onChange((next, prev) => {
    bb.realtime.publish(STATE_CHANGED, {});
    if (next.apiKey !== prev.apiKey) bb.realtime.publish("key-changed", {});
  });

  bb.rpc.register(rpcContract, {
    status,
    keyUsage: (_input, context) => readKeyUsage(context.experimental_signal),
    models: async ({ kind, refresh }) => ({ models: await listModels(kind, refresh) }),
    async setModel(input) {
      const { kind, model } = input;
      const available = await listModels(kind);
      if (!available.some(entry => entry.id === model)) {
        throw new Error("Choose a model from the OpenRouter catalog for this service.");
      }
      if (kind === "voice") {
        await settings.experimental_set({ transcriptionModel: model });
      } else {
        const { effort } = input;
        if (effort !== undefined) await checkReasoning(model, effort);
        await writeTextSettings(async () => {
          const config = await getConfig();
          const isCommit = kind === "commit";
          const previousModel = isCommit ? config.commitModel : config.titleModel;
          const previousEffort = isCommit ? config.commitReasoningEffort : config.titleReasoningEffort;
          const nextEffort = effort !== undefined ? effort
            : model === previousModel ? previousEffort : compatibleReasoning(model, previousEffort);
          await settings.experimental_set(isCommit
            ? { commitModel: model, commitReasoningEffort: nextEffort ?? "default" }
            : { titleModel: model, titleReasoningEffort: nextEffort ?? "default" });
        });
      }
      return status();
    },
    async test(input, context) {
      let audio: File | undefined;
      if (input.kind === "voice" && input.audio) {
        const { base64, mimeType } = input.audio;
        const bytes = Buffer.from(base64, "base64");
        if (bytes.length > MAX_TEST_AUDIO_BYTES) throw new Error("The recording exceeds BB’s 25 MiB audio limit.");
        audio = new File([bytes], "microphone-recording", { type: mimeType });
      }
      try {
        return await run(input.kind, audio, null, context.experimental_signal, TEST_REQUEST_LIMIT_MS[input.kind], input);
      } catch (error) {
        if (error instanceof RequestTimeoutError) return { timeoutMs: error.limitMs };
        throw error;
      }
    },
  }, { experimental_discoverable: true });
}
