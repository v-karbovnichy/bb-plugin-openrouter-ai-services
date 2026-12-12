import { afterEach, describe, expect, it, vi } from "vitest";
import {
  audioFormatFor,
  buildCompletionRequest,
  completeWithOpenRouter,
  fetchOpenRouterModels,
  transcribeWithOpenRouter,
  transcriptionPromptTail,
} from "./openrouter.js";

const config = {
  apiKey: "test-key",
  model: "test/text",
  transcriptionModel: "test/voice",
  reasoningEffort: null,
};
const signal = new AbortController().signal;

afterEach(() => vi.unstubAllGlobals());

describe("OpenRouter request helpers", () => {
  it("filters the batch suffix only in the text catalog", async () => {
    const data = ["test/model", "test/model:batch", "test/batch-model"].map(id => ({ id }));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data })));
    expect((await fetchOpenRouterModels("title")).map(model => model.id)).toEqual(["test/batch-model", "test/model"]);
    expect((await fetchOpenRouterModels("voice")).map(model => model.id)).toContain("test/model:batch");
  });

  it("only sends an effort override when selected", () => {
    const request = buildCompletionRequest("Example", config);
    expect(request).toEqual({ model: "test/text", messages: [{ role: "user", content: "Example" }], stream: false });
    expect(buildCompletionRequest("Example", { ...config, reasoningEffort: "low" }))
      .toMatchObject({ reasoning: { effort: "low" } });
    expect(buildCompletionRequest("Example", { ...config, reasoningEffort: "off" }))
      .toMatchObject({ reasoning: { enabled: false } });
  });

  it("exposes only advertised, recognized reasoning efforts", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      data: [
        { id: "optional-reasoning", supported_parameters: ["reasoning"], reasoning: { mandatory: false } },
        { id: "without-reasoning", reasoning: { supported_efforts: ["low"] } },
        { id: "with-reasoning", supported_parameters: ["reasoning"], reasoning: { supported_efforts: ["low", "max", "new"] } },
      ],
    })));
    expect(await fetchOpenRouterModels("title")).toEqual([
      expect.objectContaining({ id: "optional-reasoning", reasoningEfforts: ["off"] }),
      expect.objectContaining({ id: "with-reasoning", reasoningEfforts: ["low", "max"] }),
      expect.objectContaining({ id: "without-reasoning", reasoningEfforts: [] }),
    ]);
  });

  it("uses catalog token rates and omits STT prices with unspecified units", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ data: [
        { id: "openai/gpt-transcribe", pricing: { prompt: "0.00009", completion: "0" } },
        { id: "microsoft/mai-transcribe-2", pricing: { prompt: "0.18", completion: "0" } },
        { id: "openai/gpt-4o-transcribe", pricing: { prompt: "0.000002", completion: "0.00001" } },
        { id: "fish-audio/transcribe-2-pro:free", pricing: { prompt: "0", completion: "0" } },
        { id: "test/speech", pricing: { prompt: "0.1", completion: "0" } },
      ] }))
      .mockResolvedValueOnce(Response.json({ data: [
        { id: "test/multimodal", pricing: { prompt: "0.0000015", completion: "0.000009", audio: "0.000003" } },
        { id: "test/no-audio-rate", pricing: { prompt: "0.000008", completion: "0.00004" } },
        { id: "test/free", pricing: { prompt: "0", completion: "0" } },
        { id: "test/routed", pricing: { prompt: "-1", completion: "-1" } },
      ] }));
    vi.stubGlobal("fetch", fetch);
    expect(await fetchOpenRouterModels("voice")).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "test/speech", audioSecondPrice: null, promptPrice: null, completionPrice: null }),
      expect.objectContaining({ id: "openai/gpt-transcribe", audioSecondPrice: 0.00009 }),
      expect.objectContaining({ id: "microsoft/mai-transcribe-2", audioSecondPrice: 0.18 / 3600 }),
      expect.objectContaining({ id: "openai/gpt-4o-transcribe", audioSecondPrice: null, promptPrice: 2, completionPrice: 10 }),
      expect.objectContaining({ id: "fish-audio/transcribe-2-pro:free", audioSecondPrice: 0 }),
    ]));
    expect(await fetchOpenRouterModels("title")).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "test/multimodal", audioTokenPrice: 3, promptPrice: 1.5, completionPrice: 9 }),
      expect.objectContaining({ id: "test/no-audio-rate", audioTokenPrice: null, promptPrice: 8, completionPrice: 40 }),
      expect.objectContaining({ id: "test/free", promptPrice: 0, completionPrice: 0 }),
      expect.objectContaining({ id: "test/routed", promptPrice: null, completionPrice: null }),
    ]));
  });

  it("rejects HTTP errors, an embedded provider error and a blank completion", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({}, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ error: { code: 429 } }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "  " } }] }));
    vi.stubGlobal("fetch", fetch);
    await expect(completeWithOpenRouter("Example", config, signal)).rejects.toThrow("API key");
    await expect(completeWithOpenRouter("Example", config, signal)).rejects.toThrow("rate limit");
    await expect(completeWithOpenRouter("Example", config, signal)).rejects.toThrow("did not return any text");
  });

  it("uses the recording extension before MIME and forwards the hint", async () => {
    expect(audioFormatFor("recording.OGG", "audio/webm")).toBe("ogg");
    expect(audioFormatFor("recording", "audio/x-wav;rate=16000")).toBe("wav");
    expect(transcriptionPromptTail(" ".repeat(1_100))).toBeNull();
    const fetch = vi.fn().mockResolvedValue(Response.json({ text: " Test audio. ", usage: { cost: 0.000508 } }));
    vi.stubGlobal("fetch", fetch);
    const audio = new File(["test"], "recording.ogg", { type: "audio/webm" });
    await expect(transcribeWithOpenRouter(audio, "BB", config, signal))
      .resolves.toEqual({ text: "Test audio.", cost: 0.000508 });
    const [url, options] = fetch.mock.calls[0];
    expect(url.endsWith("/audio/transcriptions")).toBe(true);
    expect(JSON.parse(options.body)).toEqual({
      model: "test/voice",
      input_audio: { data: "dGVzdA==", format: "ogg" },
      prompt: "BB",
    });
  });
});
