import { readFile } from "node:fs/promises";
import { readVerifiedAiRun } from "../src/lib/annotation/ai-archive";
import { compareAiStrategies } from "../src/lib/annotation/ai-experiments";
import { reviewAiConflicts } from "../src/lib/annotation/conflict-review";
import { parseJsonl } from "../src/lib/annotation/batch";
import { digest } from "../src/lib/annotation/hash";

async function main() {
  const [mode, directory, referencePath, ...extra] = process.argv.slice(2);
  if (
    !directory ||
    extra.length ||
    (mode !== "verify" && mode !== "compare") ||
    (mode === "verify" ? referencePath !== undefined : !referencePath)
  )
    throw new Error(
      "Usage: ap3:verify-ai -- <run-directory> OR ap3:compare-run -- <run-directory> <references.jsonl>",
    );
  const archive = await readVerifiedAiRun(directory);
  if (mode === "verify") {
    process.stdout.write(`${JSON.stringify(archive.verification, null, 2)}\n`);
    return;
  }
  const references = parseJsonl(await readFile(referencePath!, "utf8"));
  if (references.errors.length) throw new Error("Invalid reference JSONL");
  const comparison = compareAiStrategies(
    archive.inputs,
    references.rows.map((r) => r.value),
    archive.responses,
  );
  const payload = {
    schema_version: "ap3-verified-comparison/0.1.0",
    archive: archive.verification,
    comparison,
    conflict_review: reviewAiConflicts(comparison),
  };
  process.stdout.write(
    `${JSON.stringify({ report_id: `VCMP_${digest(payload).slice(0, 32)}`, ...payload }, null, 2)}\n`,
  );
}
main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : "AP3 archive comparison failed"}\n`,
  );
  process.exitCode = 1;
});
