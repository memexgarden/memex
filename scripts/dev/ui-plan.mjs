import { execFileSync } from "node:child_process";
import { readFileSync, appendFileSync } from "node:fs";

const hero = "client/src/features/landing-page/ui/";
const pricing = "client/src/features/entitlements/ui/";
const views = new Map([
  ...[
    "hero-preview.tsx",
    "integration-services.ts",
    "assets/iphone-16-pro-max.webp",
    "shared/view-hooks.tsx",
    "shared/in-view-logic.ts",
    "mcp-simulation.tsx",
    "hero-preview-logic.ts",
    "mcp-simulation-logic.ts",
  ].map((file) => [hero + file, "hero-preview"]),
  ...[
    "website-pricing.tsx",
    "credit-price-rows.ts",
    "credits-pricing-card/index.tsx",
    "credits-pricing-card/logic.ts",
    "credits-pricing-card/receipt.ts",
  ].map((file) => [pricing + file, "pricing"]),
]);

const captureTools = new Set([
  "scripts/dev/verify-ui.mjs",
  "scripts/dev/ui-evidence-cache.mjs",
  "scripts/dev/ui-plan.mjs",
  "scripts/dev/landing-fixture.mjs",
  "client/build-config/landing-styles.mjs",
]);

const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 << 20 });

// Ignore only literal class names and static copy. Keep expressions, other
// attributes, handlers, imports and executable code in the comparison.
async function shape(file, source) {
  const { default: ts } = await import("typescript");
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  if (tree.parseDiagnostics.length) throw new Error("Cannot parse " + file);
  const parts = [];
  let offset = 0;
  const classes = [];
  function visit(node) {
    const literalClass =
      ts.isStringLiteral(node) &&
      ts.isJsxAttribute(node.parent) &&
      node.parent.name.getText(tree) === "className";
    if (ts.isJsxText(node) || literalClass) {
      parts.push(source.slice(offset, node.getStart(tree)), node.kind);
      offset = node.end;
      if (literalClass)
        classes.push(
          node.text
            .split(/\s+/)
            .filter(
              (token) =>
                !/^(bg-|text-(?:muted|foreground|primary)|shadow|rounded|font-)/.test(
                  token,
                ),
            ),
        );
    } else ts.forEachChild(node, visit);
  }
  visit(tree);
  return {
    code: JSON.stringify([...parts, source.slice(offset)]),
    layout: JSON.stringify(classes),
  };
}

export async function planFor(changes) {
  if (changes.some(({ file }) => captureTools.has(file))) {
    return { risk: "standard", sections: ["hero-preview", "pricing"] };
  }
  const sections = [
    ...new Set(changes.map(({ file }) => views.get(file)).filter(Boolean)),
  ];
  let risk = "cosmetic";
  for (const { file, before, after } of changes) {
    if (
      !views.has(file) ||
      before == null ||
      after == null ||
      !file.endsWith(".tsx")
    ) {
      risk = "standard";
      break;
    }
    const original = await shape(file, before);
    const current = await shape(file, after);
    if (original.code !== current.code) {
      risk = "standard";
      break;
    }
    if (original.layout !== current.layout) risk = "layout";
  }
  return { risk: sections.length ? risk : "standard", sections };
}

export async function uiPlan(ref) {
  const target = git(
    "rev-parse",
    "--verify",
    "--end-of-options",
    ref + "^{commit}",
  ).trim();
  const base = git("merge-base", target, "HEAD").trim();
  const tracked = git(
    "diff",
    "--no-renames",
    "--name-status",
    "-z",
    base,
    "--",
  ).split("\0");
  const changes = [];
  for (let i = 0; i < tracked.length - 1; i += 2) {
    const file = tracked[i + 1];
    if (tracked[i] === "M" && views.has(file) && file.endsWith(".tsx")) {
      changes.push({
        file,
        before: git("show", base + ":" + file),
        after: readFileSync(file, "utf8"),
      });
    } else changes.push({ file });
  }
  const others = git("ls-files", "--others", "--exclude-standard", "-z")
    .split("\0")
    .filter(Boolean);
  return {
    base,
    ...(await planFor([...changes, ...others.map((file) => ({ file }))])),
  };
}

// The hosted plan runs before dependency installation.
if (import.meta.main) {
  const paths = git(
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    process.env.UI_BASE,
    "HEAD",
    "--",
  ).split("\0");
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `capture=${paths.some((file) => views.has(file) || captureTools.has(file))}\n`,
  );
}
