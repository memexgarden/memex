import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, renameSync } from "node:fs";

export function digest(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function recordCaptures(receipt, inputs, paths) {
  const temp = receipt + "." + process.pid + ".tmp";
  const files = [...new Set(paths)].map((path) => [path, digest(path)]);
  writeFileSync(temp, JSON.stringify({ inputs, files }));
  renameSync(temp, receipt);
}

export function hasCaptures(receipt, inputs) {
  try {
    const saved = JSON.parse(readFileSync(receipt, "utf8"));
    return (
      saved?.inputs === inputs &&
      Array.isArray(saved.files) &&
      saved.files.length > 0 &&
      saved.files.every(
        (pair) =>
          Array.isArray(pair) &&
          typeof pair[0] === "string" &&
          digest(pair[0]) === pair[1],
      )
    );
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return false;
    throw error;
  }
}
