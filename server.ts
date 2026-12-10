import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  COMMIT_SERVICE_ID,
  DEFAULT_MODEL,
  DEFAULT_TRANSCRIPTION_MODEL,
  MAX_TEST_AUDIO_BYTES,
  REQUEST_LIMIT_MS,
  TEST_REQUEST_LIMIT_MS,
  PLUGIN_ID,
  VOICE_SERVICE_ID,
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
  transcribeWithOpenRouter,
  type OpenRouterModel,
} from "./openrouter.js";
import { TEST_CLIP } from "./test-audio.js";

const MODEL_CACHE_MS = 10 * 60_000;
const NOT_CONFIGURED = "Add an OpenRouter API key in the plugin settings.";
const TEST_TITLE_PROMPT = 'Write a short coding thread title in English for: "Add an OpenRouter plugin to BB."';
const TEST_COMMIT_PROMPT = 'Write one concise Git commit message for this change: "Separate the OpenRouter models for thread titles and commit messages."';
const STATE_CHANGED = "state-changed";
const TITLE_MODEL_KEY = "title-model";
const VOICE_MODEL_KEY = "voice-model";
const COMMIT_SETTINGS_KEY = "commit-message-settings";

class RequestTimeoutError extends Error {
  constructor(readonly limitMs: number) {
    super(`OpenRouter did not respond within ${limitMs / 1000} seconds.`);
  }
}
const reasoningKey = (model: string) => `reasoning:${model}`;
const modelId = z.string().trim().min(1).max(200);
const commitSettingsSchema = z.object({
  model: modelId,
  reasoningEffort: reasoningEffortSchema.nullable(),
});

const modelSchema = z.object({
  id: z.string(),
  name: z.string(),
  contextLength: z.number().nullable(),
  promptPrice: z.number().nullable(),
  completionPrice: z.number().nullable(),
  audioTokenPrice: z.number().nullable(),
  audioSecondPrice: z.number().nullable(),
  reasoningEfforts: z.array(reasoningEffortSchema),
});
export type ModelOption = z.infer<typeof modelSchema>;

const statusSchema = z.object({
  hasApiKey: z.boolean(),
  model: z.string(),
  commitModel: z.string(),
  transcriptionModel: z.string(),
  reasoningEffort: reasoningEffortSchema.nullable(),
  commitReasoningEffort: reasoningEffortSchema.nullable(),
});
export type Status = z.infer<typeof statusSchema>;

export const rpcContract = defineRpcContract({
  status: { input: z.null(), output: statusSchema },
  keyPreview: { input: z.null(), output: z.string().nullable() },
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
  setReasoning: {
    input: z.object({
      kind: textKindSchema.default("inference"),
      model: modelId,
      effort: reasoningEffortSchema.nullable(),
    }).strict(),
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
  const settings = bb.settings.define({
    apiKey: {
      type: "string",
      label: "OpenRouter API key",
      description: "Create a key at https://openrouter.ai/keys.",
      secret: true,
    },
  });
  const catalogs = new Map<CatalogKind, { models: OpenRouterModel[]; fetchedAt: number }>();
  const pendingCatalogs = new Map<CatalogKind, Promise<OpenRouterModel[]>>();

  async function listModels(kind: ServiceKind, refresh = false) {
    const catalogKind = kind === "voice" ? "voice" : "inference";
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

  async function getConfig() {
    const [{ apiKey }, title, voice] = await Promise.all([
      settings.get(),
      bb.storage.kv.get(TITLE_MODEL_KEY),
      bb.storage.kv.get(VOICE_MODEL_KEY),
    ]);
    const model = modelId.safeParse(title).data ?? DEFAULT_MODEL;
    const transcriptionModel = modelId.safeParse(voice).data ?? DEFAULT_TRANSCRIPTION_MODEL;
    const effort = reasoningEffortSchema.safeParse(await bb.storage.kv.get(reasoningKey(model)));
    return {
      apiKey: apiKey?.trim() ?? "",
      model,
      transcriptionModel,
      reasoningEffort: effort.data ?? null,
    };
  }

  const persistedCommit = commitSettingsSchema.safeParse(await bb.storage.kv.get(COMMIT_SETTINGS_KEY));
  const commitSettings = persistedCommit.success ? persistedCommit.data : await getConfig();
  let commit = { model: commitSettings.model, reasoningEffort: commitSettings.reasoningEffort };
  if (!persistedCommit.success) await bb.storage.kv.set(COMMIT_SETTINGS_KEY, commit);

  async function saveCommit(next: typeof commit) {
    await bb.storage.kv.set(COMMIT_SETTINGS_KEY, next);
    commit = next;
    bb.realtime.publish(STATE_CHANGED, {});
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
      commitModel: commit.model,
      commitReasoningEffort: commit.reasoningEffort,
      hasApiKey: apiKey !== "",
    };
  }

  function compatibleReasoning(model: string, effort: ReasoningEffort | null) {
    const options = catalogs.get("inference")?.models.find((entry) => entry.id === model)?.reasoningEfforts;
    return effort && options?.includes(effort) ? effort : null;
  }

  async function checkReasoning(model: string, effort: ReasoningEffort | null) {
    if (effort === null) return;
    await listModels("inference");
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
      const config = await getConfig();
      signal.throwIfAborted();
      if (!config.apiKey) throw new Error(NOT_CONFIGURED);
      const voice = kind === "voice";
      if (kind === "commit") Object.assign(config, commit);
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
    complete: async (prompt, { signal }) => (await run("inference", prompt, null, signal, REQUEST_LIMIT_MS.inference)).text,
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

  settings.onChange(() => bb.realtime.publish(STATE_CHANGED, {}));

  bb.rpc.register(rpcContract, {
    status,
    async keyPreview() {
      const key = (await settings.get()).apiKey?.trim();
      if (!key) return null;
      const prefix = key.startsWith("sk-or-v1-") ? "sk-or-v1-" : "";
      const body = key.slice(prefix.length);
      if (body.length < 16) return null;
      return `${prefix}${body.slice(0, 3)}…${body.slice(-3)}`;
    },
    models: async ({ kind, refresh }) => ({ models: await listModels(kind, refresh) }),
    async setModel(input) {
      const { kind, model } = input;
      if (kind === "voice") {
        await bb.storage.kv.set(VOICE_MODEL_KEY, model);
        bb.realtime.publish(STATE_CHANGED, {});
      } else {
        const { effort } = input;
        if (effort !== undefined) await checkReasoning(model, effort);
        await writeTextSettings(async () => {
          const previous = kind === "commit" ? commit : await getConfig();
          const modelChanged = previous.model !== model;
          const reasoningEffort = effort !== undefined ? effort
            : modelChanged ? compatibleReasoning(model, previous.reasoningEffort) : previous.reasoningEffort;
          if (!modelChanged && reasoningEffort === previous.reasoningEffort) return;
          if (kind === "commit") {
            await saveCommit({ model, reasoningEffort });
          } else {
            await saveTitleReasoning(model, reasoningEffort);
            if (modelChanged) await bb.storage.kv.set(TITLE_MODEL_KEY, model);
            bb.realtime.publish(STATE_CHANGED, {});
          }
        });
      }
      return status();
    },
    async setReasoning({ kind, model, effort }) {
      await checkReasoning(model, effort);
      await writeTextSettings(async () => {
        const current = kind === "commit" ? commit : await getConfig();
        if (current.model !== model) throw new Error("The text model changed. Select the reasoning effort again.");
        if (kind === "commit") {
          await saveCommit({ model, reasoningEffort: effort });
        } else {
          await saveTitleReasoning(model, effort);
          bb.realtime.publish(STATE_CHANGED, {});
        }
      });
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

  async function saveTitleReasoning(model: string, effort: ReasoningEffort | null) {
    if (effort) await bb.storage.kv.set(reasoningKey(model), effort);
    else await bb.storage.kv.delete(reasoningKey(model));
  }
}
