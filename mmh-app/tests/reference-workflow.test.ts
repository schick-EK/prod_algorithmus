import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { digest } from "../src/lib/annotation/hash";
import { parseJsonl } from "../src/lib/annotation/batch";
import {
  readReferenceTask,
  readReferenceJsonl,
  exportReferenceReviews,
} from "../src/lib/annotation/reference-files";
import {
  reconcileReferenceReviews,
  referenceReviewTemplate,
  ReferenceReview,
} from "../src/lib/annotation/reference-review";

const fixtures = readFileSync(
  join(import.meta.dirname, "fixtures/ap3/observations.jsonl"),
  "utf8",
)
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const jsonl = (values: unknown[]) =>
  `${values.map((v) => JSON.stringify(v)).join("\n")}\n`;
async function json(path: string) {
  return JSON.parse(await readFile(path, "utf8"));
}
function cli(args: string[]) {
  return spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/reference-review.ts", ...args],
    { encoding: "utf8" },
  );
}
function finish(rows: ReferenceReview[]): ReferenceReview[] {
  return rows.map((row) => ({
    ...row,
    reviewed_at: "2026-12-23T09:00:00Z",
    reference: {
      kind: "class_set",
      class_ids: ["PS_WAIT_MATERIAL"],
      accept_descendants: false,
    },
    rationale: "Synthetischer CLI-Test; kein menschliches Referenzlabel.",
  }));
}

test("CLI task, two reviews, disagreement, adjudication and export feed the existing evaluator", async () => {
  const root = await mkdtemp(join(tmpdir(), "ap3-ref-cli-"));
  try {
    const inputPath = join(root, "input.jsonl"),
      directory = join(root, "task"),
      output = join(root, "export");
    await writeFile(inputPath, jsonl([fixtures[1], fixtures[2]]));
    const prepared = cli([
      "prepare",
      inputPath,
      directory,
      "technical-a",
      "technical-b",
    ]);
    assert.equal(prepared.status, 0, prepared.stderr);
    assert.equal(JSON.parse(prepared.stdout).state, "complete");
    const task = await readReferenceTask(directory);
    const aPath = join(directory, "review-a.jsonl"),
      bPath = join(directory, "review-b.jsonl");
    const pending = cli(["status", directory, aPath, bPath]);
    assert.equal(pending.status, 0, pending.stderr);
    assert.equal(JSON.parse(pending.stdout).summary.pending, 2);
    const blocked = cli(["export", directory, aPath, bPath, output]);
    assert.equal(blocked.status, 1);
    assert.equal(blocked.stdout, "");
    assert.equal(existsSync(output), false);

    const a = finish(referenceReviewTemplate(task, task.reviewers[0])),
      b = finish(referenceReviewTemplate(task, task.reviewers[1]));
    b[1].reference = {
      kind: "expected_abstain",
      allowed_statuses: ["ABSTAIN_MISSING_REQUIRED_CONTEXT"],
    };
    await writeFile(aPath, jsonl(a));
    await writeFile(bPath, jsonl(b));
    const status = cli(["status", directory, aPath, bPath]);
    assert.equal(status.status, 0, status.stderr);
    const reviewed = JSON.parse(status.stdout),
      c = reviewed.cases[1];
    assert.equal(c.status, "disagreement");
    assert.equal(reviewed.summary.exact_agreement_rate, 0.5);
    const adj = [
      {
        schema_version: "ap3-reference-adjudication/0.1.0",
        task_id: task.task_id,
        observation_id: c.observation_id,
        input_sha256: task.cases[1].input_sha256,
        review_pair_sha256: c.review_pair_sha256,
        adjudicator_id: "technical-third",
        reviewed_at: "2026-12-23T10:00:00Z",
        reference: b[1].reference,
        rationale: "Technischer Test: fehlender Prozessschritt.",
      },
    ];
    const adjPath = join(root, "adjudications.jsonl");
    await writeFile(adjPath, jsonl(adj));
    const exported = cli(["export", directory, aPath, bPath, output, adjPath]);
    assert.equal(exported.status, 0, exported.stderr);
    const manifest = JSON.parse(exported.stdout),
      report = await json(join(output, "report.json"));
    const refs = await readReferenceJsonl(join(output, "references.jsonl"));
    assert.equal(manifest.references_sha256, digest(refs));
    assert.equal(manifest.report_sha256, digest(report));
    assert.equal(
      manifest.input_sha256,
      digest(await readReferenceJsonl(join(output, "inputs.jsonl"))),
    );
    assert.equal(
      manifest.task_sha256,
      digest(await json(join(output, "task.json"))),
    );
    assert.equal(report.summary.exact_agreement_rate, 0.5);
    assert.deepEqual(
      reconcileReferenceReviews(
        await json(join(output, "task.json")),
        await readReferenceJsonl(join(output, "review-a.jsonl")),
        await readReferenceJsonl(join(output, "review-b.jsonl")),
        await readReferenceJsonl(join(output, "adjudications.jsonl")),
      ),
      report,
    );
    const evaluated = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "scripts/evaluate-annotations.ts",
        join(output, "inputs.jsonl"),
        join(output, "references.jsonl"),
      ],
      { encoding: "utf8" },
    );
    assert.equal(evaluated.status, 0, evaluated.stderr);
    assert.equal(
      JSON.parse(evaluated.stdout).by_reference_source.synthetic.observations,
      2,
    );
    assert.equal(
      JSON.parse(evaluated.stdout).by_reference_source.human_reviewed
        .observations,
      0,
    );
    assert.equal(
      cli(["export", directory, aPath, bPath, output, adjPath]).status,
      1,
    );
    assert.deepEqual(await json(join(output, "manifest.json")), manifest);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("task creation rejects invalid inputs and assignments before creating files and never overwrites existing work", async () => {
  const root = await mkdtemp(join(tmpdir(), "ap3-ref-errors-"));
  try {
    const input = join(root, "input.jsonl"),
      directory = join(root, "task");
    await writeFile(input, jsonl([fixtures[1]]));
    assert.equal(cli(["prepare", input, directory, "same", "same"]).status, 1);
    assert.equal(existsSync(directory), false);
    const partitions = join(root, "partitions.jsonl");
    await writeFile(
      partitions,
      jsonl([
        {
          observation_id: fixtures[1].observation_id,
          group_id: "holdout",
          split: "test",
        },
      ]),
    );
    assert.equal(
      cli(["prepare", input, directory, "a", "b", partitions]).status,
      0,
    );
    const original = await readFile(join(directory, "task.json"), "utf8");
    assert.equal((await readReferenceTask(directory)).cases[0].split, "test");
    assert.equal(cli(["prepare", input, directory, "a", "b"]).status, 1);
    assert.equal(
      await readFile(join(directory, "task.json"), "utf8"),
      original,
    );
    await writeFile(input, "invalid JSON");
    const invalid = join(root, "invalid");
    assert.equal(cli(["prepare", input, invalid, "a", "b"]).status, 1);
    assert.equal(existsSync(invalid), false);
    assert.equal(cli(["status", directory]).status, 1);
    assert.equal(cli(["unknown"]).status, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("changed package snapshots and manifest do not silently enter the review workflow", async () => {
  const root = await mkdtemp(join(tmpdir(), "ap3-ref-package-"));
  try {
    const input = join(root, "input.jsonl"),
      directory = join(root, "task");
    await writeFile(input, jsonl([fixtures[1]]));
    assert.equal(cli(["prepare", input, directory, "a", "b"]).status, 0);
    const original = await readFile(join(directory, "inputs.jsonl"), "utf8");
    await writeFile(join(directory, "inputs.jsonl"), jsonl([fixtures[2]]));
    await assert.rejects(readReferenceTask(directory), /TASK_PACKAGE_MISMATCH/);
    await writeFile(join(directory, "inputs.jsonl"), original);
    const manifest = await json(join(directory, "manifest.json"));
    manifest.state = "running";
    await writeFile(join(directory, "manifest.json"), JSON.stringify(manifest));
    await assert.rejects(readReferenceTask(directory), /TASK_PACKAGE_MISMATCH/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("unresolved cases do not create an export directory through the library API", async () => {
  const root = await mkdtemp(join(tmpdir(), "ap3-ref-pending-"));
  try {
    const input = join(root, "input.jsonl"),
      directory = join(root, "task"),
      output = join(root, "export");
    await writeFile(input, jsonl([fixtures[1]]));
    assert.equal(cli(["prepare", input, directory, "a", "b"]).status, 0);
    const task = await readReferenceTask(directory);
    await assert.rejects(
      exportReferenceReviews(
        task,
        referenceReviewTemplate(task, "a"),
        referenceReviewTemplate(task, "b"),
        [],
        output,
      ),
      /UNRESOLVED_REFERENCE_CASES/,
    );
    assert.equal(existsSync(output), false);
    const packet = await json(join(directory, "packet-a.json"));
    assert.equal(packet.task_id, task.task_id);
    assert.equal(
      parseJsonl(await readFile(join(directory, "review-a.jsonl"), "utf8"))
        .errors.length,
      0,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
