import type { AnnotationResult } from "./contracts";
import type { compareAiStrategies } from "./ai-experiments";
import { digest } from "./hash";

type Comparison = ReturnType<typeof compareAiStrategies>;
const CODES = [
  "MISSING_REQUIRED_CONTEXT",
  "COUNTEREVIDENCE",
  "DISJOINT_SUPPORT",
] as const;

/** Group equivalent constraint findings, retaining every original evidence link.
 * Pairwise rule matches must not inflate observation-level conflict rates. */
function describe(result: AnnotationResult) {
  const grouped = new Map<
    string,
    {
      finding_id: string;
      constraint_id: string;
      code: string;
      class_ids: string[];
      missing_context: string[];
      eligible_fallback_ids: string[];
      evidence_indices: Set<number>;
      source_finding_indices: number[];
    }
  >();
  result.audit.constraint_findings.forEach((finding, index) => {
    const identity = {
      constraint_id: finding.constraint_id,
      code: finding.code,
      class_ids: [...new Set(finding.class_ids)].sort(),
      missing_context: [...finding.missing_context].sort(),
    };
    const id = `CF_${digest(identity).slice(0, 32)}`;
    if (!grouped.has(id))
      grouped.set(id, {
        finding_id: id,
        ...identity,
        eligible_fallback_ids: [],
        evidence_indices: new Set(),
        source_finding_indices: [],
      });
    const group = grouped.get(id)!;
    group.source_finding_indices.push(index);
    for (const i of finding.evidence_indices) group.evidence_indices.add(i);
    group.eligible_fallback_ids = [
      ...new Set([
        ...group.eligible_fallback_ids,
        ...finding.eligible_fallback_ids,
      ]),
    ].sort();
  });
  const scored = new Set(result.audit.evidence.map(digest));
  return {
    annotation_id: result.annotation_id,
    decision_status: result.decision.status,
    channel_conflict: result.diagnostics.channel_conflict,
    channel_conflicts: result.audit.channel_conflicts,
    findings: [...grouped.values()]
      .sort((a, b) => a.finding_id.localeCompare(b.finding_id, "en"))
      .map((group) => ({
        ...group,
        evidence_indices: [...group.evidence_indices].sort((a, b) => a - b),
        evidence: [...group.evidence_indices]
          .sort((a, b) => a - b)
          .map((index) => ({
            source_evidence_index: index,
            used_for_scoring: scored.has(
              digest(result.audit.source_evidence[index]),
            ),
            contribution: result.audit.source_evidence[index],
          })),
      })),
  };
}

/** Descriptive review of the same observations; no correctness, calibration or
 * independent-vote interpretation is inferred from finding counts. */
export function reviewAiConflicts(comparison: Comparison) {
  const cases = comparison.baseline.evaluation.cases.map((reference, index) => {
    const baseline = describe(comparison.baseline.annotations[index]);
    const before = new Set(baseline.findings.map((f) => f.finding_id));
    return {
      observation_id: reference.observation_id,
      source: reference.source,
      split: reference.split,
      group_id: reference.group_id,
      reference: reference.reference,
      baseline,
      variants: comparison.variants.map((variant) => {
        const detail = describe(variant.annotations[index]);
        const after = new Set(detail.findings.map((f) => f.finding_id));
        return {
          strategy: variant.strategy,
          ...detail,
          delta_from_rules: {
            added_finding_ids: [...after]
              .filter((id) => !before.has(id))
              .sort(),
            retained_finding_ids: [...after]
              .filter((id) => before.has(id))
              .sort(),
            removed_finding_ids: [...before]
              .filter((id) => !after.has(id))
              .sort(),
          },
        };
      }),
    };
  });
  function summary(selected: typeof cases) {
    return Object.fromEntries(
      ["rules_only", ...comparison.variants.map((v) => v.strategy)].map(
        (strategy) => {
          const details = selected.map((c) =>
            strategy === "rules_only"
              ? c.baseline
              : c.variants.find((v) => v.strategy === strategy)!,
          );
          const conflicts = details.filter((d) => d.channel_conflict).length;
          const statusTransitions: Record<string, number> = {};
          selected.forEach((c, i) => {
            const key = `${c.baseline.decision_status} -> ${details[i].decision_status}`;
            statusTransitions[key] = (statusTransitions[key] ?? 0) + 1;
          });
          return [
            strategy,
            {
              observations: details.length,
              observations_with_conflict: conflicts,
              conflict_observation_rate: details.length
                ? conflicts / details.length
                : null,
              observations_by_finding_code: Object.fromEntries(
                CODES.map((code) => [
                  code,
                  details.filter((d) => d.findings.some((f) => f.code === code))
                    .length,
                ]),
              ),
              observations_with_added_findings:
                strategy === "rules_only"
                  ? 0
                  : selected.filter(
                      (c) =>
                        c.variants.find((v) => v.strategy === strategy)!
                          .delta_from_rules.added_finding_ids.length,
                    ).length,
              observations_with_removed_findings:
                strategy === "rules_only"
                  ? 0
                  : selected.filter(
                      (c) =>
                        c.variants.find((v) => v.strategy === strategy)!
                          .delta_from_rules.removed_finding_ids.length,
                    ).length,
              status_transitions_from_rules: statusTransitions,
            },
          ];
        },
      ),
    );
  }
  const payload = {
    schema_version: "ap3-conflict-review/0.1.0",
    comparison_id: comparison.report_id,
    interpretation:
      "Descriptive findings, not adjudicated errors. Rule and AI memo evidence are dependent; class resolution and calibrated probabilities remain unavailable.",
    by_reference_source: Object.fromEntries(
      ["synthetic", "human_reviewed"].map((source) => {
        const selected = cases.filter((c) => c.source === source);
        return [
          source,
          {
            strategies: summary(selected),
            by_split: Object.fromEntries(
              ["development", "test"].map((split) => [
                split,
                summary(selected.filter((c) => c.split === split)),
              ]),
            ),
          },
        ];
      }),
    ),
    cases,
  };
  return { review_id: `CFREV_${digest(payload).slice(0, 32)}`, ...payload };
}
