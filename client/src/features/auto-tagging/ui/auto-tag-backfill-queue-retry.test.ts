import { expect, it, onTestFinished } from "vitest";
import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import {
  runOnTestServer,
  seedOwnNote,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { AutoTagBackfillQueueLogic } from "./auto-tag-backfill-queue-logic";
import { setupAutoTaggingApp } from "./test-auto-tagging-app";

runOnTestServer();

const QUEUE_READ = "list-auto-tagging-backfill-queue";

it("shows the queue of the account when the user tries a failed read again", async () => {
  const app = await setupAutoTaggingApp();
  const { bgModules, globalLogic, uiServices, cloud } = app;
  const ruleId = await app.insertRule();
  const { page, note } = await seedOwnNote(app);
  await bgModules.pageInteractions.enqueueAutoTaggingBackfill({
    rule_id: ruleId,
    target: { type: "library" },
  });
  cloud.setMockResponse(QUEUE_READ, () =>
    Promise.reject(new TypeError("Failed to fetch")),
  );
  const logic = new AutoTagBackfillQueueLogic({
    browserWindow: window,
    bgModules,
    initialInputs: {
      isOpen: true,
      context: {
        bgModules,
        globalLogic,
        services: uiServices,
        uiCapabilities: createAppUICapabilities(),
      } as never,
    },
  });
  onTestFinished(() => logic.cleanup());
  await logic.initialize();
  expect(logic.state).toMatchObject({
    loadState: "error",
    errorMessage: "Failed to fetch",
    items: [],
  });
  app.answerOnServer(QUEUE_READ);

  logic.retryLoad();

  expect(logic.state).toMatchObject({
    loadState: "loading",
    errorMessage: null,
  });
  await expect.poll(() => logic.state.loadState).toBe("ready");
  expect(
    logic.state.items
      .map((item) => [item.contentEntityId, item.ruleId, item.overallStatus])
      .sort(),
  ).toEqual(
    [page, note].sort().map((contentId) => [contentId, ruleId, "queued"]),
  );
}, 30_000);
