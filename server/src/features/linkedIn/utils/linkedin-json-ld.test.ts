import { expect, it } from "vitest";
import { decodeHtmlEntities } from "./linkedin-json-ld";

it.each(["&#1114112;", "&#x110000;", "&#xD800;"])(
  "preserves %s while decoding valid LinkedIn metadata",
  (entity) => {
    expect(decodeHtmlEntities(entity + " urn&#58;li&#x3a;activity")).toBe(
      entity + " urn:li:activity",
    );
  },
);
