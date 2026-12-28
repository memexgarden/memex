import { firstWords, overlap } from "./text.ts";

type Content = string | { type: string; text?: string }[];

interface CompletionRequest {
  model: string;
  stream?: boolean;
  messages: { role: string; content: Content }[];
}

interface Prompt {
  system: string;
  user: string;
  model: string;
}

const TITLE_MODEL = "meta-llama/llama-3.1-8b-instruct";
const PAPER_START = `# LLaMA: Open and Efficient Foundation Language Models

## Abstract

We introduce LLaMA, a collection of foundation language models ranging from 7B to 65B parameters. We train our models on trillions of tokens, and show that it is possible to train state-of-the-art models using publicly available datasets exclusively, without resorting to proprietary and inaccessible datasets.

In the rest of this paper, we present an overview of the modifications we made to the transformer architecture (Vaswani et al., 2017), as well as our training method.`;
const FIRST_PAGE = /\nPage \d+:\n([\s\S]*)/;

function textOf(content: Content): string {
  if (typeof content === "string") return content;
  return content.map((part) => part.text ?? "").join("\n");
}

/** One line for each transcript segment, which starts with its time. */
function summarize({ system, user }: Prompt): string {
  if (!system.includes("bracketed start time")) return firstWords(user, 400);
  const lines = user.split("\n").filter((line) => /^\[[\d:]+\] /.test(line));
  return lines.slice(0, 5).join("\n");
}

function rank({ user }: Prompt): string {
  const [query = "", candidates = "[]"] = user
    .replace("Original query:\n", "")
    .split("\n\nCandidates:\n");
  const ranked = (
    JSON.parse(candidates) as { id: string; searchableText: string }[]
  ).map(({ id, searchableText }) => ({
    id,
    score: overlap(query, searchableText),
  }));
  ranked.sort((a, b) => b.score - a.score);
  return JSON.stringify({ rankedIds: ranked.map(({ id }) => id) });
}

/**
 * The request has the page as a picture, which the fake cannot read. The only
 * PDF of the tests is the paper in testing/e2e/files, so the first page of a
 * PDF is the start of that paper.
 */
function transcribePdfPage({ user }: Prompt): string {
  return /\nPage number: 1\./.test(user) ? PAPER_START : "Text of a PDF page.";
}

function readPdfMetadata({ user }: Prompt): string {
  const text = FIRST_PAGE.exec(user)?.[1] ?? "";
  const title = /^# (.+?) ## /.exec(text)?.[1] ?? null;
  return JSON.stringify({
    title,
    authors: [],
    date: null,
    abstract: firstWords(text, 400) || null,
    abstract_source: text.trim() ? "generated" : null,
    confidence: {
      title: title ? "high" : "low",
      authors: "low",
      date: "low",
      abstract: "low",
    },
  });
}

/** Each kind of request that the backend sends, by a phrase of its prompt. */
const ANSWERS: [string, (prompt: Prompt) => string][] = [
  ["Summarize the supplied text", summarize],
  [
    "Turn a search of the user's saved library",
    () => JSON.stringify({ terms: {} }),
  ],
  ['{"rankedIds":', rank],
  ["Extract named entity mentions", () => JSON.stringify({ mentions: [] })],
  [
    "Extract all visible text from this image",
    () => "Description: picture, illustration",
  ],
  ["extracting bibliographic metadata", readPdfMetadata],
  ["Transcribe this PDF page", transcribePdfPage],
];

export function answerCompletion({
  messages,
  model,
  stream,
}: CompletionRequest) {
  const of = (role: string) =>
    messages
      .filter((message) => message.role === role)
      .map((message) => textOf(message.content))
      .join("\n");
  const prompt = { system: of("system"), user: of("user"), model };
  const instructions = `${prompt.system}\n${prompt.user}`;
  const answer =
    model === TITLE_MODEL
      ? (value: Prompt) => firstWords(value.user, 60)
      : ANSWERS.find(([phrase]) => instructions.includes(phrase))?.[1];
  if (!answer) {
    throw new Error(
      `no answer for the prompt "${firstWords(instructions, 120)}"`,
    );
  }
  const content = answer(prompt);
  if (stream) {
    const chunk = {
      id: "fake-completion",
      object: "chat.completion.chunk",
      model,
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 1,
        completion_tokens: 1,
        total_tokens: 2,
        cost: 0,
      },
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8" },
    });
  }
  return {
    id: "fake-completion",
    object: "chat.completion",
    model,
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        message: { role: "assistant", content },
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0 },
  };
}
