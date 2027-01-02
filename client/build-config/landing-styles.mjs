import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export async function landingStyles(features) {
  const styles = await compile('@import "./theme.css";', {
    base: join(features, "core/ui"),
    onDependency() {},
  });
  const candidates = new Scanner({
    sources: [
      "core/ui/**/*",
      "landing-page/ui/**/*",
      "entitlements/ui/**/*",
    ].map((pattern) => ({ base: features, pattern, negated: false })),
  }).scan();
  const fontRoot = fileURLToPath(new URL(".", import.meta.resolve("cal-sans")));
  return styles
    .build(candidates)
    .replaceAll(
      /url\(["']?(\.\/fonts\/calsans-var-full\/[\w.-]+\.woff2)["']?\)/g,
      (_, name) =>
        "url(data:font/woff2;base64," +
        readFileSync(join(fontRoot, name)).toString("base64") +
        ")",
    );
}
