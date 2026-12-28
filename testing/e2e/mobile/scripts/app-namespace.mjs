import { readFileSync } from "node:fs";
import path from "node:path";

export function appNamespace(repoRoot, namespace) {
  const namespaceFile = path.join(
    repoRoot,
    ".cache/e2e",
    namespace,
    "namespace.json",
  );
  const stack = JSON.parse(readFileSync(namespaceFile, "utf8"));
  const envFile = readFileSync(stack.envFile, "utf8");
  // The backend takes the last value of a repeated name, so this does too.
  const publishableKey = [...envFile.matchAll(/^MEMEX_PUBLISHABLE_KEY=(.*)$/gm)]
    .at(-1)?.[1]
    ?.trim()
    .replace(/^(['"])(.*)\1$/, "$2");
  if (!publishableKey) {
    throw new Error(`${stack.envFile} has no MEMEX_PUBLISHABLE_KEY.`);
  }
  return { origin: new URL(stack.baseUrl), publishableKey };
}

export function shareableNamespace(url, key) {
  return (
    /^http:\/\/(?:localhost|127\.0\.0\.1):\d+\/?$/.test(url) &&
    /^mx_publishable_[a-zA-Z0-9_-]{32}$/.test(key)
  );
}
