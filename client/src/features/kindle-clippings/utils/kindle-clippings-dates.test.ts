import { expect, it } from "vitest";
import { parseKindleClippingsText } from "./kindle-clippings";

// Lines of the public Kindle export that testing/e2e/files/README.md names.
const US_LINES = [
  "Added on Sunday, March 1, 2015 10:55:59 PM",
  "Added on Thursday, April 23, 2015 7:14:44 AM",
];

function dateOf(added: string) {
  const { highlights } = parseKindleClippingsText(
    `Walden (Thoreau, Henry David)\n- Your Highlight on page 74 | Location 1218-1218 | ${added}\n\nBooks must be read.\n==========\n`,
  );
  expect(highlights).toHaveLength(1);
  return highlights[0]?.addedOn;
}

it("reads the dates of a Kindle in the United States", () => {
  expect(US_LINES.map(dateOf)).toEqual([
    "2015-03-01 22:55:59",
    "2015-04-23 07:14:44",
  ]);
});

it.each([
  ["Added on Sunday, March 1, 2015 12:05:00 AM", "2015-03-01 00:05:00"],
  ["Added on Sunday, March 1, 2015 12:05:00 PM", "2015-03-01 12:05:00"],
  ["Added on Saturday, 16 January 2016 23:35:49", "2016-01-16 23:35:49"],
])("reads %s", (line, date) => {
  expect(dateOf(line)).toBe(date);
});

it("gives no date when the month and the day can be exchanged", () => {
  expect(dateOf("Added on 3/4/2015 10:55:59 PM")).toBeUndefined();
});
