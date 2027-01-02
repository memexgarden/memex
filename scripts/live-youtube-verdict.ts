/* oxlint-disable no-console -- The workflow log shows the result of the check. */
/**
 * Reads what the live YouTube check found, and keeps one open issue while
 * YouTube lacks something that the extension needs. A blocked browser proves
 * nothing, so that becomes an issue only after a day without a good check.
 *
 * `node scripts/live-youtube-verdict.ts <findings file> [--report]`
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { githubApi } from "./deploy/release/release-block.mjs";
import { sendSlackWebhook } from "./slack-webhook.ts";

export const ISSUE_LABEL = "youtube-live-check";
export const ISSUE_MARKER = "<!-- youtube-live-check -->";
/** The live check gives one finding for each. */
export const LIVE_PAGES = ["video", "next video", "short"] as const;
const DAY = 24 * 60 * 60_000;

interface Finding {
  page: string;
  blocked?: string;
  missing: string[];
}

export interface Verdict {
  result: "ok" | "changed" | "unchecked";
  details: string[];
}

export function parseFindings(text: string): Finding[] {
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Finding);
}

export function judge(findings: readonly Finding[]): Verdict {
  const changed: string[] = [];
  const unchecked: string[] = [];
  for (const page of LIVE_PAGES) {
    const finding = findings.find((entry) => entry.page === page);
    if (!finding) unchecked.push(`${page}: the check did not get this far`);
    else if (finding.blocked)
      unchecked.push(`${page}: YouTube sent the browser to ${finding.blocked}`);
    // Without its own app the page is something else, such as an error page.
    else if (finding.missing.includes("desktopApp"))
      unchecked.push(`${page}: YouTube did not show its desktop site`);
    else if (finding.missing.length > 0)
      changed.push(`${page}: missing ${finding.missing.join(", ")}`);
  }
  if (changed.length > 0) return { result: "changed", details: changed };
  if (unchecked.length > 0) return { result: "unchecked", details: unchecked };
  return { result: "ok", details: [] };
}

interface IssueText {
  title: string;
  text: string;
}

function describe({ result, details }: Verdict): IssueText {
  const list = details.map((detail) => `- ${detail}`).join("\n");
  return result === "changed"
    ? {
        title: "YouTube changed its page and the extension can break",
        text: `The live check opened YouTube and did not find everything that the extension needs:\n\n${list}\n\nOpen the page in a browser with the extension. Then correct the selectors in \`common/src/features/social-media/utils/youtube-page-elements.ts\`. The \`memex\` names are the parts that the extension adds itself.`,
      }
    : {
        title: "The live YouTube check could not look at YouTube for a day",
        text: `No check of the last 24 hours could see YouTube's pages, so a change of YouTube would stay unknown. This does not say that the extension is broken.\n\n${list}`,
      };
}

interface GitHubIssue {
  number: number;
  body?: string | null;
  pull_request?: unknown;
  user?: { type?: string } | null;
}

/** Opens, updates or closes the issue. `runUrl` shows the evidence. */
export async function syncIssue({
  api,
  repository,
  verdict,
  runUrl,
  owner,
  now = Date.now,
}: {
  api: ReturnType<typeof githubApi>;
  repository: string;
  verdict: Verdict;
  runUrl: string;
  owner?: string;
  now?: () => number;
}): Promise<"opened" | "updated" | "closed" | "none"> {
  const issues = (await api(
    `repos/${repository}/issues?state=open&labels=${ISSUE_LABEL}&per_page=100`,
  )) as GitHubIssue[];
  // Anybody can open an issue in a public repository.
  const existing = issues.find(
    ({ pull_request, user, body }) =>
      !pull_request && user?.type === "Bot" && body?.includes(ISSUE_MARKER),
  );
  const comment = (text: string) =>
    api(`repos/${repository}/issues/${existing!.number}/comments`, {
      method: "POST",
      body: { body: text },
    });

  if (verdict.result === "ok") {
    if (!existing) return "none";
    await comment(`The check found everything again: ${runUrl}`);
    await api(`repos/${repository}/issues/${existing.number}`, {
      method: "PATCH",
      body: { state: "closed" },
    });
    return "closed";
  }

  if (verdict.result === "unchecked") {
    // An open issue about a change stays as it is, because this proves nothing.
    if (existing) return "none";
    // Only a run that found everything succeeds.
    const { workflow_runs: runs } = (await api(
      `repos/${repository}/actions/workflows/live-youtube.yml/runs?branch=main&status=success&per_page=1`,
    )) as { workflow_runs: { created_at: string }[] };
    const lastGood = runs[0] && Date.parse(runs[0].created_at);
    if (lastGood && now() - lastGood < DAY) return "none";
  }

  const { title, text } = describe(verdict);
  const body = `${ISSUE_MARKER}\n${text}\n`;
  if (existing) {
    // The same result every few hours needs no new message.
    if (existing.body?.trim() === body.trim()) return "none";
    await api(`repos/${repository}/issues/${existing.number}`, {
      method: "PATCH",
      body: { title, body },
    });
    await comment(`The result changed: ${runUrl}`);
    return "updated";
  }
  const created = (await api(`repos/${repository}/issues`, {
    method: "POST",
    body: {
      title,
      body,
      labels: [ISSUE_LABEL],
      ...(owner ? { assignees: [owner] } : {}),
    },
  })) as { number: number };
  await api(`repos/${repository}/issues/${created.number}/comments`, {
    method: "POST",
    body: { body: `The run with the evidence: ${runUrl}` },
  });
  return "opened";
}

async function main() {
  const { env } = process;
  const [file, option] = process.argv.slice(2);
  if (!file) throw new Error("Give the findings file");
  const verdict = judge(
    existsSync(file) ? parseFindings(readFileSync(file, "utf8")) : [],
  );
  const summary = [`Live YouTube check: ${verdict.result}`, ...verdict.details];
  console.log(summary.join("\n"));
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary.join("\n\n")}\n`);
  if (option === "--report") {
    const repository = env.GITHUB_REPOSITORY ?? "";
    const action = await syncIssue({
      api: githubApi({ token: env.GITHUB_TOKEN }),
      repository,
      verdict,
      runUrl: `https://github.com/${repository}/actions/runs/${env.GITHUB_RUN_ID}`,
      owner: env.MAINTAINERS?.split(",")[0]?.trim(),
    });
    console.log(`Issue: ${action}`);
    if (action !== "none" && env.BLACK_BOX_WEBHOOK_URL) {
      const { title } = describe(verdict);
      const news =
        action === "closed"
          ? "YouTube has everything that the extension needs again."
          : [title, ...verdict.details].join("\n");
      const { ok, line } = await sendSlackWebhook({
        webhookUrl: env.BLACK_BOX_WEBHOOK_URL,
        secretName: "BLACK_BOX_WEBHOOK_URL",
        message: {
          text: `${news}\nhttps://github.com/${repository}/issues?q=label:${ISSUE_LABEL}`,
        },
      });
      console.log(ok ? line : `::warning::${line}`);
    }
  }
  if (verdict.result !== "ok") process.exitCode = 1;
}

if (import.meta.main) await main();
