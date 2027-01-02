/* oxlint-disable no-console -- The workflow log shows why releases are blocked. */
// The two commands around `release-block.mjs`:
//
// - `check` runs in each release before it does anything, and writes
//   `blocked` and `fix_shas` for the next jobs.
// - `sync` runs after each release and each timer run. It starts one agent that
//   fixes the failure, and tells the owner. It keeps its notes in the issue, so
//   it can run any number of times.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sendSlackWebhook } from "../../slack-webhook.ts";
import { runOpsWorkflow } from "./ops-run.mjs";
import {
  AGENT_MISSING,
  AGENT_STARTED,
  findMissingFixes,
  githubApi,
  NO_AGENT,
  readBlockState,
  recordFailure,
} from "./release-block.mjs";

/** The account of a release that GitHub Actions started itself. */
const AUTOMATIC = "github-actions[bot]";
const HOUR = 60 * 60_000;
const REPORTED = "<!-- release-block:reported -->";
const REMINDER = /<!-- release-block:reminded:(\S+) -->/g;

/**
 * Whether the release of this run may go on, for the outputs of its job.
 *
 * @param {ReturnType<typeof githubApi>} api
 * @param {{ repository: string, currentRunId?: string, owner?: string, startedBy?: string, sha?: string }} options
 */
export async function check(
  api,
  { repository, currentRunId, owner, startedBy, sha },
) {
  const state = await readBlockState(api, { repository, currentRunId });
  let block = state.blocks.find(({ open }) => open);
  if (state.failure) {
    block = await recordFailure(api, { repository, owner, ...state });
  }
  // The operator approved this one and can know more than the block does.
  if (startedBy && startedBy !== AUTOMATIC) {
    return { blocked: false, fixShas: [], reason: "" };
  }
  const { fixShas } = state;
  if (block) {
    return {
      blocked: true,
      fixShas,
      reason: `Automatic releases are blocked by issue #${block.number}: a release failed and its fix is not merged.`,
    };
  }
  // The scripts of an older commit do not know this rule, so it is checked here.
  const [missing] = sha
    ? await findMissingFixes(api, { repository, sha, fixShas })
    : [];
  return {
    blocked: missing !== undefined,
    fixShas,
    reason: missing
      ? `The chosen commit does not contain ${missing.slice(0, 12)}, the fix of a failed release.`
      : "",
  };
}

/** @returns {Promise<"open" | "blocked">} */
export async function sync({
  api,
  repository,
  owner,
  startAgent,
  sendMessage,
  now = Date.now,
  log = console.log,
}) {
  const state = await readBlockState(api, { repository });
  const block = state.failure
    ? await recordFailure(api, { repository, owner, ...state })
    : state.blocks.find(({ open }) => open);
  if (!block) return "open";

  const issue = `repos/${repository}/issues/${block.number}`;
  let { body } = block;
  const write = async (/** @type {string} */ text) => {
    await api(issue, { method: "PATCH", body: { body: text } });
    body = text;
  };
  const note = (/** @type {string} */ marker) => write(`${body}\n${marker}`);
  // GitHub mails the comment to the owner, also when the other message fails.
  const tell = async (/** @type {string} */ text) => {
    await api(`${issue}/comments`, { method: "POST", body: { body: text } });
    await sendMessage(
      `${text}\nhttps://github.com/${repository}/issues/${block.number}`,
    );
  };

  if (body.includes(NO_AGENT)) {
    if (!body.includes(REPORTED)) {
      await tell(
        "Somebody cancelled a release, so automatic releases are blocked. Close this issue to start them again.",
      );
      await note(REPORTED);
    }
  } else if (!body.includes(AGENT_STARTED)) {
    const before = body;
    // First the note, so that an error between the two never starts a second
    // agent. The reminder below then tells the owner.
    await note(AGENT_STARTED);
    let started = true;
    try {
      await startAgent(block.number);
    } catch {
      // The error can hold details of the private operations repository.
      log("::error::The agent did not start. See the operations repository.");
      started = false;
      await write(before);
    }
    if (started) {
      await tell(
        "A release failed. Automatic releases are blocked, and an agent works on the fix.",
      );
    } else if (!body.includes(AGENT_MISSING)) {
      await tell(
        "Automatic releases are blocked, and no agent could start to fix it. The next run of the timer tries again.",
      );
      await note(AGENT_MISSING);
    }
  }

  const last = [...body.matchAll(REMINDER)].at(-1)?.[1];
  const due = last
    ? Date.parse(last) + 12 * HOUR
    : Date.parse(block.createdAt) + 4 * HOUR;
  if (now() >= due) {
    await tell("Automatic releases are still blocked, because no fix is merged.");
    await note(`<!-- release-block:reminded:${new Date(now()).toISOString()} -->`);
  }
  return "blocked";
}

/**
 * Starts the agent through the operations repository and waits for its answer.
 *
 * @param {{ repository: string, issue: number, exec?: (file: string, args: string[], options: { encoding: "utf8", stdio: "pipe" }) => string }} request
 */
export async function startFixAgent({
  repository,
  issue,
  exec = execFileSync,
}) {
  const requestId = randomUUID();
  // This log is public and the operations repository is private, so nothing
  // that `gh` prints reaches it.
  const gh = (/** @type {string[]} */ args) =>
    exec("gh", args, { encoding: "utf8", stdio: "pipe" });
  // Only numbers go to the agent. It reads the logs itself.
  await runOpsWorkflow(
    {
      repository,
      workflow: "start-release-fix.yml",
      displayTitle: `release fix ${requestId}`,
      inputs: { issue: String(issue), request_id: requestId },
    },
    { gh, watch: gh, log: () => {} },
  );
}

async function main() {
  const { env } = process;
  const repository = env.GITHUB_REPOSITORY ?? "";
  const owner = (env.RELEASE_MAINTAINERS ?? "").split(",")[0]?.trim();
  const api = githubApi({ token: env.GITHUB_TOKEN });
  const [command] = process.argv.slice(2);

  if (command === "check") {
    const { blocked, fixShas, reason } = await check(api, {
      repository,
      owner,
      currentRunId: env.GITHUB_RUN_ID,
      startedBy: env.GITHUB_TRIGGERING_ACTOR,
      sha: env.INPUT_SHA,
    });
    if (blocked) {
      console.log(`::warning::${reason}`);
      appendFileSync(
        env.GITHUB_STEP_SUMMARY,
        `## Release skipped\n\n${reason}\n`,
      );
    }
    appendFileSync(
      env.GITHUB_OUTPUT,
      `blocked=${blocked}\nfix_shas=${fixShas.join(",")}\n`,
    );
    return;
  }
  if (command !== "sync") {
    throw new Error("Use check or sync");
  }
  await sync({
    api,
    repository,
    owner,
    startAgent: async (issue) => {
      if (!env.GH_TOKEN || !env.OPS_REPOSITORY) {
        throw new Error("the access to the operations repository is not set");
      }
      await startFixAgent({ repository: env.OPS_REPOSITORY, issue });
    },
    sendMessage: async (text) => {
      const { ok, line } = await sendSlackWebhook({
        webhookUrl: env.BLACK_BOX_WEBHOOK_URL ?? "",
        secretName: "BLACK_BOX_WEBHOOK_URL",
        message: { text },
      });
      console.log(ok ? line : `::warning::${line}`);
    },
  });
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
