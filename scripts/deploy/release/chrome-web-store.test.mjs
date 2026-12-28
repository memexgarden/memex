import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { Effect } from "effect";
import {
  API_ROOT,
  TOKEN_URL,
  UPLOAD_ROOT,
  V1_API_ROOT,
  V1_UPLOAD_ROOT,
  assertPublishAccepted,
  assertUploadAccepted,
  buildFetchStatusRequest,
  buildPublishRequest,
  buildSetDeployPercentageRequest,
  buildTokenRequest,
  buildUploadRequest,
  checkAccessEffect,
  releaseEffect,
  resolveConfig,
  validateDeployPercentage,
  waitForAsyncUpload,
  waitForReviewEffect,
} from "./chrome-web-store.mjs";
import { parseCliArgs } from "./chrome-web-store-args.mjs";

const BASE_ENV = {
  CHROME_WEB_STORE_EXTENSION_ID: "abcdefghijklmnopabcdefghijklmnop",
  CHROME_WEB_STORE_CLIENT_ID: "test-oauth-client-id",
  CHROME_WEB_STORE_CLIENT_SECRET: "test-oauth-client-secret",
  CHROME_WEB_STORE_REFRESH_TOKEN: "test-oauth-refresh-token",
};

test("parseCliArgs reads flags and env defaults", () => {
  assert.deepEqual(parseCliArgs([], {}), {
    publish: false,
    checkAccess: false,
    replaceReview: false,
    waitForReview: false,
    skipBuild: false,
    zipPath: null,
    deployPercentage: null,
    help: false,
  });

  assert.deepEqual(
    parseCliArgs(
      ["--publish", "--skip-build", "--zip", "custom.zip", "--deploy-percentage", "25"],
      {},
    ),
    {
      publish: true,
      checkAccess: false,
      replaceReview: false,
      waitForReview: false,
      skipBuild: true,
      zipPath: "custom.zip",
      deployPercentage: "25",
      help: false,
    },
  );

  assert.equal(parseCliArgs(["--check-access"], {}).checkAccess, true);
  assert.equal(
    parseCliArgs(["--no-publish"], { CHROME_WEB_STORE_PUBLISH: "true" }).publish,
    false,
  );
  assert.throws(() => parseCliArgs(["--zip"], {}), /Missing value for --zip/);
  assert.throws(
    () => parseCliArgs(["--unknown"], {}),
    /Unknown argument: --unknown/,
  );
});

test("resolveConfig validates required env vars and selects API version", () => {
  assert.throws(
    () => resolveConfig({ CHROME_WEB_STORE_EXTENSION_ID: "ext-1" }),
    /CHROME_WEB_STORE_CLIENT_ID, CHROME_WEB_STORE_CLIENT_SECRET, CHROME_WEB_STORE_REFRESH_TOKEN/,
  );

  const v1Config = resolveConfig(BASE_ENV);
  assert.equal(v1Config.apiVersion, "v1");
  assert.equal(v1Config.itemName, null);

  const v2Config = resolveConfig({
    ...BASE_ENV,
    CHROME_WEB_STORE_PUBLISHER_ID: "pub-123",
  });
  assert.equal(v2Config.apiVersion, "v2");
  assert.equal(
    v2Config.itemName,
    "publishers/pub-123/items/abcdefghijklmnopabcdefghijklmnop",
  );

  assert.throws(
    () =>
      resolveConfig({
        ...BASE_ENV,
        CHROME_WEB_STORE_API_VERSION: "v2",
      }),
    /CHROME_WEB_STORE_PUBLISHER_ID is required/,
  );

  assert.throws(
    () =>
      resolveConfig({
        ...BASE_ENV,
        CHROME_WEB_STORE_API_VERSION: "v3",
      }),
    /Invalid CHROME_WEB_STORE_API_VERSION/,
  );
});

test("buildTokenRequest builds OAuth refresh token request", () => {
  const { url, options } = buildTokenRequest({
    clientId: "cid",
    clientSecret: "csec",
    refreshToken: "rtok",
  });

  assert.equal(url, TOKEN_URL);
  assert.equal(options.method, "POST");
  assert.equal(
    options.headers["Content-Type"],
    "application/x-www-form-urlencoded",
  );
  assert.equal(options.body.get("client_id"), "cid");
  assert.equal(options.body.get("client_secret"), "csec");
  assert.equal(options.body.get("refresh_token"), "rtok");
  assert.equal(options.body.get("grant_type"), "refresh_token");
});

test("buildUploadRequest builds v1 and v2 media upload requests", () => {
  const zipContent = Buffer.from("PK\x03\x04");

  const v1 = buildUploadRequest({
    accessToken: "tok",
    apiVersion: "v1",
    extensionId: "ext/1",
    itemName: null,
    zipContent,
  });
  assert.equal(v1.url, `${V1_UPLOAD_ROOT}/items/ext%2F1?uploadType=media`);
  assert.equal(v1.options.method, "PUT");
  assert.equal(v1.options.headers.Authorization, "Bearer tok");
  assert.equal(v1.options.headers["Content-Type"], "application/zip");
  assert.equal(v1.options.body, zipContent);

  const v2 = buildUploadRequest({
    accessToken: "tok",
    apiVersion: "v2",
    extensionId: "ext-1",
    itemName: "publishers/pub-1/items/ext-1",
    zipContent,
  });
  assert.equal(v2.url, `${UPLOAD_ROOT}/publishers/pub-1/items/ext-1:upload`);
  assert.equal(v2.options.method, "POST");
  assert.equal(v2.options.headers.Authorization, "Bearer tok");
  assert.equal(v2.options.headers["Content-Type"], "application/zip");
  assert.equal(v2.options.body, zipContent);
});

test("buildPublishRequest builds v1 and v2 publish requests", () => {
  const v1Default = buildPublishRequest({
    accessToken: "tok",
    apiVersion: "v1",
    deployPercentage: null,
    extensionId: "ext-1",
    itemName: null,
  });
  assert.equal(v1Default.url, `${V1_API_ROOT}/items/ext-1/publish`);
  assert.equal(v1Default.options.method, "POST");
  assert.equal(v1Default.options.body, undefined);

  const v1Staged = buildPublishRequest({
    accessToken: "tok",
    apiVersion: "v1",
    deployPercentage: "50",
    extensionId: "ext-1",
    itemName: null,
  });
  assert.equal(v1Staged.options.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(v1Staged.options.body), {
    target: "default",
    deployPercentage: "50",
  });

  const v2 = buildPublishRequest({
    accessToken: "tok",
    apiVersion: "v2",
    deployPercentage: "50",
    extensionId: "ext-1",
    itemName: "publishers/pub-1/items/ext-1",
  });
  assert.equal(v2.url, `${API_ROOT}/publishers/pub-1/items/ext-1:publish`);
  assert.equal(v2.options.method, "POST");
  assert.equal(v2.options.body, undefined);
});

test("buildSetDeployPercentageRequest and buildFetchStatusRequest target v2 endpoints", () => {
  const rollout = buildSetDeployPercentageRequest({
    accessToken: "tok",
    itemName: "publishers/pub-1/items/ext-1",
    deployPercentage: "20",
  });
  assert.equal(
    rollout.url,
    `${API_ROOT}/publishers/pub-1/items/ext-1:setPublishedDeployPercentage`,
  );
  assert.equal(rollout.options.method, "POST");
  assert.deepEqual(JSON.parse(rollout.options.body), { deployPercentage: 20 });

  const status = buildFetchStatusRequest({
    accessToken: "tok",
    itemName: "publishers/pub-1/items/ext-1",
  });
  assert.equal(status.url, `${API_ROOT}/publishers/pub-1/items/ext-1:fetchStatus`);
  assert.equal(status.options.method, "GET");
  assert.equal(status.options.headers.Authorization, "Bearer tok");

  assert.throws(() => validateDeployPercentage("0"), /from 1 to 100/);
  assert.throws(() => validateDeployPercentage("101"), /from 1 to 100/);
  assert.throws(() => validateDeployPercentage("abc"), /from 1 to 100/);
});

test("assertUploadAccepted and assertPublishAccepted catch store rejections", () => {
  assert.equal(
    assertUploadAccepted({ uploadState: "SUCCESS" }, "v1"),
    "succeeded",
  );
  assert.throws(
    () =>
      assertUploadAccepted(
        {
          uploadState: "FAILURE",
          itemError: [{ error_code: "PKG_INVALID_VERSION_NUMBER" }],
        },
        "v1",
      ),
    /Chrome Web Store upload failed/,
  );

  assert.equal(
    assertUploadAccepted({ uploadState: "SUCCEEDED" }, "v2"),
    "succeeded",
  );
  assert.equal(
    assertUploadAccepted({ uploadState: "IN_PROGRESS" }, "v2"),
    "in_progress",
  );
  assert.throws(
    () => assertUploadAccepted({ uploadState: "FAILED" }, "v2"),
    /Chrome Web Store upload failed/,
  );

  assert.doesNotThrow(() => assertPublishAccepted({ status: ["OK"] }, "v1"));
  assert.doesNotThrow(() =>
    assertPublishAccepted({ status: ["PUBLISHED_WITH_FRICTION"] }, "v1"),
  );
  assert.throws(
    () => assertPublishAccepted({ status: ["ITEM_NOT_UPDATABLE"] }, "v1"),
    /Chrome Web Store publish rejected/,
  );

  assert.doesNotThrow(() =>
    assertPublishAccepted({ state: "PENDING_REVIEW" }, "v2"),
  );
  assert.throws(
    () => assertPublishAccepted({ state: "REJECTED" }, "v2"),
    /Chrome Web Store publish rejected/,
  );
});

test("waitForAsyncUpload polls v2 fetchStatus without network until terminal state", async () => {
  const responses = [
    { lastAsyncUploadState: "IN_PROGRESS" },
    { lastAsyncUploadState: "SUCCEEDED" },
  ];
  const seenUrls = [];
  const fakeFetch = async (url) => {
    seenUrls.push(url);
    const body = responses.shift();
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      text: async () => JSON.stringify(body),
    };
  };

  const finalStatus = await waitForAsyncUpload({
    accessToken: "tok",
    itemName: "publishers/pub-1/items/ext-1",
    pollIntervalMs: 0,
    maxAttempts: 3,
    fetchImpl: fakeFetch,
    sleep: async () => {},
  });

  assert.equal(finalStatus.lastAsyncUploadState, "SUCCEEDED");
  assert.equal(seenUrls.length, 2);
  assert.equal(
    seenUrls[0],
    `${API_ROOT}/publishers/pub-1/items/ext-1:fetchStatus`,
  );

  await assert.rejects(
    () =>
      waitForAsyncUpload({
        accessToken: "tok",
        itemName: "publishers/pub-1/items/ext-1",
        pollIntervalMs: 0,
        maxAttempts: 2,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          statusText: "OK",
          text: async () => JSON.stringify({ lastAsyncUploadState: "FAILED" }),
        }),
        sleep: async () => {},
      }),
    /Chrome Web Store async upload failed/,
  );
});

test("checkAccessEffect signs in and reads the item without uploading", async () => {
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, method: options.method });
    const body = url === TOKEN_URL ? { access_token: "tok" } : { id: "ext-1" };
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      text: async () => JSON.stringify(body),
    };
  };
  const v2 = resolveConfig({
    ...BASE_ENV,
    CHROME_WEB_STORE_PUBLISHER_ID: "pub-1",
  });
  const v1 = resolveConfig(BASE_ENV);

  assert.deepEqual(await Effect.runPromise(checkAccessEffect(v2, fakeFetch)), {
    id: "ext-1",
  });
  await Effect.runPromise(checkAccessEffect(v1, fakeFetch));

  assert.deepEqual(calls, [
    { url: TOKEN_URL, method: "POST" },
    { url: `${API_ROOT}/${v2.itemName}:fetchStatus`, method: "GET" },
    { url: TOKEN_URL, method: "POST" },
    {
      url: `${V1_API_ROOT}/items/${BASE_ENV.CHROME_WEB_STORE_EXTENSION_ID}?projection=DRAFT`,
      method: "GET",
    },
  ]);
});

test("releaseEffect keeps a review unless it may replace it", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "chrome-web-store-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const log = t.mock.method(console, "log", () => {});
  const zipPath = path.join(directory, "extension.zip");
  await writeFile(zipPath, "zip");

  /** `states` holds the review state that each status read returns, in order. */
  async function release({
    states,
    env,
    cancelStatus = 200,
    flags = [],
    replaceReview = "true",
  }) {
    const outputFile = path.join(directory, "output");
    await writeFile(outputFile, "");
    log.mock.resetCalls();
    const calls = [];
    const remaining = [...states];
    const error = await Effect.runPromise(
      releaseEffect({
        args: parseCliArgs(
          ["--publish", "--skip-build", "--zip", zipPath, ...flags],
          { CHROME_WEB_STORE_REPLACE_REVIEW: replaceReview },
        ),
        config: resolveConfig({ ...BASE_ENV, ...env }),
        outputFile,
        reviewPollDelay: 0,
        fetchImpl: async (url, { signal }) => {
          assert.ok(signal instanceof AbortSignal);
          const call =
            /[:/](upload|publish|cancelSubmission|fetchStatus)\b/.exec(
              url,
            )?.[1] ?? "other";
          calls.push(call);
          const status = call === "cancelSubmission" ? cancelStatus : 200;
          const state =
            call === "fetchStatus" && remaining.length > 1
              ? remaining.shift()
              : remaining[0];
          const body = {
            fetchStatus: {
              submittedItemRevisionStatus: state && { state },
            },
            cancelSubmission: status === 200 ? null : { error: "provider detail" },
            upload: { uploadState: "SUCCEEDED" },
            publish: { state: "PENDING_REVIEW", status: ["OK"] },
            other: { access_token: "tok" },
          }[call];
          return {
            ok: status === 200,
            status,
            statusText: "",
            text: async () => (body ? JSON.stringify(body) : ""),
          };
        },
      }),
    ).then(
      () => null,
      (failure) => failure.message,
    );
    return {
      writes: calls.filter((call) => !["fetchStatus", "other"].includes(call)),
      output: await readFile(outputFile, "utf8"),
      error,
      warnings: log.mock.calls
        .map((call) => call.arguments[0])
        .filter((line) => line.startsWith("::warning")),
    };
  }

  const v2 = { CHROME_WEB_STORE_PUBLISHER_ID: "pub-1" };
  const clean = { output: "", error: null, warnings: [] };
  const released = { ...clean, writes: ["upload", "publish"] };
  const replaced = {
    ...clean,
    writes: ["cancelSubmission", "upload", "publish"],
  };

  await t.test("releases directly when nothing is in review", async () => {
    assert.deepEqual(await release({ states: ["REJECTED"], env: v2 }), released);
    assert.deepEqual(await release({ states: [undefined], env: v2 }), released);
    assert.deepEqual(await release({ states: ["PENDING_REVIEW"] }), released);
  });

  await t.test("cancels the review and waits until it has ended", async () => {
    assert.deepEqual(
      await release({
        states: ["PENDING_REVIEW", "PENDING_REVIEW", "CANCELLED"],
        env: v2,
      }),
      replaced,
    );
  });

  await t.test("releases when the review ended before the cancel", async () => {
    assert.deepEqual(
      await release({
        states: ["PENDING_REVIEW", "PUBLISHED"],
        env: v2,
        cancelStatus: 400,
      }),
      replaced,
    );
  });

  await t.test("leaves the review alone when Chrome refuses", async () => {
    const result = await release({
      states: ["PENDING_REVIEW"],
      env: v2,
      cancelStatus: 429,
    });
    assert.deepEqual(result.writes, ["cancelSubmission"]);
    assert.equal(result.output, "in_review=true\n");
    assert.equal(result.error, null);
    assert.match(result.warnings.join(), /HTTP 429/);
    assert.doesNotMatch(result.warnings.join(), /provider detail/);
  });

  await t.test("fails without an upload when the cancel breaks", async () => {
    const broken = await release({
      states: ["PENDING_REVIEW"],
      env: v2,
      cancelStatus: 500,
    });
    assert.deepEqual(broken.writes, ["cancelSubmission"]);
    assert.match(broken.error, /500/);

    const stuck = await release({ states: ["PENDING_REVIEW"], env: v2 });
    assert.deepEqual(stuck.writes, ["cancelSubmission"]);
    assert.match(stuck.error, /Still in review/);
  });

  await t.test("keeps the review by default and without a publish", async () => {
    for (const choice of [
      { replaceReview: "false" },
      { replaceReview: "" },
      { flags: ["--no-publish"] },
    ]) {
      const result = await release({
        states: ["PENDING_REVIEW"],
        env: v2,
        ...choice,
      });
      assert.deepEqual(result.writes, []);
      assert.equal(result.output, "in_review=true\n");
      assert.equal(result.warnings.length, 1);
    }
  });

  await t.test("keeps the review when there is no package", async () => {
    await rm(zipPath);
    const result = await release({ states: ["PENDING_REVIEW"], env: v2 });
    assert.deepEqual(result.writes, []);
    assert.match(result.error, /ENOENT/);
  });
});

test("waitForReviewEffect waits for the end of the review", async () => {
  const config = resolveConfig({
    ...BASE_ENV,
    CHROME_WEB_STORE_PUBLISHER_ID: "pub-1",
  });
  async function wait(answers, maxWait = "5 seconds") {
    let reads = 0;
    const fetchImpl = async (url) => {
      const answer = url === TOKEN_URL ? null : answers[Math.min(reads++, answers.length - 1)];
      return {
        ok: answer !== "outage",
        status: answer === "outage" ? 503 : 200,
        statusText: "",
        text: async () =>
          JSON.stringify({
            access_token: "tok",
            submittedItemRevisionStatus: { state: answer },
          }),
      };
    };
    const ended = await Effect.runPromise(
      waitForReviewEffect(config, { fetchImpl, pollDelay: 1, maxWait }),
    );
    return { ended, reads };
  }

  assert.deepEqual(await wait(["PENDING_REVIEW", "PUBLISHED"]), {
    ended: true,
    reads: 2,
  });
  assert.equal((await wait(["PENDING_REVIEW"], 50)).ended, false);
  assert.deepEqual(await wait(["outage", "PENDING_REVIEW", "REJECTED"]), {
    ended: true,
    reads: 3,
  });
  await assert.rejects(wait(["outage"]), /503/);

  let signInSignal;
  const hangingSignIn = (_url, { signal }) => {
    signInSignal = signal;
    return new Promise(() => {});
  };
  assert.equal(
    await Effect.runPromise(
      waitForReviewEffect(config, { fetchImpl: hangingSignIn, maxWait: 20 }),
    ),
    false,
  );
  assert.equal(signInSignal.aborted, true);
});
