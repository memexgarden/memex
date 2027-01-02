import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { memexReleaseManifestPayloadSchema } from "../../common/src/features/self-hosting/utils/releases.ts";
import { compareMemexVersions } from "../../common/src/features/self-hosting/utils/version.ts";
import { verifySignedJsonDocument } from "../../server/src/features/self-hosting/runtime/signed-document.ts";

function httpsUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Memex release downloads require a public HTTPS URL");
  }
  return url;
}

// Release CI stages the trusted public key and signed manifest before the build.
// Offline builds never fetch a mutable channel.
export async function buildWebsiteInstaller(repoRoot: string) {
  const directory = resolve(repoRoot, "client/touchpoints/self-hosting");
  const file = resolve(directory, "website-release.json");
  if (!existsSync(file)) {
    return `#!/bin/sh
echo "Memex has no published self-hosted release available on this website yet." >&2
exit 1
`;
  }

  const pin = JSON.parse(await readFile(file, "utf8"));
  if (!pin.publicKey || !pin.keyId) {
    throw new Error(
      "The website installer requires the release public key and key ID",
    );
  }
  const manifest = memexReleaseManifestPayloadSchema.parse(
    verifySignedJsonDocument({
      document: pin.document,
      expectedKeyId: pin.keyId,
      publicKey: pin.publicKey,
    }),
  );
  const release = manifest.releases
    .filter(({ runtime }) => runtime === "native")
    .sort((a, b) => compareMemexVersions(b.version, a.version))[0];
  if (manifest.channel !== "stable" || !release) {
    throw new Error("A stable native Memex release is required");
  }

  function download(platform: "linux-amd64" | "linux-arm64") {
    const artifact = release.artifacts.find(
      (item) => item.platform === platform,
    );
    if (!artifact) throw new Error(`Missing release artifact for ${platform}`);
    const url = httpsUrl(artifact.url);
    if (!url.pathname.includes(release.version)) {
      throw new Error(`Publish a versioned download URL for ${platform}`);
    }
    const quotedUrl = url.href.replaceAll("'", "'\\''");
    return `set -- --bundle-url '${quotedUrl}' --sha256 '${artifact.sha256}' --native-version '${release.version}' --install-root "\${MEMEX_INSTALL_DIR:-/opt/memex/current}" -- "$@"`;
  }

  const bootstrap = await readFile(resolve(directory, "bootstrap.sh"), "utf8");
  // A truncated curl pipe must not run a partially received installer.
  return `#!/bin/sh
{
case "$(uname -sm)" in
    "Linux x86_64") ${download("linux-amd64")} ;;
    "Linux aarch64"|"Linux arm64") ${download("linux-arm64")} ;;
    *) echo "Run this command on a Debian or Ubuntu server (x86_64 or arm64)." >&2; exit 1 ;;
esac
${bootstrap}
}
`;
}
