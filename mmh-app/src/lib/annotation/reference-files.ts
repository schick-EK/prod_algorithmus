import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseJsonl } from "./batch";
import { digest } from "./hash";
import {
  ReferenceReviewError,
  reconcileReferenceReviews,
  referenceReviewerPacket,
  referenceReviewTemplate,
  validateReferenceTask,
} from "./reference-review";

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const jsonl = (values: unknown[]) =>
  values.length ? `${values.map((v) => JSON.stringify(v)).join("\n")}\n` : "";

export async function readReferenceJsonl(path: string) {
  const parsed = parseJsonl(await readFile(path, "utf8"));
  if (parsed.errors.length) throw new ReferenceReviewError("INVALID_JSONL");
  return parsed.rows.map((row) => row.value);
}
async function saveNew(
  directory: string,
  files: Record<string, string>,
  manifest: unknown,
) {
  // Never reuse a task/export directory. On an I/O failure, a partial directory
  // has no manifest and must not be interpreted as a complete package.
  await mkdir(directory, { mode: 0o700 });
  for (const [file, content] of Object.entries(files))
    await writeFile(join(directory, file), content, {
      flag: "wx",
      mode: 0o600,
    });
  await writeFile(join(directory, "manifest.json"), json(manifest), {
    flag: "wx",
    mode: 0o600,
  });
}

export async function writeReferenceTask(value: unknown, directory: string) {
  const task = validateReferenceTask(value);
  const inputs = task.cases.map((c) => c.input);
  const manifest = {
    schema_version: "ap3-reference-task-package/0.1.0",
    state: "complete",
    task_id: task.task_id,
    input_sha256: digest(inputs),
    task_sha256: digest(task),
  };
  await saveNew(
    directory,
    {
      "task.json": json(task),
      "inputs.jsonl": jsonl(inputs),
      "review-a.jsonl": jsonl(referenceReviewTemplate(task, task.reviewers[0])),
      "review-b.jsonl": jsonl(referenceReviewTemplate(task, task.reviewers[1])),
      "packet-a.json": json(referenceReviewerPacket(task, task.reviewers[0])),
      "packet-b.json": json(referenceReviewerPacket(task, task.reviewers[1])),
    },
    manifest,
  );
  return manifest;
}

export async function readReferenceTask(directory: string) {
  const task = validateReferenceTask(
    JSON.parse(await readFile(join(directory, "task.json"), "utf8")),
  );
  const inputs = await readReferenceJsonl(join(directory, "inputs.jsonl"));
  const manifest = JSON.parse(
    await readFile(join(directory, "manifest.json"), "utf8"),
  );
  const expected = {
    schema_version: "ap3-reference-task-package/0.1.0",
    state: "complete",
    task_id: task.task_id,
    input_sha256: digest(task.cases.map((c) => c.input)),
    task_sha256: digest(task),
  };
  if (
    digest(inputs) !== expected.input_sha256 ||
    digest(manifest) !== digest(expected)
  )
    throw new ReferenceReviewError("TASK_PACKAGE_MISMATCH");
  return task;
}

/** Publish a new, complete local reference package only after every case has
 * two agreeing reviews or a current third-reviewer adjudication. */
export async function exportReferenceReviews(
  taskValue: unknown,
  first: unknown[],
  second: unknown[],
  adjudications: unknown[],
  directory: string,
) {
  const task = validateReferenceTask(taskValue);
  const report = reconcileReferenceReviews(task, first, second, adjudications);
  if (!report.references)
    throw new ReferenceReviewError("UNRESOLVED_REFERENCE_CASES");
  const inputs = task.cases.map((c) => c.input);
  const manifest = {
    schema_version: "ap3-reference-export/0.1.0",
    state: "complete",
    task_id: task.task_id,
    report_id: report.report_id,
    task_sha256: digest(task),
    report_sha256: digest(report),
    input_sha256: digest(inputs),
    references_sha256: report.references_sha256,
    observation_count: inputs.length,
    created_at: new Date().toISOString(),
  };
  await saveNew(
    directory,
    {
      "task.json": json(task),
      "inputs.jsonl": jsonl(inputs),
      "references.jsonl": jsonl(report.references),
      "review-a.jsonl": jsonl(report.cases.map((c) => c.reviews[0])),
      "review-b.jsonl": jsonl(report.cases.map((c) => c.reviews[1])),
      "adjudications.jsonl": jsonl(
        report.cases.flatMap((c) => (c.adjudication ? [c.adjudication] : [])),
      ),
      "report.json": json(report),
    },
    manifest,
  );
  return manifest;
}
