import { readFile } from "node:fs/promises";
import { parseJsonl } from "../src/lib/annotation/batch";
import {
  compareAiStrategies,
  prepareAiExperiment,
} from "../src/lib/annotation/ai-experiments";

async function load(path: string) {
  const parsed = parseJsonl(await readFile(path, "utf8"));
  if (parsed.errors.length)
    throw new Error(`${path}: ${parsed.errors.join("; ")}`);
  return parsed.rows.map((row) => row.value);
}
async function main() {
  const [mode, inputPath, referencePath, responsePath, ...extra] =
    process.argv.slice(2);
  if (
    extra.length ||
    !inputPath ||
    (mode !== "plan" && mode !== "compare") ||
    (mode === "plan" &&
      (referencePath !== undefined || responsePath !== undefined)) ||
    (mode === "compare" && (!referencePath || !responsePath))
  )
    throw new Error(
      "Usage: ap3:ai-plan -- inputs.jsonl OR ap3:compare-ai -- inputs.jsonl references.jsonl responses.json",
    );
  const inputs = await load(inputPath);
  const result =
    mode === "plan"
      ? prepareAiExperiment(inputs)
      : compareAiStrategies(
          inputs,
          await load(referencePath!),
          JSON.parse(await readFile(responsePath!, "utf8")),
        );
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
