import { annotateBatch, JsonlRow } from "./batch";
import { AiStrategy, PIPELINE_VERSION, RULESET_VERSION } from "./contracts";
import { buildAiRequest, PROMPT_VERSION } from "./controlled-ai";
import { evaluateAnnotations } from "./evaluation";
import { digest } from "./hash";
import { annotate } from "./pipeline";
import { ontology } from "./ontology";

export const AI_EXPERIMENT_STRATEGIES = [
  "rule_gated",
  "parallel",
  "ai_only",
] as const;
type ExperimentStrategy = (typeof AI_EXPERIMENT_STRATEGIES)[number];

function rows(values: unknown[]): JsonlRow[] {
  return values.map((value, index) => ({ line: index + 1, value }));
}
function checkedInputs(values: unknown[]) {
  if (!values.length) throw new Error("At least one observation is required");
  const checked = annotateBatch(rows(values));
  if (checked.errors.length) throw new Error(checked.errors.join("\n"));
  return checked.results
    .map((r) => r.audit.input!)
    .sort((a, b) =>
      a.observation_id < b.observation_id
        ? -1
        : a.observation_id > b.observation_id
          ? 1
          : 0,
    );
}
const options = (aiStrategy: AiStrategy) => ({
  aiStrategy,
  observerHint: false,
});

/** A provider-neutral, content-bound set of requests. No model is called here. */
export function prepareAiExperiment(values: unknown[]) {
  const inputs = checkedInputs(values);
  const payload = {
    schema_version: "ap3-ai-plan/0.1.0",
    versions: {
      pipeline: PIPELINE_VERSION,
      ruleset: RULESET_VERSION,
      prompt: PROMPT_VERSION,
      ontology: ontology.version,
    },
    ontology_sha256: digest(ontology),
    input_sha256: digest(inputs),
    strategies: Object.fromEntries(
      AI_EXPERIMENT_STRATEGIES.map((strategy) => [
        strategy,
        inputs.map((input) => {
          const prepared = annotate(input, undefined, options(strategy));
          return buildAiRequest(input, prepared.audit.initial_candidate_ids);
        }),
      ]),
    ),
  };
  return { plan_id: `PLAN_${digest(payload).slice(0, 32)}`, ...payload };
}

/** Exactly one reply per observation/strategy; compare the same declared model.
 * Scores from rules and AI remain dependent evidence, not independent votes. */
export function compareAiStrategies(
  values: unknown[],
  referenceValues: unknown[],
  responseValues: unknown,
) {
  const inputs = checkedInputs(values);
  if (
    !responseValues ||
    typeof responseValues !== "object" ||
    Array.isArray(responseValues)
  )
    throw new Error(
      "Expected a response object with rule_gated, parallel and ai_only arrays",
    );
  const responses = responseValues as Record<string, unknown>;
  if (
    Object.keys(responses).length !== AI_EXPERIMENT_STRATEGIES.length ||
    Object.keys(responses).some(
      (key) => !AI_EXPERIMENT_STRATEGIES.includes(key as ExperimentStrategy),
    )
  )
    throw new Error(
      "Exactly the three experimental response sets are required",
    );
  const baseline = inputs.map((input) =>
    annotate(input, undefined, { observerHint: false }),
  );
  const models = new Set<string>();
  const variants = AI_EXPERIMENT_STRATEGIES.map((strategy) => {
    const responseSet = responses[strategy];
    if (!Array.isArray(responseSet))
      throw new Error(`Missing response array: ${strategy}`);
    const batch = annotateBatch(
      rows(inputs),
      rows(responseSet),
      options(strategy),
    );
    if (batch.errors.length)
      throw new Error(`${strategy}: ${batch.errors.join("\n")}`);
    for (const result of batch.results) {
      if (!result.audit.ai_response_valid)
        throw new Error(`${strategy}: verified AI response required`);
      models.add((result.audit.ai_response as { model_id: string }).model_id);
    }
    return {
      strategy,
      evaluation: evaluateAnnotations(batch.results, referenceValues),
      annotations: batch.results,
    };
  });
  if (models.size !== 1)
    throw new Error(
      "Controlled comparison requires one identical declared model_id across strategies and observations",
    );
  const payload = {
    schema_version: "ap3-ai-comparison/0.1.0",
    plan_id: prepareAiExperiment(inputs).plan_id,
    model_id: [...models][0],
    baseline: {
      strategy: "rules_only",
      evaluation: evaluateAnnotations(baseline, referenceValues),
      annotations: baseline,
    },
    variants,
    paired: inputs.map((input, index) => ({
      observation_id: input.observation_id,
      statuses: {
        rules_only: baseline[index].decision.status,
        ...Object.fromEntries(
          variants.map((v) => [
            v.strategy,
            v.annotations[index].decision.status,
          ]),
        ),
      },
      constraint_findings: Object.fromEntries(
        variants.map((v) => [
          v.strategy,
          v.annotations[index].audit.constraint_findings.length,
        ]),
      ),
    })),
  };
  return { report_id: `AICMP_${digest(payload).slice(0, 32)}`, ...payload };
}
