import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parseJsonl } from "./batch";
import { AnnotationInput } from "./contracts";
import { AiResponse, validateAiResponse } from "./controlled-ai";
import {
  AI_EXPERIMENT_STRATEGIES,
  prepareAiExperiment,
} from "./ai-experiments";
import type { AiRunManifest } from "./ai-runner";
import {
  buildChatBody,
  CHAT_ADAPTER_VERSION,
  parseChatCompletion,
  validateProviderConfig,
} from "./chat-provider";
import { digest } from "./hash";

export class AiArchiveError extends Error {
  constructor(public readonly code: string) {
    super(`AP3 archive rejected: ${code}`);
  }
}
function check(condition: unknown, code: string): asserts condition {
  if (!condition) throw new AiArchiveError(code);
}
function object(value: unknown): Record<string, unknown> {
  check(
    value && typeof value === "object" && !Array.isArray(value),
    "INVALID_OBJECT",
  );
  return value as Record<string, unknown>;
}
function same(actual: unknown, expected: unknown, code: string) {
  check(digest(actual ?? null) === digest(expected ?? null), code);
}
function keys(value: Record<string, unknown>, expected: string[]) {
  same(Object.keys(value).sort(), [...expected].sort(), "UNEXPECTED_FIELDS");
}
function timestamp(value: unknown) {
  check(
    typeof value === "string" && Number.isFinite(Date.parse(value)),
    "INVALID_TIMESTAMP",
  );
  return Date.parse(value);
}
async function regular(path: string, directory = false) {
  const stat = await lstat(path);
  check(directory ? stat.isDirectory() : stat.isFile(), "NON_REGULAR_ARTIFACT");
  // A bounded local reader; large corpora should be split into pilot runs.
  check(directory || stat.size <= 32 * 1024 * 1024, "ARTIFACT_TOO_LARGE");
}
async function text(path: string) {
  await regular(path);
  return readFile(path, "utf8");
}
async function json(path: string): Promise<unknown> {
  return JSON.parse(await text(path));
}

/** Local consistency verification, not a signature or proof of provider origin.
 * Only complete archives compatible with the current pipeline may be replayed.
 * Does not call the provider, write files, or require its API key. */
export async function readVerifiedAiRun(directory: string) {
  try {
    await regular(directory, true);
    const manifest = object(await json(join(directory, "manifest.json")));
    keys(manifest, [
      "schema_version",
      "run_id",
      "state",
      "started_at",
      "finished_at",
      "plan_id",
      "input_sha256",
      "adapter_version",
      "provider",
      "observation_count",
      "logical_requests",
      "unique_requests",
      "planned_provider_calls",
      "max_provider_calls",
      "attempted_provider_calls",
      "completed_provider_calls",
      "skipped_unique_requests",
      "completed_request_hashes",
      "responses_sha256",
      "error",
    ]);
    check(
      manifest.schema_version === "ap3-ai-run/0.1.0",
      "UNSUPPORTED_ARCHIVE_VERSION",
    );
    check(
      manifest.state === "complete" && manifest.error === null,
      "INCOMPLETE_RUN",
    );
    same(
      (await readdir(directory)).sort(),
      [
        "inputs.jsonl",
        "manifest.json",
        "plan.json",
        "records",
        "responses.json",
      ],
      "ARCHIVE_FILE_SET",
    );
    check(
      typeof manifest.run_id === "string" &&
        /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(manifest.run_id),
      "INVALID_RUN_ID",
    );
    check(
      manifest.adapter_version === CHAT_ADAPTER_VERSION,
      "ADAPTER_VERSION_MISMATCH",
    );
    const start = timestamp(manifest.started_at),
      end = timestamp(manifest.finished_at);
    check(start <= end, "INVALID_TIME_RANGE");
    const provider = object(manifest.provider);
    keys(provider, [
      "endpoint",
      "requested_model",
      "reported_model",
      "timeout_ms",
      "max_completion_tokens",
      "max_response_bytes",
    ]);
    check(
      typeof provider.endpoint === "string" &&
        typeof provider.requested_model === "string",
      "INVALID_PROVIDER_CONFIG",
    );
    check(
      typeof provider.timeout_ms === "number" &&
        typeof provider.max_completion_tokens === "number" &&
        typeof provider.max_response_bytes === "number",
      "INVALID_PROVIDER_CONFIG",
    );
    const config = validateProviderConfig({
      endpoint: provider.endpoint,
      model: provider.requested_model,
      // Only config validation; this value is never used for transport or output.
      apiKey: "archive-validation-only",
      timeoutMs: provider.timeout_ms,
      maxCompletionTokens: provider.max_completion_tokens,
      maxResponseBytes: provider.max_response_bytes,
    });
    check(
      config.endpoint === provider.endpoint &&
        config.model === provider.requested_model,
      "INVALID_PROVIDER_CONFIG",
    );
    const parsed = parseJsonl(await text(join(directory, "inputs.jsonl")));
    check(!parsed.errors.length, "INVALID_INPUT_SNAPSHOT");
    const inputs = parsed.rows.map((row) => row.value) as AnnotationInput[];
    const plan = prepareAiExperiment(inputs);
    same(await json(join(directory, "plan.json")), plan, "PLAN_MISMATCH");
    check(
      digest(inputs) === plan.input_sha256 &&
        manifest.input_sha256 === plan.input_sha256 &&
        manifest.plan_id === plan.plan_id,
      "INPUT_BINDING_MISMATCH",
    );
    const byId = new Map(inputs.map((input) => [input.observation_id, input]));
    const jobs = new Map(
      AI_EXPERIMENT_STRATEGIES.flatMap((strategy) =>
        plan.strategies[strategy].map(
          (request) => [request.request_sha256, request] as const,
        ),
      ),
    );
    const providerJobs = [...jobs.values()].filter(
      (r) => r.memo.status === "available" && r.memo.scope === "observation",
    );
    check(
      manifest.observation_count === inputs.length &&
        manifest.logical_requests ===
          inputs.length * AI_EXPERIMENT_STRATEGIES.length &&
        manifest.unique_requests === jobs.size,
      "COUNT_MISMATCH",
    );
    for (const key of [
      "planned_provider_calls",
      "attempted_provider_calls",
      "completed_provider_calls",
    ])
      check(manifest[key] === providerJobs.length, "CALL_COUNT_MISMATCH");
    check(
      typeof manifest.max_provider_calls === "number" &&
        Number.isSafeInteger(manifest.max_provider_calls) &&
        manifest.max_provider_calls >= Math.max(1, providerJobs.length) &&
        manifest.max_provider_calls <= 10000,
      "INVALID_CALL_LIMIT",
    );
    check(
      manifest.skipped_unique_requests === jobs.size - providerJobs.length,
      "SKIP_COUNT_MISMATCH",
    );
    same(
      manifest.completed_request_hashes,
      providerJobs.map((r) => r.request_sha256),
      "COMPLETED_REQUESTS_MISMATCH",
    );
    check(
      providerJobs.length
        ? typeof provider.reported_model === "string" &&
            provider.reported_model.trim()
        : provider.reported_model === null,
      "REPORTED_MODEL_MISMATCH",
    );
    const effectiveModel = provider.reported_model ?? config.model;
    await regular(join(directory, "records"), true);
    same(
      (await readdir(join(directory, "records"))).sort(),
      [...jobs.keys()].map((hash) => `${hash}.json`).sort(),
      "RECORD_FILE_SET",
    );
    const responsesByHash = new Map<string, AiResponse>();
    const recordHashes: [string, string][] = [];
    for (const [hash, request] of jobs) {
      const record = object(
        await json(join(directory, "records", `${hash}.json`)),
      );
      const input = byId.get(request.observation_id)!;
      same(record.request, request, "RECORD_REQUEST_MISMATCH");
      const response = validateAiResponse(
        record.response,
        input,
        request.candidates.map((c) => c.id),
      ).response;
      check(response.model_id === effectiveModel, "RECORD_MODEL_MISMATCH");
      if (
        request.memo.status === "available" &&
        request.memo.scope === "observation"
      ) {
        keys(record, [
          "source",
          "request",
          "response",
          "request_body",
          "provider_response",
          "receipt",
        ]);
        check(record.source === "provider", "RECORD_SOURCE_MISMATCH");
        same(
          record.request_body,
          buildChatBody(request, config),
          "REQUEST_BODY_MISMATCH",
        );
        same(
          parseChatCompletion(record.provider_response, input, request),
          response,
          "COMPLETION_RESPONSE_MISMATCH",
        );
        const receipt = object(record.receipt);
        keys(receipt, [
          "adapter_version",
          "endpoint",
          "requested_model",
          "reported_model",
          "started_at",
          "finished_at",
          "duration_ms",
          "provider_request_id",
          "completion_id",
          "http_status",
          "request_body_sha256",
          "response_sha256",
        ]);
        check(
          receipt.adapter_version === CHAT_ADAPTER_VERSION &&
            receipt.endpoint === config.endpoint &&
            receipt.requested_model === config.model &&
            receipt.reported_model === effectiveModel,
          "RECEIPT_BINDING_MISMATCH",
        );
        check(
          receipt.request_body_sha256 === digest(record.request_body) &&
            receipt.response_sha256 === digest(record.provider_response),
          "RECEIPT_HASH_MISMATCH",
        );
        const envelope = object(record.provider_response);
        check(
          receipt.completion_id ===
            (typeof envelope.id === "string" ? envelope.id : null),
          "COMPLETION_ID_MISMATCH",
        );
        check(
          receipt.provider_request_id === null ||
            typeof receipt.provider_request_id === "string",
          "INVALID_REQUEST_ID",
        );
        check(
          typeof receipt.http_status === "number" &&
            Number.isInteger(receipt.http_status) &&
            receipt.http_status >= 200 &&
            receipt.http_status < 300,
          "INVALID_HTTP_STATUS",
        );
        check(
          typeof receipt.duration_ms === "number" &&
            Number.isSafeInteger(receipt.duration_ms) &&
            receipt.duration_ms >= 0,
          "INVALID_DURATION",
        );
        const receiptStart = timestamp(receipt.started_at),
          receiptEnd = timestamp(receipt.finished_at);
        check(
          start <= receiptStart &&
            receiptStart <= receiptEnd &&
            receiptEnd <= end,
          "RECEIPT_TIME_RANGE",
        );
      } else {
        keys(record, ["source", "reason", "request", "response"]);
        check(
          record.source === "local_empty_evidence" &&
            record.reason === "no_individual_memo" &&
            response.scores.length === 0,
          "INVALID_LOCAL_EVIDENCE",
        );
      }
      responsesByHash.set(hash, response);
      recordHashes.push([hash, digest(record)]);
    }
    const responses = Object.fromEntries(
      AI_EXPERIMENT_STRATEGIES.map((strategy) => [
        strategy,
        plan.strategies[strategy].map(
          (r) => responsesByHash.get(r.request_sha256)!,
        ),
      ]),
    );
    same(
      await json(join(directory, "responses.json")),
      responses,
      "RESPONSE_SET_MISMATCH",
    );
    check(
      manifest.responses_sha256 === digest(responses),
      "RESPONSES_HASH_MISMATCH",
    );
    const fingerprint = digest({
      manifest,
      inputs,
      plan,
      responses,
      records: recordHashes.sort(([a], [b]) => a.localeCompare(b, "en")),
    });
    return {
      manifest: manifest as unknown as AiRunManifest,
      inputs,
      responses,
      verification: {
        schema_version: "ap3-ai-archive-verification/0.1.0",
        run_id: manifest.run_id,
        plan_id: plan.plan_id,
        archive_sha256: fingerprint,
        observation_count: inputs.length,
        provider_records: providerJobs.length,
        local_empty_records: jobs.size - providerJobs.length,
        guarantee: "local_content_consistency_only",
      },
    };
  } catch (error) {
    if (error instanceof AiArchiveError) throw error;
    // Do not echo arbitrary JSON, paths or model text in CLI failures.
    throw new AiArchiveError("UNREADABLE_OR_INVALID_ARTIFACT");
  }
}
