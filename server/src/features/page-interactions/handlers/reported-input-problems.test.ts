import { expect, it } from "vitest";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { addNoteToContent } from "./add-note-to-content";
import { saveContentEntityFunction } from "./save-content-entity";

const URL = "https://en.wikipedia.org/wiki/Sourdough";
const SECRET = "do-not-log-this-text";

/** The handlers get no user, so each accepted input ends without a save. */
function createDeps() {
  const warnings: unknown[][] = [];
  const deps = {
    userId: null,
    services: {
      logger: { warn: (...entry: unknown[]) => warnings.push(entry) },
    },
    contentNoteWorkflow: {
      createLogic: async () => ({ addNoteToContent: async () => "the note" }),
    },
  } as unknown as FunctionHandlerDeps;
  return { deps, warnings };
}

const report = (functionName: string, problem: string) => [
  ["Input would be refused", { functionName, problem }],
];

it.each([
  [{ content_id: 7, note: SECRET }, "content_id must be a string"],
  [{ url: { SECRET }, note: SECRET }, "url must be a string"],
  [
    { url: URL, note: SECRET, waitForIndexing: SECRET },
    "waitForIndexing must be true or false",
  ],
])("reports a note input and still runs it: %j", async (input, problem) => {
  const { deps, warnings } = createDeps();
  await expect(addNoteToContent(input as never, deps)).resolves.toBe(
    "the note",
  );
  expect(warnings).toEqual(report("add-note-to-content", problem));
});

it.each([
  [{ data: SECRET }, "data must be an object"],
  [{ data: { title: SECRET } }, "data must have a type or a url"],
  [{ data: { url: URL }, tags: SECRET }, "tags must be a list of strings"],
  [
    { items: [{ data: { url: URL } }, { data: { url: 1 } }] },
    "items[1].data.url must be a string",
  ],
  [{ items: SECRET }, "items must be a list"],
  [
    { action: "retryFailedSaveContentProcessingRequest" },
    "processingRequestId must be a string",
  ],
  [{ action: SECRET }, "action is not supported"],
])("reports a save input: %j", async (input, problem) => {
  const { deps, warnings } = createDeps();
  await Promise.resolve()
    .then(() => saveContentEntityFunction(input as never, deps))
    .catch(() => undefined);
  expect(warnings).toEqual(report("save-content-entity", problem));
});

it.each([
  { data: { url: URL }, tags: null },
  { data: { type: "web", url: URL }, tag_ids: [], responseMode: "receipt" },
  { data: { type: "twitter", external_id: "20" }, prefetchedXPost: {} },
  { items: [{ data: { url: URL } }] },
])("reports nothing for a valid save: %j", async (input) => {
  const { deps, warnings } = createDeps();
  await Promise.resolve()
    .then(() => saveContentEntityFunction(input as never, deps))
    .catch(() => undefined);
  expect(warnings).toEqual([]);
});
