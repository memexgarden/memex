import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { mobileRoot } from "../deploy/release/mobile-closure.mjs";

export function mobileBuildOverrides(repoRoot) {
  const inputs = [];
  for (const name of [".env", ".env.local"]) {
    const file = path.join(repoRoot, mobileRoot, name);
    if (existsSync(file)) inputs.push(name, readFileSync(file, "utf8"));
  }
  for (const name of Object.keys(process.env).sort()) {
    if (
      /^(EXPO_PUBLIC_|EXPO_MOBILE_|EXPO_UPDATES_|EAS_|MOBILE_LOCAL_BACKEND_HOST|ORG_GRADLE_PROJECT_|RCT_|USE_HERMES)/.test(
        name,
      )
    )
      inputs.push(name, process.env[name]);
  }
  return inputs;
}
