import { Effect } from "effect";
import { readChatStreamResponse } from "./chat-stream-reader";

const DEFAULT_EMBEDDING_QUERY_FIELDS = ["text", "embeddingQuery", "q"] as const;

type TopLevelJsonStringFieldExtractor = {
  push(chunk: string): void;
  readonly value: string | undefined;
};

/**
 * Incrementally extracts the first non-empty top-level JSON string value for
 * one of `fieldNames` as tokens stream in, so downstream work can start before
 * the rest of the JSON object finishes generating.
 */
export function createTopLevelJsonStringFieldExtractor(
  fieldNames: readonly string[],
  onValue: (value: string) => void,
): TopLevelJsonStringFieldExtractor {
  const targetKeys = new Set(fieldNames);
  let depth = 0;
  let arrayDepth = 0;
  let inString = false;
  let escaped = false;
  let expectingKey = false;
  let pendingMatch = false;
  let awaitingValue = false;
  let captureMode: "none" | "key" | "value" = "none";
  let rawLiteral = "";
  let extractedValue: string | undefined;

  const parseJsonString = (literal: string): string | undefined => {
    try {
      const parsed: unknown = JSON.parse(literal);
      return typeof parsed === "string" ? parsed : undefined;
    } catch {
      return undefined;
    }
  };

  return {
    get value() {
      return extractedValue;
    },
    push(chunk: string) {
      if (extractedValue !== undefined || chunk.length === 0) {
        return;
      }

      for (let i = 0; i < chunk.length; i += 1) {
        if (extractedValue !== undefined) {
          return;
        }
        const ch = chunk[i];

        if (inString) {
          if (captureMode !== "none") {
            rawLiteral += ch;
          }
          if (escaped) {
            escaped = false;
            continue;
          }
          if (ch === "\\") {
            escaped = true;
            continue;
          }
          if (ch === '"') {
            inString = false;
            if (captureMode === "key") {
              const key = parseJsonString(rawLiteral);
              if (key !== undefined && targetKeys.has(key)) {
                pendingMatch = true;
              }
            } else if (captureMode === "value") {
              const value = parseJsonString(rawLiteral)?.trim();
              if (value && value.length > 0) {
                extractedValue = value;
                try {
                  onValue(value);
                } catch {
                  // Callback failures must not interrupt reading the stream.
                }
              }
            }
            captureMode = "none";
            rawLiteral = "";
          }
          continue;
        }

        if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
          continue;
        }

        if (pendingMatch) {
          if (ch === ":") {
            pendingMatch = false;
            awaitingValue = true;
            continue;
          }
          pendingMatch = false;
        }

        if (awaitingValue) {
          awaitingValue = false;
          if (ch === '"') {
            inString = true;
            captureMode = "value";
            rawLiteral = '"';
            continue;
          }
        }

        if (ch === '"') {
          inString = true;
          if (depth === 1 && arrayDepth === 0 && expectingKey) {
            captureMode = "key";
            rawLiteral = '"';
            expectingKey = false;
          } else {
            captureMode = "none";
          }
          continue;
        }

        if (ch === "{") {
          depth += 1;
          if (depth === 1 && arrayDepth === 0) {
            expectingKey = true;
          }
        } else if (ch === "}") {
          depth = Math.max(0, depth - 1);
          expectingKey = false;
        } else if (ch === "[") {
          arrayDepth += 1;
        } else if (ch === "]") {
          arrayDepth = Math.max(0, arrayDepth - 1);
        } else if (ch === ",") {
          if (depth === 1 && arrayDepth === 0) {
            expectingKey = true;
          }
        }
      }
    },
  };
}

/**
 * Reads a rewrite completion response (SSE stream or JSON fallback), invoking
 * `onEmbeddingQuery` as soon as the rewritten search text field closes.
 */
export function readSearchRewriteResponseContent(
  response: Response,
  onEmbeddingQuery?: (embeddingQuery: string) => void,
): Effect.Effect<string, unknown> {
  const extractor = onEmbeddingQuery
    ? createTopLevelJsonStringFieldExtractor(
        DEFAULT_EMBEDDING_QUERY_FIELDS,
        onEmbeddingQuery,
      )
    : undefined;
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";

  if (contentType.includes("application/json")) {
    return Effect.tryPromise({
      try: async () => {
        const data = (await response.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = data.choices?.[0]?.message?.content || "";
        extractor?.push(content);
        return content;
      },
      catch: (error) => error,
    });
  }

  return Effect.tryPromise({
    try: async (signal) => {
      if (!response.body) {
        throw new Error("No response body");
      }
      const stream = readChatStreamResponse(response.body);
      let content = "";
      const cancelOnAbort = () => {
        void stream.return(undefined).catch(() => undefined);
      };
      signal.addEventListener("abort", cancelOnAbort, { once: true });
      try {
        for await (const delta of stream) {
          content += delta;
          extractor?.push(delta);
        }
        return content;
      } finally {
        signal.removeEventListener("abort", cancelOnAbort);
      }
    },
    catch: (error) => error,
  });
}
