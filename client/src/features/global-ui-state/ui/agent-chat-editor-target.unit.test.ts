import type {
  ContentEntity,
  SelectorEntity,
} from "@app/common/features/page-interactions/types";
import { expect, it } from "vitest";
import type { EditorCommandRequest } from "@/features/dashboard/types";
import { AgentChatEditorTarget } from "./agent-chat-editor-target";

it("belongs to an earlier page from a page change until the person uses the chat", () => {
  const target = new AgentChatEditorTarget();
  target.leavePage();
  expect(target.isFromEarlierPage()).toBe(false);

  const closeChat = target.setOpenChat({ findEditorId: () => "agent-chat-3" });
  expect(target.isFromEarlierPage()).toBe(false);
  target.leavePage();
  expect(target.isFromEarlierPage()).toBe(true);
  // The sidebar can mount the same chat again.
  closeChat();
  target.setOpenChat({ findEditorId: () => "agent-chat-3" });
  expect(target.isFromEarlierPage()).toBe(true);
  target.markUsedOnPage();
  expect(target.isFromEarlierPage()).toBe(false);
});

it("picks the content of the open chat and the pages of its passages", () => {
  const entity = (id: string, rest: object = {}) =>
    ({ id, type: "youtube", ...rest }) as ContentEntity;
  const video = entity("video");
  const passage = entity("passage", { type: "selector", target_id: "video" });
  const entities = { video, passage, other: entity("other") };
  const target = new AgentChatEditorTarget();
  expect(target.pickReferencedEntities(entities)).toEqual({});

  const closeChat = target.setOpenChat({
    findEditorId: () => null,
    getReferenceIds: () => ["passage", "not-loaded"],
  });
  expect(target.pickReferencedEntities(entities)).toEqual({ video, passage });
  closeChat();
  expect(target.pickReferencedEntities(entities)).toEqual({});
});

it("picks the content of a question that waits for its editor", () => {
  const video = { id: "video", type: "youtube" } as ContentEntity;
  const passage = { id: "passage", type: "selector" } as ContentEntity;
  const chip = {
    type: "memex-inline-reference",
    attrs: { contentId: "video" },
  };
  const queued: EditorCommandRequest[] = [
    {
      target: "agent-chat",
      routing: "new-draft",
      operations: [
        {
          type: "setDocumentContent",
          content: {
            type: "doc",
            content: [{ type: "paragraph", content: [chip] }],
          },
        },
        { type: "insertReference", contentEntityId: "passage" },
        { type: "confirmEdit", options: { instantExecute: true } },
      ],
    },
  ];
  const target = new AgentChatEditorTarget(() => queued);

  expect(target.getQueuedStart()).toBe(queued[0]);
  expect(target.isSendingQuestion()).toBe(true);
  // The question and its reply have the first two ids.
  expect(target.getEditorId()).toBe("agent-chat-3");
  expect(
    target.pickReferencedEntities({
      video,
      passage,
      other: { ...video, id: "other" },
    }),
  ).toEqual({ video, passage });
});

it("takes the page of a question from its content, because the tab can move on before it is sent", () => {
  const passage = { id: "passage", type: "selector", target_id: "video" };
  const contentEntities = {
    video: { id: "video", type: "youtube" } as ContentEntity,
    passage: passage as ContentEntity as SelectorEntity,
    next: { id: "next", type: "youtube" } as ContentEntity,
  };
  const target = new AgentChatEditorTarget();
  const isFromEarlierPage = (id: string, currentContentEntity?: string) => {
    target.markPageQuestionSent([id], {
      currentContentEntity,
      contentEntities,
    });
    return target.isFromEarlierPage();
  };

  // A question about another item, on the first page of the tab.
  expect(isFromEarlierPage("video", "next")).toBe(false);
  target.leavePage();
  expect(isFromEarlierPage("video", "video")).toBe(false);
  expect(isFromEarlierPage("passage", "video")).toBe(false);
  expect(isFromEarlierPage("video", "next")).toBe(true);
  // The next page is still loading.
  expect(isFromEarlierPage("video")).toBe(true);

  target.markPageQuestionSent([], { contentEntities });
  expect(target.isFromEarlierPage()).toBe(false);
});

it("only a page that the tab left during the open chat counts as an earlier page", () => {
  const target = new AgentChatEditorTarget();
  target.leavePage(["before-the-chat"]);
  expect([...target.getEarlierPageIds()]).toEqual([]);

  target.setOpenChat({ findEditorId: () => "editor" });
  target.leavePage(["first-video"]);
  expect([...target.getEarlierPageIds()]).toEqual(["first-video"]);

  // A video that the person adds to the new chat is their own draft again.
  target.markUsedOnPage();
  expect([...target.getEarlierPageIds()]).toEqual([]);
});
