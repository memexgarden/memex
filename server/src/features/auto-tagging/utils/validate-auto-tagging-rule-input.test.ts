import { expect, it } from "vitest";
import { validateAutoTaggingRuleInput } from "./validate-auto-tagging-rule-input";

const TAG_ID = "00000000-0000-0000-0000-000000000000";
// The example of the public API reference.
const documentedRule = {
  tag_id: TAG_ID,
  enabled: false,
  text_queries: ["vector databases"],
  ai_prompt: "Content about vector databases",
};

it.each([
  [undefined, "data is required"],
  [[], "data is required"],
  [{}, "At least one tag is required for auto-tagging"],
  [{ add_tag_ids: [" "] }, "At least one tag is required for auto-tagging"],
  [{ ...documentedRule, id: 7 }, "id must be a UUID"],
  [{ ...documentedRule, tag_id: "news" }, "tag_id must be a UUID"],
  [
    { ...documentedRule, add_tag_ids: [7] },
    "add_tag_ids must be an array of UUIDs",
  ],
  [{ ...documentedRule, enabled: "no" }, "enabled must be a boolean"],
  [
    { ...documentedRule, text_queries: "vector databases" },
    "text_queries must be an array of strings",
  ],
  [{ ...documentedRule, ai_prompt: {} }, "ai_prompt must be a string"],
  [
    { ...documentedRule, content_types: ["webpage"] },
    "content_types must be an array of supported content types",
  ],
  [
    { ...documentedRule, condition_expression: { type: "keyword" } },
    "condition_expression is not a valid condition",
  ],
])("refuses %j", (data, message) => {
  expect(() => validateAutoTaggingRuleInput(data)).toThrow(
    expect.objectContaining({
      httpStatus: 400,
      errorCode: "invalid_auto_tagging_rule",
      message,
    }),
  );
});
