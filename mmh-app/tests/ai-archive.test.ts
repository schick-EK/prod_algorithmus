import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import {
  cp,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { runAiExperiment } from "../src/lib/annotation/ai-runner";
import { readVerifiedAiRun } from "../src/lib/annotation/ai-archive";
import { compareAiStrategies } from "../src/lib/annotation/ai-experiments";
import { digest } from "../src/lib/annotation/hash";
import type { AnnotationInput } from "../src/lib/annotation/contracts";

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
let root: string, original: string;
const selected = [fixtures[1], fixtures[9], fixtures[0]];
const selectedRefs = [references[1], references[9], references[0]];
async function json(path: string) {
  return JSON.parse(await readFile(path, "utf8"));
}
async function save(path: string, value: unknown) {
  await writeFile(path, JSON.stringify(value));
}
async function copy() {
  const directory = await mkdtemp(join(root, "copy-"));
  await cp(original, directory, { recursive: true });
  return directory;
}
async function providerRecord(directory: string) {
  for (const file of await readdir(join(directory, "records"))) {
    const path = join(directory, "records", file),
      value = await json(path);
    if (value.source === "provider") return { path, value };
  }
  throw new Error("Missing test provider record");
}
before(async () => {
  root = await mkdtemp(join(tmpdir(), "ap3-archive-"));
  original = join(root, "original");
  const server = createServer(async (req, res) => {
    for await (const chunk of req) void chunk;
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        id: "local-completion",
        model: "local-test-model",
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: JSON.stringify({
                scores: [
                  {
                    class_id: "PS_WAIT_MATERIAL",
                    raw_score: 0.7,
                    quote: "Material fehlt",
                    start: fixtures[1].memo.text!.indexOf("Material fehlt"),
                    end:
                      fixtures[1].memo.text!.indexOf("Material fehlt") +
                      "Material fehlt".length,
                  },
                ],
              }),
            },
          },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    await runAiExperiment(
      selected,
      {
        endpoint: `http://127.0.0.1:${port}/v1/chat/completions`,
        model: "test-alias",
        timeoutMs: 5000,
        maxCompletionTokens: 512,
        maxResponseBytes: 100000,
      },
      original,
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
after(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

test("closed-endpoint archive verifies offline and reproduces the same comparison", async () => {
  const archive = await readVerifiedAiRun(original);
  assert.equal(archive.verification.provider_records, 2);
  assert.equal(archive.verification.local_empty_records, 3);
  assert.equal(archive.verification.observation_count, 3);
  assert.equal(
    archive.responses.parallel.find(
      (r) => r.observation_id === fixtures[1].observation_id,
    )!.scores[0].quote,
    "Material fehlt",
  );
  assert.equal(
    archive.verification.guarantee,
    "local_content_consistency_only",
  );
  assert.deepEqual(
    compareAiStrategies(archive.inputs, selectedRefs, archive.responses),
    compareAiStrategies(
      selected,
      selectedRefs,
      await json(join(original, "responses.json")),
    ),
  );
  assert.equal(
    (await readVerifiedAiRun(original)).verification.archive_sha256,
    archive.verification.archive_sha256,
  );
});

test("JSON formatting and object key ordering do not change the archive fingerprint", async () => {
  const directory = await copy();
  const path = join(directory, "manifest.json"),
    manifest = await json(path);
  await writeFile(
    path,
    JSON.stringify(
      Object.fromEntries(Object.entries(manifest).reverse()),
      null,
      4,
    ),
  );
  assert.equal(
    (await readVerifiedAiRun(directory)).verification.archive_sha256,
    (await readVerifiedAiRun(original)).verification.archive_sha256,
  );
});

test("consistent receipt edits change the fingerprint but do not prove provider origin", async () => {
  const directory = await copy(),
    record = await providerRecord(directory);
  record.value.provider_response.usage = { completion_tokens: 123 };
  record.value.receipt.response_sha256 = digest(record.value.provider_response);
  await save(record.path, record.value);
  const verified = await readVerifiedAiRun(directory);
  assert.notEqual(
    verified.verification.archive_sha256,
    (await readVerifiedAiRun(original)).verification.archive_sha256,
  );
  assert.equal(
    verified.verification.guarantee,
    "local_content_consistency_only",
  );
});

test("failed partial archives report their state before missing complete outputs", async () => {
  const directory = await copy(),
    path = join(directory, "manifest.json");
  await save(path, {
    ...(await json(path)),
    state: "failed",
    error: { code: "HTTP_ERROR", http_status: 429, request_sha256: null },
  });
  await rm(join(directory, "responses.json"));
  await assert.rejects(readVerifiedAiRun(directory), {
    code: "INCOMPLETE_RUN",
  });
});

for (const [label, change] of [
  ["running state", { state: "running" }],
  ["failed state", { state: "failed" }],
  ["foreign schema", { schema_version: "ap3-ai-run/99.0.0" }],
  ["foreign adapter", { adapter_version: "chat-completions/99.0.0" }],
  ["input hash", { input_sha256: "wrong" }],
  ["plan identity", { plan_id: "wrong" }],
  ["response hash", { responses_sha256: "wrong" }],
  ["call counter", { attempted_provider_calls: 0 }],
  ["skip counter", { skipped_unique_requests: 0 }],
  ["call limit", { max_provider_calls: 1 }],
  ["completion journal", { completed_request_hashes: [] }],
  ["time range", { finished_at: "2000-01-01T00:00:00Z" }],
  ["unknown fields", { api_key: "PRIVATE_TEST_STRING" }],
] as const)
  test(`archive rejects inconsistent manifest: ${label}`, async () => {
    const directory = await copy(),
      path = join(directory, "manifest.json");
    await save(path, { ...(await json(path)), ...change });
    await assert.rejects(readVerifiedAiRun(directory), (error) => {
      assert.ok(!(error as Error).message.includes("PRIVATE_TEST_STRING"));
      return true;
    });
  });

test("input snapshot and plan changes invalidate the run", async () => {
  const directory = await copy();
  await writeFile(
    join(directory, "inputs.jsonl"),
    selected
      .map((input) =>
        JSON.stringify({ ...input, observed_at: "2026-12-14T10:00:00Z" }),
      )
      .join("\n"),
  );
  await assert.rejects(readVerifiedAiRun(directory));
  const second = await copy(),
    planPath = join(second, "plan.json"),
    plan = await json(planPath);
  plan.versions.ruleset = "foreign";
  await save(planPath, plan);
  await assert.rejects(readVerifiedAiRun(second), { code: "PLAN_MISMATCH" });
});

test("missing, extra, malformed and symlinked artifacts are rejected", async () => {
  for (const operation of [
    async (d: string) => rm(join(d, "responses.json")),
    async (d: string) => writeFile(join(d, "unexpected.json"), "{}"),
    async (d: string) => rm((await providerRecord(d)).path),
    async (d: string) => writeFile(join(d, "records", "extra.json"), "{}"),
    async (d: string) =>
      writeFile(join(d, "manifest.json"), "invalid PRIVATE_TEST_STRING"),
    async (d: string) => {
      await rm(join(d, "responses.json"));
      await symlink(
        join(original, "responses.json"),
        join(d, "responses.json"),
      );
    },
    async (d: string) => {
      await rm(join(d, "records"), { recursive: true });
      await symlink(join(original, "records"), join(d, "records"));
    },
  ]) {
    const directory = await copy();
    await operation(directory);
    await assert.rejects(
      readVerifiedAiRun(directory),
      (error) => !(error as Error).message.includes("PRIVATE_TEST_STRING"),
    );
  }
});

test("response sets must match the validated records even after updating the manifest hash", async () => {
  const directory = await copy(),
    path = join(directory, "responses.json"),
    responses = await json(path);
  responses.parallel[0].model_id = "other-model";
  await save(path, responses);
  const manifestPath = join(directory, "manifest.json");
  await save(manifestPath, {
    ...(await json(manifestPath)),
    responses_sha256: digest(responses),
  });
  await assert.rejects(readVerifiedAiRun(directory), {
    code: "RESPONSE_SET_MISMATCH",
  });
});

test("provider request bodies, receipts and original completions are cross-checked", async () => {
  const mutations = [
    (r: Awaited<ReturnType<typeof providerRecord>>["value"]) => {
      r.request_body.model = "changed";
      r.receipt.request_body_sha256 = digest(r.request_body);
    },
    (r: Awaited<ReturnType<typeof providerRecord>>["value"]) => {
      r.receipt.response_sha256 = "changed";
    },
    (r: Awaited<ReturnType<typeof providerRecord>>["value"]) => {
      r.receipt.http_status = 429;
    },
    (r: Awaited<ReturnType<typeof providerRecord>>["value"]) => {
      r.receipt.finished_at = "2100-01-01T00:00:00Z";
    },
    (r: Awaited<ReturnType<typeof providerRecord>>["value"]) => {
      r.provider_response.model = "changed";
      r.receipt.response_sha256 = digest(r.provider_response);
    },
    (r: Awaited<ReturnType<typeof providerRecord>>["value"]) => {
      r.provider_response.choices[0].message.content =
        '{"scores":[],"model_id":"forged"}';
      r.receipt.response_sha256 = digest(r.provider_response);
    },
    (r: Awaited<ReturnType<typeof providerRecord>>["value"]) => {
      r.source = "local_empty_evidence";
    },
  ];
  for (const mutate of mutations) {
    const directory = await copy(),
      record = await providerRecord(directory);
    mutate(record.value);
    await save(record.path, record.value);
    await assert.rejects(readVerifiedAiRun(directory));
  }
});

test("skip-only archives preserve null provider model and require no fabricated receipts", async () => {
  const directory = join(root, "skip-only");
  await runAiExperiment(
    [fixtures[9]],
    {
      endpoint: "http://127.0.0.1:1/chat",
      model: "never-called",
      timeoutMs: 100,
      maxCompletionTokens: 100,
      maxResponseBytes: 1000,
    },
    directory,
  );
  const verified = await readVerifiedAiRun(directory);
  assert.equal(verified.verification.provider_records, 0);
  assert.equal(verified.manifest.provider.reported_model, null);
  const file = (await readdir(join(directory, "records")))[0],
    path = join(directory, "records", file),
    value = await json(path);
  value.receipt = {};
  await save(path, value);
  await assert.rejects(readVerifiedAiRun(directory));
});

test("CLI verifies and compares offline, remains deterministic, rejects incomplete references and corrupt runs", async () => {
  const run = (args: string[]) =>
    spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/ai-archive.ts", ...args],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          AP3_API_KEY: "",
          AP3_MODEL: "",
          AP3_CHAT_COMPLETIONS_URL: "",
        },
      },
    );
  const verified = run(["verify", original]);
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(JSON.parse(verified.stdout).provider_records, 2);
  const refPath = join(root, "refs.jsonl");
  await writeFile(
    refPath,
    selectedRefs.map((r) => JSON.stringify(r)).join("\n"),
  );
  const compared = run(["compare", original, refPath]);
  assert.equal(compared.status, 0, compared.stderr);
  const output = JSON.parse(compared.stdout);
  assert.equal(output.schema_version, "ap3-verified-comparison/0.1.0");
  assert.equal(output.conflict_review.cases.length, 3);
  assert.equal(
    JSON.parse(run(["compare", original, refPath]).stdout).report_id,
    output.report_id,
  );
  await writeFile(refPath, JSON.stringify(selectedRefs[0]));
  assert.equal(run(["compare", original, refPath]).status, 1);
  const directory = await copy();
  await rm(join(directory, "responses.json"));
  const bad = run(["compare", directory, refPath]);
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, "");
  assert.equal(run(["verify", original, refPath]).status, 1);
});
