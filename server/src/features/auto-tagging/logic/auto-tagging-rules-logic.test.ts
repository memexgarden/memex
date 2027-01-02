/** Backend entry: `create-auto-tagging-rule`, with the real database. */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { CreateAutoTaggingRuleInput } from "@app/common/features/auto-tagging/types";
import {
  createTestBackend,
  type TestBackend,
  type TestUser,
} from "../../core/tests/api";
import { createAutoTaggingRule } from "../handlers/auto-tagging-rules";
import {
  createAiPromptRulesKit,
  pointBackendCodeAtNamespace,
  ScriptedProviderRuntimeService,
} from "../testing/test-ai-prompt-rules";

let backend: TestBackend;
let kit: ReturnType<typeof createAiPromptRulesKit>;

beforeAll(async () => {
  backend = await createTestBackend();
  pointBackendCodeAtNamespace(backend);
  kit = createAiPromptRulesKit(backend);
}, 60_000);
afterAll(() => backend?.close());

async function setup() {
  const user = await backend.createUser();
  const tagId = await kit.createTag(user, "Databases");
  const { deps } = kit.inProcessDeps({
    user,
    providerRuntime: new ScriptedProviderRuntimeService(() => {
      throw new Error("The creation of a rule asks no model");
    }),
  });
  const create = (data: unknown) =>
    createAutoTaggingRule({ data } as CreateAutoTaggingRuleInput, deps);
  return { user, tagId, create };
}

async function readRules(user: TestUser) {
  const { rows } = await backend.db.query(
    `select id, tag_id, add_tag_ids, enabled, text_queries, ai_prompt,
            content_types, condition_expression
       from public.user_auto_tagging_rules where user_id = $1`,
    [user.id],
  );
  return rows;
}

// The example of the public API reference.
const documentedRule = {
  enabled: false,
  text_queries: ["vector databases"],
  ai_prompt: "Content about vector databases",
};
const notTagged = (tagId: string) => ({
  type: "not",
  child: { type: "tag", tagId },
});

it.each([
  {
    name: "the documented rule",
    input: (tagId: string) => ({ ...documentedRule, tag_id: tagId }),
    stored: () => ({}),
  },
  {
    name: "a rule whose tag list has spaces and a blank entry",
    input: (tagId: string) => ({
      ...documentedRule,
      add_tag_ids: [` ${tagId} `, ""],
    }),
    stored: () => ({}),
  },
  {
    name: "a rule with empty fields, a content type and a condition",
    input: (tagId: string) => ({
      ...documentedRule,
      tag_id: tagId,
      add_tag_ids: null,
      ai_prompt: null,
      enabled: null,
      content_types: ["web"],
      condition_expression: notTagged(tagId),
    }),
    stored: (tagId: string) => ({
      ai_prompt: null,
      content_types: ["web"],
      condition_expression: notTagged(tagId),
    }),
  },
])("stores $name", async ({ input, stored }) => {
  const { user, tagId, create } = await setup();

  const { ruleId } = await create(input(tagId));

  expect(await readRules(user)).toEqual([
    {
      ...documentedRule,
      id: ruleId,
      tag_id: tagId,
      add_tag_ids: [tagId],
      content_types: [],
      condition_expression: null,
      ...stored(tagId),
    },
  ]);
});

it("stores no rule with a condition that the rule would ignore", async () => {
  const { user, tagId, create } = await setup();

  await expect(
    create({
      ...documentedRule,
      tag_id: tagId,
      condition_expression: { type: "keyword" },
    }),
  ).rejects.toMatchObject({
    httpStatus: 400,
    errorCode: "invalid_auto_tagging_rule",
  });

  expect(await readRules(user)).toEqual([]);
});
