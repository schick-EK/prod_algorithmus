import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AnnotationInput } from "../src/lib/annotation/contracts";
import {
  AI_EXPERIMENT_STRATEGIES,
  compareAiStrategies,
  prepareAiExperiment,
} from "../src/lib/annotation/ai-experiments";
import { reviewAiConflicts } from "../src/lib/annotation/conflict-review";
import type { AiResponse } from "../src/lib/annotation/controlled-ai";
import type { ReferenceAnnotation } from "../src/lib/annotation/evaluation";

const fixtures = readFileSync(
  join(import.meta.dirname, "fixtures/ap3/observations.jsonl"),
  "utf8",
)
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line) as AnnotationInput);
function compare(
  inputs: AnnotationInput[],
  select?: (strategy: string, id: string) => string | undefined,
  refs?: ReferenceAnnotation[],
) {
  const plan = prepareAiExperiment(inputs);
  const sets = Object.fromEntries(
    AI_EXPERIMENT_STRATEGIES.map((strategy) => [
      strategy,
      plan.strategies[strategy].map((request): AiResponse => {
        const classId = select?.(strategy, request.observation_id);
        return {
          observation_id: request.observation_id,
          input_sha256: request.input_sha256,
          request_sha256: request.request_sha256,
          prompt_version: request.prompt_version,
          model_id: "synthetic-replay/no-provider",
          scores: classId
            ? [
                {
                  class_id: classId,
                  raw_score: 0.7,
                  quote: request.memo.text!,
                  start: 0,
                  end: request.memo.text!.length,
                },
              ]
            : [],
        };
      }),
    ]),
  );
  return compareAiStrategies(
    inputs,
    refs ??
      inputs.map((input) => ({
        schema_version: "ap3-reference/0.1.0",
        observation_id: input.observation_id,
        source: "synthetic",
        split: "development",
        group_id: input.observation_id,
        reference: {
          kind: "class_set",
          class_ids: ["PS_WAITING"],
          accept_descendants: true,
        },
      })),
    sets,
  );
}

test("review identifies added disjoint support and counts observations rather than evidence pairs", () => {
  const comparison = compare([fixtures[1]], (strategy) =>
    strategy === "parallel" ? "PS_PRODUCTIVE" : undefined,
  );
  const review = reviewAiConflicts(comparison),
    c = review.cases[0];
  assert.equal(c.baseline.channel_conflict, false);
  const parallel = c.variants.find((v) => v.strategy === "parallel")!;
  assert.equal(parallel.channel_conflict, true);
  assert.ok(parallel.delta_from_rules.added_finding_ids.length > 1);
  const summary = review.by_reference_source.synthetic.strategies.parallel;
  assert.equal(summary.observations_with_conflict, 1);
  assert.equal(summary.conflict_observation_rate, 1);
  assert.equal(summary.observations_with_added_findings, 1);
  assert.equal(summary.observations_by_finding_code.DISJOINT_SUPPORT, 1);
  for (const finding of parallel.findings)
    for (const evidence of finding.evidence) {
      assert.deepEqual(
        evidence.contribution,
        comparison.variants.find((v) => v.strategy === "parallel")!
          .annotations[0].audit.source_evidence[evidence.source_evidence_index],
      );
      if (evidence.contribution.span) {
        const { start, end, text } = evidence.contribution.span;
        assert.equal(fixtures[1].memo.text!.slice(start, end), text);
      }
    }
  assert.equal(
    review.by_reference_source.human_reviewed.strategies.parallel
      .conflict_observation_rate,
    null,
  );
});

test("equivalent counterevidence findings retain all source links without duplicate finding counts", () => {
  const comparison = compare([fixtures[3]], () => "PS_WAIT_MATERIAL");
  const annotation = comparison.variants.find((v) => v.strategy === "parallel")!
    .annotations[0];
  const raw = annotation.audit.constraint_findings.filter(
    (f) =>
      f.code === "COUNTEREVIDENCE" && f.class_ids[0] === "PS_WAIT_MATERIAL",
  );
  assert.ok(raw.length >= 2);
  const review = reviewAiConflicts(comparison),
    parallel = review.cases[0].variants.find((v) => v.strategy === "parallel")!;
  const grouped = parallel.findings.filter(
    (f) =>
      f.code === "COUNTEREVIDENCE" && f.class_ids[0] === "PS_WAIT_MATERIAL",
  );
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].source_finding_indices.length, raw.length);
  assert.deepEqual(
    grouped[0].evidence_indices,
    [...new Set(raw.flatMap((f) => f.evidence_indices))].sort((a, b) => a - b),
  );
  assert.ok(
    parallel.delta_from_rules.retained_finding_ids.includes(
      grouped[0].finding_id,
    ),
  );
  assert.ok(
    !parallel.delta_from_rules.added_finding_ids.includes(
      grouped[0].finding_id,
    ),
  );
  assert.deepEqual(parallel.delta_from_rules.removed_finding_ids, []);
});

test("review distinguishes constraint source evidence from scoring and preserves fallback suggestions", () => {
  const comparison = compare([fixtures[2]]),
    review = reviewAiConflicts(comparison);
  const gated = review.cases[0].variants.find(
    (v) => v.strategy === "rule_gated",
  )!;
  const context = gated.findings.find(
    (f) => f.code === "MISSING_REQUIRED_CONTEXT",
  )!;
  assert.deepEqual(context.missing_context, ["process_step_id"]);
  assert.deepEqual(context.eligible_fallback_ids, [
    "PS_LOSS",
    "PS_UNKNOWN",
    "PS_WAITING",
  ]);
  assert.ok(context.evidence.length);
  assert.ok(context.evidence.every((e) => !e.used_for_scoring));
  assert.ok(
    gated.delta_from_rules.retained_finding_ids.includes(context.finding_id),
  );
  for (const variant of comparison.variants) {
    assert.equal(variant.annotations[0].resolved, null);
    assert.equal(variant.annotations[0].candidate_distribution, null);
  }
});

test("conflict review keeps synthetic/human and development/test partitions separate", () => {
  const synthetic = structuredClone(fixtures[1]),
    human = structuredClone(fixtures[1]);
  human.observation_id = "REVIEWED_1";
  human.provenance.source = "ap2_draft";
  human.memo.source_ids = ["HUMAN_MEMO"];
  const refs: ReferenceAnnotation[] = [synthetic, human].map((input) => ({
    schema_version: "ap3-reference/0.1.0",
    observation_id: input.observation_id,
    source: input === human ? "human_reviewed" : "synthetic",
    split: input === human ? "test" : "development",
    group_id: input.observation_id,
    reference: {
      kind: "class_set",
      class_ids: ["PS_WAITING"],
      accept_descendants: true,
    },
  }));
  const comparison = compare(
    [synthetic, human],
    (strategy, id) =>
      strategy === "parallel" && id === human.observation_id
        ? "PS_PRODUCTIVE"
        : undefined,
    refs,
  );
  const review = reviewAiConflicts(comparison);
  assert.equal(
    review.by_reference_source.synthetic.strategies.parallel
      .observations_with_conflict,
    0,
  );
  assert.equal(
    review.by_reference_source.human_reviewed.strategies.parallel
      .observations_with_conflict,
    1,
  );
  assert.equal(
    review.by_reference_source.human_reviewed.by_split.development.parallel
      .observations,
    0,
  );
  assert.equal(
    review.by_reference_source.human_reviewed.by_split.test.parallel
      .observations,
    1,
  );
  // This is a technical source-partition test, not a real human-reviewed corpus.
});

test("review is deterministic and independent of caller order without mutating annotations", () => {
  const first = compare([fixtures[2], fixtures[1]]),
    before = JSON.stringify(first);
  const review = reviewAiConflicts(first);
  assert.equal(JSON.stringify(first), before);
  assert.deepEqual(
    review,
    reviewAiConflicts(compare([fixtures[1], fixtures[2]])),
  );
});
