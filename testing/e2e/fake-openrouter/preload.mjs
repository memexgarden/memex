import { isReplayHost, recordedFetch } from "../page-recordings.ts";
// Preloaded into each process of an E2E namespace that can call OpenRouter.
// No request to OpenRouter, TypeSafe, the book search of Open Library or the
// recorded hosts leaves the computer: the fake answers it, whatever
// key it has. Extension tests also replay the X post and its author.
import path from "node:path";
import process from "node:process";
import { startAgentServer } from "./agent-server.ts";
import { answerOpenRouter } from "./answer.ts";
import { answerOpenLibrary } from "./open-library.ts";
import { X_REPLAY_ORIGIN } from "./key.ts";
import { replayRecordedPage } from "./recorded-page.ts";
import { answerXPost } from "./x-post.ts";

replayRecordedPage();

const liveFetch = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const { hostname, origin } = new URL(
    input instanceof Request ? input.url : input,
  );
  if (isReplayHost(hostname)) return recordedFetch(new Request(input, init));
  if (origin === X_REPLAY_ORIGIN) {
    return answerXPost(new Request(input, init));
  }
  if (hostname === "openrouter.ai" || hostname.endsWith(".openrouter.ai")) {
    return answerOpenRouter(new Request(input, init));
  }
  if (hostname === "openlibrary.org") {
    return answerOpenLibrary(new Request(input, init));
  }
  if (hostname === "api.typesafe.ai") {
    throw new Error(
      "A test backend asks Jev through OpenRouter, not TypeSafe.",
    );
  }
  return liveFetch(input, init);
};

if (path.basename(process.argv[1] ?? "") === "provider-runtime.js") {
  process.env.PROVIDER_RUNTIME_OPENROUTER_BASE_URL = await startAgentServer();
}
