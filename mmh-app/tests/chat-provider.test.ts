import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { readFileSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { AnnotationInput } from "../src/lib/annotation/contracts";
import { buildAiRequest } from "../src/lib/annotation/controlled-ai";
import { annotate } from "../src/lib/annotation/pipeline";
import {
  prepareAiExperiment,
  compareAiStrategies,
} from "../src/lib/annotation/ai-experiments";
import {
  completeMemo,
  buildChatBody,
  ProviderConfig,
  readProviderConfig,
  validateProviderConfig,
} from "../src/lib/annotation/chat-provider";
import { runAiExperiment } from "../src/lib/annotation/ai-runner";
import { digest } from "../src/lib/annotation/hash";

const fixtures = readFileSync(
  join(import.meta.dirname, "fixtures/ap3/observations.jsonl"),
  "utf8",
)
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line) as AnnotationInput);
const references = readFileSync(
  join(import.meta.dirname, "fixtures/ap3/references.jsonl"),
  "utf8",
)
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const input = fixtures[1];
const request = buildAiRequest(
  input,
  annotate(input).audit.initial_candidate_ids,
);
const secret = "TEST_SECRET_DO_NOT_ARCHIVE";
const score = {
  class_id: "PS_WAIT_MATERIAL",
  raw_score: 0.7,
  quote: "Material fehlt",
  start: input.memo.text!.indexOf("Material fehlt"),
  end: input.memo.text!.indexOf("Material fehlt") + "Material fehlt".length,
};
function completion(
  model = "resolved-test-model",
  scores: unknown[] = [score],
) {
  return {
    id: "local-completion",
    model,
    choices: [
      {
        finish_reason: "stop",
        message: { role: "assistant", content: JSON.stringify({ scores }) },
      },
    ],
  };
}
type Body = ReturnType<typeof buildChatBody>;
async function serverTest(
  handler: (body: Body, req: IncomingMessage, res: ServerResponse) => void,
  run: (config: ProviderConfig) => Promise<void>,
) {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    handler(JSON.parse(Buffer.concat(chunks).toString("utf8")), req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    await run({
      endpoint: `http://127.0.0.1:${port}/v1/chat/completions`,
      model: "requested-alias",
      apiKey: secret,
      timeoutMs: 5000,
      maxCompletionTokens: 512,
      maxResponseBytes: 100000,
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
function send(res: ServerResponse, value: unknown, status = 200) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "x-request-id": "local-request",
  });
  res.end(JSON.stringify(value));
}
async function json(path: string) {
  return JSON.parse(await readFile(path, "utf8"));
}

test("HTTP completion uses the closed schema and locally bound metadata", async () => {
  let captured: Body | undefined;
  let authorization: string | undefined;
  await serverTest(
    (body, req, res) => {
      captured = body;
      authorization = req.headers.authorization;
      send(res, completion());
    },
    async (config) => {
      const result = await completeMemo(input, request, config);
      assert.equal(authorization, `Bearer ${secret}`);
      assert.equal(captured!.response_format.json_schema.strict, true);
      assert.ok(!JSON.stringify(captured).includes(input.observation_id));
      assert.ok(!JSON.stringify(captured).includes(input.provenance.study_id));
      assert.ok(!JSON.stringify(result).includes(secret));
      assert.equal(result.response.model_id, "resolved-test-model");
      assert.equal(result.response.observation_id, input.observation_id);
      assert.equal(result.response.request_sha256, request.request_sha256);
      assert.equal(result.receipt.provider_request_id, "local-request");
      assert.ok(result.receipt.duration_ms >= 0);
      assert.equal(result.receipt.request_body_sha256, digest(captured));
      assert.equal(
        result.receipt.response_sha256,
        digest(result.provider_response),
      );
      assert.equal(
        annotate(input, result.response).decision.status,
        "ABSTAIN_UNCALIBRATED",
      );
    },
  );
});

test("endpoint credentials, query secrets, remote HTTP and invalid limits fail before transport", () => {
  const base = {
    endpoint: "https://example.com/v1/chat/completions",
    model: "model",
    apiKey: secret,
    timeoutMs: 1000,
    maxCompletionTokens: 100,
    maxResponseBytes: 10000,
  };
  for (const endpoint of [
    "http://example.com/v1/chat/completions",
    "https://user:pass@example.com/api",
    "https://example.com/api?key=secret",
    "not a URL",
  ])
    assert.throws(() => validateProviderConfig({ ...base, endpoint }));
  assert.throws(() => readProviderConfig({}));
  assert.throws(() => validateProviderConfig({ ...base, timeoutMs: NaN }));
  assert.throws(() =>
    validateProviderConfig({ ...base, maxCompletionTokens: 0 }),
  );
  assert.throws(() => validateProviderConfig({ ...base, apiKey: undefined }));
});

test("changed request snapshots and shared memos never reach the provider", async () => {
  let calls = 0;
  await serverTest(
    (_body, _req, res) => {
      calls++;
      send(res, completion());
    },
    async (config) => {
      const changed = structuredClone(request);
      changed.memo.text = "Changed memo";
      await assert.rejects(completeMemo(input, changed, config), {
        code: "INVALID_REQUEST_BINDING",
      });
      const shared = fixtures[9];
      await assert.rejects(
        completeMemo(
          shared,
          buildAiRequest(shared, annotate(shared).audit.initial_candidate_ids),
          config,
        ),
        { code: "NO_INDIVIDUAL_MEMO" },
      );
      assert.equal(calls, 0);
    },
  );
});

for (const [label, response, code] of [
  [
    "foreign class",
    completion("model", [{ ...score, class_id: "INVENTED" }]),
    "INVALID_EVIDENCE",
  ],
  [
    "wrong quotation",
    completion("model", [{ ...score, quote: "invented quotation" }]),
    "INVALID_EVIDENCE",
  ],
  [
    "nonfinite score",
    completion("model", [{ ...score, raw_score: Infinity }]),
    "INVALID_EVIDENCE",
  ],
  [
    "truncation",
    {
      ...completion(),
      choices: [{ ...completion().choices[0], finish_reason: "length" }],
    },
    "INCOMPLETE_COMPLETION",
  ],
  [
    "refusal",
    {
      ...completion(),
      choices: [
        {
          finish_reason: "stop",
          message: {
            role: "assistant",
            content: null,
            refusal: "Cannot classify",
          },
        },
      ],
    },
    "MODEL_REFUSAL",
  ],
  [
    "invalid score JSON",
    {
      ...completion(),
      choices: [
        {
          finish_reason: "stop",
          message: { role: "assistant", content: "invalid JSON" },
        },
      ],
    },
    "INVALID_SCORE_JSON",
  ],
  [
    "generated metadata",
    {
      ...completion(),
      choices: [
        {
          finish_reason: "stop",
          message: {
            role: "assistant",
            content: JSON.stringify({
              scores: [score],
              observation_id: "forged",
            }),
          },
        },
      ],
    },
    "INVALID_SCORE_JSON",
  ],
] as const) {
  test(`HTTP adapter rejects ${label}`, async () => {
    await serverTest(
      (_body, _req, res) => send(res, response),
      async (config) => {
        await assert.rejects(completeMemo(input, request, config), { code });
      },
    );
  });
}

test("HTTP errors expose status without leaking service error bodies", async () => {
  let calls = 0;
  await serverTest(
    (_body, _req, res) => {
      calls++;
      res.writeHead(401);
      res.end(`Error ${secret}`);
    },
    async (config) => {
      await assert.rejects(completeMemo(input, request, config), (error) => {
        assert.equal((error as { httpStatus: number }).httpStatus, 401);
        assert.ok(!(error as Error).message.includes(secret));
        return true;
      });
      assert.equal(calls, 1);
    },
  );
});

test("timeouts and oversized replies are bounded failures", async () => {
  await serverTest(
    () => {},
    async (config) => {
      await assert.rejects(
        completeMemo(input, request, { ...config, timeoutMs: 40 }),
        { code: "TIMEOUT" },
      );
    },
  );
  await serverTest(
    (_body, _req, res) => res.end("x".repeat(2000)),
    async (config) => {
      await assert.rejects(
        completeMemo(input, request, { ...config, maxResponseBytes: 100 }),
        { code: "RESPONSE_TOO_LARGE" },
      );
    },
  );
});

test("redirects are not followed", async () => {
  let calls = 0;
  await serverTest(
    (_body, _req, res) => {
      calls++;
      res.writeHead(302, { Location: "/redirect" });
      res.end();
    },
    async (config) => {
      await assert.rejects(completeMemo(input, request, config), {
        code: "TRANSPORT_ERROR",
      });
      assert.equal(calls, 1);
    },
  );
});

test("a run deduplicates requests, archives receipts and feeds the existing comparison", async () => {
  let calls = 0;
  const root = mkdtempSync(join(tmpdir(), "ap3-run-"));
  const directory = join(root, "run");
  const selected = [input, fixtures[0]];
  try {
    await serverTest(
      (_body, _req, res) => {
        calls++;
        send(res, completion());
      },
      async (config) => {
        const limited = join(root, "limited");
        await assert.rejects(
          runAiExperiment(selected, config, limited, { maxProviderCalls: 1 }),
          /limit is 1/,
        );
        assert.equal(existsSync(limited), false);
        assert.equal(calls, 0);
        const manifest = await runAiExperiment(selected, config, directory);
        assert.equal(manifest.state, "complete");
        assert.equal(calls, 2);
        assert.equal(manifest.attempted_provider_calls, 2);
        assert.equal(manifest.completed_provider_calls, 2);
        assert.equal(manifest.logical_requests, 6);
        assert.equal(manifest.provider.reported_model, "resolved-test-model");
        const plan = prepareAiExperiment(selected);
        assert.equal(manifest.plan_id, plan.plan_id);
        const responses = await json(join(directory, "responses.json"));
        assert.equal(manifest.responses_sha256, digest(responses));
        const archivedInputs = (
          await readFile(join(directory, "inputs.jsonl"), "utf8")
        )
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        assert.equal(digest(archivedInputs), manifest.input_sha256);
        const comparison = compareAiStrategies(
          selected,
          [references[1], references[0]],
          responses,
        );
        assert.equal(comparison.model_id, "resolved-test-model");
        assert.equal(comparison.variants.length, 3);
        let all = await readFile(join(directory, "manifest.json"), "utf8");
        for (const file of await readdir(join(directory, "records")))
          all += await readFile(join(directory, "records", file), "utf8");
        assert.ok(!all.includes(secret));
        const old = await readFile(join(directory, "manifest.json"), "utf8");
        await assert.rejects(runAiExperiment(selected, config, directory), {
          code: "EEXIST",
        });
        assert.equal(
          await readFile(join(directory, "manifest.json"), "utf8"),
          old,
        );
        assert.equal(calls, 2);
      },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a failed partial run preserves successful receipts and never publishes response sets", async () => {
  let calls = 0;
  const root = mkdtempSync(join(tmpdir(), "ap3-fail-"));
  const directory = join(root, "run");
  try {
    await serverTest(
      (_body, _req, res) => {
        calls++;
        if (calls === 1) send(res, completion());
        else send(res, { error: secret }, 429);
      },
      async (config) => {
        await assert.rejects(runAiExperiment([input], config, directory), {
          code: "HTTP_ERROR",
        });
        const manifest = await json(join(directory, "manifest.json"));
        assert.equal(manifest.state, "failed");
        assert.equal(manifest.error.http_status, 429);
        assert.equal(manifest.completed_provider_calls, 1);
        assert.equal(manifest.attempted_provider_calls, 2);
        assert.equal((await readdir(join(directory, "records"))).length, 1);
        assert.equal(existsSync(join(directory, "responses.json")), false);
        assert.ok(!JSON.stringify(manifest).includes(secret));
        assert.equal(calls, 2);
      },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("shared-memo-only runs make no provider calls and have no invented receipts", async () => {
  let calls = 0;
  const root = mkdtempSync(join(tmpdir(), "ap3-skip-"));
  try {
    await serverTest(
      (_body, _req, res) => {
        calls++;
        send(res, completion());
      },
      async (config) => {
        const directory = join(root, "run");
        const manifest = await runAiExperiment(
          [fixtures[9]],
          config,
          directory,
        );
        assert.equal(calls, 0);
        assert.equal(manifest.provider.reported_model, null);
        for (const file of await readdir(join(directory, "records"))) {
          const record = await json(join(directory, "records", file));
          assert.equal(record.source, "local_empty_evidence");
          assert.equal(record.receipt, undefined);
        }
      },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("model changes within a run fail the controlled experiment", async () => {
  let calls = 0;
  const root = mkdtempSync(join(tmpdir(), "ap3-model-"));
  try {
    await serverTest(
      (_body, _req, res) => send(res, completion(`model-${++calls}`)),
      async (config) => {
        const directory = join(root, "run");
        await assert.rejects(runAiExperiment([input], config, directory), {
          code: "MODEL_CHANGED_DURING_RUN",
        });
        assert.equal(
          (await json(join(directory, "manifest.json"))).state,
          "failed",
        );
        assert.equal(existsSync(join(directory, "responses.json")), false);
      },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("provider CLI runs against a local endpoint; configuration errors make no archive", async () => {
  const root = mkdtempSync(join(tmpdir(), "ap3-cli-provider-"));
  const inputPath = join(root, "inputs.jsonl");
  const directory = join(root, "run");
  try {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(inputPath, JSON.stringify(input));
    await serverTest(
      (_body, _req, res) => send(res, completion()),
      async (config) => {
        const output = await new Promise<{
          code: number | null;
          stdout: string;
          stderr: string;
        }>((resolve) => {
          const child = spawn(
            process.execPath,
            ["--import", "tsx", "scripts/run-ai.ts", inputPath, directory],
            {
              env: {
                ...process.env,
                AP3_CHAT_COMPLETIONS_URL: config.endpoint,
                AP3_MODEL: config.model,
                AP3_API_KEY: secret,
              },
            },
          );
          let stdout = "",
            stderr = "";
          child.stdout.on("data", (chunk) => (stdout += chunk));
          child.stderr.on("data", (chunk) => (stderr += chunk));
          child.on("close", (code) => resolve({ code, stdout, stderr }));
        });
        assert.equal(output.code, 0, output.stderr);
        assert.equal(JSON.parse(output.stdout).state, "complete");
        assert.ok(!output.stdout.includes(secret));
        const refPath = join(root, "references.jsonl");
        writeFileSync(refPath, JSON.stringify(references[1]));
        const compared = spawnSync(
          process.execPath,
          [
            "--import",
            "tsx",
            "scripts/ai-experiment.ts",
            "compare",
            join(directory, "inputs.jsonl"),
            refPath,
            join(directory, "responses.json"),
          ],
          { encoding: "utf8" },
        );
        assert.equal(compared.status, 0, compared.stderr);
        assert.equal(JSON.parse(compared.stdout).variants.length, 3);
      },
    );
    const absent = join(root, "not-created");
    const bad = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/run-ai.ts", inputPath, absent],
      {
        encoding: "utf8",
        env: { ...process.env, AP3_CHAT_COMPLETIONS_URL: "", AP3_MODEL: "" },
      },
    );
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, "");
    assert.equal(existsSync(absent), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
