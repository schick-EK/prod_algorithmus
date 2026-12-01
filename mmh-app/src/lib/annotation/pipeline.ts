import {
  AnnotationResult,
  AnnotationOptions,
  DecisionStatus,
  EvidenceContribution,
  INPUT_SCHEMA_VERSION,
  PIPELINE_VERSION,
  RESULT_SCHEMA_VERSION,
  RULESET_VERSION,
} from "./contracts";
import {
  buildAiRequest,
  validateAiResponse,
  PROMPT_VERSION,
} from "./controlled-ai";
import { inspectConstraints, missingContext } from "./constraints";
import { digest } from "./hash";
import { classesById, generateCandidates, ontology } from "./ontology";
import { evaluateRules } from "./rules";
import { validateInput } from "./validation";

function rawScore(evidence: EvidenceContribution[]): number {
  // Rules and AI interpreting the same memo are dependent sources, not two votes.
  const groups = ["E1_STRUCTURED", "MEMO", "E4_OBSERVER_HINT"];
  return Number(
    groups
      .reduce((sum, group) => {
        const values = evidence
          .filter(
            (e) =>
              (e.channel === "E2_MEMO" || e.channel === "AI_MEMO"
                ? "MEMO"
                : e.channel) === group,
          )
          .map((e) => e.score);
        return sum + Math.max(0, ...values) + Math.min(0, ...values);
      }, 0)
      .toFixed(6),
  );
}

export function annotate(
  input: unknown,
  aiResponse?: unknown,
  options: AnnotationOptions = {},
): AnnotationResult {
  const mode = options.mode ?? "combined";
  if (!["combined", "observation_only", "memo_only"].includes(mode))
    throw new Error("Unsupported evidence mode");
  const strategy = options.aiStrategy ?? "hybrid";
  if (!["hybrid", "rule_gated", "parallel", "ai_only"].includes(strategy))
    throw new Error("Unsupported AI strategy");
  if (mode !== "combined" && strategy !== "hybrid")
    throw new Error("AI strategies require combined evidence mode");
  const configuration = {
    mode,
    observer_hint: mode === "combined" && (options.observerHint ?? true),
    ai_strategy: strategy,
  };
  const parsed = validateInput(input, ontology.version);
  const errors = [...parsed.errors];
  const v = parsed.value;
  const codes = new Set<string>([
    "PARTIAL_ONTOLOGY",
    "CALIBRATION_UNCERTAINTY",
  ]);
  const ruleResult = v
    ? evaluateRules(v, mode)
    : { evidence: [], explicitConflict: false, conflicts: [] };
  const ruleEvidence = ruleResult.evidence;
  if (v?.observer_hint && configuration.observer_hint) {
    if (classesById.has(v.observer_hint.candidate_class_id)) {
      ruleEvidence.push({
        class_id: v.observer_hint.candidate_class_id,
        channel: "E4_OBSERVER_HINT",
        rule_id: "OBSERVER_HINT_WEAK",
        score: 0.2,
        source: "observer_hint.candidate_class_id",
      });
    } else
      errors.push(
        "observer_hint.candidate_class_id: outside experimental ontology subset",
      );
  }
  // Counterevidence must not select a family: absent material is a different
  // statement from evidence against material shortage. Keep the full subset
  // when no class receives positive support (CON-008/CON-019).
  const ids = v
    ? generateCandidates(
        ruleEvidence.filter((e) => e.score > 0).map((e) => e.class_id),
      )
    : [];
  // Keep every negative target visible even when positive evidence selected
  // another family, so its score and constraints remain inspectable.
  for (const e of ruleEvidence) {
    if (!ids.includes(e.class_id)) {
      for (const id of generateCandidates([e.class_id]))
        if (!ids.includes(id)) ids.push(id);
    }
  }
  if (v && (strategy === "parallel" || strategy === "ai_only")) {
    ids.splice(0, ids.length, ...[...classesById.keys()].sort());
  }
  ids.sort();
  const request = v && mode === "combined" ? buildAiRequest(v, ids) : null;
  const evidence =
    strategy === "rule_gated" || strategy === "ai_only"
      ? []
      : [...ruleEvidence];
  const sourceEvidence = [...ruleEvidence];
  let aiComponent = "disabled";
  let aiValid: boolean | null = null;
  const attemptedAi =
    aiResponse === undefined ? null : structuredClone(aiResponse);
  if (v && aiResponse !== undefined) {
    try {
      if (mode !== "combined")
        throw new Error("AI replay is disabled for channel ablations");
      const ai = validateAiResponse(aiResponse, v, ids);
      evidence.push(...ai.evidence);
      sourceEvidence.push(...ai.evidence);
      aiValid = true;
      aiComponent = `${PROMPT_VERSION}:${ai.response.model_id}`;
    } catch (error) {
      errors.push(
        error instanceof Error ? error.message : "Invalid AI response",
      );
      codes.add("AI_RESPONSE_INVALID");
      aiValid = false;
    }
  }
  const candidates = ids.map((class_id) => {
    const c = classesById.get(class_id)!;
    return {
      class_id,
      raw_score: rawScore(evidence.filter((e) => e.class_id === class_id)),
      granularity: c.granularity,
      missing_required_context: v ? missingContext(v, class_id) : [],
    };
  });
  const findings = v ? inspectConstraints(v, sourceEvidence, ids) : [];
  const conflict =
    ruleResult.explicitConflict ||
    findings.some((f) => f.code !== "MISSING_REQUIRED_CONTEXT");
  if (conflict) codes.add("CHANNEL_CONFLICT");
  if (v?.memo.scope === "station_round" && v.memo.status === "available")
    codes.add("SHARED_MEMO_NOT_ASSIGNED");
  if (v && Object.values(v.missingness).some((m) => m !== "present"))
    codes.add("INPUT_MISSING");
  if (v?.observation_quality.level === null) codes.add("INPUT_QUALITY_UNKNOWN");
  if (
    v?.observation_quality.level === "low" ||
    v?.observation_quality.level === "not_observable"
  )
    codes.add("INPUT_LOW_QUALITY");
  const lacksContext = findings.some(
    (f) => f.code === "MISSING_REQUIRED_CONTEXT",
  );
  if (lacksContext) codes.add("MISSING_REQUIRED_CONTEXT");
  const hasEvidence = evidence.some(
    (e) =>
      e.score > 0 &&
      e.channel !== "E4_OBSERVER_HINT" &&
      e.class_id !== "PS_UNKNOWN",
  );
  let status: DecisionStatus = "ABSTAIN_UNCALIBRATED";
  if ((!hasEvidence && !conflict) || codes.has("INPUT_LOW_QUALITY"))
    status = "ABSTAIN_INSUFFICIENT_EVIDENCE";
  else if (conflict) status = "ABSTAIN_CONFLICTING_EVIDENCE";
  else if (lacksContext) status = "ABSTAIN_MISSING_REQUIRED_CONTEXT";
  if (errors.length) status = "INVALID_INPUT";
  if (!v && aiResponse !== undefined) aiValid = false;
  const versions = {
    observation_schema: INPUT_SCHEMA_VERSION,
    ontology: ontology.version,
    ruleset: RULESET_VERSION,
    pipeline: PIPELINE_VERSION,
    calibration: "none" as const,
    ai_component: aiComponent,
  };
  const ontologyHash = digest(ontology);
  const inputHash = digest(input ?? null);
  return {
    schema_version: RESULT_SCHEMA_VERSION,
    annotation_id: `ANN_${digest({ inputHash, errors, versions, ontologyHash, configuration, aiResponse: attemptedAi }).slice(0, 32)}`,
    observation_id:
      v?.observation_id ??
      (input &&
      typeof input === "object" &&
      "observation_id" in input &&
      typeof input.observation_id === "string"
        ? input.observation_id
        : null),
    candidate_distribution: null,
    resolved: null,
    decision: { status, abstain: true },
    candidates,
    diagnostics: {
      codes: [...codes].sort(),
      channel_conflict: conflict,
      out_of_scope: null,
      input_errors: errors,
    },
    versions,
    audit: {
      configuration,
      source_evidence: sourceEvidence,
      constraint_findings: findings,
      ai_request: request
        ? {
            request_sha256: request.request_sha256,
            candidate_ids: request.candidates.map((candidate) => candidate.id),
            prompt_version: PROMPT_VERSION,
          }
        : null,
      channel_conflicts: ruleResult.conflicts,
      input: v,
      input_sha256: inputHash,
      ontology_sha256: ontologyHash,
      candidate_scope: "experimental_ap1_subset",
      initial_candidate_ids: ids,
      evidence,
      constraints: [
        "CON-001",
        "CON-002",
        "CON-003",
        "CON-004",
        "CON-006",
        "CON-007",
        "CON-008",
        "CON-009",
        "CON-010",
        "CON-011",
        "CON-012",
        "CON-019",
        "AP1-SECTION-32",
      ],
      ai_response: attemptedAi,
      ai_response_valid: aiValid,
    },
  };
}
