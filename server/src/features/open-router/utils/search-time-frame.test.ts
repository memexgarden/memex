import { describe, expect, it } from "vitest";
import { resolveSearchTimeFrame } from "./search-time-frame";

describe("resolveSearchTimeFrame", () => {
  it.each([
    ["today", "2026-12-30", "2026-12-30", "2026-12-30"],
    ["yesterday", "2026-01-01", "2025-12-31", "2025-12-31"],
    ["yesterday evening", "2026-12-28", "2026-12-27", "2026-12-27"],
    ["this week", "2026-12-30", "2026-12-28", "2026-12-30"],
    ["last week", "2026-12-30", "2026-12-21", "2026-12-30"],
    ["last week", "2027-01-03", "2026-12-21", "2027-01-03"],
    ["this month", "2026-12-30", "2026-12-01", "2026-12-30"],
    ["last month", "2026-12-28", "2026-11-01", "2026-11-30"],
    ["last month", "2026-01-31", "2025-12-01", "2025-12-31"],
    ["this year", "2026-12-28", "2026-01-01", "2026-12-28"],
    ["last year", "2026-12-28", "2025-01-01", "2025-12-31"],
    ["last 2 weeks", "2026-12-28", "2026-12-14", "2026-12-28"],
    ["Last 10 days", "2026-01-05", "2025-12-26", "2026-01-05"],
    ["last 3 months", "2026-05-31", "2026-02-28", "2026-05-31"],
    ["last 2 years", "2028-02-29", "2026-02-28", "2028-02-29"],
  ])("resolves %s on %s", (period, today, from, to) => {
    expect(resolveSearchTimeFrame(period, today)).toEqual({ from, to });
  });

  it("keeps an open bound of explicit dates", () => {
    expect(
      resolveSearchTimeFrame({ from: "2025-06-01" }, "2026-12-28"),
    ).toEqual({ from: "2025-06-01", to: undefined });
  });

  it("sets no filter for an unknown period", () => {
    expect(resolveSearchTimeFrame("saved", "2026-12-28")).toBeUndefined();
  });

  it("rejects a date that does not exist", () => {
    expect(() =>
      resolveSearchTimeFrame({ from: "2026-02-30" }, "2026-12-28"),
    ).toThrow();
  });
});
