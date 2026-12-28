/**
 * An item has one save request from its first try until it is saved. A page
 * that reloads sends its save again while the server still does the first one.
 */
import { expect, it, onTestFinished } from "vitest";
import { createTestBackend, type TestUser } from "../../core/tests/api";
import { TIMEOUT_MS, setupStoredPageSaves } from "./test-stored-page-saves";

async function setUp() {
  const backend = await createTestBackend();
  const test = await setupStoredPageSaves(backend);
  const user = await test.newUser();
  const requests = async (owner: TestUser = user) =>
    (
      await backend.db.query(
        `select id, fetch_status, fetch_attempts
           from public.content_processing_requests
          where user_id = $1 and source = 'save-content-entity'
          order by created_at`,
        [owner.id],
      )
    ).rows;
  const statuses = async () =>
    (await requests()).map(({ id: _id, ...status }) => status);
  /** Keeps the site from answering until `answer`. */
  const holdSite = () => {
    const reached = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    test.web.beforeAnswer = () => {
      reached.resolve();
      return answer.promise;
    };
    return { reached: reached.promise, answer: () => answer.resolve() };
  };
  /** Sends the tries while the site keeps the first one waiting. */
  const saveDuringFirstTry = async (tries: object[]) => {
    const { reached, answer } = holdSite();
    const first = test.savePage(user);
    await reached;
    const later = tries.map((data) => test.savePage(user, data));
    onTestFinished(async () => {
      answer();
      await Promise.allSettled([first, ...later]);
    });
    // The later tries reach the server while the first one still runs.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const during = await statuses();
    return {
      during,
      finish: (change = () => {}) => {
        const settled = Promise.allSettled([first.finally(change), ...later]);
        answer();
        return settled;
      },
    };
  };
  return { ...test, user, requests, statuses, holdSite, saveDuringFirstTry };
}

it(
  "each try of a save that fails updates the same request",
  async () => {
    const { statuses, saveDuringFirstTry, web } = await setUp();
    web.site = "offline";

    const { during, finish } = await saveDuringFirstTry([
      {},
      { title: "Romanesque art" },
    ]);
    expect(during).toEqual([{ fetch_status: "running", fetch_attempts: 1 }]);
    const outcomes = await finish();

    expect(outcomes.map(({ status }) => status)).toEqual([
      "rejected",
      "rejected",
      "rejected",
    ]);
    expect(await statuses()).toEqual([
      { fetch_status: "failed", fetch_attempts: 3 },
    ]);
  },
  TIMEOUT_MS,
);

it(
  "a try that waits saves the item when the first one failed",
  async () => {
    const { library, statuses, saveDuringFirstTry, user, web } = await setUp();
    web.site = "offline";

    const { finish } = await saveDuringFirstTry([{}]);
    const [first, second] = await finish(() => {
      web.site = "online";
    });

    expect([first!.status, second!.status]).toEqual(["rejected", "fulfilled"]);
    expect(await statuses()).toEqual([
      { fetch_status: "completed", fetch_attempts: 2 },
    ]);
    expect(await library(user)).toHaveLength(1);
  },
  TIMEOUT_MS,
);

it(
  "a try that waits finds the item that the first one saved",
  async () => {
    const { library, requests, saveDuringFirstTry, user } = await setUp();

    const { finish } = await saveDuringFirstTry([{}]);
    const outcomes = await finish();

    const ids = outcomes.map((outcome) =>
      outcome.status === "fulfilled" ? outcome.value.entity.id : outcome.reason,
    );
    expect(new Set(ids).size).toBe(1);
    expect(await library(user)).toHaveLength(1);
    expect(
      (await requests()).map(({ fetch_status }) => fetch_status),
    ).not.toContain("failed");
  },
  TIMEOUT_MS,
);

it(
  "a retry from the list of failed saves gives no second request to a save",
  async () => {
    const test = await setUp();
    const { contentProcessing, library, requests, retryRequest, user } = test;
    test.web.site = "offline";
    await expect(test.savePage(user)).rejects.toThrow();
    const [failed] = await requests();
    test.web.site = "online";
    const findFailed =
      contentProcessing.findFailedRetryCandidate.bind(contentProcessing);
    let retry: Promise<unknown> | undefined;
    // The person retries while the save looks for a request to use.
    contentProcessing.findFailedRetryCandidate = async (params) => {
      if (!retry) {
        retry = retryRequest(user, failed.id);
        retry.catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
      return findFailed(params);
    };

    await test.savePage(user);
    await Promise.allSettled([retry]);

    expect((await requests()).map(({ id }) => id)).toEqual([failed.id]);
    expect(await library(user)).toHaveLength(1);
  },
  TIMEOUT_MS,
);

it(
  "a receipt names the request of its save while the save still runs",
  async () => {
    const { holdSite, library, requests, savePageForReceipt, user } =
      await setUp();
    const { answer, reached } = holdSite();
    const { finished, receipt } = savePageForReceipt(user);
    onTestFinished(async () => {
      answer();
      await finished;
    });

    const answered = await receipt;
    await reached;

    const [stored] = await requests();
    expect(answered).toEqual({ ok: true, processingRequestId: stored.id });
    expect(stored.fetch_status).toBe("running");
    answer();
    await finished;
    expect(await requests()).toEqual([
      { id: stored.id, fetch_status: "completed", fetch_attempts: 1 },
    ]);
    expect(await library(user)).toHaveLength(1);
  },
  TIMEOUT_MS,
);
