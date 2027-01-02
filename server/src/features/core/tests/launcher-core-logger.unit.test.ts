import { afterEach, expect, it, vi } from "vitest";
import { coreLogger } from "../../../../launcher/core-logger.mjs";

afterEach(() => vi.restoreAllMocks());

it("writes the type and position of an error, but not its text", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const error = Object.assign(
    new TypeError("connect postgresql://owner:secret@db/memex\nof Ada"),
    { code: "ECONNREFUSED" },
  );

  coreLogger.error("[core:functions] load/request failed:", error);
  coreLogger.error("[core] interrupted saves could not resume:", "secret");

  const [[message, details], second] = log.mock.calls;
  expect(message).toBe("[core:functions] load/request failed:");
  expect(details).toMatch(
    /^TypeError ECONNREFUSED\n\s+at .*launcher-core-logger/,
  );
  expect(details).not.toMatch(/secret|Ada/);
  expect(second).toEqual([
    "[core] interrupted saves could not resume:",
    "UnknownError",
  ]);
});
