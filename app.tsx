import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { definePluginApp, UrlLink, useRealtime, useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import { COMMIT_SERVICE_ID, PLUGIN_ID, REQUEST_LIMIT_MS, VOICE_SERVICE_ID, type KeyUsage, type ReasoningEffort, type ServiceKind } from "./contract";
import type { ModelOption, rpcContract, Status } from "./server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { TEST_CLIP } from "./test-audio";
import { encodeTestRecording, useTestRecording } from "./test-recording";

const REASONING_LABELS: Record<ReasoningEffort, string> = {
  off: "Off",
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Maximum",
};

const modelPanelClass = "space-y-3 rounded-lg border border-border bg-card px-4 py-3.5 text-sm";
const selectClass = "h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50";
const headingClass = "flex min-h-6 items-center text-sm font-medium text-foreground";
const setupButtonClass = "h-auto min-h-9 w-full whitespace-normal px-2 py-1 sm:w-auto sm:px-4";
const samplePreviewUrl = `data:${TEST_CLIP.mimeType};base64,${TEST_CLIP.base64}`;

const priceFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 9 });
const costCentsFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
const contextFormat = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 0 });
const timingFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const testOptions = [
  { count: 1, label: "once" },
  { count: 5, label: "5 times" },
  { count: 10, label: "10 times" },
] as const;
type TestCount = (typeof testOptions)[number]["count"];
type TestResult = {
  text: string;
  model: string;
  reasoningEffort: ReasoningEffort | null;
  durationMs: number;
  cost: number | null;
};
type TestAttempt = TestResult | { model: string; error: string; durationMs?: number };
const keyUrl = "https://openrouter.ai/keys";
const aiServicesUrl = "/settings/ai-services";
const linkClass = "text-primary underline underline-offset-4";
const serviceTasks = {
  title: { heading: "Thread title model", task: "thread-title", serviceId: PLUGIN_ID, description: "for thread titles" },
  commit: { heading: "Commit message model", task: "commit-message", serviceId: COMMIT_SERVICE_ID, description: "for commits" },
  voice: { heading: "Voice transcription model", task: "voice", serviceId: VOICE_SERVICE_ID, description: "for transcription" },
} as const;

function formatPrice(usd: number) {
  return usd > 0 && usd < 0.000000001 ? "<$0.000000001" : `$${priceFormat.format(usd)}`;
}

function formatCostInCents(usd: number) {
  const cents = usd * 100;
  return cents > 0 && cents < 0.001 ? "<0.001¢" : `${costCentsFormat.format(cents)}¢`;
}

function modelDetails(model: ModelOption, voice: boolean): string {
  const tokens = model.contextLength;
  const context = tokens === null ? "" : `${contextFormat.format(tokens)} ctx`;
  const prices = [
    [voice ? model.audioTokenPrice : null, "/M audio input"],
    [model.promptPrice, "/M input"],
    [model.completionPrice, "/M output"],
  ] as const;
  const freeText = !voice && model.promptPrice === 0 && model.completionPrice === 0;
  const rates = freeText ? ["free"] : prices.flatMap(([price, unit]) => price == null ? [] : [`${formatPrice(price)}${unit}`]);
  if (model.audioSecondPrice !== null) {
    rates.unshift(model.audioSecondPrice === 0 ? "Free" : `from ${formatCostInCents(model.audioSecondPrice * 60)}/min`);
  }
  return [model.id, context, ...rates]
    .filter(Boolean).join(" · ");
}

function modelLabel(model: ModelOption, voice: boolean): string {
  return `${model.name} (${modelDetails(model, voice)})`;
}

function testCostSummary(costs: number[], attemptCount: number) {
  if (costs.length === 0) return "Unavailable from OpenRouter";
  const total = costs.reduce((sum, cost) => sum + cost, 0);
  // Repeated decimal costs can add up to slightly less than $1 in floating point.
  const tolerance = costs.length > 1 ? Number.EPSILON * costs.length : 0;
  const formatCost = total >= 1 - tolerance ? formatPrice : formatCostInCents;
  if (costs.length < attemptCount) {
    return `Known subtotal: ${formatCost(total)} (${costs.length} of ${attemptCount} costs reported)`;
  }
  if (attemptCount === 1) return formatCost(total);
  return `${formatCost(total / attemptCount)} avg per request (${formatCost(total)} total)`;
}

function renderAttempt(attempt: TestAttempt) {
  return "error" in attempt ? <span className="text-destructive">{attempt.error}</span> : attempt.text || "No speech detected";
}

function TestResults({ kind, results }: { kind: ServiceKind; results: TestAttempt[] }) {
  const first = results[0];
  if (!first) return null;
  const [singular, plural] = kind === "voice" ? ["Transcript", "Transcripts"]
    : kind === "commit" ? ["Commit message", "Commit messages"]
    : ["Title", "Titles"];
  const replies = results.filter((result): result is TestResult => !("error" in result));
  const firstReply = replies[0];
  const failures = results.length - replies.length;
  const costs = replies.flatMap(({ cost }) => cost === null ? [] : [cost]);
  const times = results.flatMap(({ durationMs }) => durationMs === undefined ? [] : [durationMs]);
  const limit = REQUEST_LIMIT_MS[kind];
  const cutoff = `${timingFormat.format(limit)} ms`;
  const metrics = times.length > 1
    ? [
      { label: "min", value: Math.min(...times) },
      { label: "avg", value: times.reduce((sum, time) => sum + time, 0) / times.length },
      { label: "max", value: Math.max(...times) },
    ]
    : times.map((value) => ({ label: "", value }));

  return (
    <div role="status">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 text-muted-foreground">
        <dt className="font-medium text-foreground">Model tested</dt>
        <dd className="break-words">{first.model}</dd>
        {kind !== "voice" && firstReply && (
          <>
            <dt className="font-medium text-foreground">Reasoning effort</dt>
            <dd>{firstReply.reasoningEffort ? REASONING_LABELS[firstReply.reasoningEffort] : "Model default"}</dd>
          </>
        )}
        <dt className="font-medium text-foreground">
          {results.length > 1 ? plural : singular}
        </dt>
        <dd className="break-words">
          {results.length === 1 ? renderAttempt(first) : (
            <>
              {failures > 0 && <p className="mb-1">{replies.length} succeeded · {failures} failed</p>}
              <ol className="list-decimal space-y-0.5 pl-5">
                {results.map((attempt, index) => <li key={index}>{renderAttempt(attempt)}</li>)}
              </ol>
            </>
          )}
        </dd>
        <dt className="font-medium text-foreground">Duration</dt>
        <dd>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {times.length === 0 && "Unavailable"}
            {metrics.map(({ label, value }) => (
              <span key={label} className={
                value < limit ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"
              }>
                {timingFormat.format(value)} ms{label ? ` ${label}` : ""}
              </span>
            ))}
          </div>
          {times.length > 0 && <p>Should be under {cutoff}, otherwise it will not work.</p>}
          {times.length > 0 && times.length < results.length && (
            <p>Timing available for {times.length} of {results.length} attempts.</p>
          )}
        </dd>
        <dt className="font-medium text-foreground">Cost</dt>
        <dd>{testCostSummary(costs, results.length)}</dd>
      </dl>
    </div>
  );
}

function ServiceAssignment({ kind }: { kind: ServiceKind }) {
  const sdk = useSdk();
  const id = useId();
  const { task, serviceId } = serviceTasks[kind];
  const [selected, setSelected] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const read = useRef<AbortController | null>(null);

  const checkSelected = useCallback((view: Awaited<ReturnType<typeof sdk.system.aiServices>>) => {
    const selection = view.selections[task];
    setSelected(selection.mode === "service" && selection.pluginId === PLUGIN_ID && selection.serviceId === serviceId);
  }, [task, serviceId]);

  useEffect(() => {
    function refresh() {
      read.current?.abort();
      const request = new AbortController();
      read.current = request;
      void sdk.system.aiServices({ signal: request.signal }).then((view) => {
        if (request.signal.aborted) return;
        checkSelected(view);
        setError(null);
      }, () => {
        if (request.signal.aborted) return;
        setSelected(null);
        setError("Could not read BB AI Services.");
      });
    }

    refresh();
    const unsubscribe = sdk.subscribe({ event: "system:config-changed", callback: refresh });
    return () => {
      unsubscribe();
      read.current?.abort();
    };
  }, [sdk, checkSelected]);

  async function assign() {
    setSaving(true);
    setError(null);
    try {
      const view = await sdk.system.setAiServiceSelection({
        task,
        selection: { mode: "service", pluginId: PLUGIN_ID, serviceId },
      });
      read.current?.abort();
      checkSelected(view);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not set the service in BB. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="min-w-0 space-y-1 text-center">
      <Button
        type="button"
        className={setupButtonClass}
        disabled={saving || selected !== false}
        aria-busy={saving}
        aria-describedby={id}
        onClick={() => void assign()}
      >
        Set the plugin in BB AI Services
      </Button>
      <p id={id} className="text-xs text-muted-foreground" aria-live="polite">
        {selected ? "already set, " : "or manually "}
        <UrlLink href={aiServicesUrl} className={linkClass}>{selected ? "check it out" : "here"}</UrlLink>
      </p>
      {error && <p role="alert" className="break-words text-xs text-destructive">{error}</p>}
    </div>
  );
}

function ClipWaveform({ recording }: { recording: Blob | null }) {
  const [path, setPath] = useState("");
  useEffect(() => {
    let active = true;
    setPath("");
    async function draw() {
      const bytes = recording ? await recording.arrayBuffer()
        : Uint8Array.from(atob(TEST_CLIP.base64), char => char.charCodeAt(0)).buffer;
      const decoder = new OfflineAudioContext(1, 1, 8000);
      const audio = await decoder.decodeAudioData(bytes);
      if (!active) return;
      const samples = audio.getChannelData(0);
      const bars = 120;
      const segments: string[] = [];
      for (let x = 0; x < bars; x++) {
        const start = Math.floor(x * samples.length / bars);
        const end = Math.floor((x + 1) * samples.length / bars);
        let peak = 0;
        for (let n = start; n < end; n++) peak = Math.max(peak, Math.abs(samples[n]));
        const height = Math.max(0.35, Math.min(1, peak) * 15);
        segments.push(`M${x + 0.5} ${16 - height}v${2 * height}`);
      }
      setPath(segments.join(" "));
    }
    // Some browsers can play a recording format that Web Audio cannot decode.
    void draw().catch(() => {});
    return () => { active = false; };
  }, [recording]);
  return path ? (
    <svg viewBox="0 0 120 32" preserveAspectRatio="none" aria-label="Audio waveform" role="img"
      className="h-8 w-full text-muted-foreground">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="0.7" />
    </svg>
  ) : null;
}

function ServiceSettings({ kind }: { kind: ServiceKind }) {
  const rpc = useRpc<typeof rpcContract>();
  const id = useId();
  const voice = kind === "voice";
  const [status, setStatus] = useState<Status | null>(null);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [loadingModels, setLoadingModels] = useState(true);
  const [catalogError, setCatalogError] = useState(false);
  const [query, setQuery] = useState("");
  const [sortOrder, setSortOrder] = useState<"name" | "price">("name");
  const [draftModel, setDraftModel] = useState<string | null>(null);
  const [draftReasoning, setDraftReasoning] = useState<{ model: string; effort: ReasoningEffort | null } | null>(null);
  const [useSample, setUseSample] = useState(false);
  const [pending, setPending] = useState<"save" | TestCount | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<TestAttempt[]>([]);
  const mounted = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const microphone = useTestRecording();
  const recordingInProgress = microphone.state !== "idle";

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const refreshStatus = useCallback(() => {
    void rpc.call("status").then(setStatus, () => setError("Could not load plugin settings."));
  }, [rpc]);

  const loadModels = useCallback(async () => {
    setLoadingModels(true);
    setCatalogError(false);
    try {
      const result = await rpc.call("models", { kind, refresh: false });
      setModels(result.models);
    } catch {
      setCatalogError(true);
    } finally {
      setLoadingModels(false);
    }
  }, [kind, rpc]);

  useEffect(() => {
    refreshStatus();
    void loadModels();
  }, [refreshStatus, loadModels]);
  useRealtime("state-changed", refreshStatus);

  const savedId = (voice ? status?.transcriptionModel
    : kind === "commit" ? status?.commitModel : status?.titleModel) ?? "";
  const candidateId = draftModel ?? savedId;
  const candidate = models.find((model) => model.id === candidateId);
  const pricingLink = candidate && (
    <a className={`ml-auto text-right ${linkClass}`} href={`https://openrouter.ai/${candidate.id.split("/").map(encodeURIComponent).join("/")}`}
      target="_blank" rel="noopener noreferrer">View pricing on OpenRouter</a>
  );
  const savedEffort = (kind === "commit" ? status?.commitReasoningEffort : status?.titleReasoningEffort) ?? null;
  const reasoningOptions = candidate?.reasoningEfforts ?? [];
  const effortOverride = draftReasoning?.model === candidateId ? draftReasoning.effort : undefined;
  const inheritedEffort = candidateId === savedId || (savedEffort && reasoningOptions.includes(savedEffort))
    ? savedEffort : null;
  const reasoningEffort = effortOverride === undefined ? inheritedEffort : effortOverride;
  const modelChanged = candidateId !== savedId;
  const hasChanges = modelChanged || (!voice && reasoningEffort !== savedEffort);
  const search = query.trim().toLowerCase();
  const filtered = useMemo(() => models
    .filter((model) => `${model.name} ${model.id}`.toLowerCase().includes(search))
    .sort((a, b) => {
      if (sortOrder === "price") {
        const priceA = (voice ? a.audioSecondPrice : a.promptPrice) ?? Infinity;
        const priceB = (voice ? b.audioSecondPrice : b.promptPrice) ?? Infinity;
        if (priceA !== priceB) return priceA - priceB;
      }
      return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
    }), [models, search, sortOrder, voice]);
  const sortOptions = [
    { order: "name", label: "A", hint: "Sort alphabetically by model name" },
    { order: "price", label: "$", hint: voice
      ? "Sort by price per minute, lowest first. Models without a per-minute rate are last."
      : "Sort by input price, lowest first. Models without an input price are last." },
  ] as const;
  const hasAudio = useSample || microphone.recording !== null;

  async function run(action: "save" | TestCount, execute: () => Promise<void>) {
    setPending(action);
    setError(null);
    if (action !== "save") setTestResults([]);
    try {
      await execute();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The request failed. Try again.");
      refreshStatus();
    } finally {
      setPending(null);
    }
  }

  function testModel(count: TestCount) {
    if (!candidateId || (voice && !hasAudio)) return;
    return run(count, async () => {
      const audio = voice && microphone.recording ? await encodeTestRecording(microphone.recording) : undefined;
      const input = voice
        ? { kind: "voice" as const, model: candidateId, ...(audio ? { audio } : {}) }
        : { kind, model: candidateId, ...(effortOverride === undefined ? {} : { effort: effortOverride }) };
      const results: TestAttempt[] = [];
      let firstReply: TestResult | undefined;
      for (let attempt = 0; attempt < count && mounted.current; attempt += 1) {
        const result = await rpc.call("test", input).catch((cause: unknown) => ({
          model: candidateId,
          error: cause instanceof Error ? cause.message : "The request failed.",
        }));
        if ("timeoutMs" in result) {
          results.push({
            model: candidateId,
            error: `Model did not respond within ${result.timeoutMs / 1000} seconds.`,
            durationMs: result.timeoutMs,
          });
        } else {
          if (!("error" in result)) {
            firstReply ??= result;
            if (firstReply.model !== result.model || firstReply.reasoningEffort !== result.reasoningEffort) {
              throw new Error("The model or reasoning effort changed. Start a new test to compare timings.");
            }
          }
          results.push(result);
        }
        if (mounted.current) setTestResults([...results]);
      }
    });
  }

  return (
    <div className={modelPanelClass}>
      {status && (
        <dl aria-live="polite" className="space-y-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <dt className="font-medium">Currently selected model</dt>
            <dd className="min-w-0 break-all font-mono">{savedId}</dd>
          </div>
          {!voice && (
            <div className="flex flex-wrap items-baseline gap-x-2">
              <dt className="font-medium">Reasoning effort</dt>
              <dd>{savedEffort ? REASONING_LABELS[savedEffort] : "Model default"}</dd>
            </div>
          )}
        </dl>
      )}
      <div className="space-y-1">
        <label htmlFor={`${id}-search`} className="font-medium">Filter list of models in dropdown</label>
        <div className="relative">
          <Input
            ref={searchInput}
            id={`${id}-search`}
            value={query}
            className={query ? "pr-10" : undefined}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Part of a name or ID"
          />
          {query && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="absolute inset-y-0 right-0.5 my-auto size-8"
              aria-label="Clear model filter"
              onClick={() => {
                setQuery("");
                searchInput.current?.focus();
              }}
            >
              <Icon name="X" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
      {catalogError && <p role="alert" className="text-destructive">Could not load the model list. Reopen settings to try again.</p>}
      {search && !loadingModels && !catalogError && filtered.length === 0 && (
        <p className="text-muted-foreground">No models match your search.</p>
      )}
      <div className="@container space-y-1">
        <label htmlFor={`${id}-model`} className="font-medium">Model to test or save</label>
        <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2">
          <select
            id={`${id}-model`}
            className={`${selectClass} col-span-full @min-[36rem]:col-span-1`}
            value={candidateId}
            aria-busy={loadingModels}
            disabled={!status || pending !== null || filtered.length === 0}
            onChange={(event) => {
              setDraftModel(event.target.value === savedId ? null : event.target.value);
              setDraftReasoning(null);
              setTestResults([]);
            }}
          >
            {!filtered.some((model) => model.id === candidateId) && (
              <option value={candidateId} hidden>
                {candidate ? modelLabel(candidate, voice) : candidateId || "Loading settings…"}
              </option>
            )}
            {filtered.map((model) => (
              <option key={model.id} value={model.id}>
                {modelLabel(model, voice)}
              </option>
            ))}
          </select>
          <span className="col-start-2 flex shrink-0" title={voice ? "Reset to saved model" : "Reset to saved model and reasoning"}>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="Reset to saved settings"
              disabled={!savedId || pending !== null || !hasChanges}
              onClick={() => {
                setDraftModel(null);
                setDraftReasoning(null);
                setTestResults([]);
                setError(null);
                if (search && !filtered.some((model) => model.id === savedId)) setQuery("");
              }}
            >
              <Icon name="Undo" aria-hidden="true" />
            </Button>
          </span>
          <div role="group" aria-label="Sort models" className="flex shrink-0 rounded-md border border-input p-0.5">
            {sortOptions.map(({ order, label, hint }) => (
              <span key={order} title={hint}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7.5"
                  aria-label={hint}
                  aria-pressed={sortOrder === order}
                  onClick={() => setSortOrder(order)}
                >
                  {label}
                </Button>
              </span>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 empty:hidden">
          {!voice && (reasoningOptions.length > 0 || (candidateId === savedId && savedEffort !== null)) && (
            <div className="flex min-w-0 items-center gap-2">
              <label htmlFor={`${id}-reasoning`} className="shrink-0 font-medium">Reasoning effort</label>
              <select
                id={`${id}-reasoning`}
                className={`${selectClass} max-w-36`}
                value={reasoningEffort ?? ""}
                disabled={pending !== null}
                onChange={(event) => {
                  const effort = reasoningOptions.find((value) => value === event.target.value) ?? null;
                  setDraftReasoning({ model: candidateId, effort });
                  setTestResults([]);
                }}
              >
                <option value="">Model default</option>
                {reasoningEffort && !reasoningOptions.includes(reasoningEffort) && (
                  <option value={reasoningEffort} disabled>{REASONING_LABELS[reasoningEffort]} (saved)</option>
                )}
                {reasoningOptions.map((effort) => <option key={effort} value={effort}>{REASONING_LABELS[effort]}</option>)}
              </select>
            </div>
          )}
          {!voice && pricingLink}
        </div>
      </div>
      {savedId && !loadingModels && !catalogError && !models.some(model => model.id === savedId) && (
        <p role="status" className="text-muted-foreground">Saved model {savedId} is absent from this catalog. Choose a replacement to update it.</p>
      )}
      {voice && (
        <div className="space-y-2" role="group" aria-labelledby={`${id}-test-sample`}>
          <div className="flex flex-wrap items-center gap-2">
            <span id={`${id}-test-sample`} className="mr-1 font-medium">Test sample</span>
            {microphone.state === "recording" ? (
              <Button type="button" variant="outline" size="icon" aria-label="Stop recording" onClick={microphone.stop}>
                <Icon name="Square" className="fill-current [&_*]:stroke-0" aria-hidden="true" />
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="Record from microphone"
                aria-busy={recordingInProgress}
                disabled={pending !== null || recordingInProgress}
                onClick={() => {
                  setTestResults([]);
                  setUseSample(false);
                  microphone.clear();
                  void microphone.start();
                }}
              >
                {recordingInProgress
                  ? <Icon name="Loading" className="motion-safe:animate-spin" aria-hidden="true" />
                  : <Icon name="Mic" aria-hidden="true" />}
              </Button>
            )}
            <span className="text-muted-foreground">or</span>
            <Button
              type="button"
              variant="outline"
              aria-pressed={useSample}
              disabled={pending !== null || recordingInProgress}
              onClick={() => {
                microphone.clear();
                setUseSample(true);
                setTestResults([]);
              }}
            >
              Use sample clip
            </Button>
            {pricingLink}
          </div>
          {(useSample || microphone.previewUrl) && (
            <div className="space-y-1">
              <ClipWaveform recording={useSample ? null : microphone.recording} />
              <audio
                controls
                preload="metadata"
                src={useSample ? samplePreviewUrl : microphone.previewUrl ?? undefined}
                aria-label={useSample ? "Sample test audio" : "Recorded test audio"}
                className="w-full"
              />
            </div>
          )}
          {microphone.error && <p role="alert" className="text-destructive">{microphone.error}</p>}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Test it right here">
        <span className="mr-1 font-medium">Test it right here</span>
        {testOptions.map(({ count, label }) => (
          <Button
            key={count}
            type="button"
            variant="outline"
            className="relative"
            disabled={pending !== null || recordingInProgress || status?.hasApiKey !== true || !candidateId || (voice && !hasAudio)}
            aria-busy={pending === count}
            aria-label={pending === count ? `Running test: ${label}` : label}
            onClick={() => void testModel(count)}
          >
            {pending === count ? (
              <>
                <span className="invisible" aria-hidden="true">{label}</span>
                <Icon name="Loading" className="absolute motion-safe:animate-spin" aria-hidden="true" />
              </>
            ) : label}
          </Button>
        ))}
        {status?.hasApiKey === false && <p className="text-muted-foreground">Add an API key to run a test.</p>}
      </div>
      {error && <p role="alert" className="break-words text-destructive">{error}</p>}
      <TestResults kind={kind} results={testResults} />
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,2fr)] items-start gap-2 sm:ml-auto sm:w-fit sm:grid-cols-[auto_auto_auto] sm:gap-3">
        <div className="min-w-0 space-y-1 text-center">
          <Button
            type="button"
            className={setupButtonClass}
            disabled={!status || pending !== null || !hasChanges || !candidate}
            aria-describedby={`${id}-use-description`}
            onClick={() => void run("save", async () => {
              const input = voice ? { kind, model: candidateId }
                : { kind, model: candidateId, ...(effortOverride === undefined ? {} : { effort: effortOverride }) };
              setStatus(await rpc.call("setModel", input));
              setDraftModel(null);
              setDraftReasoning(null);
            })}
          >
            Use this model
          </Button>
          <p id={`${id}-use-description`} className="text-xs text-muted-foreground" aria-live="polite">
            {savedId && !hasChanges ? "nothing to change" : serviceTasks[kind].description}
          </p>
        </div>
        <span className="flex min-h-9 items-center text-xs text-muted-foreground">AND</span>
        <ServiceAssignment kind={kind} />
      </div>
    </div>
  );
}

const usageCurrency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 4,
});

const usagePeriods = [
  ["usage_daily", "Today"],
  ["usage_weekly", "Since Monday"],
  ["usage_monthly", "This month"],
  ["usage", "All time"],
] as const;

function KeyUsageSection({ keyControl }: { keyControl: HTMLElement | null }) {
  const rpc = useRpc<typeof rpcContract>();
  const [usage, setUsage] = useState<KeyUsage | null | "loading" | "error">("loading");
  const request = useRef(0);

  const refresh = useCallback(() => {
    const current = ++request.current;
    setUsage("loading");
    void rpc.call("keyUsage").then(
      value => { if (current === request.current) setUsage(value); },
      () => { if (current === request.current) setUsage("error"); },
    );
  }, [rpc]);
  useRealtime("key-changed", refresh);
  useEffect(() => {
    refresh();
    return () => { request.current++; };
  }, [refresh]);

  return (
    <section>
      {keyControl && usage && typeof usage === "object" && usage.label && createPortal(
        <code data-bb-plugin={PLUGIN_ID} className="mt-1 block font-mono text-xs font-medium text-foreground">
          {usage.label}
        </code>,
        keyControl,
      )}
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 className={headingClass}>Key usage</h2>
        {usage && typeof usage === "object" && (
          <a
            href={`${keyUrl}/${usage.keyHash}`}
            target="_blank"
            rel="noopener noreferrer"
            className={`text-sm ${linkClass}`}
          >
            OpenRouter Activity
          </a>
        )}
      </div>
      <div className={modelPanelClass} aria-live="polite">
        {usage === "loading" && <p>Loading key usage…</p>}
        {usage === null && <p>Save an OpenRouter API key to see its usage.</p>}
        {usage === "error" && (
          <div className="flex flex-wrap items-center gap-2">
            <p>Could not load key usage from OpenRouter.</p>
            <Button type="button" variant="outline" size="sm" onClick={refresh}>Retry</Button>
          </div>
        )}
        {usage && typeof usage === "object" && (
          <>
            <p className="text-xs text-muted-foreground">Credit spend in USD (times in UTC)</p>
            <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-3">
              {usagePeriods.map(([field, label]) => (
                <div key={field}>
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="break-all font-medium tabular-nums">{usageCurrency.format(usage[field])}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
      </div>
    </section>
  );
}

const serviceKinds = ["title", "commit", "voice"] as const;

function Configuration() {
  const panel = useRef<HTMLDivElement>(null);
  const [keyControl, setKeyControl] = useState<HTMLDivElement | null>(null);
  const [keyRow, setKeyRow] = useState<HTMLElement | null>(null);

  const rpc = useRpc<typeof rpcContract>();
  const sdk = useSdk();
  const [hasApiKey, setHasApiKey] = useState(false);

  useEffect(() => {
    let latest = 0;
    function refresh() {
      const request = ++latest;
      void rpc.call("status").then(
        status => { if (request === latest) setHasApiKey(status.hasApiKey); },
        // A settings save can temporarily unload the RPC handler. BB sends
        // another plugins-changed event once the replacement is ready.
        () => {},
      );
    }
    const unsubscribe = sdk.subscribe({
      event: "system:changed",
      callback: event => { if (event.changes.includes("plugins-changed")) refresh(); },
    });
    const disconnect = sdk.subscribe({
      event: "realtime:connection",
      callback: event => { if (event.reconnected) refresh(); },
    });
    refresh();
    return () => {
      latest++;
      unsubscribe();
      disconnect();
    };
  }, [rpc, sdk]);

  useLayoutEffect(() => {
    const detail = panel.current?.closest(`[data-testid="plugin-detail-${PLUGIN_ID}"]`);
    if (!detail) return;
    const field = (label: string) => detail.querySelector<HTMLElement>(`[data-settings-anchor="${label}"]`);
    let restoreCredentialLink: (() => void) | undefined;
    const updateCredentialPanel = () => {
      const keyRow = field("OpenRouter API key");
      setKeyRow(keyRow);
      const control = keyRow?.querySelector<HTMLDivElement>(
        '[data-control-placement="inline"] > div:last-child > div:has(> input[type="password"][aria-label="OpenRouter API key"])',
      );
      setKeyControl(control ?? null);

      // The SDK exposes the native credential description as plain text.
      const description = keyRow?.querySelector<HTMLParagraphElement>(
        '[data-control-placement] > div:first-child > p',
      );
      const text = description?.firstChild;
      if (!(text instanceof Text) || !text.data.includes(keyUrl)) return;

      restoreCredentialLink?.();
      const original = text.data;
      const offset = original.indexOf(keyUrl);
      const prefix = original.slice(0, offset);
      const link = document.createElement("a");
      link.dataset.bbPlugin = PLUGIN_ID;
      link.href = keyUrl;
      link.textContent = "openrouter.ai/keys";
      link.className = "text-primary underline underline-offset-4";
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      const suffix = document.createTextNode(original.slice(offset + keyUrl.length));
      text.data = prefix;
      text.after(link, suffix);
      restoreCredentialLink = () => {
        if (link.parentNode === description && text.data === prefix) text.data = original;
        link.remove();
        suffix.remove();
      };
    };
    updateCredentialPanel();
    const observer = new MutationObserver(updateCredentialPanel);
    observer.observe(detail, {
      childList: true, subtree: true, characterData: true,
      attributeFilter: ["data-settings-anchor", "data-control-placement", "aria-label", "type", "href"],
    });

    return () => {
      observer.disconnect();
      restoreCredentialLink?.();
    };
  }, []);

  const routingNote = (
    <div data-bb-plugin={PLUGIN_ID} className="mt-3 space-y-2 text-sm text-muted-foreground">
      <p>
        Choose an OpenRouter service for each task in{" "}
        <UrlLink href={aiServicesUrl} className={linkClass}>
          Settings → AI services
        </UrlLink>{" "}or click the buttons in sections below to set it up.
      </p>
      <p>
        Both OpenRouter text services can generate titles or commit messages, so BB shows both in each list.
        Choose the service named for the task.
      </p>
    </div>
  );
  return (
    <div ref={panel} className="space-y-3">
      {hasApiKey && (
        <>
          {keyRow ? createPortal(routingNote, keyRow) : routingNote}
          <KeyUsageSection keyControl={keyControl} />
          {serviceKinds.map(kind => (
            <section key={kind}>
              <h2 className={headingClass}>{serviceTasks[kind].heading}</h2>
              <ServiceSettings kind={kind} />
            </section>
          ))}
        </>
      )}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.settingsSection({ id: "openrouter", component: Configuration });
});
