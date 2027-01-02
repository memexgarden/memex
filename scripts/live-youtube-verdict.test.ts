import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import {
  ISSUE_LABEL,
  ISSUE_MARKER,
  judge,
  parseFindings,
  syncIssue,
  type Verdict,
} from "./live-youtube-verdict.ts";

const good = ["video", "next video", "short"].map((page) => ({
  page,
  missing: [] as string[],
}));
const NOW = Date.parse("2027-01-02T12:00:00Z");
const changed: Verdict = {
  result: "changed",
  details: ["video: missing playerAnchor"],
};
const unchecked: Verdict = { result: "unchecked", details: ["short: gone"] };

function fakeGitHub({
  issues = [] as unknown[],
  lastGood = undefined as string | undefined,
} = {}) {
  const writes: { method: string; route: string; body: any }[] = [];
  const api = async (
    route: string,
    { method = "GET", body }: { method?: string; body?: unknown } = {},
  ) => {
    if (method !== "GET") {
      writes.push({ method, route, body });
      return { number: 7 };
    }
    if (route.includes("/issues?")) return issues;
    return { workflow_runs: lastGood ? [{ created_at: lastGood }] : [] };
  };
  const sync = (verdict: Verdict) =>
    syncIssue({
      api,
      repository: "acme/app",
      verdict,
      runUrl: "https://example.test/run",
      owner: "maintainer",
      now: () => NOW,
    });
  return { sync, writes };
}
const openIssue = (body = ISSUE_MARKER) => ({
  number: 5,
  body,
  user: { type: "Bot" },
});

test("a page without a finding is never a pass", () => {
  assert.equal(judge(good).result, "ok");
  assert.equal(judge([]).result, "unchecked");
  assert.equal(judge(good.slice(0, 2)).result, "unchecked");
});

test("a change on one page counts although YouTube blocked another", () => {
  const verdict = judge(
    parseFindings(
      '{"page":"video","missing":["playerAnchor"]}\n{"page":"short","missing":[],"blocked":"www.google.com/sorry"}\n',
    ),
  );
  assert.deepEqual(verdict, {
    result: "changed",
    details: ["video: missing playerAnchor"],
  });
});

test("a page that is not YouTube's desktop site is no change", () => {
  const [, ...rest] = good;
  const verdict = judge([
    { page: "video", missing: ["desktopApp", "playerAnchor"] },
    ...rest,
  ]);
  assert.equal(verdict.result, "unchecked");
});

test("a change opens one issue for the maintainer", async () => {
  const { sync, writes } = fakeGitHub();
  assert.equal(await sync(changed), "opened");
  assert.deepEqual(writes[0]?.body.assignees, ["maintainer"]);
  assert.deepEqual(writes[0]?.body.labels, [ISSUE_LABEL]);
  assert.match(writes[0]?.body.body, /playerAnchor/);

  const again = fakeGitHub({ issues: [openIssue(writes[0]?.body.body)] });
  assert.equal(await again.sync(changed), "none");
  assert.deepEqual(again.writes, []);
});

test("another change updates the open issue, and a good check closes it", async () => {
  const update = fakeGitHub({ issues: [openIssue()] });
  assert.equal(await update.sync(changed), "updated");
  const close = fakeGitHub({ issues: [openIssue()] });
  assert.equal(await close.sync({ result: "ok", details: [] }), "closed");
  assert.deepEqual(close.writes.at(-1)?.body, { state: "closed" });
});

test("ignores the issue of a person", async () => {
  const { sync, writes } = fakeGitHub({
    issues: [{ ...openIssue(), user: { type: "User" } }],
  });
  assert.equal(await sync({ result: "ok", details: [] }), "none");
  assert.deepEqual(writes, []);
});

test("a blocked check becomes an issue only after a day without a good one", async () => {
  const recent = fakeGitHub({ lastGood: "2027-01-02T00:00:00Z" });
  assert.equal(await recent.sync(unchecked), "none");
  const old = fakeGitHub({ lastGood: "2027-01-01T11:00:00Z" });
  assert.equal(await old.sync(unchecked), "opened");
  const open = fakeGitHub({ issues: [openIssue()] });
  assert.equal(await open.sync(unchecked), "none");
});

test("a pull request runs the check but cannot write an issue", () => {
  const { permissions, jobs } = parse(
    readFileSync(
      path.join(import.meta.dirname, "../.github/workflows/live-youtube.yml"),
      "utf8",
    ),
  );
  assert.deepEqual(permissions, { contents: "read" });
  assert.equal(jobs.look.permissions, undefined);
  assert.match(jobs.report.if, /github\.ref == 'refs\/heads\/main'/);
  assert.doesNotMatch(JSON.stringify(jobs.look), /secrets\./);
});
