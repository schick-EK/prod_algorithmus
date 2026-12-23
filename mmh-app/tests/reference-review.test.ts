import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AnnotationInput } from "../src/lib/annotation/contracts";
import {
  prepareReferenceTask,
  reconcileReferenceReviews,
  referenceReviewerPacket,
  referenceReviewTemplate,
  validateReferenceTask,
  ReferenceAdjudication,
  ReferenceReview,
  ReferenceTask,
} from "../src/lib/annotation/reference-review";
import { annotate } from "../src/lib/annotation/pipeline";
import { evaluateAnnotations } from "../src/lib/annotation/evaluation";

const fixtures = readFileSync(
  join(import.meta.dirname, "fixtures/ap3/observations.jsonl"),
  "utf8",
)
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line) as AnnotationInput);
const label = {
  kind: "class_set",
  class_ids: ["PS_WAIT_MATERIAL"],
  accept_descendants: false,
} as const;
function task(inputs: AnnotationInput[] = [fixtures[1]]) {
  return prepareReferenceTask(inputs, ["reviewer-a", "reviewer-b"]);
}
function completed(
  t: ReferenceTask,
  reviewer = t.reviewers[0],
): ReferenceReview[] {
  return referenceReviewTemplate(t, reviewer).map((row) => ({
    ...row,
    reference: structuredClone({ ...label, class_ids: [...label.class_ids] }),
    rationale: "Technischer Testfall; Materialmangel im Memo.",
    reviewed_at: "2026-12-23T09:00:00Z",
  }));
}
function disagreement() {
  const t = task(),
    a = completed(t),
    b = completed(t, t.reviewers[1]);
  b[0].reference = {
    kind: "expected_abstain",
    allowed_statuses: ["ABSTAIN_INSUFFICIENT_EVIDENCE"],
  };
  return { t, a, b };
}
function adjudication(
  t: ReferenceTask,
  a: ReferenceReview[],
  b: ReferenceReview[],
): ReferenceAdjudication {
  const c = reconcileReferenceReviews(t, a, b).cases[0];
  return {
    schema_version: "ap3-reference-adjudication/0.1.0",
    task_id: t.task_id,
    observation_id: c.observation_id,
    input_sha256: t.cases[0].input_sha256,
    review_pair_sha256: c.review_pair_sha256,
    adjudicator_id: "third-reviewer",
    reviewed_at: "2026-12-23T10:00:00Z",
    reference: {
      kind: "class_set",
      class_ids: ["PS_WAITING"],
      accept_descendants: true,
    },
    rationale:
      "Technischer Test: gröbere Referenz nach Prüfung beider Begründungen.",
  };
}

test("reference task is deterministic, freezes inputs, and defaults whole studies to development", () => {
  const values = structuredClone([fixtures[2], fixtures[1]]),
    t = task(values);
  assert.deepEqual(t, task([...values].reverse()));
  assert.ok(
    t.cases.every(
      (c) =>
        c.group_id === fixtures[1].provenance.study_id &&
        c.split === "development" &&
        c.source === "synthetic",
    ),
  );
  values[0].memo.text = "Changed after preparing";
  assert.notEqual(t.cases[1].input.memo.text, values[0].memo.text);
  assert.deepEqual(validateReferenceTask(t), t);
  assert.throws(() => task([]));
  assert.throws(() => task([fixtures[1], fixtures[1]]));
});

test("reviewer packet hides prior labels, observer hints, provenance and split assignment", () => {
  const input = structuredClone(fixtures[1]);
  input.observer_hint = { candidate_class_id: "PS_WAIT_INFORMATION" };
  input.provenance.legacy_activity = {
    id: "SECRET_OLD_LABEL",
    label: "SECRET_CLASS_HINT",
    gruppe: "VS",
  };
  const t = task([input]),
    packet = referenceReviewerPacket(t, t.reviewers[0]);
  const serialized = JSON.stringify(packet);
  for (const hidden of [
    "observer_hint",
    "legacy_activity",
    "SECRET_OLD_LABEL",
    "SECRET_CLASS_HINT",
    "source_evidence",
    "raw_score",
    "group_id",
    "split",
    "reviewer-b",
  ])
    assert.ok(!serialized.includes(hidden), hidden);
  assert.equal(packet.cases[0].observation.memo.text, input.memo.text);
  assert.equal(packet.ontology.classes.length, 19);
  assert.equal(packet.cases[0].input_sha256, t.cases[0].input_sha256);
  assert.throws(() => referenceReviewerPacket(t, "unassigned"));
});

test("blank templates remain pending without fabricated labels, dates or agreement rates", () => {
  const t = task(),
    a = referenceReviewTemplate(t, t.reviewers[0]),
    b = referenceReviewTemplate(t, t.reviewers[1]);
  const report = reconcileReferenceReviews(t, a, b);
  assert.equal(report.state, "pending");
  assert.equal(report.references, null);
  assert.equal(report.references_sha256, null);
  assert.equal(report.summary.pending, 1);
  assert.equal(report.summary.paired_reviews, 0);
  assert.equal(report.summary.exact_agreement_rate, null);
  assert.equal(a[0].reviewed_at, null);
});

test("two agreeing reviews produce compatible references and preserve synthetic source", () => {
  const t = task(),
    report = reconcileReferenceReviews(
      t,
      completed(t),
      completed(t, t.reviewers[1]),
    );
  assert.equal(report.state, "ready");
  assert.equal(report.summary.exact_agreement_rate, 1);
  assert.equal(report.references![0].source, "synthetic");
  assert.equal(
    evaluateAnnotations(
      t.cases.map((c) => annotate(c.input)),
      report.references!,
    ).cases.length,
    1,
  );
  assert.equal(report.by_reference_source.human_reviewed.observations, 0);
  assert.equal(
    report.by_reference_source.human_reviewed.exact_agreement_rate,
    null,
  );
});

test("shared dataset validation cannot detach an evaluation result from its captured observation", () => {
  const t = task(),
    report = reconcileReferenceReviews(
      t,
      completed(t),
      completed(t, t.reviewers[1]),
    );
  const result = annotate(t.cases[0].input);
  result.observation_id = "FOREIGN_RESULT";
  assert.throws(
    () => evaluateAnnotations([result], report.references!),
    /matching versions/,
  );
});

test("class-set and abstain-set order is immaterial, while parent semantics remain explicit", () => {
  const t = task(),
    a = completed(t),
    b = completed(t, t.reviewers[1]);
  a[0].reference = {
    kind: "class_set",
    class_ids: ["PS_WAIT_MATERIAL", "PS_WAIT_INFORMATION"],
    accept_descendants: false,
  };
  b[0].reference = {
    kind: "class_set",
    class_ids: ["PS_WAIT_INFORMATION", "PS_WAIT_MATERIAL"],
    accept_descendants: false,
  };
  assert.equal(reconcileReferenceReviews(t, a, b).state, "ready");
  b[0].reference.accept_descendants = true;
  assert.equal(reconcileReferenceReviews(t, a, b).state, "pending");
  a[0].reference = {
    kind: "expected_abstain",
    allowed_statuses: [
      "ABSTAIN_INSUFFICIENT_EVIDENCE",
      "ABSTAIN_MISSING_REQUIRED_CONTEXT",
    ],
  };
  b[0].reference = {
    kind: "expected_abstain",
    allowed_statuses: [...a[0].reference.allowed_statuses].reverse(),
  };
  assert.equal(reconcileReferenceReviews(t, a, b).state, "ready");
  a[0].reference = b[0].reference = { kind: "out_of_scope" };
  assert.equal(
    reconcileReferenceReviews(t, a, b).references![0].reference.kind,
    "out_of_scope",
  );
});

test("disagreement remains unresolved, including compatible parent and child labels", () => {
  const { t, a, b } = disagreement();
  b[0].reference = {
    kind: "class_set",
    class_ids: ["PS_WAITING"],
    accept_descendants: true,
  };
  const report = reconcileReferenceReviews(t, a, b);
  assert.equal(report.state, "pending");
  assert.equal(report.summary.unresolved_disagreements, 1);
  assert.equal(report.summary.exact_agreement_rate, 0);
  assert.equal(report.references, null);
});

test("third reviewer adjudicates without rewriting the original disagreement or agreement rate", () => {
  const { t, a, b } = disagreement(),
    decision = adjudication(t, a, b);
  const report = reconcileReferenceReviews(t, a, b, [decision]);
  assert.equal(report.state, "ready");
  assert.equal(report.summary.adjudicated, 1);
  assert.equal(report.summary.exact_agreement_rate, 0);
  assert.deepEqual(
    report.cases[0].reviews.map((r) => r.reference),
    [a[0].reference, b[0].reference],
  );
  assert.deepEqual(report.references![0].reference, decision.reference);
  assert.equal(report.cases[0].adjudication!.rationale, decision.rationale);
});

test("changed review decisions, rationale or time invalidate an earlier adjudication", () => {
  const { t, a, b } = disagreement(),
    decision = adjudication(t, a, b);
  for (const change of [
    (r: ReferenceReview) => {
      r.rationale = "New reasoning";
    },
    (r: ReferenceReview) => {
      r.reviewed_at = "2026-12-23T09:30:00Z";
    },
    (r: ReferenceReview) => {
      r.reference = { kind: "out_of_scope" };
    },
  ]) {
    const changed = structuredClone(a);
    change(changed[0]);
    assert.throws(
      () => reconcileReferenceReviews(t, changed, b, [decision]),
      /STALE_ADJUDICATION/,
    );
  }
});

test("adjudication requires a distinct third ID, current bindings, chronology and rationale", () => {
  const { t, a, b } = disagreement(),
    decision = adjudication(t, a, b);
  for (const change of [
    { adjudicator_id: t.reviewers[0] },
    { task_id: "foreign" },
    { input_sha256: "foreign" },
    { review_pair_sha256: "foreign" },
    { reviewed_at: "2026-12-23T08:00:00Z" },
    { reviewed_at: "2026-02-30T10:00:00Z" },
    { rationale: "" },
    {
      reference: {
        kind: "class_set",
        class_ids: ["INVENTED"],
        accept_descendants: false,
      },
    },
  ])
    assert.throws(() =>
      reconcileReferenceReviews(t, a, b, [{ ...decision, ...change }]),
    );
  assert.throws(() => reconcileReferenceReviews(t, a, b, [decision, decision]));
  assert.throws(() =>
    reconcileReferenceReviews(t, a, b, [
      { ...decision, observation_id: "foreign" },
    ]),
  );
  assert.throws(
    () =>
      reconcileReferenceReviews(t, a, completed(t, t.reviewers[1]), [decision]),
    /REQUIRES_DISAGREEMENT/,
  );
  assert.throws(
    () =>
      reconcileReferenceReviews(
        t,
        a,
        referenceReviewTemplate(t, t.reviewers[1]),
        [decision],
      ),
    /REQUIRES_DISAGREEMENT/,
  );
});

test("missing, duplicate, foreign, mixed-reviewer and stale review rows fail closed", () => {
  const t = task([fixtures[1], fixtures[2]]),
    a = completed(t),
    b = completed(t, t.reviewers[1]);
  const badSets = [
    a.slice(1),
    [a[0], a[0]],
    [{ ...a[0], observation_id: "foreign" }, a[1]],
    [{ ...a[0], reviewer_id: t.reviewers[1] }, a[1]],
    [{ ...a[0], input_sha256: "old" }, a[1]],
    [{ ...a[0], task_id: "old" }, a[1]],
    [{ ...a[0], reviewer_id: "third" }, a[1]],
  ];
  for (const bad of badSets)
    assert.throws(() => reconcileReferenceReviews(t, bad, b));
  assert.throws(() => reconcileReferenceReviews(t, a, a), /DISTINCT_REVIEWERS/);
  assert.throws(() => prepareReferenceTask([fixtures[1]], ["same", "same"]));
  assert.throws(() => prepareReferenceTask([fixtures[1]], [" a", "b"]));
});

test("reference decisions reject invalid classes, extra fields, duplicate statuses and incomplete provenance", () => {
  const t = task(),
    a = completed(t),
    b = completed(t, t.reviewers[1]);
  for (const patch of [
    {
      reference: {
        kind: "class_set",
        class_ids: ["INVENTED"],
        accept_descendants: false,
      },
    },
    {
      reference: {
        kind: "class_set",
        class_ids: [],
        accept_descendants: false,
      },
    },
    {
      reference: {
        kind: "expected_abstain",
        allowed_statuses: ["ABSTAIN_UNCALIBRATED", "ABSTAIN_UNCALIBRATED"],
      },
    },
    { reference: { kind: "out_of_scope", extra: "not allowed" } },
    { source: "human_reviewed" },
    { rationale: null },
    { reviewed_at: null },
    { reviewed_at: "2026-12-23" },
    { reference: null },
  ])
    assert.throws(() =>
      reconcileReferenceReviews(t, [{ ...a[0], ...patch }], b),
    );
});

test("task changes to inputs, partitions, reviewers, ontology or source cannot reuse old review bindings", () => {
  const original = task();
  for (const mutate of [
    (t: ReferenceTask) => {
      t.cases[0].input.memo.text = "changed";
    },
    (t: ReferenceTask) => {
      t.cases[0].split = "test";
    },
    (t: ReferenceTask) => {
      t.reviewers[0] = "other";
    },
    (t: ReferenceTask) => {
      t.ontology.classes[0].definition = "changed";
    },
    (t: ReferenceTask) => {
      t.cases[0].source = "human_reviewed";
    },
  ]) {
    const changed = structuredClone(original);
    mutate(changed);
    assert.throws(() =>
      reconcileReferenceReviews(
        changed,
        completed(original),
        completed(original, original.reviewers[1]),
      ),
    );
  }
});

test("partition validation rejects group leakage, shared memo leakage and incomplete assignments", () => {
  const inputs = structuredClone([fixtures[1], fixtures[2]]);
  const partitions = inputs.map((input, i) => ({
    observation_id: input.observation_id,
    group_id: `G${i}`,
    split: i ? "test" : "development",
  }));
  assert.throws(
    () => prepareReferenceTask(inputs, ["a", "b"], partitions.slice(1)),
    /COVERAGE/,
  );
  assert.throws(
    () =>
      prepareReferenceTask(inputs, ["a", "b"], [partitions[0], partitions[0]]),
    /DUPLICATE_PARTITION/,
  );
  assert.throws(
    () =>
      prepareReferenceTask(
        inputs,
        ["a", "b"],
        partitions.map((p) => ({ ...p, group_id: "same" })),
      ),
    /leakage/,
  );
  inputs[1].memo.source_ids = [...inputs[0].memo.source_ids];
  assert.throws(
    () => prepareReferenceTask(inputs, ["a", "b"], partitions),
    /crosses/,
  );
  inputs[1].provenance.study_id = "other-study";
  assert.doesNotThrow(() =>
    prepareReferenceTask(inputs, ["a", "b"], partitions),
  );
});

test("source and split statistics stay separate and do not count pending cases as paired reviews", () => {
  const inputs = structuredClone([fixtures[1], fixtures[2], fixtures[3]]);
  inputs[2].provenance.source = "ap2_draft"; // Technical source-tag test, no actual human corpus.
  const t = prepareReferenceTask(
    inputs,
    ["a", "b"],
    inputs.map((input, i) => ({
      observation_id: input.observation_id,
      group_id: `G${i}`,
      split: i === 2 ? "test" : "development",
    })),
  );
  const a = completed(t),
    b = completed(t, t.reviewers[1]);
  a[0].reference = null;
  a[0].rationale = null;
  a[0].reviewed_at = null;
  b[2].reference = { kind: "out_of_scope" };
  const report = reconcileReferenceReviews(t, a, b);
  assert.equal(report.summary.paired_reviews, 2);
  assert.equal(report.summary.exact_agreement_rate, 0.5);
  assert.equal(report.by_reference_source.synthetic.paired_reviews, 1);
  assert.equal(report.by_reference_source.synthetic.exact_agreement_rate, 1);
  assert.equal(
    report.by_reference_source.human_reviewed.by_split.test
      .unresolved_disagreements,
    1,
  );
  assert.equal(
    report.by_reference_source.human_reviewed.by_split.development
      .exact_agreement_rate,
    null,
  );
  assert.equal(report.references, null);
});

test("report identity is independent of row/file order and inputs remain unchanged", () => {
  const t = task([fixtures[1], fixtures[2]]),
    a = completed(t),
    b = completed(t, t.reviewers[1]);
  const before = JSON.stringify({ t, a, b }),
    first = reconcileReferenceReviews(t, a, b);
  assert.deepEqual(
    first,
    reconcileReferenceReviews(t, [...b].reverse(), [...a].reverse()),
  );
  assert.equal(JSON.stringify({ t, a, b }), before);
});
