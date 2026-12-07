import { readFile } from "node:fs/promises";
import { parseJsonl } from "../src/lib/annotation/batch";
import { readProviderConfig } from "../src/lib/annotation/chat-provider";
import { runAiExperiment } from "../src/lib/annotation/ai-runner";

async function main() {
  const [inputPath, directory, ...extra] = process.argv.slice(2);
  if (!inputPath || !directory || extra.length)
    throw new Error("Usage: ap3:run-ai -- <inputs.jsonl> <new-run-directory>");
  const config = readProviderConfig();
  const parsed = parseJsonl(await readFile(inputPath, "utf8"));
  if (parsed.errors.length) throw new Error(parsed.errors.join("; "));
  const manifest = await runAiExperiment(
    parsed.rows.map((row) => row.value),
    config,
    directory,
    { maxProviderCalls: Number(process.env.AP3_MAX_CALLS ?? 50) },
  );
  process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
}
main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : "AP3 run failed"}\n`,
  );
  process.exitCode = 1;
});
