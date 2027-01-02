import { describe, expect, test } from "vitest";
import { normalizeDateFromFreeText } from "./index";

describe("normalizeDateFromFreeText", () => {
  test.each([
    "February 29, 2023",
    "30 February 2024",
    "April 31st, 2024",
    "02/30/2024",
    "2024/04/31",
  ])("rejects a calendar day that rolls forward in %s", (value) => {
    expect(normalizeDateFromFreeText(value)).toBeNull();
  });

  test("keeps a time on the first day of the month", () => {
    expect(normalizeDateFromFreeText("March 1, 2024 12:30")).toBe(
      Date.UTC(2024, 2, 1, 12, 30),
    );
  });

  test.each(["February 29, 2024", "29 February 2024", "02/29/2024"])(
    "preserves the leap day in %s",
    (value) => {
      expect(normalizeDateFromFreeText(value)).toBe(Date.UTC(2024, 1, 29));
    },
  );
});
