import { expect, it, vi } from "vitest";
import type { JSONContent } from "@tiptap/core";
import { mapUserTextSelectorContentIdDeterministic } from "@app/common/features/core/utils/content/content-id-policy";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import type { MemexEditorRef } from "@/features/editor/types";
import { answerOutside } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { setupProviderRuntimeChat } from "./test-fixtures/ai-chat-accounts-app";
import { runOnProviderRuntime } from "./test-fixtures/ai-chat-provider-run";

runOnProviderRuntime();

const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content }],
});
/** The service and its database take longer than the default second. */
const waitFor = <Value>(check: () => Value | Promise<Value>) =>
  vi.waitFor(check, { timeout: 15_000 });
const ARTICLE = `<html><head><title>Photosynthesis</title></head><body><article>
  <h1>Photosynthesis</h1>
  ${"<p>Plants make sugar from light, water and carbon dioxide in their leaves.</p>".repeat(12)}
</article></body></html>`;

it("saves an unsaved highlight once when the run refuses it and the next turn sends it", async () => {
  const app = await setupProviderRuntimeChat();
  // The preparation of each message logs how long it took.
  vi.spyOn(app.services.logger, "warn").mockReturnValue();
  const { cloud, sql } = app;
  const logic = await app.openChat();
  const failures: unknown[] = [];
  app.bgModules.errorHandling.events.listen((event) => {
    if (event.type === "captureError") failures.push(event.options?.context);
  });
  void logic.sendMessage(1, {
    queuedContent: paragraph({ type: "text", text: "How do plants grow?" }),
    bypassClientActionGate: true,
  });
  await waitFor(() => expect(app.server.runs).toHaveLength(1));
  const [run] = app.server.runs;
  run.write("Slowly.");
  await waitFor(() => expect(logic.state.activeRunSupportsSteering).toBe(true));
  const url = `https://example.com/${crypto.randomUUID()}`;
  await answerOutside({ address: url, body: ARTICLE });
  const externalId = getContentIdForUrl(url);
  const now = Date.now();
  const page = {
    id: crypto.randomUUID(),
    type: "web",
    external_id: externalId,
    url,
    title: "Photosynthesis",
    html: ARTICLE,
    created_at: now,
    updated_at: now,
    unsaved: true,
  } as unknown as ContentEntity;
  const quote = "Plants make sugar from light";
  const highlight = {
    id: await mapUserTextSelectorContentIdDeterministic({
      externalId,
      quote,
    }),
    type: "selector",
    selector_type: "text_selector",
    target_id: page.id,
    external_id: externalId,
    quote,
    color: 1,
    created_at: now,
    updated_at: now,
    unsaved: true,
  } as unknown as ContentEntity;
  app.globalLogic.addContentEntitiesToCache([page, highlight]);
  const saves: string[] = [];
  const call = cloud.callFunction;
  cloud.callFunction = ((name: never, input: never, options: never) => {
    if (String(name) === "save-content-entity") {
      saves.push((input as { data: { type: string } }).data.type);
    }
    return call.call(cloud, name, input, options);
  }) as typeof call;
  const draftId = logic.state.messages.at(-1)!.id;
  const draft = paragraph(
    { type: "text", text: "Compare" },
    { type: "memex-inline-reference", attrs: { contentId: highlight.id } },
  );
  const editor = { getEditorJSONState: () => draft, setContent: () => {} };
  // The queue uses only these editor methods.
  app.globalLogic.registerEditor(
    logic.getEditorCacheId(String(draftId)),
    editor as unknown as MemexEditorRef,
  );
  app.server.refuseNext("steer");

  logic.followUpQueue.sendFollowUpWhileRunning(draftId, false);
  await waitFor(() =>
    expect(failures).toEqual(["AI chat follow-up steering failed"]),
  );
  expect(logic.state.queuedFollowUpMessages).toHaveLength(1);
  run.finish();
  await waitFor(() => expect(app.server.runs).toHaveLength(2));

  // Each request saves the page and the highlight, under the same IDs.
  expect(saves).toEqual(["web", "selector", "web", "selector"]);
  const { rows } = await sql.query<{ id: string; type: string }>(
    "select c.id, c.type from public.user_content_entities u join public.content_entities c on c.id = u.content_id where c.external_id = $1 order by c.type::text",
    [externalId],
  );
  expect(rows).toEqual([
    { id: highlight.id, type: "selector" },
    { id: expect.any(String), type: "web" },
  ]);
}, 60_000);
