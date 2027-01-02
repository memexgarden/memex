import { expect, it } from "vitest";
import { getLinkedInActivityIdFromValue } from "./linkedin-activity-url";

const POST = "urn:li:activity:7380614571904040960";

it.each(["&#1114112;", "&#x110000;", "&#xD800;"])(
  "finds the post in a value with the invalid entity %s",
  (entity) => {
    expect(getLinkedInActivityIdFromValue(`${entity} ${POST}`)).toBe(
      "7380614571904040960",
    );
  },
);

it("reads a post whose colons are entities", () => {
  expect(getLinkedInActivityIdFromValue(POST.replaceAll(":", "&#58;"))).toBe(
    "7380614571904040960",
  );
});
