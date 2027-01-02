import { expect, it } from "vitest";
import { getChatReferenceIds } from "./chat-reference-ids";

it("reads the references of stored messages and of the text in a live editor", () => {
  const stored = {
    type: "memex-reference",
    attrs: { contentId: "stored-page", selectorId: null },
  };
  const live = {
    type: "memex-inline-reference",
    attrs: { contentId: "live-page", selectorId: "live-passage" },
  };
  expect([
    ...getChatReferenceIds({
      existingReferenceIds: ["loaded"],
      referenceMap: { cited: 1 },
      messages: [
        { id: 1, content: { type: "doc", content: [stored] } },
        {
          id: 3,
          content: {
            type: "doc",
            content: [{ type: "paragraph", content: [live] }],
          },
        },
      ],
    }),
  ]).toEqual(["loaded", "cited", "stored-page", "live-page", "live-passage"]);
});
