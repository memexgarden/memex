import { Effect } from "effect";
import { expect, it } from "vitest";
import { runFunctionHandler } from "../../core/handlers/handler-effect";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import {
  getAgentReferenceContext,
  getAgentReferenceContextOptions,
} from "./get-agent-reference-context";
import {
  getContentEntities,
  getContentEntitiesOptions,
} from "./get-content-entities";
import {
  getContentReferencesOptions,
  getReferencedContentForContentId,
  getReferencesForContentId,
} from "./get-content-references";
import {
  getPdfSearchSnippets,
  getPdfSearchSnippetsOptions,
} from "./get-pdf-search-snippets";
import {
  getPdfViewerSource,
  getPdfViewerSourceOptions,
} from "./get-pdf-viewer-source";
import {
  preparePdfSourceUpload,
  preparePdfSourceUploadOptions,
} from "./prepare-pdf-source-upload";
import {
  saveContentByUrl,
  saveContentByUrlOptions,
} from "./save-content-by-url";

const REACHED = "the workflow";

/** Each workflow answers, so only the handler can refuse an input. */
function run(handler: unknown, options: unknown, input: unknown) {
  const answer = () => Effect.succeed(REACHED);
  const promise = async () => REACHED;
  const deps = {
    userId: "me",
    request: new Request("https://memex.test/functions"),
    agentReferenceContextWorkflow: {
      createLogic: async () => ({ execute: answer }),
    },
    pageInteractionsRuntimeWorkflow: {
      getContentEntities: answer,
      getReferencesForContentId: answer,
      getReferencedContentForContentId: answer,
      getPdfSearchSnippets: answer,
      getPdfViewerSource: answer,
      preparePdfSourceUpload: promise,
      saveContentByUrl: promise,
    },
  } as unknown as FunctionHandlerDeps;
  return runFunctionHandler({ handler, options, input, deps } as Parameters<
    typeof runFunctionHandler
  >[0]);
}

const context = [getAgentReferenceContext, getAgentReferenceContextOptions];
const entities = [getContentEntities, getContentEntitiesOptions];
const references = [getReferencesForContentId, getContentReferencesOptions];
const referenced = [
  getReferencedContentForContentId,
  getContentReferencesOptions,
];
const snippets = [getPdfSearchSnippets, getPdfSearchSnippetsOptions];
const viewer = [getPdfViewerSource, getPdfViewerSourceOptions];
const upload = [preparePdfSourceUpload, preparePdfSourceUploadOptions];
const save = [saveContentByUrl, saveContentByUrlOptions];

it.each([
  ["agent context without IDs", context, {}, "contentIds"],
  ["agent context with a number", context, { contentIds: [1] }, "contentIds"],
  ["entities without IDs", entities, {}, "contentIds"],
  [
    "entities with a wrong token",
    entities,
    { contentIds: [], publicToken: 1 },
    "publicToken",
  ],
  ["references", references, { contentId: 1 }, "contentId"],
  ["referenced content", referenced, { publicNoteId: {} }, "publicNoteId"],
  ["PDF snippets without IDs", snippets, { query: "a" }, "contentIds"],
  ["a PDF viewer source", viewer, { contentId: 1 }, "contentId"],
  ["a PDF upload", upload, { sourceFileName: 1 }, "sourceFileName"],
  ["a save", save, { url: 1 }, "url"],
  ["a body that is no object", viewer, null, "input"],
])(
  "refuses a wrong type as a bad request: %s",
  async (_, target, input, name) => {
    const result = run(target[0], target[1], input);
    await expect(result).rejects.toMatchObject({
      httpStatus: 400,
      message: expect.stringContaining(name),
    });
  },
);

it.each([
  ["entities", entities, { contentIds: [], publicToken: null }],
  ["references", references, { contentId: "a" }],
  ["a PDF viewer source without an ID", viewer, {}],
  ["a PDF upload without a name", upload, {}],
])("passes a valid input on: %s", async (_, target, input) => {
  await expect(run(target[0], target[1], input)).resolves.toBe(REACHED);
});
