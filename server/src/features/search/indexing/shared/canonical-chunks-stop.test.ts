import { expect, onTestFinished, test, vi } from "vitest";
import capture from "../../../../../../testing/e2e/captures/web-pages-two-domains.json";
import type { FunctionHandlerDeps } from "../../../core/handlers/types";
import { runBoundaryEffect } from "../../../core/utils/boundary-effect";
import { buildCanonicalChunkSpecsForIndexing } from "./canonical-chunks";

/** Sees each id that the real hash makes. */
const onId = vi.hoisted(() => vi.fn());
vi.mock("uuid", async (load) => {
  const uuid = await load<typeof import("uuid")>();
  const v5 = (...args: Parameters<typeof uuid.v5>) => {
    onId();
    return uuid.v5(...args);
  };
  return { ...uuid, v5: Object.assign(v5, uuid.v5) };
});

const [{ html, title }] = capture.pages;

const buildPage = (row: Record<string, unknown>, signal?: AbortSignal) =>
  runBoundaryEffect(
    buildCanonicalChunkSpecsForIndexing({
      deps: { storage: {} } as FunctionHandlerDeps,
      contentEntityId: "11111111-1111-4111-8111-111111111111",
      contentType: "web",
      row,
      userId: "user",
    }),
    { signal },
  );

test.each([
  ["the extraction of a page makes no ids", "text", 0],
  // The page has two passages, whose first ids start together.
  ["the first ids of the passages makes no further ids", "id", 2],
])("a stop during %s", async (_name, moment, startedIds) => {
  onTestFinished(() => void onId.mockReset());
  const controller = new AbortController();
  // The step that calls this is open when the next microtask runs.
  const stop = () => queueMicrotask(() => controller.abort());
  if (moment === "id") onId.mockImplementationOnce(stop);
  const row = {
    title,
    get html() {
      if (moment === "text") stop();
      return html;
    },
  };

  await expect(buildPage(row, controller.signal)).rejects.toThrow(
    "Request cancelled",
  );

  // The same work without a stop gives the stopped one time to go on.
  const passages = await buildPage({ title, html });
  expect(passages).toHaveLength(2);
  // Each passage has two ids. The others are from the stopped work.
  expect(onId).toHaveBeenCalledTimes(startedIds + 2 * passages.length);
});
