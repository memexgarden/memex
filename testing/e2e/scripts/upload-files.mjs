// Puts the real files of the upload tests in `.cache/e2e-round/files/`.
// testing/e2e/files/README.md has their sources.
import { createHash } from "node:crypto";
import { cpSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { recordedPage } from "../page-recordings.ts";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const target = path.join(repoRoot, ".cache/e2e-round/files");

const PAPER = {
  file: "llama-2302.13971.pdf",
  url: "https://arxiv.org/pdf/2302.13971",
  sha256: "2e663675ae36ad12adb2f5a05281bac2747ecf8d23d92bedd9f937a89fee7136",
};

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export async function prepareUploadFiles() {
  cpSync(path.join(repoRoot, "testing/e2e/files"), target, { recursive: true });
  // For the test that Memex reads the type from the bytes, not from the name.
  cpSync(
    path.join(target, "earth-apollo17-500px.jpg"),
    path.join(target, "earth-apollo17-500px-jpeg-bytes-named.pdf"),
  );
  const { body } = recordedPage(PAPER.url);
  if (sha256(body) !== PAPER.sha256) {
    throw new Error(`${PAPER.url} is not the file that the tests expect.`);
  }
  writeFileSync(path.join(target, PAPER.file), body);
}

if (import.meta.main) await prepareUploadFiles();
