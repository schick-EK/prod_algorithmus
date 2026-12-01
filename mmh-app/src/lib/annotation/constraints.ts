import {
  AnnotationInput,
  ConstraintFinding,
  EvidenceContribution,
} from "./contracts";
import { ancestors, classesById } from "./ontology";

export function missingContext(
  input: AnnotationInput,
  classId: string,
): string[] {
  const required = new Set(
    [classId, ...ancestors(classId)].flatMap(
      (id) => classesById.get(id)!.required_context,
    ),
  );
  return [...required]
    .filter((key) => !input.context[key as keyof AnnotationInput["context"]])
    .sort();
}

/** Findings refer to audit.source_evidence, independently of score combination.
 * Fallbacks are review suggestions, never an automatic class resolution. */
export function inspectConstraints(
  input: AnnotationInput,
  evidence: EvidenceContribution[],
  candidateIds: string[],
): ConstraintFinding[] {
  const findings: ConstraintFinding[] = [];
  const supported = [
    ...new Set(evidence.filter((e) => e.score > 0).map((e) => e.class_id)),
  ].sort();
  for (const id of supported) {
    const missing = missingContext(input, id);
    if (!missing.length) continue;
    const fallbacks: string[] = [];
    let next = classesById.get(id)!.fallback_to;
    const seen = new Set([id]);
    while (next && !seen.has(next)) {
      seen.add(next);
      if (candidateIds.includes(next) && !missingContext(input, next).length)
        fallbacks.push(next);
      next = classesById.get(next)!.fallback_to;
    }
    findings.push({
      constraint_id: "CON-011",
      code: "MISSING_REQUIRED_CONTEXT",
      class_ids: [id],
      evidence_indices: evidence.flatMap((e, i) =>
        e.class_id === id && e.score > 0 ? [i] : [],
      ),
      missing_context: missing,
      eligible_fallback_ids: fallbacks,
    });
  }
  for (let i = 0; i < evidence.length; i++) {
    for (let j = i + 1; j < evidence.length; j++) {
      const a = evidence[i],
        b = evidence[j];
      if (a.class_id === b.class_id && a.score * b.score < 0) {
        findings.push({
          constraint_id: "CON-009",
          code: "COUNTEREVIDENCE",
          class_ids: [a.class_id],
          evidence_indices: [i, j],
          missing_context: [],
          eligible_fallback_ids: [],
        });
      } else if (a.score > 0 && b.score > 0) {
        const left = [a.class_id, ...ancestors(a.class_id)];
        const right = [b.class_id, ...ancestors(b.class_id)];
        const disjoint =
          left.some((id) =>
            classesById
              .get(id)!
              .disjoint_with.some((other) => right.includes(other)),
          ) ||
          right.some((id) =>
            classesById
              .get(id)!
              .disjoint_with.some((other) => left.includes(other)),
          );
        if (disjoint)
          findings.push({
            constraint_id: "AP1-SECTION-32",
            code: "DISJOINT_SUPPORT",
            class_ids: [a.class_id, b.class_id],
            evidence_indices: [i, j],
            missing_context: [],
            eligible_fallback_ids: [],
          });
      }
    }
  }
  return findings;
}
