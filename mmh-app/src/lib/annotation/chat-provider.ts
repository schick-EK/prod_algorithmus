import { Agent, EnvHttpProxyAgent, fetch } from "undici";
import { AnnotationInput } from "./contracts";
import {
  AiResponse,
  buildAiRequest,
  validateAiResponse,
} from "./controlled-ai";
import { digest } from "./hash";
import { ontology } from "./ontology";
import { validateInput } from "./validation";

export const CHAT_ADAPTER_VERSION = "chat-completions/0.1.0";
export type AiRequest = ReturnType<typeof buildAiRequest>;
export interface ProviderConfig {
  endpoint: string;
  model: string;
  apiKey?: string;
  timeoutMs: number;
  maxCompletionTokens: number;
  maxResponseBytes: number;
}
export class ProviderError extends Error {
  constructor(
    public readonly code: string,
    public readonly httpStatus?: number,
  ) {
    super(`Model adapter: ${code}${httpStatus ? ` (HTTP ${httpStatus})` : ""}`);
    this.name = "ProviderError";
  }
}
function loopback(url: URL) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}
export function validateProviderConfig(config: ProviderConfig): ProviderConfig {
  let url: URL;
  try {
    url = new URL(config.endpoint);
  } catch {
    throw new ProviderError("INVALID_ENDPOINT");
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(url.protocol === "https:" || (url.protocol === "http:" && loopback(url)))
  )
    throw new ProviderError("INVALID_ENDPOINT");
  if (!config.model?.trim() || (!loopback(url) && !config.apiKey?.trim()))
    throw new ProviderError("MODEL_OR_API_KEY_MISSING");
  for (const [value, maximum] of [
    [config.timeoutMs, 120000],
    [config.maxCompletionTokens, 32768],
    [config.maxResponseBytes, 8 * 1024 * 1024],
  ]) {
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum)
      throw new ProviderError("INVALID_REQUEST_LIMIT");
  }
  return { ...config, endpoint: url.href, model: config.model.trim() };
}
export function readProviderConfig(
  env: Record<string, string | undefined> = process.env,
): ProviderConfig {
  return validateProviderConfig({
    endpoint: env.AP3_CHAT_COMPLETIONS_URL ?? "",
    model: env.AP3_MODEL ?? "",
    apiKey: env.AP3_API_KEY,
    timeoutMs: Number(env.AP3_TIMEOUT_MS ?? 30000),
    maxCompletionTokens: Number(env.AP3_MAX_COMPLETION_TOKENS ?? 2048),
    maxResponseBytes: 1024 * 1024,
  });
}
export function buildChatBody(request: AiRequest, config: ProviderConfig) {
  return {
    model: config.model,
    stream: false,
    max_completion_tokens: config.maxCompletionTokens,
    messages: [
      {
        role: "system",
        content: `${request.instructions} Antworte ausschließlich gemäß JSON-Schema. Gib nur durch Zitate belegte Einträge aus, sonst scores=[].`,
      },
      // Observation IDs, study metadata and local hashes stay on this computer.
      {
        role: "user",
        content: JSON.stringify({
          memo: {
            status: request.memo.status,
            scope: request.memo.scope,
            text: request.memo.text,
          },
          candidates: request.candidates,
        }),
      },
    ],
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "ap3_memo_evidence",
        strict: true,
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["scores"],
          properties: {
            scores: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["class_id", "raw_score", "quote", "start", "end"],
                properties: {
                  class_id: {
                    type: "string",
                    enum: request.candidates.map((c) => c.id),
                  },
                  // Bounds/offsets are checked locally as well; keep the wire
                  // schema within the common strict-output subset.
                  raw_score: { type: "number" },
                  quote: { type: "string" },
                  start: { type: "integer" },
                  end: { type: "integer" },
                },
              },
            },
          },
        },
      },
    },
  };
}
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validate a stored or live completion identically, without making a request. */
export function parseChatCompletion(
  envelope: unknown,
  input: AnnotationInput,
  request: AiRequest,
): AiResponse {
  if (
    !object(envelope) ||
    typeof envelope.model !== "string" ||
    !envelope.model.trim() ||
    !Array.isArray(envelope.choices) ||
    envelope.choices.length !== 1
  )
    throw new ProviderError("INVALID_COMPLETION");
  const choice = envelope.choices[0];
  if (
    !object(choice) ||
    !object(choice.message) ||
    choice.message.role !== "assistant"
  )
    throw new ProviderError("INVALID_COMPLETION");
  if (choice.message.refusal) throw new ProviderError("MODEL_REFUSAL");
  if (choice.finish_reason !== "stop")
    throw new ProviderError("INCOMPLETE_COMPLETION");
  if (typeof choice.message.content !== "string")
    throw new ProviderError("INVALID_COMPLETION");
  let generated: unknown;
  try {
    generated = JSON.parse(choice.message.content);
  } catch {
    throw new ProviderError("INVALID_SCORE_JSON");
  }
  if (
    !object(generated) ||
    Object.keys(generated).some((k) => k !== "scores") ||
    !Array.isArray(generated.scores)
  )
    throw new ProviderError("INVALID_SCORE_JSON");
  const response: AiResponse = {
    observation_id: input.observation_id,
    input_sha256: request.input_sha256,
    request_sha256: request.request_sha256,
    prompt_version: request.prompt_version,
    model_id: envelope.model,
    scores: generated.scores,
  };
  try {
    validateAiResponse(
      response,
      input,
      request.candidates.map((c) => c.id),
    );
  } catch {
    throw new ProviderError("INVALID_EVIDENCE");
  }
  return response;
}

/** Execute one bounded request. Metadata is supplied locally, never by the
 * generated text. No automatic retries or redirection of credentials. */
export async function completeMemo(
  input: AnnotationInput,
  request: AiRequest,
  settings: ProviderConfig,
) {
  const config = validateProviderConfig(settings);
  const validated = validateInput(input, ontology.version);
  try {
    if (
      !request.candidates.length ||
      new Set(request.candidates.map((c) => c.id)).size !==
        request.candidates.length
    )
      throw new Error();
    if (
      !validated.value ||
      digest(
        buildAiRequest(
          validated.value,
          request.candidates.map((c) => c.id),
        ),
      ) !== digest(request)
    )
      throw new Error();
  } catch {
    throw new ProviderError("INVALID_REQUEST_BINDING");
  }
  if (input.memo.status !== "available" || input.memo.scope !== "observation")
    throw new ProviderError("NO_INDIVIDUAL_MEMO");
  const body = buildChatBody(request, config);
  if (Buffer.byteLength(JSON.stringify(body)) > 256 * 1024)
    throw new ProviderError("REQUEST_TOO_LARGE");
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const dispatcher = loopback(new URL(config.endpoint))
    ? new Agent()
    : new EnvHttpProxyAgent();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  try {
    const http = await fetch(config.endpoint, {
      method: "POST",
      redirect: "error",
      dispatcher,
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!http.ok) throw new ProviderError("HTTP_ERROR", http.status);
    const reader = http.body?.getReader();
    if (!reader) throw new ProviderError("EMPTY_RESPONSE");
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > config.maxResponseBytes) {
        controller.abort();
        throw new ProviderError("RESPONSE_TOO_LARGE");
      }
      chunks.push(value);
    }
    let envelope: unknown;
    try {
      envelope = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
      );
    } catch {
      throw new ProviderError("INVALID_JSON");
    }
    const response = parseChatCompletion(envelope, input, request);
    // Parsing above has verified the provider's model field.
    const providerModel = response.model_id;
    return {
      response,
      request_body: body,
      provider_response: envelope,
      receipt: {
        adapter_version: CHAT_ADAPTER_VERSION,
        endpoint: config.endpoint,
        requested_model: config.model,
        reported_model: providerModel,
        started_at: startedAt,
        finished_at: new Date().toISOString(),
        duration_ms: Math.round(performance.now() - started),
        provider_request_id: http.headers.get("x-request-id"),
        completion_id:
          object(envelope) && typeof envelope.id === "string"
            ? envelope.id
            : null,
        http_status: http.status,
        request_body_sha256: digest(body),
        response_sha256: digest(envelope),
      },
    };
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(
      controller.signal.aborted ? "TIMEOUT" : "TRANSPORT_ERROR",
    );
  } finally {
    clearTimeout(timer);
    await dispatcher.destroy();
  }
}
