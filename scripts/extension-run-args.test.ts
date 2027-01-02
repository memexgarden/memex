import assert from "node:assert/strict";
import { basename, resolve } from "node:path";
import { test } from "node:test";
import {
  chromeDisplayArgs,
  defaultHeadlessUserAgent,
} from "../testing/e2e/extension/chrome-provider.ts";
import { extensionParts } from "../testing/e2e/extension/namespace.ts";
import { startPageServer } from "../testing/e2e/extension/page-server.ts";
import {
  DEFAULT_FAST_FAIL_LIMIT,
  parseExtensionRunArgs,
  resolveExtensionTraceMode,
  resolveExtensionVideoMode,
  selectPartsForArgs,
} from "../testing/e2e/extension/run-args.ts";

const timeout = ["--assertion-timeout", "20000"];
const fastDefaults = [...timeout, "--video", "off"];

test("default invocation leaves e2eArgs uncapped and unfiltered", () => {
  const parsed = parseExtensionRunArgs([], {});
  assert.deepEqual(parsed, {
    skipBuild: false,
    prepareArgs: [],
    e2eArgs: timeout,
    filtered: false,
    fastFail: false,
    maxFailures: undefined,
  });
});

test("strips --skip-build into prepareArgs", () => {
  const parsed = parseExtensionRunArgs(
    ["--skip-build", "scenarios/extension/signed-in/save-page.e2e.ts"],
    {},
  );
  assert.equal(parsed.skipBuild, true);
  assert.deepEqual(parsed.prepareArgs, ["--skip-build"]);
  assert.deepEqual(parsed.e2eArgs, [
    "scenarios/extension/signed-in/save-page.e2e.ts",
    ...timeout,
  ]);
  assert.equal(parsed.filtered, true);
  assert.equal(parsed.fastFail, false);
});

test("--fast-fail injects default --max-failures without marking filtered", () => {
  const parsed = parseExtensionRunArgs(["--fast-fail"], {});
  assert.equal(parsed.fastFail, true);
  assert.equal(parsed.maxFailures, DEFAULT_FAST_FAIL_LIMIT);
  assert.deepEqual(parsed.e2eArgs, [
    "--max-failures",
    String(DEFAULT_FAST_FAIL_LIMIT),
    ...fastDefaults,
  ]);
  assert.equal(parsed.filtered, false);
});

test("--fast-fail=<n> sets custom limit and overrides earlier --fast-fail", () => {
  const parsed = parseExtensionRunArgs(["--fast-fail", "--fast-fail=3"], {});
  assert.equal(parsed.fastFail, true);
  assert.equal(parsed.maxFailures, 3);
  assert.deepEqual(parsed.e2eArgs, ["--max-failures", "3", ...fastDefaults]);
  assert.equal(parsed.filtered, false);
});

test("explicit --max-failures on CLI is preserved without duplicating", () => {
  for (const cli of [
    ["--fast-fail", "--max-failures", "5"],
    ["--fast-fail=2", "--max-failures=4"],
  ]) {
    const parsed = parseExtensionRunArgs(cli, {});
    assert.equal(parsed.fastFail, true);
    assert.equal(
      parsed.e2eArgs.filter((arg) => arg.startsWith("--max-failures")).length,
      1,
    );
    assert.equal(parsed.filtered, false);
  }
  const spaceSeparated = parseExtensionRunArgs(
    ["--fast-fail", "--max-failures", "5"],
    {},
  );
  assert.deepEqual(spaceSeparated.e2eArgs, [
    "--max-failures",
    "5",
    ...fastDefaults,
  ]);
  assert.equal(spaceSeparated.maxFailures, 5);

  const equalsForm = parseExtensionRunArgs(
    ["--fast-fail=2", "--max-failures=4"],
    {},
  );
  assert.deepEqual(equalsForm.e2eArgs, ["--max-failures=4", ...fastDefaults]);
  assert.equal(equalsForm.maxFailures, 4);
});

test("env E2E_EXTENSION_FAST_FAIL and E2E_EXTENSION_MAX_FAILURES enable fast-fail locally", () => {
  const fromFlag = parseExtensionRunArgs([], {
    E2E_EXTENSION_FAST_FAIL: "1",
  });
  assert.equal(fromFlag.fastFail, true);
  assert.equal(fromFlag.maxFailures, 2);
  assert.deepEqual(fromFlag.e2eArgs, ["--max-failures", "2", ...fastDefaults]);

  const fromLimit = parseExtensionRunArgs([], {
    E2E_EXTENSION_MAX_FAILURES: "4",
  });
  assert.equal(fromLimit.fastFail, true);
  assert.equal(fromLimit.maxFailures, 4);
  assert.deepEqual(fromLimit.e2eArgs, ["--max-failures", "4", ...fastDefaults]);

  const cliOverridesEnv = parseExtensionRunArgs(["--fast-fail=1"], {
    E2E_EXTENSION_MAX_FAILURES: "4",
  });
  assert.equal(cliOverridesEnv.maxFailures, 1);
  assert.deepEqual(cliOverridesEnv.e2eArgs, [
    "--max-failures",
    "1",
    ...fastDefaults,
  ]);

  const bareCliUsesEnvLimit = parseExtensionRunArgs(["--fast-fail"], {
    E2E_EXTENSION_MAX_FAILURES: "4",
  });
  assert.equal(bareCliUsesEnvLimit.maxFailures, 4);
  assert.deepEqual(bareCliUsesEnvLimit.e2eArgs, [
    "--max-failures",
    "4",
    ...fastDefaults,
  ]);

  const disabled = parseExtensionRunArgs([], {
    E2E_EXTENSION_FAST_FAIL: "0",
  });
  assert.equal(disabled.fastFail, false);
  assert.deepEqual(disabled.e2eArgs, timeout);
});

test("CI=true ignores implicit fast-fail env vars", () => {
  for (const ciValue of ["true", "1", "yes"]) {
    const parsed = parseExtensionRunArgs(["--assertion-timeout", "20000"], {
      CI: ciValue,
      E2E_EXTENSION_FAST_FAIL: "1",
      E2E_EXTENSION_MAX_FAILURES: "2",
    });
    assert.equal(parsed.fastFail, false, `CI=${ciValue}`);
    assert.equal(parsed.maxFailures, undefined, `CI=${ciValue}`);
    assert.deepEqual(parsed.e2eArgs, ["--assertion-timeout", "20000"]);
    assert.equal(parsed.filtered, false);
  }

  const ciFalse = parseExtensionRunArgs([], {
    CI: "false",
    E2E_EXTENSION_FAST_FAIL: "1",
  });
  assert.equal(ciFalse.fastFail, true);
  assert.deepEqual(ciFalse.e2eArgs, ["--max-failures", "2", ...fastDefaults]);
});

test("video flags forward --video=off / --video off and translate --no-video", () => {
  const equals = parseExtensionRunArgs(["--video=off"], {});
  assert.deepEqual(equals.e2eArgs, ["--video=off", ...timeout]);
  assert.equal(equals.filtered, false);

  const spaced = parseExtensionRunArgs(["--video", "off"], {});
  assert.deepEqual(spaced.e2eArgs, ["--video", "off", ...timeout]);
  assert.equal(spaced.filtered, false);

  const shorthand = parseExtensionRunArgs(["--no-video"], {});
  assert.deepEqual(shorthand.e2eArgs, ["--video", "off", ...timeout]);
  assert.equal(shorthand.filtered, false);

  const bareWithFastFail = parseExtensionRunArgs(
    ["--video", "--fast-fail"],
    {},
  );
  assert.deepEqual(bareWithFastFail.e2eArgs, [
    "--video",
    "--max-failures",
    "2",
    ...timeout,
  ]);
  assert.equal(bareWithFastFail.filtered, false);
});

test("space-separated e2e string option values are never misclassified as filtered", () => {
  const nonFilterArgs = [
    "--assertion-timeout",
    "20000",
    "--action-timeout",
    "15000",
    "--max-failures",
    "2",
    "--max-duration",
    "120000",
    "--retries",
    "1",
    "--workers",
    "1",
    "--repeat-each",
    "2",
    "--video",
    "off",
    "--trace",
    "retain-on-failure",
    "--output",
    ".artifacts/custom",
    "--reporter",
    "list,junit",
    "--tag-mode",
    "all",
    "--target",
    "extension",
    "--agent",
    "default",
    "--cache-dir",
    ".e2e/cache",
    "--timings",
    "timings.json",
    "--shard",
    "1/2",
  ];
  const parsed = parseExtensionRunArgs(nonFilterArgs, {});
  assert.equal(parsed.filtered, false);
  assert.deepEqual(parsed.e2eArgs, nonFilterArgs);

  for (const filterArgs of [
    ["--grep", "save page"],
    ["--grep-invert", "slow"],
    ["--tag", "smoke"],
    ["--exclude-tag", "flaky"],
    ["--last-failed"],
    ["--changed-since", "origin/main"],
    ["--video", "off", "scenarios/extension/signed-in/save-page.e2e.ts"],
    ["--fast-fail", "--", "scenarios/extension/signed-in/save-page.e2e.ts"],
  ]) {
    const res = parseExtensionRunArgs(filterArgs, {});
    assert.equal(res.filtered, true, filterArgs.join(" "));
  }
});

test("inserts injected --max-failures before -- separator", () => {
  const parsed = parseExtensionRunArgs(
    ["--fast-fail", "--", "scenarios/extension/signed-in/save-page.e2e.ts"],
    {},
  );
  assert.deepEqual(parsed.e2eArgs, [
    "--max-failures",
    "2",
    ...fastDefaults,
    "--",
    "scenarios/extension/signed-in/save-page.e2e.ts",
  ]);
  assert.equal(parsed.filtered, true);
});

test("rejects invalid flag and env values", () => {
  for (const badArg of [
    "--fast-fail=",
    "--fast-fail=0",
    "--fast-fail=-1",
    "--fast-fail=1.5",
    "--fast-fail=abc",
    "--skip-build=true",
    "--no-video=true",
    "--no-trace=false",
  ]) {
    assert.throws(() => parseExtensionRunArgs([badArg], {}), badArg);
  }
  for (const badEnv of [
    { E2E_EXTENSION_FAST_FAIL: "yes" },
    { E2E_EXTENSION_MAX_FAILURES: "0" },
    { E2E_EXTENSION_MAX_FAILURES: "-2" },
    { E2E_EXTENSION_MAX_FAILURES: "2.5" },
    { E2E_EXTENSION_MAX_FAILURES: "two" },
  ]) {
    assert.throws(
      () => parseExtensionRunArgs([], badEnv),
      JSON.stringify(badEnv),
    );
  }
});

test("video and trace modes default to retain-on-failure and validate values", () => {
  assert.equal(resolveExtensionTraceMode({}), "retain-on-failure");
  assert.equal(
    resolveExtensionTraceMode({ E2E_EXTENSION_TRACE: "  " }),
    "retain-on-failure",
  );
  assert.equal(resolveExtensionVideoMode({}), "retain-on-failure");
  assert.equal(
    resolveExtensionVideoMode({ E2E_EXTENSION_VIDEO: "  " }),
    "retain-on-failure",
  );
  for (const mode of [
    "off",
    "on",
    "retain-on-failure",
    "on-first-retry",
    "on-all-retries",
  ]) {
    assert.equal(
      resolveExtensionTraceMode({ E2E_EXTENSION_TRACE: mode }),
      mode,
    );
    assert.equal(
      resolveExtensionVideoMode({ E2E_EXTENSION_VIDEO: mode }),
      mode,
    );
  }
  assert.throws(
    () => resolveExtensionTraceMode({ E2E_EXTENSION_TRACE: "always" }),
    /E2E_EXTENSION_TRACE must be one of/,
  );
  assert.throws(() =>
    resolveExtensionVideoMode({ E2E_EXTENSION_VIDEO: "always" }),
  );
});

test("explicit assertion timeouts win before the option separator", () => {
  for (const cli of [
    ["--assertion-timeout", "7000"],
    ["--assertion-timeout=9000"],
  ]) {
    const parsed = parseExtensionRunArgs(cli, {});
    assert.deepEqual(parsed.e2eArgs, cli);
    assert.equal(parsed.filtered, false);
  }
  const positionals = ["--", "--assertion-timeout=9000", "--no-trace"];
  assert.deepEqual(parseExtensionRunArgs(positionals, {}).e2eArgs, [
    ...timeout,
    ...positionals,
  ]);
});

test("trace overrides are independent of fast-fail video defaults", () => {
  const parsed = parseExtensionRunArgs(["--fast-fail", "--no-trace"], {
    E2E_EXTENSION_TRACE: "on",
  });
  assert.equal(parsed.filtered, false);
  assert.deepEqual(parsed.e2eArgs, [
    "--trace",
    "off",
    "--max-failures",
    "2",
    ...fastDefaults,
  ]);
  for (const cli of [
    ["--trace"],
    ["--trace=on"],
    ["--trace", "on-first-retry"],
  ]) {
    const explicit = parseExtensionRunArgs(cli, {});
    assert.equal(explicit.filtered, false);
    assert.deepEqual(explicit.e2eArgs, [...cli, ...timeout]);
  }
});

test("fast-fail respects explicit video choices and leaves CI defaults alone", () => {
  for (const cli of [
    ["--video=on"],
    ["--video", "retain-on-failure"],
    ["--no-video"],
  ]) {
    const parsed = parseExtensionRunArgs(["--fast-fail", ...cli], {});
    assert.deepEqual(parsed.e2eArgs, [
      ...(cli[0] === "--no-video" ? ["--video", "off"] : cli),
      "--max-failures",
      "2",
      ...timeout,
    ]);
  }
  for (const env of [{ E2E_EXTENSION_VIDEO: "on" }, { CI: "true" }]) {
    assert.deepEqual(parseExtensionRunArgs(["--fast-fail"], env).e2eArgs, [
      "--max-failures",
      "2",
      ...timeout,
    ]);
  }
});

test("headless Chrome uses a desktop identity, headed Chrome keeps its own", () => {
  assert.match(defaultHeadlessUserAgent("darwin"), /Macintosh; Intel Mac OS X/);
  assert.match(defaultHeadlessUserAgent("linux"), /X11; Linux x86_64/);
  assert.match(defaultHeadlessUserAgent("win32"), /Windows NT/);
  const desktop = defaultHeadlessUserAgent(process.platform);
  assert.match(desktop, / Chrome\/\d+.* Safari\//);
  assert.doesNotMatch(desktop, /HeadlessChrome/);
  assert.deepEqual(chromeDisplayArgs({}), [
    "--headless=new",
    `--user-agent=${desktop}`,
  ]);
  assert.deepEqual(chromeDisplayArgs({ E2E_EXTENSION_HEADED: "1" }), []);
  const override = defaultHeadlessUserAgent(
    process.platform === "darwin" ? "linux" : "darwin",
  );
  for (const headed of ["0", "1"]) {
    assert.deepEqual(
      chromeDisplayArgs({
        E2E_EXTENSION_HEADED: headed,
        E2E_EXTENSION_USER_AGENT: ` ${override} `,
      }),
      [
        ...(headed === "1" ? [] : ["--headless=new"]),
        `--user-agent=${override}`,
      ],
    );
  }
});

test("page servers reuse the worker certificate on independent loopback ports", async (t) => {
  const first = await startPageServer();
  t.after(first.close);
  const second = await startPageServer();
  t.after(second.close);
  function replay(args: string[]) {
    const pin = args.find((arg) =>
      arg.startsWith("--ignore-certificate-errors-spki-list="),
    );
    const port = /127\.0\.0\.1:(\d+)/.exec(args.join(" "))?.[1];
    assert.ok(pin && port);
    return { pin, port };
  }
  const a = replay(first.args);
  const b = replay(second.args);
  assert.equal(a.pin, b.pin);
  assert.notEqual(a.port, b.port);
});

const parts = extensionParts({ E2E_EXTENSION_FRESH_SHARDS: "2" });
const savedPage = "scenarios/extension/signed-in/save-page.e2e.ts";
function select(...args: string[]) {
  return selectPartsForArgs(parts, parseExtensionRunArgs(args, {}));
}

test("exact paths select only the owning shards, including file:line and basename", () => {
  const owner = parts.find((part) => part.files.includes(savedPage));
  assert.ok(owner);
  for (const path of [
    savedPage,
    `./${savedPage}:12`,
    `testing/e2e/${savedPage}`,
    savedPage.replaceAll("/", "\\"),
    `./testing/e2e/${savedPage}:12`,
    resolve("testing/e2e", savedPage),
    "signed-in/save-page.e2e.ts",
    basename(savedPage),
    `${basename(savedPage)}:12`,
  ]) {
    assert.deepEqual(
      select("--fast-fail", "--trace", "off", "--", path),
      [owner],
      path,
    );
  }
  const fresh = parts.find((part) => part.mode === "fresh");
  assert.ok(fresh);
  assert.deepEqual(select(savedPage, fresh.files[0]!, savedPage), [
    fresh,
    owner,
  ]);
});

test("unknown files, directories, globs and non-file filters keep all shards", () => {
  for (const args of [
    [],
    ["--video", "off"],
    ["missing.e2e.ts"],
    [savedPage, "scenarios/extension/fresh-install"],
    [savedPage, "*.e2e.ts"],
    [savedPage, "?.e2e.ts"],
    [savedPage, "[ab].e2e.ts"],
    [savedPage, "--grep", "save"],
    [savedPage, "--grep-invert=save"],
    [savedPage, "--tag", "smoke"],
    [savedPage, "--exclude-tag=slow"],
    [savedPage, "--last-failed"],
    [savedPage, "--changed-since", "origin/main"],
  ]) {
    assert.deepEqual(select(...args), parts, args.join(" "));
  }
});
