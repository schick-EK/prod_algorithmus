import { validateInput } from "./validation";
import { ontology } from "./ontology";
import {
  ReferenceAnnotation,
  validateReferenceDataset,
  validateReferences,
} from "./evaluation";
import { digest } from "./hash";

type ReferenceValue = ReferenceAnnotation["reference"];
export interface ReferencePartition {
  observation_id: string;
  group_id: string;
  split: "development" | "test";
}
export interface ReferenceReview {
  schema_version: "ap3-reference-review/0.1.0";
  task_id: string;
  observation_id: string;
  input_sha256: string;
  reviewer_id: string;
  reviewed_at: string | null;
  reference: ReferenceValue | null;
  rationale: string | null;
}
export interface ReferenceAdjudication {
  schema_version: "ap3-reference-adjudication/0.1.0";
  task_id: string;
  observation_id: string;
  input_sha256: string;
  review_pair_sha256: string;
  adjudicator_id: string;
  reviewed_at: string;
  reference: ReferenceValue;
  rationale: string;
}
export class ReferenceReviewError extends Error {
  constructor(public readonly code: string) {
    super(`AP3 reference review: ${code}`);
  }
}
function check(condition: unknown, code: string): asserts condition {
  if (!condition) throw new ReferenceReviewError(code);
}
function object(value: unknown): Record<string, unknown> {
  check(
    value && typeof value === "object" && !Array.isArray(value),
    "OBJECT_REQUIRED",
  );
  return value as Record<string, unknown>;
}
function exact(value: Record<string, unknown>, fields: string[]) {
  check(
    digest(Object.keys(value).sort()) === digest([...fields].sort()),
    "UNEXPECTED_FIELDS",
  );
}
function text(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value === value.trim()
  );
}
function timestamp(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    return false;
  const canonical = new Date(value).toISOString();
  return canonical === value || canonical.replace(".000Z", "Z") === value;
}
function normalizedReference(value: unknown): ReferenceValue {
  const checked = validateReferences([
    {
      schema_version: "ap3-reference/0.1.0",
      observation_id: "validation",
      source: "synthetic",
      group_id: "validation",
      split: "development",
      reference: value,
    },
  ])[0].reference;
  if (checked.kind === "class_set") checked.class_ids.sort();
  if (checked.kind === "expected_abstain") {
    check(
      new Set(checked.allowed_statuses).size ===
        checked.allowed_statuses.length,
      "DUPLICATE_ABSTAIN_STATUS",
    );
    checked.allowed_statuses.sort();
  }
  return checked;
}

/** Freeze inputs and partitions before collecting labels. No model or rule
 * predictions are generated, and synthetic inputs retain their source tag. */
export function prepareReferenceTask(
  values: unknown[],
  reviewerIds: string[],
  partitions?: unknown[],
) {
  check(
    reviewerIds.length === 2 &&
      reviewerIds.every(text) &&
      reviewerIds[0] !== reviewerIds[1],
    "TWO_DISTINCT_REVIEWERS_REQUIRED",
  );
  check(values.length, "EMPTY_TASK");
  const inputs = values
    .map((value) => {
      const parsed = validateInput(value, ontology.version);
      check(parsed.value, "INVALID_INPUT");
      return parsed.value;
    })
    .sort((a, b) =>
      a.observation_id < b.observation_id
        ? -1
        : a.observation_id > b.observation_id
          ? 1
          : 0,
    );
  check(
    new Set(inputs.map((i) => i.observation_id)).size === inputs.length,
    "DUPLICATE_INPUT",
  );
  const assignments = new Map<string, ReferencePartition>();
  for (const value of partitions ??
    inputs.map((input) => ({
      observation_id: input.observation_id,
      group_id: input.provenance.study_id,
      split: "development",
    }))) {
    const row = object(value);
    exact(row, ["observation_id", "group_id", "split"]);
    check(
      text(row.observation_id) &&
        text(row.group_id) &&
        (row.split === "development" || row.split === "test"),
      "INVALID_PARTITION",
    );
    check(!assignments.has(row.observation_id), "DUPLICATE_PARTITION");
    assignments.set(row.observation_id, row as unknown as ReferencePartition);
  }
  check(
    assignments.size === inputs.length &&
      inputs.every((i) => assignments.has(i.observation_id)),
    "PARTITION_COVERAGE",
  );
  const cases = inputs.map((input) => ({
    ...assignments.get(input.observation_id)!,
    source:
      input.provenance.source === "synthetic"
        ? ("synthetic" as const)
        : ("human_reviewed" as const),
    input_sha256: digest(input),
    input,
  }));
  // Use the same group/memo split and source checks as the evaluator, without
  // supplying predicted labels or creating empirical annotations.
  validateReferenceDataset(
    inputs,
    cases.map((c) => ({
      schema_version: "ap3-reference/0.1.0",
      observation_id: c.observation_id,
      source: c.source,
      group_id: c.group_id,
      split: c.split,
      reference: { kind: "out_of_scope" },
    })),
  );
  const payload = {
    schema_version: "ap3-reference-task/0.1.0",
    ontology: structuredClone(ontology),
    reviewers: [...reviewerIds],
    cases,
  };
  return { task_id: `REFTASK_${digest(payload).slice(0, 32)}`, ...payload };
}
export type ReferenceTask = ReturnType<typeof prepareReferenceTask>;

export function validateReferenceTask(value: unknown): ReferenceTask {
  const task = object(value);
  check(
    Array.isArray(task.cases) && Array.isArray(task.reviewers),
    "INVALID_TASK",
  );
  const cases = task.cases.map(object);
  const expected = prepareReferenceTask(
    cases.map((c) => c.input),
    task.reviewers as string[],
    cases.map((c) => ({
      observation_id: c.observation_id,
      group_id: c.group_id,
      split: c.split,
    })),
  );
  check(digest(task) === digest(expected), "STALE_OR_CHANGED_TASK");
  return expected;
}

export function referenceReviewTemplate(
  taskValue: unknown,
  reviewerId: string,
): ReferenceReview[] {
  const task = validateReferenceTask(taskValue);
  check(task.reviewers.includes(reviewerId), "UNASSIGNED_REVIEWER");
  return task.cases.map((c) => ({
    schema_version: "ap3-reference-review/0.1.0",
    task_id: task.task_id,
    observation_id: c.observation_id,
    input_sha256: c.input_sha256,
    reviewer_id: reviewerId,
    reviewed_at: null,
    reference: null,
    rationale: null,
  }));
}

/** Distribute this packet, not the manager task: legacy labels, observer hints,
 * predictions, partitions and the other review are excluded from this view. */
export function referenceReviewerPacket(
  taskValue: unknown,
  reviewerId: string,
) {
  const task = validateReferenceTask(taskValue);
  check(task.reviewers.includes(reviewerId), "UNASSIGNED_REVIEWER");
  return {
    schema_version: "ap3-reference-packet/0.1.0",
    task_id: task.task_id,
    reviewer_id: reviewerId,
    ontology: task.ontology,
    cases: task.cases.map((c) => ({
      observation_id: c.observation_id,
      input_sha256: c.input_sha256,
      observation: {
        observed_at: c.input.observed_at,
        structured_features: c.input.structured_features,
        missingness: c.input.missingness,
        memo: c.input.memo,
        context: c.input.context,
        observation_quality: c.input.observation_quality,
      },
    })),
  };
}

function reviewSet(task: ReferenceTask, values: unknown[]) {
  check(values.length === task.cases.length, "REVIEW_COVERAGE");
  const byId = new Map<string, ReferenceReview>();
  let reviewer: string | undefined;
  for (const value of values) {
    const row = object(value);
    exact(row, [
      "schema_version",
      "task_id",
      "observation_id",
      "input_sha256",
      "reviewer_id",
      "reviewed_at",
      "reference",
      "rationale",
    ]);
    check(typeof row.observation_id === "string", "INVALID_REVIEW_ID");
    const c = task.cases.find((c) => c.observation_id === row.observation_id);
    check(c && !byId.has(c.observation_id), "DUPLICATE_OR_FOREIGN_REVIEW");
    check(
      row.schema_version === "ap3-reference-review/0.1.0" &&
        row.task_id === task.task_id &&
        row.input_sha256 === c.input_sha256,
      "STALE_REVIEW_BINDING",
    );
    check(
      text(row.reviewer_id) &&
        task.reviewers.includes(row.reviewer_id) &&
        (!reviewer || row.reviewer_id === reviewer),
      "INVALID_REVIEWER_ASSIGNMENT",
    );
    reviewer = row.reviewer_id;
    if (row.reference === null)
      check(
        row.reviewed_at === null && row.rationale === null,
        "INVALID_PENDING_REVIEW",
      );
    else
      check(
        timestamp(row.reviewed_at) && text(row.rationale),
        "REVIEW_TIME_AND_RATIONALE_REQUIRED",
      );
    byId.set(c.observation_id, {
      ...row,
      reference:
        row.reference === null ? null : normalizedReference(row.reference),
    } as unknown as ReferenceReview);
  }
  return { reviewer: reviewer!, byId };
}

/** Exact agreement is descriptive; distinct IDs do not prove independent humans.
 * Every disagreement requires an explicit third-reviewer resolution. */
export function reconcileReferenceReviews(
  taskValue: unknown,
  firstValues: unknown[],
  secondValues: unknown[],
  adjudicationValues: unknown[] = [],
) {
  const task = validateReferenceTask(taskValue);
  const sets = [
    reviewSet(task, firstValues),
    reviewSet(task, secondValues),
  ].sort(
    (a, b) =>
      task.reviewers.indexOf(a.reviewer) - task.reviewers.indexOf(b.reviewer),
  );
  check(sets[0].reviewer !== sets[1].reviewer, "DISTINCT_REVIEWERS_REQUIRED");
  const adjudications = new Map<string, Record<string, unknown>>();
  for (const value of adjudicationValues) {
    const row = object(value);
    exact(row, [
      "schema_version",
      "task_id",
      "observation_id",
      "input_sha256",
      "review_pair_sha256",
      "adjudicator_id",
      "reviewed_at",
      "reference",
      "rationale",
    ]);
    check(
      typeof row.observation_id === "string" &&
        task.cases.some((c) => c.observation_id === row.observation_id) &&
        !adjudications.has(row.observation_id),
      "DUPLICATE_OR_FOREIGN_ADJUDICATION",
    );
    adjudications.set(row.observation_id, row);
  }
  const cases = task.cases.map((c) => {
    const reviews = sets.map((set) => set.byId.get(c.observation_id)!);
    const pairHash = digest(reviews);
    const both = reviews.every((r) => r.reference !== null);
    const agree =
      both && digest(reviews[0].reference) === digest(reviews[1].reference);
    const row = adjudications.get(c.observation_id);
    let adjudication: ReferenceAdjudication | null = null;
    if (row) {
      check(both && !agree, "ADJUDICATION_REQUIRES_DISAGREEMENT");
      check(
        row.schema_version === "ap3-reference-adjudication/0.1.0" &&
          row.task_id === task.task_id &&
          row.input_sha256 === c.input_sha256 &&
          row.review_pair_sha256 === pairHash,
        "STALE_ADJUDICATION_BINDING",
      );
      check(
        text(row.adjudicator_id) &&
          !task.reviewers.includes(row.adjudicator_id),
        "THIRD_REVIEWER_REQUIRED",
      );
      check(
        timestamp(row.reviewed_at) &&
          reviews.every(
            (r) =>
              Date.parse(row.reviewed_at as string) >=
              Date.parse(r.reviewed_at!),
          ) &&
          text(row.rationale),
        "ADJUDICATION_TIME_AND_RATIONALE_REQUIRED",
      );
      adjudication = {
        ...row,
        reference: normalizedReference(row.reference),
      } as unknown as ReferenceAdjudication;
    }
    const reference = agree
      ? reviews[0].reference
      : (adjudication?.reference ?? null);
    return {
      observation_id: c.observation_id,
      source: c.source,
      group_id: c.group_id,
      split: c.split,
      status: !both
        ? ("pending" as const)
        : agree
          ? ("agreed" as const)
          : adjudication
            ? ("adjudicated" as const)
            : ("disagreement" as const),
      review_pair_sha256: pairHash,
      reviews,
      adjudication,
      reference,
    };
  });
  function summarize(selected: typeof cases) {
    const paired = selected.filter((c) => c.status !== "pending").length;
    const agreed = selected.filter((c) => c.status === "agreed").length;
    return {
      observations: selected.length,
      paired_reviews: paired,
      exact_agreements: agreed,
      exact_agreement_rate: paired ? agreed / paired : null,
      pending: selected.filter((c) => c.status === "pending").length,
      unresolved_disagreements: selected.filter(
        (c) => c.status === "disagreement",
      ).length,
      adjudicated: selected.filter((c) => c.status === "adjudicated").length,
    };
  }
  const ready = cases.every((c) => c.reference !== null);
  const references = ready
    ? validateReferenceDataset(
        task.cases.map((c) => c.input),
        cases.map((c) => ({
          schema_version: "ap3-reference/0.1.0",
          observation_id: c.observation_id,
          source: c.source,
          group_id: c.group_id,
          split: c.split,
          reference: c.reference,
        })),
      )
    : null;
  const payload = {
    schema_version: "ap3-reference-reconciliation/0.1.0",
    task_id: task.task_id,
    state: ready ? ("ready" as const) : ("pending" as const),
    summary: summarize(cases),
    by_reference_source: Object.fromEntries(
      ["synthetic", "human_reviewed"].map((source) => {
        const selected = cases.filter((c) => c.source === source);
        return [
          source,
          {
            ...summarize(selected),
            by_split: Object.fromEntries(
              ["development", "test"].map((split) => [
                split,
                summarize(selected.filter((c) => c.split === split)),
              ]),
            ),
          },
        ];
      }),
    ),
    references_sha256: references ? digest(references) : null,
    references,
    cases,
  };
  return { report_id: `REFREV_${digest(payload).slice(0, 32)}`, ...payload };
}
