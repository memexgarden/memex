// The web scenarios of the full suite, in groups that each have a test backend.
// `run-full.mjs` runs them on one computer. `scripts/ci/run-black-box.mjs` runs
// one group in one GitHub job.
import { readdirSync } from "node:fs";

/** `ns` is the name of the group and of its namespace in a local run. */
export const webGroups = [
  {
    ns: "content",
    workers: 2,
    folders: "ai-runtime onboarding prompt-templates save-outbox views",
    seed: ["library", "libraryTagged"],
  },
  {
    ns: "library",
    workers: 2,
    folders:
      "content-viewer dashboard editor entitlements mobile-bottom-sheet self-hosting ui-theme",
    seed: ["cooking", "empty", "library", "libraryTagged", "otherReader"],
  },
  {
    ns: "harness",
    workers: 2,
    folders:
      "auth facebook help instagram obsidian sharing tag-picker user-profile",
    seed: ["cooking", "library"],
  },
  {
    ns: "ai",
    workers: 2,
    folders: "agent-chat kindle-import settings user-data-migration",
    seed: ["empty", "library"],
  },
  {
    ns: "search",
    workers: 2,
    folders: "annotations auto-tagging search twitter",
    seed: [
      "cooking",
      "library",
      "libraryFour",
      "libraryPdf",
      "librarySixteen",
      "libraryTagged",
      "otherReader",
      "singlePhoto",
    ],
  },
];

/** The scenario folders that no group has. The extension has its own run. */
export function foldersWithoutGroup() {
  const assigned = new Set(webGroups.flatMap((g) => g.folders.split(" ")));
  return readdirSync(new URL("../scenarios", import.meta.url)).filter(
    (name) => name !== "extension" && !assigned.has(name),
  );
}
