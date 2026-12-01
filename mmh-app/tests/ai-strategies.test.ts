import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { parseJsonl } from "../src/lib/annotation/batch";
import { AnnotationInput, AiStrategy } from "../src/lib/annotation/contracts";
import { inspectConstraints } from "../src/lib/annotation/constraints";
import { annotate } from "../src/lib/annotation/pipeline";
import {
  buildAiRequest,
  AiResponse,
} from "../src/lib/annotation/controlled-ai";
import {
  AI_EXPERIMENT_STRATEGIES,
  prepareAiExperiment,
  compareAiStrategies,
} from "../src/lib/annotation/ai-experiments";
import { ontology, validateOntology } from "../src/lib/annotation/ontology";

const inputPath = join(import.meta.dirname, "fixtures/ap3/observations.jsonl");
const referencePath = join(
  import.meta.dirname,
  "fixtures/ap3/references.jsonl",
);
const inputs = parseJsonl(readFileSync(inputPath, "utf8")).rows.map(
  (r) => r.value as AnnotationInput,
);
const references = parseJsonl(readFileSync(referencePath, "utf8")).rows.map(
  (r) => r.value,
);
function reply(
  input: AnnotationInput,
  strategy: AiStrategy,
  classId?: string,
): AiResponse {
  const prepared = annotate(input, undefined, {
    aiStrategy: strategy,
    observerHint: false,
  });
  const request = buildAiRequest(input, prepared.audit.initial_candidate_ids);
  const quote = "Material fehlt";
  const start = input.memo.text?.indexOf(quote) ?? -1;
  return {
    observation_id: input.observation_id,
    input_sha256: request.input_sha256,
    request_sha256: request.request_sha256,
    prompt_version: request.prompt_version,
    model_id: "synthetic-replay/no-model-call",
    scores: classId
      ? [
          {
            class_id: classId,
            raw_score: 0.7,
            quote,
            start,
            end: start + quote.length,
          },
        ]
      : [],
  };
}
function responseSets() {
  return Object.fromEntries(
    AI_EXPERIMENT_STRATEGIES.map((strategy) => [
      strategy,
      inputs.map((input) => reply(input, strategy)),
    ]),
  ) as Record<(typeof AI_EXPERIMENT_STRATEGIES)[number], AiResponse[]>;
}

test("missing fine context produces an auditable fallback path, never a resolved class", () => {
  const input = structuredClone(inputs[1]);
  delete input.context.process_step_id;
  const result = annotate(input);
  const finding = result.audit.constraint_findings.find(
    (f) => f.code === "MISSING_REQUIRED_CONTEXT",
  )!;
  assert.deepEqual(finding.class_ids, ["PS_WAIT_MATERIAL"]);
  assert.deepEqual(finding.missing_context, ["process_step_id"]);
  assert.deepEqual(finding.eligible_fallback_ids, [
    "PS_WAITING",
    "PS_LOSS",
    "PS_UNKNOWN",
  ]);
  assert.ok(
    finding.evidence_indices.every(
      (index) =>
        result.audit.source_evidence[index].class_id === "PS_WAIT_MATERIAL",
    ),
  );
  assert.equal(result.resolved, null);
  input.context.process_step_id = "ASSEMBLY";
  assert.ok(
    !annotate(input).audit.constraint_findings.some(
      (f) => f.code === "MISSING_REQUIRED_CONTEXT",
    ),
  );
});

test("opposing sources remain inspectable even when their net score is zero", () => {
  const evidence = [
    {
      class_id: "PS_WAIT_MATERIAL",
      channel: "E1_STRUCTURED" as const,
      rule_id: "test",
      score: 0.7,
      source: "structured_features",
    },
    {
      class_id: "PS_WAIT_MATERIAL",
      channel: "E2_MEMO" as const,
      rule_id: "test",
      score: -0.7,
      source: "memo.text",
    },
  ];
  const findings = inspectConstraints(inputs[1], evidence, [
    "PS_WAIT_MATERIAL",
    "PS_WAITING",
    "PS_LOSS",
    "PS_UNKNOWN",
  ]);
  assert.equal(
    evidence.reduce((sum, e) => sum + e.score, 0),
    0,
  );
  assert.deepEqual(
    findings.find((f) => f.code === "COUNTEREVIDENCE")?.evidence_indices,
    [0, 1],
  );
});

test("rule-gated AI scores exclude rule votes but preserve source evidence", () => {
  const result = annotate(
    inputs[1],
    reply(inputs[1], "rule_gated", "PS_WAIT_MATERIAL"),
    { aiStrategy: "rule_gated", observerHint: false },
  );
  assert.equal(result.decision.status, "ABSTAIN_UNCALIBRATED");
  assert.ok(result.audit.evidence.every((e) => e.channel === "AI_MEMO"));
  assert.ok(
    result.audit.source_evidence.some((e) => e.channel === "E1_STRUCTURED"),
  );
  assert.ok(
    result.candidates.some(
      (c) => c.class_id === "PS_WAITING" && c.raw_score === 0,
    ),
  );
  assert.equal(result.candidate_distribution, null);
  assert.equal(
    result.audit.ai_request!.request_sha256,
    (result.audit.ai_response as AiResponse).request_sha256,
  );
  assert.ok(!result.audit.ai_request!.candidate_ids.includes("PS_UNKNOWN"));
});

test("candidate spaces distinguish rule gating from ontology-wide scoring", () => {
  const gated = annotate(inputs[1], undefined, { aiStrategy: "rule_gated" });
  const wide = annotate(inputs[1], undefined, { aiStrategy: "parallel" });
  assert.ok(gated.candidates.length < wide.candidates.length);
  assert.equal(wide.candidates.length, ontology.classes.length);
  assert.deepEqual(gated.audit.evidence, []);
  assert.equal(gated.audit.ai_response_valid, null);
  assert.equal(gated.decision.status, "ABSTAIN_INSUFFICIENT_EVIDENCE");
});

test("foreign gated classes fail validation; wide disjoint support is retained as a conflict", () => {
  const invalid = annotate(
    inputs[1],
    reply(inputs[1], "rule_gated", "PS_PRODUCTIVE"),
    { aiStrategy: "rule_gated" },
  );
  assert.equal(invalid.decision.status, "INVALID_INPUT");
  const wide = annotate(
    inputs[1],
    reply(inputs[1], "parallel", "PS_PRODUCTIVE"),
    { aiStrategy: "parallel" },
  );
  assert.equal(wide.decision.status, "ABSTAIN_CONFLICTING_EVIDENCE");
  const finding = wide.audit.constraint_findings.find(
    (f) => f.code === "DISJOINT_SUPPORT",
  )!;
  assert.ok(finding.class_ids.includes("PS_PRODUCTIVE"));
  assert.ok(
    finding.evidence_indices.some(
      (i) => wide.audit.source_evidence[i].channel === "AI_MEMO",
    ),
  );
  assert.ok(wide.audit.source_evidence.every((e) => Number.isFinite(e.score)));
});

test("parallel memo scoring does not double-count rules and AI on the same text", () => {
  const result = annotate(
    inputs[1],
    reply(inputs[1], "parallel", "PS_WAIT_MATERIAL"),
    { aiStrategy: "parallel" },
  );
  assert.equal(
    result.candidates.find((c) => c.class_id === "PS_WAIT_MATERIAL")!.raw_score,
    0.7,
  );
  assert.ok(
    result.audit.source_evidence.filter(
      (e) => e.class_id === "PS_WAIT_MATERIAL",
    ).length >= 2,
  );
});

test("AI-memo baseline scores remain constrained by contradictory raw observations", () => {
  const result = annotate(
    inputs[1],
    reply(inputs[1], "ai_only", "PS_PRODUCTIVE"),
    { aiStrategy: "ai_only" },
  );
  assert.ok(result.audit.evidence.every((e) => e.channel === "AI_MEMO"));
  assert.equal(result.decision.status, "ABSTAIN_CONFLICTING_EVIDENCE");
  assert.equal(result.resolved, null);
});

test("a valid gated response cannot be replayed against a different request", () => {
  assert.equal(
    annotate(inputs[1], reply(inputs[1], "rule_gated"), {
      aiStrategy: "parallel",
    }).decision.status,
    "INVALID_INPUT",
  );
  assert.throws(() =>
    annotate(inputs[1], undefined, {
      mode: "memo_only",
      aiStrategy: "parallel",
    }),
  );
});

test("same model request can be reused with different scoring strategies, identities differ", () => {
  const response = reply(inputs[1], "parallel", "PS_WAIT_MATERIAL");
  const parallel = annotate(inputs[1], response, { aiStrategy: "parallel" });
  const alone = annotate(inputs[1], response, { aiStrategy: "ai_only" });
  assert.equal(alone.audit.ai_response_valid, true);
  assert.notEqual(alone.annotation_id, parallel.annotation_id);
  assert.equal(parallel.audit.input_sha256, alone.audit.input_sha256);
});

test("plans and paired AI experiments are complete and independent of file order", () => {
  const original = structuredClone(inputs);
  const plan = prepareAiExperiment(inputs);
  assert.deepEqual(prepareAiExperiment([...inputs].reverse()), plan);
  const responses = responseSets();
  const comparison = compareAiStrategies(inputs, references, responses);
  assert.equal(comparison.variants.length, 3);
  assert.equal(comparison.baseline.strategy, "rules_only");
  assert.equal(comparison.plan_id, plan.plan_id);
  assert.deepEqual(
    compareAiStrategies(
      [...inputs].reverse(),
      [...references].reverse(),
      Object.fromEntries(
        Object.entries(responses).map(([key, set]) => [
          key,
          [...set].reverse(),
        ]),
      ),
    ),
    comparison,
  );
  assert.deepEqual(inputs, original);
});

test("missing, duplicated, stale, mixed-model, or wrongly keyed experiments fail closed", () => {
  for (const mutate of [
    (sets: ReturnType<typeof responseSets>) => {
      sets.parallel.pop();
    },
    (sets: ReturnType<typeof responseSets>) => {
      sets.parallel.push(sets.parallel[0]);
    },
    (sets: ReturnType<typeof responseSets>) => {
      sets.ai_only[0].model_id = "another-model";
    },
    (sets: ReturnType<typeof responseSets>) => {
      sets.rule_gated[0].request_sha256 = "stale";
    },
  ]) {
    const sets = responseSets();
    mutate(sets);
    assert.throws(() => compareAiStrategies(inputs, references, sets));
  }
  assert.throws(() =>
    compareAiStrategies(inputs, references, { ...responseSets(), extra: [] }),
  );
  assert.throws(() =>
    compareAiStrategies(inputs, references.slice(1), responseSets()),
  );
  assert.throws(() => prepareAiExperiment([]));
  assert.throws(() => prepareAiExperiment([...inputs, inputs[0]]));
});

test("ontology loading rejects skipped or foreign fallback levels", () => {
  for (const target of ["PS_UNKNOWN", "PS_PRODUCTIVE"]) {
    const classes = structuredClone(ontology.classes);
    const fine = classes.find((c) => c.id === "PS_WAIT_MATERIAL")!;
    fine.fallback_to = target;
    assert.throws(() => validateOntology(classes));
    fine.parent = target;
    assert.throws(() => validateOntology(classes));
  }
});

test("CLI plan and comparison perform no external calls and reject incomplete replay", () => {
  const run = (args: string[]) =>
    spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/ai-experiment.ts", ...args],
      { encoding: "utf8" },
    );
  const prepared = run(["plan", inputPath]);
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(JSON.parse(prepared.stdout).schema_version, "ap3-ai-plan/0.1.0");
  const directory = mkdtempSync(join(tmpdir(), "ap3-ai-"));
  try {
    const file = join(directory, "responses.json");
    writeFileSync(file, JSON.stringify(responseSets()));
    const result = run(["compare", inputPath, referencePath, file]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).variants.length, 3);
    writeFileSync(file, "{}");
    const bad = run(["compare", inputPath, referencePath, file]);
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, "");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
