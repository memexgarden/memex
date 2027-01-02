import type { ContentEntity } from "@app/common/features/page-interactions/types";
import { expect, it } from "vitest";
import {
  buildEditorCommandFromMentionRequest,
  type EditorCommandRequest,
  normalizeDashboardEvent,
} from "@/features/dashboard/utils/event-router";
import { openChatEditor } from "./test-live-editor";
import {
  runOnTestServer,
  setupSharedReadApp,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";

runOnTestServer();

const buildPage = (header: string) =>
  ({
    id: `page-${header}`,
    type: "web",
    title: header,
    unsaved: true,
    metadata: {
      url: `https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/${header}`,
    },
  }) as unknown as ContentEntity;

const PAGE = buildPage("Accept");
const OTHER_PAGE = buildPage("Age");

const buildAsk = (contentEntity: ContentEntity) =>
  buildEditorCommandFromMentionRequest({
    target: "agent-chat",
    contentEntityId: contentEntity.id,
    contentEntity,
  });

/** The chat draft on PAGE, with the real editor and background modules. */
async function setup() {
  const app = await setupSharedReadApp();
  app.globalLogic.addContentEntitiesToCache([PAGE, OTHER_PAGE]);
  const { editor, logic } = await openChatEditor(app, {
    editorId: "chat-draft",
    currentContentEntityId: PAGE.id,
  });
  const run = (request: EditorCommandRequest) =>
    logic.getEditorRef().executeEditorCommand(request);
  return {
    editor,
    ask: (page: ContentEntity) => run(buildAsk(page)),
    /** The router copies only the fields it knows, so it can drop the option. */
    askByEvent: async (page: ContentEntity) => {
      const commands = normalizeDashboardEvent({
        type: "editorCommandRequested",
        ...buildAsk(page),
      });
      expect(commands).toHaveLength(1);
      for (const command of commands)
        if (command.type === "executeEditorCommand") await run(command.request);
    },
    chips: () =>
      (editor.$doc.querySelectorAll("memex-inline-reference") ?? []).map(
        ({ attributes }) => attributes.contentId,
      ),
  };
}

it("keeps one chip and the typed text when Ask opens again on the same page", async () => {
  const { ask, chips, editor } = await setup();
  await ask(PAGE);
  editor.commands.insertContent("Which formats?");

  await ask(PAGE);
  editor.commands.insertContent(" And why?");

  expect(chips()).toEqual([PAGE.id]);
  expect(editor.getText()).toContain("Which formats? And why?");
});

it("keeps one chip when the command comes as a dashboard event", async () => {
  const { askByEvent, chips } = await setup();
  await askByEvent(PAGE);

  await askByEvent(PAGE);

  expect(chips()).toEqual([PAGE.id]);
});

it("adds the page again after its chip was deleted", async () => {
  const { ask, chips, editor } = await setup();
  await ask(PAGE);
  editor.commands.clearContent();

  await ask(PAGE);

  expect(chips()).toEqual([PAGE.id]);
});

it("adds another page to the draft", async () => {
  const { ask, chips } = await setup();
  await ask(PAGE);

  await ask(OTHER_PAGE);

  expect(chips()).toEqual([PAGE.id, OTHER_PAGE.id]);
});
