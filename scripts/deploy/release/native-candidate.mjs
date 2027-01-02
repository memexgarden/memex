/* global fetch, AbortSignal */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkAdvance, liveDocument, readStable } from "./self-hosted.mjs";

async function github(path) {
  const result = await fetch(
    "https://api.github.com/repos/" +
      process.env.GITHUB_REPOSITORY +
      "/" +
      path,
    {
      headers: { Authorization: "Bearer " + process.env.GITHUB_TOKEN },
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    },
  );
  if (!result.ok)
    throw new Error("Cannot verify GitHub release evidence: " + result.status);
  return result.json();
}

export async function confirmedTag({
  tag,
  hash,
  repository,
  document,
  keyId,
  publicKey,
  current,
  api = github,
}) {
  const match = /^self-hosted-[0-9.]+-(\d+)-(\d+)-([a-f0-9]+)$/.exec(tag);
  if (!match || match[3] !== hash) return false;
  let releases;
  try {
    releases = readStable(document, keyId, publicKey);
  } catch {
    return false;
  }
  const artifact = releases[0].artifacts?.find(
    (item) => item.platform === "linux-amd64",
  );
  if (
    !artifact ||
    artifact.url !==
      `https://github.com/${repository}/releases/download/${tag}/bundle.tar.gz` ||
    !/^[a-f0-9]{64}$/.test(artifact.sha256)
  )
    return false;
  if (current) {
    try {
      checkAdvance(releases, current);
    } catch {
      return false;
    }
  }
  const run = await api("actions/runs/" + match[1]);
  if (
    run.path !== ".github/workflows/release.yml" ||
    run.head_branch !== "main" ||
    run.head_repository?.full_name !== repository
  )
    return false;
  const { jobs } = await api("actions/runs/" + match[1] + "/jobs?per_page=100");
  return ["ubuntu-24.04", "ubuntu-24.04-arm"].every((runner) =>
    jobs.some(
      (job) =>
        job.conclusion === "success" &&
        job.name.split(" / ").at(-1) === `Install ${runner} ${artifact.sha256}`,
    ),
  );
}

export function reconcileLedger(ledger, current) {
  const entry = ledger["self-hosted"];
  if (!entry || !current) return;
  const url = current[0].artifacts.find(
    (item) => item.platform === "linux-amd64",
  )?.url;
  if (!url?.endsWith("-" + entry.hash + "/bundle.tar.gz"))
    entry.hash = "pending-finalization";
}

export async function selectCandidate({
  hash,
  repository,
  keyId,
  publicKey,
  current,
  api = github,
  request = fetch,
}) {
  const releases = await api("releases?per_page=100");
  for (const candidate of releases) {
    const tag = candidate.tag_name;
    if (
      candidate.draft ||
      !/^self-hosted-[0-9.]+-\d+-\d+-[a-f0-9]+$/.test(tag) ||
      !tag.endsWith("-" + hash)
    )
      continue;
    const response = await request(
      `https://github.com/${repository}/releases/download/${tag}/release-manifest.json`,
      { signal: AbortSignal.timeout(30000) },
    );
    if (response.status === 404) continue;
    if (!response.ok)
      throw new Error("Cannot read candidate manifest: " + response.status);
    if (
      await confirmedTag({
        tag,
        hash,
        repository,
        document: await response.json().catch(() => null),
        keyId,
        publicKey,
        current,
        api,
      })
    )
      return tag;
  }
  return "";
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const read = async (file) => JSON.parse(await readFile(file, "utf8"));
  const hashes = await read(process.argv[2]);
  const ledger = await read(process.argv[3]);
  const hash = hashes["self-hosted"];
  const repository = process.env.GITHUB_REPOSITORY;
  const keyId = process.env.MEMEX_RELEASE_KEY_ID;
  const publicKey = process.env.MEMEX_RELEASE_PUBLIC_KEY;
  const live = await liveDocument(fetch, !ledger["self-hosted"]);
  const current = live === null ? null : readStable(live, keyId, publicKey);
  reconcileLedger(ledger, current);
  await writeFile(process.argv[3], JSON.stringify(ledger));
  if (ledger["self-hosted"]?.hash !== hash)
    process.stdout.write(
      await selectCandidate({ hash, repository, keyId, publicKey, current }),
    );
}
