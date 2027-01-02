import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  argAfter,
  at,
  commitAll,
  firstCall,
  git,
  issue,
  pack,
  repoRoot,
  repository,
  run,
  type IssueFixture,
  type Repo,
} from "./agent-review-fixtures.ts";
import { refusalOf } from "./agent-review-guard.ts";

const RULES = ".agents/review/project-rules.md";
const SECTION = /^## What to read\n[^]*?(?=^## |$(?![^]))/m;
const EMPTY = { findings: [], notes: [], earlier: [] };

const projectFile = () => readFile(path.join(repoRoot, RULES), "utf8");
const ruleNames = (text: string) =>
  [...text.matchAll(/^### +(.+?) *$/gm)].map(([, name]) => name);

/** A pull request whose base commit has the project rules of Memex. */
async function pullRequest(context: TestContext): Promise<Repo> {
  const repo = await repository(context);
  const { directory } = repo;
  await writeFile(path.join(directory, RULES), await projectFile());
  const base = commitAll(directory, "Add the project rules");
  await mkdir(path.join(directory, "src"), { recursive: true });
  await writeFile(path.join(directory, "src/app.ts"), "export const a = 1;\n");
  return { directory, base, head: commitAll(directory, "Add the app") };
}

async function promptOf({
  repo,
  model = "claude",
  earlier,
}: {
  repo: Repo;
  model?: "claude" | "codex";
  earlier?: {
    reviewed: string;
    base: string;
    issues?: IssueFixture[];
    textChanged?: boolean;
  };
}): Promise<string> {
  const result = await run({
    repo,
    command: model,
    action: "synchronize",
    env: {
      CLAUDE_CODE_OAUTH_TOKEN: "token",
      CODEX_AUTH_JSON: "{}",
      ...(earlier && {
        EARLIER_REVIEW: pack({
          head: earlier.reviewed,
          comment: 99,
          master: true,
          issues: [],
          ...earlier,
        }),
      }),
      FAKE_CLAUDE_OUTPUT: JSON.stringify({ structured_output: EMPTY }),
      FAKE_CODEX_MESSAGE: JSON.stringify(EMPTY),
    },
  });
  assert.equal(result.outputs.status, "ok", result.output);
  const { args } = firstCall(result);
  return model === "claude" ? argAfter(args, "-p") : at(args, args.length - 1);
}

const sectionOf = (prompt: string): string => {
  const [section] = prompt.match(SECTION) ?? [];
  assert.ok(section, prompt);
  return section;
};

for (const model of ["claude", "codex"] as const) {
  test(`a later review tells ${model} to read the new commits, and each rule stays`, async (context) => {
    const first = await pullRequest(context);
    const { directory, base, head: reviewed } = first;
    await writeFile(
      path.join(directory, "src/next.ts"),
      "export const b = 2;\n",
    );
    const repo = { ...first, head: commitAll(directory, "Add the next file") };
    const prompt = await promptOf({
      repo,
      model,
      earlier: { reviewed, base },
    });
    const section = sectionOf(prompt);
    assert.ok(
      section.includes(`git diff --stat ${reviewed} ${repo.head}`),
      section,
    );
    assert.ok(
      section.includes(`git diff ${reviewed} ${repo.head} -- <file>`),
      section,
    );
    assert.doesNotMatch(prompt, /\{\{/);
    const general = await readFile(
      path.join(repoRoot, ".agents/review/prompt.md"),
      "utf8",
    );
    assert.deepEqual(ruleNames(prompt), [
      ...ruleNames(general),
      ...ruleNames(await projectFile()),
    ]);
  });
}

test("the reading section only adds text to the prompt", async (context) => {
  const repo = await pullRequest(context);
  const withSection = await promptOf({ repo });
  const file = path.join(repo.directory, RULES);
  const text = await readFile(file, "utf8");
  await writeFile(file, text.replace(SECTION, ""));
  const without = await promptOf({ repo });
  assert.notEqual(withSection, without);
  const collapse = (value: string) => value.replace(/\n{2,}/g, "\n\n");
  assert.equal(collapse(withSection.replace(SECTION, "")), collapse(without));
});

test("a first review and a review after a rebase read each change", async (context) => {
  const repo = await pullRequest(context);
  const { base, directory, head } = repo;
  const whole = `git diff --stat ${base} ${head}`;
  assert.ok(sectionOf(await promptOf({ repo })).includes(whole));
  // A commit outside the history of the head, as after a rebase.
  const rebased = git(
    directory,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit-tree",
    `${head}^{tree}`,
    "-p",
    base,
    "-m",
    "Before the rebase",
  );
  const prompt = await promptOf({
    repo,
    earlier: { reviewed: rebased, base },
  });
  assert.ok(sectionOf(prompt).includes(whole), prompt);
});

test("a merge of main keeps its commits out and still rereads shared files and changed rules", async (context) => {
  const first = await pullRequest(context);
  const { directory, base, head: reviewed } = first;
  const rules = path.join(directory, RULES);
  const shared = path.join(directory, "docs/agents/setup.md");
  git(directory, "switch", "--quiet", "-c", "main", base);
  await writeFile(path.join(directory, "upstream.txt"), "main\n");
  await writeFile(shared, `${await readFile(shared, "utf8")}\nFrom main.\n`);
  await writeFile(
    rules,
    (await readFile(rules, "utf8")).replace(
      "## What to read",
      "### rule-from-main\n\nA rule that main adds.\n\n## What to read",
    ),
  );
  const main = commitAll(directory, "Change main");
  git(directory, "switch", "--quiet", "--detach", reviewed);
  git(
    directory,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "merge",
    "--quiet",
    "--no-edit",
    main,
  );
  await writeFile(path.join(directory, "src/next.ts"), "export const b = 2;\n");
  const head = commitAll(directory, "Add the next file");
  const prompt = await promptOf({
    repo: { directory, base: main, head },
    earlier: { reviewed, base },
  });
  const section = sectionOf(prompt);
  const from = section.match(/git diff --stat (\w+) /)?.[1];
  assert.ok(from, section);
  assert.equal(
    git(directory, "diff", "--name-only", from, head),
    "src/next.ts",
  );
  assert.match(prompt, /changed these rules of the review: `rule-from-main`/);
  assert.ok(
    prompt.includes(
      `change these documents of the agents:\n\n- "docs/agents/setup.md"`,
    ),
    prompt,
  );
  assert.match(
    section.replace(/\s+/g, " "),
    new RegExp(
      `files, conflicts, documents or changed rules, check them from ${main} to ${head} as it says`,
    ),
  );
});

test("a changed description keeps its own scope", async (context) => {
  const repo = await pullRequest(context);
  const prompt = await promptOf({
    repo,
    earlier: { reviewed: repo.head, base: repo.base, textChanged: true },
  });
  assert.match(
    prompt,
    /After that review, only the title or the description changed\./,
  );
  assert.match(
    sectionOf(prompt).replace(/\s+/g, " "),
    /only the title or the description changed, follow it instead of steps 1 and 2/,
  );
});

test("the guard permits each command of the section, and an open finding gets a diff of its file", async (context) => {
  const first = await pullRequest(context);
  const { directory, base, head: reviewed } = first;
  await writeFile(path.join(directory, "src/app.ts"), "export const a = 2;\n");
  await writeFile(path.join(directory, "src/user.ts"), 'import "./app.ts";\n');
  const repo = { ...first, head: commitAll(directory, "Correct the app") };
  const prompt = await promptOf({
    repo,
    earlier: {
      reviewed,
      base,
      issues: [
        issue("F1", {
          rule: "stale-document",
          file: "src/app.ts",
          line: 1,
          quote: "export const a = 1;",
        }),
      ],
    },
  });
  assert.match(prompt, /After the review of commit \w+, 1 finding/);
  const commands = [...sectionOf(prompt).matchAll(/`(git [^`]+)`/g)].map(
    ([, command = ""]) =>
      command
        .replace("<earlier commit>", reviewed)
        .replace("<file>", "src/app.ts")
        .replace("<text>", "app.ts"),
  );
  assert.equal(commands.length, 4);
  const outputs = commands.map((command) => {
    assert.equal(
      refusalOf({ tool_name: "Bash", tool_input: { command } }, directory),
      undefined,
      command,
    );
    return git(directory, ...command.replaceAll("'", "").split(" ").slice(1));
  });
  assert.match(at(outputs), /src\/app\.ts/);
  assert.match(at(outputs, 2), /:src\/user\.ts:1:import/);
  assert.match(at(outputs, 3), /^-export const a = 1;$/m);
  assert.doesNotMatch(at(outputs, 3), /user\.ts/);
});
