import process from "node:process";
import readline from "node:readline/promises";

const confirmationText = "run full check";

export async function confirmFullCheck(fullCommand) {
  if (process.env.CI === "true") return;
  if (process.env.MEMEX_FULL_CHECK_CONFIRMED === "1") return;

  const message = [
    "",
    `STOP: you are about to run a package-wide/full check: ${fullCommand}`,
    "",
    "Do not run this for routine edits, imports from already-installed libraries, localized UI changes, or small bug fixes.",
    "A full lint/check/build is only appropriate when the changes touch many systems or alter broad project wiring, such as:",
    "- shared public APIs or cross-workspace contracts",
    "- package/tsconfig/oxlint/build configuration",
    "- schema/generated-type changes",
    "- a refactor that intentionally spans multiple subsystems",
    "",
    "Use focused validation on only the files you touched instead:",
    "  pnpm run validate:touched <file-you-changed> [more-files...]",
    "  pnpm run lint:files <file-you-changed> [more-files...]",
    "",
    `Only if this is one of the rare broad-change cases, type "${confirmationText}" to continue.`,
    "For non-interactive runs, rerun with MEMEX_FULL_CHECK_CONFIRMED=1 and explain why focused validation is insufficient.",
    "",
  ].join("\n");

  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write(message);
    process.exit(2);
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    const answer = await rl.question(message + "> ");
    if (answer.trim() !== confirmationText) {
      process.stderr.write("Full check cancelled.\n");
      process.exit(2);
    }
  } finally {
    rl.close();
  }
}
