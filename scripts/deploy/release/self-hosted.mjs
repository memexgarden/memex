/* global fetch, URL, AbortSignal, Buffer */
import { isDeepStrictEqual } from "node:util";
import { readLedger } from "./ledger.mjs";
import { createHash, verify } from "node:crypto";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { compareDotVersions } from "./set-release-versions.mjs";

const channel = "https://memex.garden/self-hosted-stable.json";
const pinFile = "client/touchpoints/self-hosting/website-release.json";

export function readStable(document, keyId, publicKey) {
  const bytes = Buffer.from(document.payload, "base64url");
  if (
    !keyId ||
    document.keyId !== keyId ||
    document.algorithm !== "Ed25519" ||
    !verify(
      null,
      bytes,
      publicKey,
      Buffer.from(document.signature, "base64url"),
    )
  ) {
    throw new Error("Untrusted self-hosted release");
  }
  const manifest = JSON.parse(bytes.toString("utf8"));
  if (
    manifest.channel !== "stable" ||
    !manifest.releases?.length ||
    manifest.releases[0].runtime !== "native"
  ) {
    throw new Error("Expected a stable native release");
  }
  return manifest.releases;
}

export function checkAdvance(next, current) {
  if (isDeepStrictEqual(next, current)) return;
  if (
    compareDotVersions(next[0].version, current[0].version) <= 0 ||
    !isDeepStrictEqual(next.slice(1), current)
  )
    throw new Error(
      "Stale native candidate. Prepare a new release against the current channel.",
    );
}

export async function verifyArchive({ release, bytes, request = fetch }) {
  const artifact = release.artifacts.find(
    (item) => item.platform === "linux-amd64",
  );
  const filename = new URL(artifact.url).pathname.split("/").pop();
  const sha256 = (data) => createHash("sha256").update(data).digest("hex");
  if (
    !filename ||
    !filename.endsWith(".tar.gz") ||
    sha256(bytes) !== artifact.sha256 ||
    new URL(artifact.url).protocol !== "https:" ||
    !release.artifacts.some(
      (item) =>
        item.platform === "linux-arm64" &&
        item.sha256 === artifact.sha256 &&
        item.url === artifact.url,
    )
  ) {
    throw new Error("Invalid native release archive or upload destination");
  }
  // GitHub redirects public release downloads to its asset CDN.
  const served = await request(artifact.url, {
    signal: AbortSignal.timeout(900000),
  });
  if (
    !served.ok ||
    sha256(new Uint8Array(await served.arrayBuffer())) !== artifact.sha256
  ) {
    throw new Error("Public release download failed verification");
  }
}

export async function liveDocument(request = fetch, allowMissing = false) {
  const response = await request(channel, {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(30000),
  });
  if (
    allowMissing &&
    (response.status === 404 ||
      (response.ok &&
        response.headers.get("content-type")?.startsWith("text/html")))
  )
    return null;
  if (!response.ok)
    throw new Error("Cannot read stable manifest: " + response.status);
  const document = await response.json();
  if (!document || typeof document !== "object" || Array.isArray(document))
    throw new Error("Invalid stable channel document");
  return document;
}

/**
 * Waits until the live site serves this release. The host confirms a deployment
 * some seconds before each of its locations serves the new files.
 */
export async function verifyLive({
  signature,
  installer,
  keyId,
  publicKey,
  request = fetch,
  wait = (/** @type {number} */ delay) => sleep(delay),
  attempts = 20,
}) {
  for (let attempt = 1; ; attempt += 1) {
    const live = await liveDocument(request);
    readStable(live, keyId, publicKey);
    let problem = "Stable channel did not update";
    if (live.signature === signature) {
      const served = await request(new URL("/install.sh", channel), {
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(30000),
      });
      if (served.ok && (await served.text()) === installer) return;
      problem = "Live installer differs from the verified website build";
    }
    if (attempt === attempts) throw new Error(problem);
    await wait(15_000);
  }
}

export function verifyTag(
  release,
  repository = process.env.GITHUB_REPOSITORY,
  tag = process.env.MEMEX_NATIVE_TAG,
) {
  const expected = `https://github.com/${repository}/releases/download/${tag}/bundle.tar.gz`;
  if (
    release.artifacts.find((item) => item.platform === "linux-amd64")?.url !==
    expected
  )
    throw new Error("Signed archive does not match the selected release");
}

async function run(command) {
  const keyId = process.env.MEMEX_RELEASE_KEY_ID;
  const publicKey = process.env.MEMEX_RELEASE_PUBLIC_KEY;
  if (command === "check-current" || command === "verify-candidate") {
    const document = JSON.parse(
      await readFile("candidate/release-manifest.json", "utf8"),
    );
    const next = readStable(document, keyId, publicKey);
    if (command === "verify-candidate") return;
    const ledger = await readLedger({ targets: ["self-hosted"] });
    const current = await liveDocument(fetch, !ledger["self-hosted"]);
    if (current) checkAdvance(next, readStable(current, keyId, publicKey));
    return;
  }
  if (command === "previous") {
    const previous = await liveDocument(
      fetch,
      process.env.PREVIOUS === "false",
    );
    if (!previous) return;
    const [latest] = readStable(previous, keyId, publicKey);
    const { version } = JSON.parse(
      await readFile("config/release-version.json", "utf8"),
    );
    if (compareDotVersions(version, latest.version) <= 0)
      throw new Error("Release version must advance");
    await writeFile(
      process.env.MEMEX_PREVIOUS_RELEASES_FILE,
      JSON.stringify(previous),
    );
    return;
  }
  if (command === "defer-web") {
    const targets = JSON.parse(process.env.BACKEND_TARGETS);
    delete targets.web;
    await appendFile(
      process.env.GITHUB_ENV,
      `BACKEND_TARGETS=${JSON.stringify(targets)}\nBACKEND_TARGET_IDS=${Object.keys(targets).join(",")}\n`,
    );
    process.stdout.write("::warning::Installer unavailable. Deferring the website only.\n");
    return;
  }
  if (command === "require-unpublished") {
    if ((await liveDocument(fetch, true)) !== null)
      throw new Error("Cannot disable a live self-hosted release channel");
    return;
  }
  if (command === "verify-tag" || command === "download-docker") {
    const [release] = readStable(await liveDocument(), keyId, publicKey);
    verifyTag(release);
    if (command === "download-docker") {
      const artifact = release.artifacts.find((item) => item.platform === "linux-amd64");
      const response = await fetch(artifact.url, { signal: AbortSignal.timeout(900000) });
      if (!response.ok) throw new Error("Cannot download the signed Docker input");
      const bytes = Buffer.from(await response.arrayBuffer());
      if (createHash("sha256").update(bytes).digest("hex") !== artifact.sha256)
        throw new Error("Docker input does not match the signed archive");
      await writeFile("bundle.tar.gz", bytes, { flag: "wx" });
    }
    return;
  }
  if (command === "verify-live") {
    const expected = JSON.parse(await readFile(pinFile, "utf8"));
    await verifyLive({
      signature: expected.document.signature,
      installer: await readFile("dist/client/web/install.sh", "utf8"),
      keyId,
      publicKey,
    });
    return;
  }
  if (command !== "stage") throw new Error("Unknown self-hosted release step");
  const candidate = process.env.MEMEX_NEW_BUNDLE === "true";
  const document = candidate
    ? JSON.parse(await readFile("candidate/release-manifest.json", "utf8"))
    : await liveDocument(fetch, process.env.MEMEX_PREVIOUS === "false");
  if (!document) return;
  const [release] = readStable(document, keyId, publicKey);
  if (candidate) {
    verifyTag(release);
    await verifyArchive({
      release,
      bytes: await readFile("candidate/bundle.tar.gz"),
    });
  }
  // The site build independently validates the schema, signature and platform URLs.
  await writeFile(pinFile, JSON.stringify({ keyId, publicKey, document }));
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await run(process.argv[2]);
}
