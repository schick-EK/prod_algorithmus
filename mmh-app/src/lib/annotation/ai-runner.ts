import { mkdir, writeFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { AnnotationInput } from "./contracts";
import { AiResponse, validateAiResponse } from "./controlled-ai";
import {
  AI_EXPERIMENT_STRATEGIES,
  prepareAiExperiment,
} from "./ai-experiments";
import {
  AiRequest,
  CHAT_ADAPTER_VERSION,
  completeMemo,
  ProviderConfig,
  ProviderError,
  validateProviderConfig,
} from "./chat-provider";
import { digest } from "./hash";

export class AiRunError extends Error {
  constructor(
    public readonly code: string,
    public readonly httpStatus?: number,
  ) {
    super(
      `AP3 run failed: ${code}${httpStatus ? ` (HTTP ${httpStatus})` : ""}. Inspect manifest.json in the run directory.`,
    );
  }
}
async function saveNew(path: string, value: unknown) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
}
async function replaceManifest(directory: string, value: unknown) {
  const temporary = join(directory, `.manifest-${randomUUID()}.tmp`);
  await saveNew(temporary, value);
  await rename(temporary, join(directory, "manifest.json"));
}

/** Execute a frozen input snapshot once. Existing directories are never reused.
 * Identical requests across scoring strategies share one provider completion. */
export async function runAiExperiment(
  values: unknown[],
  settings: ProviderConfig,
  directory: string,
  limits: { maxProviderCalls?: number } = {},
) {
  const config = validateProviderConfig(settings);
  const snapshot = structuredClone(values);
  const plan = prepareAiExperiment(snapshot);
  const inputs = (snapshot as AnnotationInput[]).sort((a, b) =>
    a.observation_id < b.observation_id
      ? -1
      : a.observation_id > b.observation_id
        ? 1
        : 0,
  );
  const byId = new Map(inputs.map((input) => [input.observation_id, input]));
  const jobs = new Map<string, AiRequest>();
  for (const strategy of AI_EXPERIMENT_STRATEGIES)
    for (const request of plan.strategies[strategy])
      jobs.set(request.request_sha256, request);
  const maxCalls = limits.maxProviderCalls ?? 50;
  if (!Number.isSafeInteger(maxCalls) || maxCalls < 1 || maxCalls > 10000)
    throw new Error("AP3_MAX_CALLS must be an integer between 1 and 10000");
  const plannedCalls = [...jobs.values()].filter(
    (request) =>
      request.memo.status === "available" &&
      request.memo.scope === "observation",
  ).length;
  if (plannedCalls > maxCalls)
    throw new Error(
      `Run requires ${plannedCalls} provider calls; limit is ${maxCalls} (AP3_MAX_CALLS). No run was started.`,
    );
  const records = new Map<string, AiResponse>();
  const skipped: AiRequest[] = [];
  const reportedModels = new Set<string>();
  const manifest = {
    schema_version: "ap3-ai-run/0.1.0",
    run_id: randomUUID(),
    state: "running" as "running" | "complete" | "failed",
    started_at: new Date().toISOString(),
    finished_at: null as string | null,
    plan_id: plan.plan_id,
    input_sha256: plan.input_sha256,
    adapter_version: CHAT_ADAPTER_VERSION,
    provider: {
      endpoint: config.endpoint,
      requested_model: config.model,
      reported_model: null as string | null,
      timeout_ms: config.timeoutMs,
      max_completion_tokens: config.maxCompletionTokens,
      max_response_bytes: config.maxResponseBytes,
    },
    observation_count: inputs.length,
    logical_requests: inputs.length * AI_EXPERIMENT_STRATEGIES.length,
    unique_requests: jobs.size,
    planned_provider_calls: plannedCalls,
    max_provider_calls: maxCalls,
    attempted_provider_calls: 0,
    completed_provider_calls: 0,
    skipped_unique_requests: 0,
    completed_request_hashes: [] as string[],
    responses_sha256: null as string | null,
    error: null as {
      code: string;
      http_status: number | null;
      request_sha256: string | null;
    } | null,
  };
  // mkdir deliberately fails with EEXIST before any outbound request.
  await mkdir(directory, { mode: 0o700 });
  let currentRequest: string | null = null;
  try {
    await replaceManifest(directory, manifest);
    await mkdir(join(directory, "records"), { mode: 0o700 });
    await writeFile(
      join(directory, "inputs.jsonl"),
      `${inputs.map((input) => JSON.stringify(input)).join("\n")}\n`,
      { flag: "wx", mode: 0o600 },
    );
    await saveNew(join(directory, "plan.json"), plan);
    for (const request of jobs.values()) {
      currentRequest = request.request_sha256;
      const input = byId.get(request.observation_id)!;
      if (
        input.memo.status !== "available" ||
        input.memo.scope !== "observation"
      ) {
        skipped.push(request);
        manifest.skipped_unique_requests++;
        await replaceManifest(directory, manifest);
        continue;
      }
      manifest.attempted_provider_calls++;
      // Journal the attempt before sending; failed or interrupted calls are not
      // silently retried because their provider-side cost may be unknown.
      await replaceManifest(directory, manifest);
      const completed = await completeMemo(input, request, config);
      await saveNew(
        join(directory, "records", `${request.request_sha256}.json`),
        { source: "provider", request, ...completed },
      );
      manifest.completed_provider_calls++;
      manifest.completed_request_hashes.push(request.request_sha256);
      reportedModels.add(completed.response.model_id);
      if (reportedModels.size > 1)
        throw new ProviderError("MODEL_CHANGED_DURING_RUN");
      manifest.provider.reported_model = completed.response.model_id;
      records.set(request.request_sha256, completed.response);
      await replaceManifest(directory, manifest);
    }
    // No-memo observations are explicit local empty evidence. They are never
    // submitted to a model and have no invented provider receipt.
    const effectiveModel = manifest.provider.reported_model ?? config.model;
    for (const request of skipped) {
      const response: AiResponse = {
        observation_id: request.observation_id,
        input_sha256: request.input_sha256,
        request_sha256: request.request_sha256,
        prompt_version: request.prompt_version,
        model_id: effectiveModel,
        scores: [],
      };
      await saveNew(
        join(directory, "records", `${request.request_sha256}.json`),
        {
          source: "local_empty_evidence",
          reason: "no_individual_memo",
          request,
          response,
        },
      );
      records.set(request.request_sha256, response);
    }
    const responses = Object.fromEntries(
      AI_EXPERIMENT_STRATEGIES.map((strategy) => [
        strategy,
        plan.strategies[strategy].map((request) => {
          const response = records.get(request.request_sha256)!;
          validateAiResponse(
            response,
            byId.get(request.observation_id)!,
            request.candidates.map((c) => c.id),
          );
          return response;
        }),
      ]),
    );
    currentRequest = null;
    await saveNew(join(directory, "responses.json"), responses);
    manifest.responses_sha256 = digest(responses);
    manifest.state = "complete";
    manifest.finished_at = new Date().toISOString();
    await replaceManifest(directory, manifest);
    return manifest;
  } catch (error) {
    const code = error instanceof ProviderError ? error.code : "RUN_ERROR";
    manifest.state = "failed";
    manifest.responses_sha256 = null;
    manifest.finished_at = new Date().toISOString();
    manifest.error = {
      code,
      http_status:
        error instanceof ProviderError ? (error.httpStatus ?? null) : null,
      request_sha256: currentRequest,
    };
    await rm(join(directory, "responses.json"), { force: true });
    await replaceManifest(directory, manifest);
    throw new AiRunError(
      code,
      error instanceof ProviderError ? error.httpStatus : undefined,
    );
  }
}

export type AiRunManifest = Awaited<ReturnType<typeof runAiExperiment>>;
