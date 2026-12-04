import { ExecutionError } from "./errors.contract";
import { Message } from "./messages.contract";
import { Intent } from "./intent.contract";
import { ExecutionProcessingReport } from "./processing.contract";
import { IntentProvider } from "./provider.contract";
import { DcdrTenantDelegationPurpose } from "./session.contract";
export {
  ASSET_TYPE_LABELS as EXECUTION_PART_TYPE_LABELS,
  ASSET_TYPE_VALUES as EXECUTION_PART_TYPE_VALUES,
  AssetType,
  AssetType as ExecutionPartType,
  ExecutionAssetDatasourceReference,
  ExecutionAssetDatasourceResolutionMode,
  ExecutionAssetDatasourceType,
  ExecutionAssetReference,
} from "./asset.contract";
import {
  AssetType as ExecutionPartType,
  ExecutionAssetDatasourceReference,
  ExecutionAssetReference,
} from "./asset.contract";

/**
 * A single execution request coming into the gateway.
 * The backend typically calls this and later writes AICallLog itself.
 */
export interface ExecuteIntentRequest {
  /**
   * Optional orchestration metadata supplied by a higher-level workflow/agent system.
   *
   * Notes
   * - This is distinct from `context`, which remains an open caller-controlled bag.
   * - Treat these fields as correlation/idempotency metadata, not content.
   * - Runtime features that evaluate `context` should not assume `workflow` is part of that surface.
   */
  workflow?: ExecutionWorkflowContext;

  context?: ExecutionContext;

  /**
   * Optional template variables for prompt rendering.
   * If omitted, gateway derives variables from `input`.
   */
  vars?: Record<string, unknown>;

  /**
   * Optional multimodal input parts.
   *
   * Notes
   * - This surface carries execution content, not workflow metadata.
   * - `vars` remains the primary prompt-template parameter surface.
   * - Asset-backed parts are preferred for large artifacts.
   */
  inputParts?: ExecutionInputPart[];

  /**
   * Optional routing hints from backend.
   * Useful for debugging or forcing a provider/implementation temporarily.
   */
  routing?: {
    preferProviders?: IntentProvider[];
    denyProviders?: IntentProvider[];
    forceImplementationId?: string | null;
    allowFallback?: boolean;
    maxAttempts?: number;
  };
}

/**
 * One attempt in an execution (for retries/fallback reporting).
 * This is gold for debugging and later AICallLog correlation.
 */
export interface ExecutionAttemptReport {
  attempt: number;
  provider: IntentProvider;
  implementationId: string;

  status: ExecutionStatus;

  latencyMs: number;

  error: ExecutionError | null;

  usage?: {
    /**
     * Every input token the provider processed, **cached reads and cache writes included** (3.14.0
     * makes this uniform: OpenAI and Gemini report it so; Anthropic's `input_tokens` is normalised by
     * adding `cache_read_input_tokens` and `cache_creation_input_tokens`).
     */
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    /** Subset of `promptTokens` read from the provider's prompt cache, when it reports them (v3.14.0). */
    cachedPromptTokens?: number;
    /** Subset of `promptTokens` written to the provider's prompt cache (Anthropic), all TTLs (v3.14.0). */
    cacheWritePromptTokens?: number;
    /** Subset of `cacheWritePromptTokens` written with the 1-hour TTL, priced above the 5-minute one (v3.14.0). */
    cacheWrite1hPromptTokens?: number;
  };

  runHash?: string | null;

  cached: boolean;
}

/**
 * The tenant delegation an execution ran under (v3.30.0): see `DCDR_TENANT_DELEGATION_AID_PREFIX`.
 */
export interface ExecutionTenantDelegation {
  /** Delegation id (the session's `id`). */
  id: string;
  /** Why the control plane delegated the call. */
  purpose: DcdrTenantDelegationPurpose;
}

/**
 * Final execution report returned by the gateway.
 * The backend should persist the relevant fields into AICallLog.
 */
export interface ExecutionReport {
  sessionId: string;
  appId: string;
  /**
   * Backend-issued customer/service token identifier when the execution was authenticated
   * with a managed service token.
   *
   * Notes
   * - This is additive audit metadata for backend correlation/billing.
   * - It is intentionally separate from `sessionId`, which remains the session payload id.
   * - Internal/bypass executions typically omit this field.
   */
  serviceTokenId?: string;
  /**
   * Set when the call was made with a tenant delegation session (v3.30.0): the control plane running the
   * tenant's own intents for it (AI QC judge, dataset run, intent test, regulatory classifier).
   *
   * Notes
   * - It is the source tag for logs and billing: a delegated call is the tenant's normal traffic, counted,
   *   limited and billed like any other call of the tenant, and this says where it came from.
   * - A delegated call carries no `serviceTokenId`: a delegation is not a stored service token.
   * - Absent on every other call.
   */
  delegation?: ExecutionTenantDelegation;
  workflow?: ExecutionWorkflowContext;
  context?: ExecutionContext;

  /**
   * Original, pre-interpolation request data preserved for replay-safe logging.
   *
   * Notes
   * - `vars` here is the exact `ExecuteIntentRequest.vars` the caller sent, not
   *   derived/defaulted values and not rendered prompt content.
   * - Backend persists this into `AICallLog.requestVars` so dataset evaluations
   *   can replay the same logical input later.
   */
  request?: {
    vars?: Record<string, unknown>;
  };

  gatewayRequestId: string;

  intent: Intent;

  /**
   * Prompt identity used for reproducibility.
   * Backend should persist at least id+version+sha256.
   */
  prompt: {
    id: string;
    version: string;
    sha256: string;
  };

  /** Final chosen provider/implementation. */
  finalImplementation: {
    provider: IntentProvider;
    model: string;
    implementationId: string;
    latencyMs: number;
  };

  /** All attempts (including failures). */
  attempts: ExecutionAttemptReport[];

  /** Aggregate usage if available. */
  usage?: {
    /**
     * Every input token the provider processed, **cached reads and cache writes included** (3.14.0
     * makes this uniform: OpenAI and Gemini report it so; Anthropic's `input_tokens` is normalised by
     * adding `cache_read_input_tokens` and `cache_creation_input_tokens`).
     */
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    /** Subset of `promptTokens` read from the provider's prompt cache, when it reports them (v3.14.0). */
    cachedPromptTokens?: number;
    /** Subset of `promptTokens` written to the provider's prompt cache (Anthropic), all TTLs (v3.14.0). */
    cacheWritePromptTokens?: number;
    /** Subset of `cacheWritePromptTokens` written with the 1-hour TTL, priced above the 5-minute one (v3.14.0). */
    cacheWrite1hPromptTokens?: number;
  };

  /** Safe, evidence-oriented representation of request parts when multimodal input is used. */
  inputParts?: ExecutionReportPart[];

  /** Safe, evidence-oriented representation of response parts when multimodal output is used. */
  outputParts?: ExecutionReportPart[];

  /** Optional tracked-call accounting details for weighted multimodal executions. */
  trackedCallAccounting?: ExecutionTrackedCallAccounting;

  /**
   * Timing breakdown for this execution.
   *
   * Notes:
   * - All `*Ms` fields are durations in milliseconds.
   * - `startedAt`/`endedAt` are wall-clock ISO strings (for correlation/logs).
   * - Duration fields are best-effort and computed by the gateway; they can differ slightly
   *   from sums of attempt latencies due to rounding and internal scheduling.
   */
  timing: {
    /** Wall-clock start time (ISO). */
    startedAt: string;

    /** Wall-clock end time (ISO). */
    endedAt: string;

    /** Total end-to-end latency as measured by the gateway. */
    latencyMs: number;

    /**
     * Gateway-only overhead excluding provider execution time (best-effort).
     *
     * Relationship (approx):
     * - gatewayOverheadMs ≈ latencyMs - providerTotalMs
     *
     * This includes (among other things):
     * - request validation
     * - configuration/registry lookup
     * - prompt rendering / template preparation
     * - routing & candidate selection
     * - retry backoff/jitter waits between attempts
     * - response shaping (parsing/validation) and report building
     */
    gatewayOverheadMs?: number;

    /**
     * Time spent in the gateway BEFORE the first provider call (best-effort).
     * Intended to capture validation + prompt render + routing.
     */
    gatewayPreProviderMs?: number;

    /**
     * Time spent in the gateway AFTER provider calls until the response/report is ready (best-effort).
     * This typically includes output parsing/validation and response construction.
     */
    gatewayPostProviderMs?: number;

    /**
     * Sum of provider execution time across all attempts (best-effort).
     *
     * This is the time spent waiting for the provider(s)/LLM(s) to return, including retries/fallback.
     */
    providerTotalMs?: number;
  };

  /** Output validation summary. */
  validation?: {
    parsed?: boolean;
    schemaOk?: boolean;
    errors?: string[];
  };

  /**
   * Optional bounded processing report for pre/post execution rule application.
   *
   * Notes
   * - Input-side hashes (`problemHash` / `runHash`) are computed over the processed input that
   *   actually reaches execution, not over the original caller payload.
   * - `outputHash` is computed over the final post-processed output that the caller logically receives.
   */
  processing?: ExecutionProcessingReport;

  /** The bundle version used during this execution (helps debugging). */
  configVersion?: string;

  problemHash?: string | null;
  runHash?: string | null;
  outputHash?: string | null;

  cached: boolean;
}

export enum ExecutionStatus {
  OK = "OK",
  ERROR = "ERROR",
}

/**
 * Response object returned by the gateway.
 * Keep this stable; it's your public internal contract.
 */
export interface ExecuteIntentResponse {
  status: ExecutionStatus;

  /** The input */
  input: Message[];

  /** Optional multimodal output parts. */
  outputParts?: ExecutionOutputPart[];

  /** Parsed result (if ok). */
  output?: any;

  /** Error (if error). */
  error?: ExecutionError;

  /** Execution report for backend logging. */
  report: ExecutionReport;
}

/**
 * Optional orchestration metadata for callers that execute the runtime as one atomic step
 * inside a larger workflow, graph, or agent loop.
 *
 * Notes
 * - This metadata is intentionally separated from `context` so business/customer context can remain open.
 * - Fields are identifiers only; they must not be used as a hidden content channel.
 */
export interface ExecutionWorkflowContext {
  /** Stable logical workflow identifier across multiple runs. */
  workflowId?: string;

  /** Specific workflow run/execution identifier. */
  runId?: string;

  /** Logical graph/state-machine node identifier. */
  nodeId?: string;

  /** Specific step identifier inside a workflow run. */
  stepId?: string;

  /** Parent execution identifier when this execution was spawned by another step. */
  parentExecutionId?: string;

  /** Caller-provided idempotency/correlation key for deduplication or replay safety. */
  idempotencyKey?: string;
}

/**
 * Context info for logging and analytics.
 *
 * Notes
 * - This remains intentionally open for caller/business context.
 * - Runtime features such as CONDITION_ON_CONTEXT may evaluate arbitrary keys from this object.
 */
export interface ExecutionContext {
  [key: string]: any;
}

/**
 * Supported content-source kinds for multimodal parts.
 */
export enum ExecutionPartSourceKind {
  INLINE = "INLINE",
  URL = "URL",
  ASSET = "ASSET",
}

/**
 * Source descriptor for a multimodal execution part.
 */
export interface ExecutionPartSource {
  /** Source kind used for this part. */
  kind: ExecutionPartSourceKind;

  /** Optional inline base64 content for small payloads. */
  dataBase64?: string;

  /** Optional remote URL used by runtime as an input reference. */
  url?: string;

  /** Optional asset-backed reference. */
  asset?: ExecutionAssetReference;
}

/**
 * Multimodal input part supplied by the caller.
 */
export interface ExecutionInputPart {
  /** Optional inputSchema asset variable fulfilled by this part. */
  variableName?: string;

  /** Stable semantic family for this part. */
  type: ExecutionPartType;

  /** Optional technical MIME type; required for non-text artifacts at validation time. */
  mimeType?: string;

  /** Optional human-friendly name. */
  name?: string;

  /** Optional declared size in bytes. */
  sizeBytes?: number;

  /** Inline text content for text parts. */
  text?: string;

  /** Optional content source for non-text and asset-backed parts. */
  source?: ExecutionPartSource;
}

/**
 * Multimodal output part returned to the client.
 */
export interface ExecutionOutputPart {
  /** Stable semantic family for this part. */
  type: ExecutionPartType;

  /** Optional technical MIME type. */
  mimeType?: string;

  /** Optional human-friendly name. */
  name?: string;

  /** Optional output size in bytes. */
  sizeBytes?: number;

  /** Optional inline text content for text outputs. */
  text?: string;

  /** Optional source/reference for large outputs. */
  source?: ExecutionPartSource;
}

/**
 * Evidence-safe execution report part.
 */
export interface ExecutionReportPart {
  /** Stable semantic family for this part. */
  type: ExecutionPartType;

  /**
   * Optional source kind preserved for report reproducibility.
   *
   * Notes
   * - `INLINE` never includes the inline payload itself.
   * - `URL` can preserve the caller-provided remote location.
   * - `ASSET` can preserve the runtime-managed asset reference.
   */
  sourceKind?: ExecutionPartSourceKind;

  /** Optional technical MIME type. */
  mimeType?: string;

  /** Optional human-friendly name. */
  name?: string;

  /** Optional known size in bytes. */
  sizeBytes?: number;

  /** Optional known content hash. */
  sha256?: string;

  /** Canonical asset reference for QC/audit. */
  asset?: ExecutionAssetReference;

  /** Original remote URL when the caller supplied this part via `source.kind=URL`. */
  url?: string;

  /** Optional lightweight preview/derived evidence asset. */
  previewAsset?: ExecutionAssetReference;
}

/**
 * Multimodal tracked-call accounting details recorded in execution reports.
 */
export interface ExecutionTrackedCallAccounting {
  /** Final tracked calls consumed by this execution. */
  trackedCallsConsumed: number;

  /** Base tracked-call cost before multipliers. */
  trackedCallsBase?: number;

  /** Applied multiplier when the execution costs more than one tracked call. */
  trackedCallsMultiplier?: number;

  /** Human-readable explanation of the final tracked-call rating. */
  trackedCallsRatingReason?: string;

  /** Optional coarse context describing how the final rating was chosen. */
  trackedCallsRatingContext?: string;

  /** Optional aggregate input size used by rating. */
  inputSizeBytes?: number;

  /** Optional aggregate known non-text input size used by guardrails. */
  aggregateInputSizeBytes?: number;

  /** Optional aggregate floor multiplier applied by guardrails. */
  aggregateInputSizeMultiplier?: number;

  /** Optional aggregate output size used by rating. */
  outputSizeBytes?: number;

  /** Optional input asset count used by rating. */
  inputAssetCount?: number;

  /** Optional dominant modality that determined the per-part winning bucket. */
  dominantModality?: ExecutionPartType;

  /** Optional dominant source type that determined the per-part winning bucket. */
  dominantSourceType?: ExecutionPartSourceKind;

  /** Optional dominant known size used by the per-part winning bucket. */
  dominantSizeBytes?: number;

  /** Optional dominant part index used by the per-part winning bucket. */
  dominantPartIndex?: number;

  /** Optional dominant bucket reason when a coarse context is also present. */
  dominantRatingReason?: string;

  /** Optional distinct per-part reasons observed during rating. */
  observedRatingReasons?: string[];

  /** Optional output asset count used by rating. */
  outputAssetCount?: number;

  /** Optional document page count used by rating. */
  documentPageCount?: number;

  /** Optional audio duration in seconds used by rating. */
  audioSeconds?: number;

  /** Optional video duration in seconds used by rating. */
  videoSeconds?: number;
}

/**
 * Streaming execution event type names.
 *
 * Notes
 * - These strings are used as SSE `event:` names.
 * - Keep values stable (wire-level behavior).
 */
export enum ExecutionStreamEventType {
  META = "meta",
  DELTA = "delta",
  FINAL = "final",
  ERROR = "error",
}

/**
 * Metadata emitted at the start of a streaming execution.
 */
export interface ExecutionStreamMetaEventData {
  /** Gateway-generated correlation ID for this execution. */
  gatewayRequestId: string;

  /** Intent name being executed. */
  intent: Intent;

  /** ISO timestamp for when the stream started (gateway wall-clock). */
  startedAt: string;

  /**
   * Whether the execution asks the provider for structured output (`response_format`
   * `json_object` / `json_schema`), so the `final` result is an object validated against the
   * intent's output schema.
   *
   * When `true`, deltas never carry raw JSON: each one carries decoded string content and the
   * `path` of the field it belongs to. Absent when the runtime answered before choosing an
   * implementation (a validation or selection error). Since 3.19.0.
   */
  structured?: boolean;
}

/**
 * A text delta emitted during streaming generation.
 *
 * Notes
 * - Without `path`, `text` is the model's output text as generated (text-mode executions).
 * - With `path`, the execution is structured: `text` is the next piece of the **decoded** value
 *   of the JSON string field at `path` - escapes resolved, never JSON punctuation. Only string
 *   fields stream; numbers, booleans and `null` arrive with `final`.
 * - Providers that do not support native streaming may emit zero delta events.
 * - The `final` result is the only one to act on: partial text is for display.
 */
export interface ExecutionStreamDeltaEventData {
  text: string;

  /**
   * Field the text belongs to, for structured executions. Dotted object keys and bracketed array
   * indexes from the root of the result (`answer`, `citations[0].quote`); a key that is not a plain
   * identifier is written as a quoted bracket (`["my.key"]`). Since 3.19.0.
   */
  path?: string;

  /**
   * 1-based number of the execution attempt that produced this delta (the same number as
   * `ExecutionAttemptReport.attempt` in the final report). A structured execution may still retry, repair or fall back after
   * streaming: when a delta arrives with a higher `attempt`, discard what earlier attempts painted.
   * A text-mode execution never changes attempt once it has streamed. Since 3.19.0.
   */
  attempt?: number;
}

/**
 * Final execution payload emitted at the end of the stream.
 *
 * Notes
 * - This is the same response shape as non-streaming `executeIntent`.
 * - Even error executions should be delivered as a final response where possible.
 */
export interface ExecutionStreamFinalEventData {
  response: ExecuteIntentResponse;
}

/**
 * Fatal streaming error emitted when the stream cannot produce a final response.
 *
 * Notes
 * - Prefer emitting `final` with `status=ERROR` when possible.
 */
export interface ExecutionStreamErrorEventData {
  error: ExecutionError;
}

/** Streaming `meta` event envelope. */
export interface ExecutionStreamMetaEvent {
  type: ExecutionStreamEventType.META;
  data: ExecutionStreamMetaEventData;
}

/** Streaming `delta` event envelope. */
export interface ExecutionStreamDeltaEvent {
  type: ExecutionStreamEventType.DELTA;
  data: ExecutionStreamDeltaEventData;
}

/** Streaming `final` event envelope. */
export interface ExecutionStreamFinalEvent {
  type: ExecutionStreamEventType.FINAL;
  data: ExecutionStreamFinalEventData;
}

/** Streaming `error` event envelope. */
export interface ExecutionStreamErrorEvent {
  type: ExecutionStreamEventType.ERROR;
  data: ExecutionStreamErrorEventData;
}

/**
 * Eval execution mode.
 *
 * Notes
 * - Keep values stable (wire-level behavior).
 */
export enum ExecuteIntentEvalMode {
  /** Continue evaluating other implementations even if one fails. */
  BEST_EFFORT = "BEST_EFFORT",

  /** Stop as soon as the first implementation fails. */
  FAIL_FAST = "FAIL_FAST",
}

/**
 * Optional runtime overrides applied for a specific eval target.
 *
 * Design constraints
 * - Keep JSON-safe.
 * - Avoid introducing `any`/`unknown` in new contract surfaces.
 */
export interface ExecuteIntentEvalRuntimeOverride {
  /** Standard prompt/runtime parameters (temperature, max_tokens, response_format...). */
  promptParameters?: Record<string, string | number | boolean | null>;

  /** Provider-specific runtime knobs (primitives-only). */
  providerRuntime?: Record<string, string | number | boolean | null>;
}

/**
 * Selects a concrete implementation to evaluate.
 */
export interface ExecuteIntentEvalTarget {
  implementationId: string;

  /** Optional per-target runtime override. */
  runtimeOverride?: ExecuteIntentEvalRuntimeOverride;
}

/**
 * Eval options.
 */
export interface ExecuteIntentEvalOptions {
  /** Optional caller-provided eval id for correlation. */
  evalId?: string;

  /** Defaults to BEST_EFFORT. */
  mode?: ExecuteIntentEvalMode;

  /** Default true. If false, runtime may omit large outputs. */
  includeOutput?: boolean;

  /**
   * Optional maximum concurrency for evaluating multiple implementations.
   *
   * Notes
   * - Runtime may clamp to a safe range.
   * - When `mode=FAIL_FAST`, runtime may force this to 1 to preserve semantics.
   */
  maxConcurrency?: number;
}

/**
 * Request body for `POST /api/execution/eval/{intent}`.
 *
 * Semantics
 * - `request` is the same payload used for normal execution.
 * - `request.context` is used as the common context and is propagated to each sub-run.
 * - If `targets` omitted/empty => evaluate all active implementations for the intent.
 */
export interface ExecuteIntentEvalRequest {
  request: ExecuteIntentRequest;
  targets?: ExecuteIntentEvalTarget[];
  options?: ExecuteIntentEvalOptions;
}

/**
 * A single eval result item.
 */
export interface ExecuteIntentEvalResultItem {
  implementationId: string;
  provider: IntentProvider;
  model: string;
  /**
   * Whether the implementation is in service (v3.13.0). Eval runs inactive implementations too, so a
   * successful result can belong to one that `run` would refuse; this says which, from the same registry
   * entry the runtime executed. `false` when the registry does not hold the implementation at all.
   */
  active: boolean;

  /** Full 1:1 execution result for this implementation. */
  response: ExecuteIntentResponse;
}

/**
 * Response for `POST /api/execution/eval/{intent}`.
 */
export interface ExecuteIntentEvalResponse {
  /** Correlation id shared across all runs within this eval call. */
  evaluationId: string;

  intent: Intent;

  timing: {
    startedAt: string;
    endedAt: string;
    latencyMs: number;
  };

  results: ExecuteIntentEvalResultItem[];
}
