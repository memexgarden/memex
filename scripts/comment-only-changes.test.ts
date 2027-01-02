import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { onlyCommentsDiffer } from "./dev/mobile-comment-only-changes.mjs";
import { mobileReviewInputs } from "./dev/local-mobile-review-plan.mjs";
import { commit, git } from "./pr-check-fixture.ts";

// The change of #704 (47eced71e9) in common/src/features/named-entities/types.ts.
const before = `/** Shared identity taxonomy. Content extraction and query interpretation use it. */
export const NAMED_ENTITY_TAXONOMY_INSTRUCTIONS = [
  "Extract specific named people, organizations, places, products, events, and named works.",
  "Kind labels:",
];
`;
const after = before.replace(
  "Shared identity taxonomy. Content extraction and query interpretation use it.",
  "Identity taxonomy for content extraction. The search rewrite prompt has a short form of these kinds.",
);
const types = "common/src/features/named-entities/types.ts";

function project(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "comment-only-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "--quiet");
  git(root, "config", "user.email", "test@example.test");
  git(root, "config", "user.name", "Test");
  git(root, "config", "core.fileMode", "true");
  const base = commit(
    root,
    {
      "client/touchpoints/mobile/index.js":
        'import "@app/common/features/named-entities/types";',
      "client/touchpoints/mobile/app/index.ts": "export {};",
      "client/touchpoints/mobile/src/main.ts": "export {};",
      [types]: before,
    },
    "base",
  );
  const file = join(root, types);
  return { root, base, file, inputs: () => mobileReviewInputs(root, base) };
}

test("the comment change of #704 starts no phone test, committed or not", (t) => {
  const { root, file, inputs } = project(t);
  writeFileSync(file, after);
  assert.deepEqual(inputs(), []);
  commit(root, { [types]: after }, "comment");
  assert.deepEqual(inputs(), []);
  // The working tree counts, also after a commit with only a comment.
  writeFileSync(file, after.replace("Kind labels:", "Kinds:"));
  assert.deepEqual(inputs(), [types]);
});

test("a new, deleted, linked or executable file is more than a comment", (t) => {
  const { root, file, inputs } = project(t);
  const added = "client/touchpoints/mobile/src/new.ts";
  writeFileSync(join(root, added), "// Only a comment.\n");
  assert.deepEqual(inputs(), [added]);
  rmSync(join(root, added));

  writeFileSync(file, after);
  chmodSync(file, 0o755);
  assert.deepEqual(inputs(), [types]);
  rmSync(file);
  assert.deepEqual(inputs(), [types]);
  writeFileSync(join(root, "other.txt"), after);
  symlinkSync(join(root, "other.txt"), file);
  assert.deepEqual(inputs(), [types]);
});

const same = (a: string, b: string, file = "file.ts") =>
  assert.equal(onlyCommentsDiffer(file, a, b), true, `${a}\n---\n${b}`);
const differ = (a: string, b: string, file = "file.ts") => {
  assert.equal(onlyCommentsDiffer(file, a, b), false, `${a}\n---\n${b}`);
  assert.equal(onlyCommentsDiffer(file, b, a), false, `${b}\n---\n${a}`);
};

test("ordinary comments can change anywhere", () => {
  same("const a = 1;", "// One\nconst a = 1; // two\n/* three */\n");
  same("f(a, b);", "f(/* first */ a, b /* second */);");
  same(
    "/** Old. */ f();",
    "/**\n * New.\n * @param a - See {@link f}.\n */ f();",
  );
  same("<a>{/* old */}</a>;", "<a>{/* new */}</a>;", "file.tsx");
  // A directive that stays in its place does not count.
  same(
    "// Old.\nf();\n// @ts-expect-error old API\ng();",
    "// New.\n// Longer.\nf();\n// @ts-expect-error old API\ng();",
  );
});

test("code, types, strings and text that looks like a comment count", () => {
  differ("const a = 1;", "const a = 2;");
  differ("let a: string;", "let a: number;");
  differ("f('a');", 'f("a");');
  differ('f("// a");', 'f("// b");');
  differ("f(`/* a */ ${b}`);", "f(`/* c */ ${b}`);");
  differ("f(`${a}// a`);", "f(`${a}// b`);");
  differ("f(/\\/* a/);", "f(/\\/* b/);");
  differ("<a>// a</a>;", "<a>// b</a>;", "file.tsx");
  differ("<a>b</a>;", "<a> b</a>;", "file.tsx");
  differ("<a></a>;", "<a>{/* new */}</a>;", "file.tsx");
  differ("f();", '"use no memo";\nf();');
  // The line break in the comment ends the return statement.
  differ("() => { return /* a */ b; }", "() => { return /* a\n */ b; }");
});

test("added, removed, edited and moved directives count", () => {
  for (const directive of [
    "// @ts-expect-error old API",
    "// @ts-nocheck",
    "/* @__PURE__ */",
    "/*#__PURE__*/",
    "/* @vite-ignore */",
    '/* webpackChunkName: "a" */',
    "/** @jsxImportSource react */",
    '/// <reference types="node" />',
    "/*! Keep this licence. */",
    "//# sourceMappingURL=a.js.map",
    "// prettier-ignore",
    "// oxlint-disable-next-line no-console -- Reason",
    "/* eslint no-console: 0 */",
    "/* v8 ignore next */",
    "// @unknown-tool on",
    "// some-tool: off",
  ]) {
    differ("f();\ng();", `f();\n${directive}\ng();`);
    differ(`f();\n// Text.\ng();`, `f();\n${directive}\ng();`);
    differ(`${directive}\nf();\ng();`, `f();\n${directive}\ng();`);
    differ(`f(\n${directive}\n);`, "f(\n);");
  }
  differ("f();\n// @ts-ignore\ng();", "f();\n// @ts-ignore\n// Text.\ng();");
  differ("#!/usr/bin/env node\nf();", "#!/usr/bin/env tsx\nf();");
});

test("a file that cannot be read as TypeScript counts", () => {
  differ("const = ;", "const = ; // comment");
  differ("a { color: red }", "/* b */ a { color: red }", "file.css");
  differ("f();", "f(); // comment", "plugin.js");
  assert.equal(onlyCommentsDiffer("file.ts", "f();", "f();"), false);
});
