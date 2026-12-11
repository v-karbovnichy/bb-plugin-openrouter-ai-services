import { createHash } from "node:crypto";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_MODEL } from "./contract.js";
import plugin from "./server.js";

const handles: ReturnType<typeof createFakePluginHost>[] = [];

async function load(settings: Record<string, string> = {}, legacyEffort?: string) {
  const { model, transcriptionModel, ...credentials } = settings;
  const host = createFakePluginHost({ settings: credentials, experimental_hostEntry: false });
  handles.push(host);
  if (model) await host.bb.storage.kv.set("title-model", model);
  if (transcriptionModel) await host.bb.storage.kv.set("voice-model", transcriptionModel);
  if (legacyEffort) await host.bb.storage.kv.set(`reasoning:${settings.model}`, legacyEffort);
  await plugin(host.bb);
  const [service, commitService, voiceService] = host.harness.inspection.registrations.aiServiceRegistrations;
  return {
    rpc: host.harness.behavior,
    service: service!,
    commitService: commitService!,
    voiceService: voiceService!,
    reload: async () => {
      const replacement = await host.harness.lifecycle.reload(plugin);
      handles[handles.indexOf(host)] = replacement;
      return replacement.harness.behavior;
    },
  };
}

function mockCatalogs(text: string[], voice: string[]) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const ids = url.endsWith("=transcription") ? voice : text;
    return Response.json({ data: ids.map(id => ({ id })) });
  }));
}

afterEach(async () => {
  await Promise.all(handles.splice(0).map(({ harness }) => harness.lifecycle.dispose()));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("uses native model and effort edits after migrating KV, including a reset on reload", async () => {
  const { rpc, reload } = await load({ model: "text/old", transcriptionModel: "voice/old" }, "low");
  mockCatalogs(["text/native", "text/commit"], ["voice/native"]);
  await rpc.callRpc("models", { kind: "inference", refresh: false });
  await rpc.callRpc("models", { kind: "voice", refresh: false });
  await rpc.setSettings({
    titleModel: "text/native", titleReasoningEffort: "high",
    commitModel: "text/commit", commitReasoningEffort: "default", voiceModel: "voice/native",
  });
  await expect(rpc.callRpc("status", null)).resolves.toMatchObject({
    model: "text/native", reasoningEffort: "high", commitModel: "text/commit",
    commitReasoningEffort: null, transcriptionModel: "voice/native",
  });
  await rpc.setSettings({ titleModel: null, titleReasoningEffort: null });
  await expect((await reload()).callRpc("status", null)).resolves.toMatchObject({
    model: DEFAULT_MODEL, reasoningEffort: "low", commitModel: "text/commit", transcriptionModel: "voice/native",
  });
});

it("returns spend and the current key’s analytics identifier, including after key rotation", async () => {
  const totals = { usage_daily: 0, usage_weekly: 0.00002, usage_monthly: 1.25, usage: 8 };
  const fetch = vi.fn(async () => Response.json({ data: { ...totals, label: "sk-or-v1-au7...890", other: "private metadata" } }));
  vi.stubGlobal("fetch", fetch);
  const { rpc } = await load();
  await expect(rpc.callRpc("keyUsage", null)).resolves.toBeNull();
  for (const apiKey of ["first-key", "second-key"]) {
    await rpc.setSettings({ apiKey });
    await expect(rpc.callRpc("keyUsage", null)).resolves.toEqual({
      ...totals, label: "sk-or-v1-au7...890", keyHash: createHash("sha256").update(apiKey).digest("hex"),
    });
    expect(fetch).toHaveBeenLastCalledWith("https://openrouter.ai/api/v1/key", expect.objectContaining({
      headers: expect.objectContaining({ Authorization: `Bearer ${apiKey}` }),
    }));
  }
  await rpc.setSettings({ apiKey: null });
  await expect(rpc.callRpc("keyUsage", null)).resolves.toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("reports an unavailable or incomplete usage response instead of filling in zero spend", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ data: { usage: 1 } })));
  const { rpc } = await load({ apiKey: "test-key" });
  await expect(rpc.callRpc("keyUsage", null)).rejects.toThrow("HTTP 401");
  await expect(rpc.callRpc("keyUsage", null)).rejects.toThrow();
});

it("uses OpenRouter’s label verbatim and never falls back to slicing the secret", async () => {
  const apiKey = "test-api-key-value";
  const totals = { usage_daily: 0, usage_weekly: 0, usage_monthly: 0, usage: 0 };
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const { rpc } = await load({ apiKey });
  for (const [label, expected] of [["from OpenRouter", "from OpenRouter"], [undefined, null], [apiKey, null]]) {
    fetch.mockResolvedValueOnce(Response.json({ data: { ...totals, label } }));
    await expect(rpc.callRpc("keyPreview", null)).resolves.toBe(expected);
  }
  await rpc.setSettings({ apiKey: null });
  await expect(rpc.callRpc("keyPreview", null)).resolves.toBeNull();
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("registers title, commit, and voice handlers and skips network calls without a key", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const { service, commitService, voiceService } = await load();
  expect(service).toMatchObject({
    id: "openrouter-ai-services",
    displayName: "OpenRouter (Titles)",
    complete: expect.any(Function),
  });
  expect(service.transcribe).toBeUndefined();
  expect(commitService).toMatchObject({
    id: "openrouter-commit-messages",
    complete: expect.any(Function),
  });
  expect(commitService.transcribe).toBeUndefined();
  expect(voiceService).toMatchObject({
    id: "openrouter-voice-transcription",
    displayName: "OpenRouter (Voice transcription)",
    transcribe: expect.any(Function),
  });
  expect(voiceService.complete).toBeUndefined();
  await expect(service.status!()).resolves.toMatchObject({ ready: false });
  await expect(service.complete!("Title", { signal: new AbortController().signal })).rejects.toThrow("API key");
  expect(fetch).not.toHaveBeenCalled();
});

it("uses the saved model on a cold catalog and applies supported reasoning to the next request", async () => {
  const fetch = vi.fn(async (_url: string, options?: RequestInit) => options?.method === "POST"
    ? Response.json({ choices: [{ message: { content: " Test title " } }] })
    : Response.json({ data: [
      { id: "text/a", supported_parameters: ["reasoning"], reasoning: { supported_efforts: ["low"] } },
      { id: "text/b", supported_parameters: ["reasoning"], reasoning: { supported_efforts: ["low", "high"] } },
      { id: "text/c" },
    ] }));
  vi.stubGlobal("fetch", fetch);
  const { rpc, service } = await load({ apiKey: "test-key", model: "text/a" });
  const signal = new AbortController().signal;

  await expect(service.complete!("Title", { signal })).resolves.toBe("Test title");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0]?.[0]).toContain("/chat/completions");
  await rpc.callRpc("models", { kind: "inference", refresh: false });
  await rpc.callRpc("setReasoning", { model: "text/a", effort: "low" });
  await expect(rpc.callRpc("setReasoning", { model: "text/a", effort: "high" })).rejects.toThrow("does not support");
  await expect(rpc.callRpc("test", { kind: "inference", model: "text/b" }))
    .resolves.toMatchObject({ model: "text/b", reasoningEffort: "low" });
  expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body)))
    .toMatchObject({ model: "text/b", reasoning: { effort: "low" } });
  await expect(rpc.callRpc("test", { kind: "inference", model: "text/c" }))
    .resolves.toMatchObject({ model: "text/c", reasoningEffort: null });
  await expect(rpc.callRpc("status", null)).resolves.toMatchObject({ model: "text/a", reasoningEffort: "low" });
  await expect(rpc.callRpc("setModel", { kind: "inference", model: "text/b" }))
    .resolves.toMatchObject({ model: "text/b", reasoningEffort: "low" });
  await expect(rpc.callRpc("test", { kind: "inference" }))
    .resolves.toMatchObject({ text: "Test title", model: "text/b", reasoningEffort: "low" });
  expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body)))
    .toMatchObject({ model: "text/b", reasoning: { effort: "low" } });

  await expect(rpc.callRpc("setModel", { kind: "inference", model: "text/c" }))
    .resolves.toMatchObject({ model: "text/c", reasoningEffort: null });
  await service.complete!("Title", { signal });
  expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body))).not.toHaveProperty("reasoning");
  expect(fetch.mock.calls.filter(([url]) => url.includes("/models"))).toHaveLength(1);
});

it("migrates the former shared model and keeps titles and commits independent across reloads", async () => {
  const fetch = vi.fn(async (_url: string, options?: RequestInit) => options?.method === "POST"
    ? Response.json({ choices: [{ message: { content: "Sample response" } }] })
    : Response.json({ data: ["title", "commit"].map((id) => ({
      id: `text/${id}`, supported_parameters: ["reasoning"], reasoning: { supported_efforts: ["low", "high"] },
    })) }));
  vi.stubGlobal("fetch", fetch);
  const { rpc, service, commitService, reload } = await load({ apiKey: "test-key", model: "text/title" }, "low");
  await expect(rpc.callRpc("status", null)).resolves.toMatchObject({
    model: "text/title", reasoningEffort: "low", commitModel: "text/title", commitReasoningEffort: "low",
  });
  await Promise.all([
    rpc.callRpc("models", { kind: "inference", refresh: false }),
    rpc.callRpc("models", { kind: "commit", refresh: false }),
  ]);
  expect(fetch.mock.calls.filter(([url]) => url.includes("/models"))).toHaveLength(1);

  await rpc.callRpc("setReasoning", { kind: "commit", model: "text/title", effort: "high" });
  await expect(rpc.callRpc("status", null)).resolves.toMatchObject({
    model: "text/title", reasoningEffort: "low", commitModel: "text/title", commitReasoningEffort: "high",
  });
  await rpc.callRpc("setModel", { kind: "commit", model: "text/commit" });
  const signal = new AbortController().signal;
  await service.complete!("Title prompt", { signal });
  expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body)))
    .toMatchObject({ model: "text/title", reasoning: { effort: "low" } });
  await commitService.complete!("Commit prompt", { signal });
  expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body)))
    .toMatchObject({ model: "text/commit", reasoning: { effort: "high" } });

  await expect(rpc.callRpc("test", { kind: "commit", model: "text/title" }))
    .resolves.toMatchObject({ model: "text/title", reasoningEffort: "high" });
  expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body)).messages[0].content).toContain("Git commit message");
  await rpc.callRpc("setReasoning", { kind: "inference", model: "text/title", effort: null });
  const reloadedRpc = await reload();
  await expect(reloadedRpc.callRpc("status", null)).resolves.toMatchObject({
    model: "text/title", reasoningEffort: null, commitModel: "text/commit", commitReasoningEffort: "high",
  });
});

it.each([
  { kind: "inference", field: "reasoningEffort", otherField: "commitReasoningEffort" },
  { kind: "commit", field: "commitReasoningEffort", otherField: "reasoningEffort" },
])("tests and saves a changed $kind reasoning effort on the same model", async ({ kind, field, otherField }) => {
  const fetch = vi.fn(async (_url: string, options?: RequestInit) => options?.method === "POST"
    ? Response.json({ choices: [{ message: { content: "Sample response" } }] })
    : Response.json({ data: [
      { id: "text/current", supported_parameters: ["reasoning"], reasoning: { supported_efforts: ["low", "high"] } },
      { id: "text/other", supported_parameters: ["reasoning"], reasoning: { supported_efforts: ["high"] } },
    ] }));
  vi.stubGlobal("fetch", fetch);
  const { rpc } = await load({ apiKey: "test-key", model: "text/current" }, "low");

  await expect(rpc.callRpc("test", { kind, model: "text/current", effort: "high" }))
    .resolves.toMatchObject({ model: "text/current", reasoningEffort: "high" });
  expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body)))
    .toMatchObject({ model: "text/current", reasoning: { effort: "high" } });
  await expect(rpc.callRpc("status", null)).resolves.toMatchObject({ [field]: "low", [otherField]: "low" });
  await expect(rpc.callRpc("setModel", { kind, model: "text/current", effort: "high" }))
    .resolves.toMatchObject({ [field]: "high", [otherField]: "low" });
  await expect(rpc.callRpc("setModel", { kind, model: "text/other", effort: "low" }))
    .rejects.toThrow("does not support");
  await expect(rpc.callRpc("test", { kind, effort: null }))
    .resolves.toMatchObject({ model: "text/current", reasoningEffort: null });
  expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body))).not.toHaveProperty("reasoning");
  await expect(rpc.callRpc("setModel", { kind, model: "text/other", effort: null }))
    .resolves.toMatchObject({ [kind === "commit" ? "commitModel" : "model"]: "text/other", [field]: null, [otherField]: "low" });
});

it.each([
  { mode: "runtime", kind: "inference", limit: 8_000, endpoint: "/chat/completions" },
  { mode: "runtime", kind: "voice", limit: 70_000, endpoint: "/audio/transcriptions" },
  { mode: "diagnostic", kind: "inference", limit: 30_000, endpoint: "/chat/completions" },
  { mode: "diagnostic", kind: "commit", limit: 30_000, endpoint: "/chat/completions" },
  { mode: "diagnostic", kind: "voice", limit: 100_000, endpoint: "/audio/transcriptions" },
])("aborts a $kind request at the $limit ms $mode deadline", async ({ mode, kind, limit, endpoint }) => {
  const timer = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timer.signal);
  let onRequest!: () => void;
  const requested = new Promise<void>((resolve) => { onRequest = resolve; });
  const fetch = vi.fn((url: string, options?: RequestInit) => {
    expect(url.endsWith(endpoint)).toBe(true);
    onRequest();
    return new Promise<Response>((_resolve, reject) => {
      options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
    });
  });
  vi.stubGlobal("fetch", fetch);
  const { rpc, service, voiceService } = await load({ apiKey: "test-key" });
  const signal = new AbortController().signal;
  const result = mode === "diagnostic" ? rpc.callRpc("test", { kind })
    : kind === "inference" ? service.complete!("Title", { signal })
    : voiceService.transcribe!(new File(["test"], "sample.ogg", { type: "audio/ogg" }), { signal, hint: null });
  const failure = mode === "diagnostic" ? expect(result).resolves.toEqual({ timeoutMs: limit })
    : expect(result).rejects.toThrow(`within ${limit / 1000} seconds`);
  await requested;
  expect(timeout).toHaveBeenCalledExactlyOnceWith(limit);
  timer.abort();
  await failure;
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("lets diagnostics finish beyond the runtime deadline", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValueOnce(16_256);
  const fetch = vi.fn().mockResolvedValue(Response.json({
    choices: [{ message: { content: "Slow sample title" } }],
    usage: { cost: 0 },
  }));
  vi.stubGlobal("fetch", fetch);
  const { rpc } = await load({ apiKey: "test-key" });

  await expect(rpc.callRpc("test", { kind: "inference" })).resolves.toMatchObject({
    text: "Slow sample title",
    durationMs: 16_256,
    cost: 0,
  });
  expect(timeout).toHaveBeenCalledExactlyOnceWith(30_000);
});

it.each(["inference", "commit", "voice"] as const)("rejects an unknown or wrong-modality %s model without changing settings", async kind => {
  mockCatalogs(["text/title"], ["voice/stt"]);
  const { rpc } = await load();
  const before = await rpc.callRpc("status", null);
  const field = kind === "voice" ? "voiceModel" : kind === "commit" ? "commitModel" : "titleModel";
  for (const model of ["unknown/id", kind === "voice" ? "text/title" : "voice/stt"]) {
    await expect(rpc.callRpc("setModel", { kind, model })).rejects.toThrow("catalog");
    await expect(rpc.setSettings({ [field]: model })).rejects.toThrow("catalog");
  }
  expect(await rpc.callRpc("status", null)).toEqual(before);
});

it("keeps all three model selections across a reload", async () => {
  mockCatalogs(["text/title", "text/commit"], ["voice/new"]);
  const { rpc, reload } = await load();
  await rpc.callRpc("setModel", { kind: "inference", model: "text/title" });
  await rpc.callRpc("setModel", { kind: "commit", model: "text/commit" });
  await rpc.callRpc("setModel", { kind: "voice", model: "voice/new" });
  await expect((await reload()).callRpc("status", null)).resolves.toMatchObject({
    model: "text/title", commitModel: "text/commit", transcriptionModel: "voice/new",
  });
});

it("uses the supplied microphone recording for voice diagnostics", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ text: "Microphone sample" }));
  vi.stubGlobal("fetch", fetch);
  const { rpc } = await load({ apiKey: "test-key", transcriptionModel: "voice/test" });
  await expect(rpc.callRpc("test", {
    kind: "voice",
    model: "voice/candidate",
    audio: { base64: "cmVjb3JkZWQ=", mimeType: "audio/mp4" },
  })).resolves.toMatchObject({
    model: "voice/candidate",
    reasoningEffort: null,
    text: "Microphone sample",
    cost: null,
  });
  const [url, options] = fetch.mock.calls[0];
  expect(url.endsWith("/audio/transcriptions")).toBe(true);
  expect(JSON.parse(options.body)).toEqual({
    model: "voice/candidate",
    input_audio: { data: "cmVjb3JkZWQ=", format: "m4a" },
  });
  await expect(rpc.callRpc("status", null)).resolves.toMatchObject({ transcriptionModel: "voice/test" });

  await expect(rpc.callRpc("test", {
    kind: "voice",
    audio: { base64: "not valid audio data", mimeType: "audio/mp4" },
  })).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(1);
});
