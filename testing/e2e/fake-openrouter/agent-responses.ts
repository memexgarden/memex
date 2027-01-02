import type { ServerResponse } from "node:http";
import { setTimeout as wait } from "node:timers/promises";

interface ResponsesRequest {
  model: string;
  input: {
    type?: string;
    role?: string;
    content?: { type: string; text?: string }[];
  }[];
}

const SENTENCE = "This is the fixed answer of the fake model. ";
const ESSAY = /(\d+)-word essay/;
const LIST = "- **Red**\n- **Green**\n- **Blue**";
const ESSAY_PART_MS = 250;
/** "a 100-word essay": all text comes at once, and the reply stays open. */
const SHORT_ESSAY_WORDS = 100;
const SHORT_ESSAY_MS = 12_000;

const ESSAY_END = "End of the essay.";
/** What the agent puts after a turn that the person stopped. */
const TURN_ABORTED = "<turn_aborted>";

function textOf({ content }: ResponsesRequest["input"][number]): string {
  return (content ?? []).map((part) => part.text ?? "").join("\n");
}

function essaySeconds(words: number, steered: boolean): number {
  // The queued follow-up test sends a second steer during the first.
  if (steered) return 5;
  if (words >= 3000) return 25; // Retry a stop after its ten-second timeout.
  if (words >= 2500) return 16; // Edit the queue at four viewport/theme combinations.
  return 12;
}

function answerParts({ input }: ResponsesRequest) {
  const essayAt = input.findLastIndex(
    (item) => item.role === "user" && ESSAY.test(textOf(item)),
  );
  const isOpen =
    essayAt >= 0 &&
    !input
      .slice(essayAt + 1)
      .some((item) =>
        [ESSAY_END, TURN_ABORTED].some((end) => textOf(item).includes(end)),
      );
  const lastUser = input.findLastIndex((item) => item.role === "user");
  if (isOpen) {
    const words = Number(ESSAY.exec(textOf(input[essayAt]!))![1]);
    if (words <= SHORT_ESSAY_WORDS) {
      return { parts: [SENTENCE + ESSAY_END], pauseMs: SHORT_ESSAY_MS };
    }
    const seconds = essaySeconds(words, lastUser > essayAt);
    return { parts: essay(seconds), pauseMs: ESSAY_PART_MS };
  }
  const question = lastUser >= 0 ? textOf(input[lastUser]!) : "";
  const answer = /bullet list/i.test(question) ? LIST : SENTENCE.trim();
  return { parts: [answer], pauseMs: 0 };
}

function essay(seconds: number): string[] {
  const parts = (seconds * 1000) / ESSAY_PART_MS;
  const text = Array.from({ length: parts }, (_, index) =>
    index % 20 === 0 ? `\n\n## Part ${index / 20 + 1}\n\n` : SENTENCE,
  );
  return [...text, ESSAY_END];
}

/** Streams the answer to an agent as OpenRouter's Responses API does. */
export async function streamAgentResponse(
  request: ResponsesRequest,
  response: ServerResponse,
): Promise<void> {
  const { parts, pauseMs } = answerParts(request);
  const id = `fake-response-${crypto.randomUUID()}`;
  const itemId = `fake-message-${crypto.randomUUID()}`;
  const base = { id, object: "response", model: request.model };
  let sequence = 0;
  const send = (type: string, data: object) => {
    const event = { type, sequence_number: sequence++, ...data };
    response.write(`event: ${type}\ndata: ${JSON.stringify(event)}\n\n`);
  };
  const item = (status: string, text: string) => ({
    id: itemId,
    type: "message",
    role: "assistant",
    status,
    content: text ? [{ type: "output_text", text, annotations: [] }] : [],
  });

  response.writeHead(200, { "content-type": "text/event-stream" });
  send("response.created", {
    response: { ...base, status: "in_progress", output: [] },
  });
  send("response.output_item.added", {
    output_index: 0,
    item: item("in_progress", ""),
  });
  for (const delta of parts) {
    // A stopped run closes its connection.
    if (response.destroyed) return;
    send("response.output_text.delta", {
      item_id: itemId,
      output_index: 0,
      content_index: 0,
      delta,
    });
    if (pauseMs) await wait(pauseMs);
  }
  const done = item("completed", parts.join(""));
  send("response.output_item.done", { output_index: 0, item: done });
  send("response.completed", {
    response: {
      ...base,
      status: "completed",
      output: [done],
      usage: {
        input_tokens: 1,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: 1,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: 2,
      },
    },
  });
  response.end();
}
