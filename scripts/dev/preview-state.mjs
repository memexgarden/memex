import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PREVIEW_PARTS } from "./preview-parts.mjs";

const stateFile = (repoRoot) =>
  path.join(repoRoot, ".cache/memex-preview.json");

/**
 * The ports, the process and the requested parts of this worktree's preview,
 * or null before its first start.
 */
export function readPreviewState(repoRoot) {
  const file = stateFile(repoRoot);
  if (!existsSync(file)) return null;
  const state = JSON.parse(readFileSync(file, "utf8"));
  // A preview from an earlier version has no parts.
  const parts = state.parts ?? [];
  if (
    !Number.isInteger(state.offset) ||
    state.offset < 4000 ||
    state.offset >= 10000 ||
    !Number.isInteger(state.pid) ||
    state.pid <= 0 ||
    !Array.isArray(parts) ||
    parts.some((part) => !PREVIEW_PARTS.includes(part))
  ) {
    throw new Error("Invalid local preview state.");
  }
  return { offset: state.offset, pid: state.pid, parts };
}

export function writePreviewState(repoRoot, state) {
  mkdirSync(path.join(repoRoot, ".cache"), { recursive: true });
  writeFileSync(stateFile(repoRoot), JSON.stringify(state));
}
