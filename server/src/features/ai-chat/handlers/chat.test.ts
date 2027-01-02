import { Effect } from "effect";
import { expect, it } from "vitest";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { llmRequestNonStreaming } from "./chat";

const SECRET = "do-not-log-this-text";
const VALID = [
  { role: "system", content: SECRET },
  { role: "user", content: [{ type: "text", text: SECRET }] },
];

async function ask(messages: unknown) {
  const warnings: unknown[][] = [];
  const answer = await llmRequestNonStreaming(
    { messages, modelSelection: { kind: "auto" } } as never,
    {
      userId: "user-1",
      request: new Request("https://memex.test/functions"),
      services: {
        logger: { warn: (...entry: unknown[]) => warnings.push(entry) },
      },
      aiChatWorkflow: { requestNonStreaming: () => Effect.succeed("answer") },
    } as unknown as FunctionHandlerDeps,
  );
  return { answer, warnings };
}

it("reports nothing for messages with a text or a list of parts", async () => {
  expect(await ask(VALID)).toEqual({ answer: "answer", warnings: [] });
});

it.each([
  [undefined, "messages must be a list"],
  [
    [...VALID, { role: "user", content: { SECRET } }],
    "messages[2] must have a role and a text or a list of parts",
  ],
  [
    [{ role: "user", content: [SECRET] }],
    "messages[0] must have a role and a text or a list of parts",
  ],
  [[null], "messages[0] must have a role and a text or a list of parts"],
])(
  "reports messages of an unknown shape and still answers: %j",
  async (messages, problem) => {
    expect(await ask(messages)).toEqual({
      answer: "answer",
      warnings: [
        [
          "Input would be refused",
          { functionName: "llm-request-non-streaming-fn", problem },
        ],
      ],
    });
  },
);
