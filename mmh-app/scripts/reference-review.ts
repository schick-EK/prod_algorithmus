import {
  prepareReferenceTask,
  reconcileReferenceReviews,
} from "../src/lib/annotation/reference-review";
import {
  exportReferenceReviews,
  readReferenceJsonl,
  readReferenceTask,
  writeReferenceTask,
} from "../src/lib/annotation/reference-files";

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "prepare" && (args.length === 4 || args.length === 5)) {
    const [input, directory, reviewerA, reviewerB, partitions] = args;
    const task = prepareReferenceTask(
      await readReferenceJsonl(input),
      [reviewerA, reviewerB],
      partitions ? await readReferenceJsonl(partitions) : undefined,
    );
    process.stdout.write(
      `${JSON.stringify(await writeReferenceTask(task, directory), null, 2)}\n`,
    );
    return;
  }
  if (
    (mode === "status" && (args.length === 3 || args.length === 4)) ||
    (mode === "export" && (args.length === 4 || args.length === 5))
  ) {
    const [directory, firstPath, secondPath] = args;
    const task = await readReferenceTask(directory);
    const first = await readReferenceJsonl(firstPath),
      second = await readReferenceJsonl(secondPath);
    const adjudicationPath = args[mode === "status" ? 3 : 4];
    const adjudications = adjudicationPath
      ? await readReferenceJsonl(adjudicationPath)
      : [];
    const result =
      mode === "status"
        ? reconcileReferenceReviews(task, first, second, adjudications)
        : await exportReferenceReviews(
            task,
            first,
            second,
            adjudications,
            args[3],
          );
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  throw new Error(
    "Usage: ap3:reference-task -- inputs.jsonl new-directory reviewer-a reviewer-b [partitions.jsonl] OR ap3:reference-status -- task-directory review-a.jsonl review-b.jsonl [adjudications.jsonl] OR ap3:reference-export -- task-directory review-a.jsonl review-b.jsonl new-export-directory [adjudications.jsonl]",
  );
}
main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : "AP3 reference review failed"}\n`,
  );
  process.exitCode = 1;
});
