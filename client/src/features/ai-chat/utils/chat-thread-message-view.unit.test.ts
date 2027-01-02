import { describe, expect, it } from "vitest";
import { createStoredReferenceToken } from "@app/common/features/core/utils/ai/reference-tokens";
import {
  getChatMessageEditorContent,
  getChatMessageText,
} from "@app/common/features/ai-chat/types";
import { buildPersistedSteveJobsThread } from "../ui/test-fixtures/ai-chat-stream-lifecycle-fixtures";
import { steveJobsDConferenceLocalhostYoutubeEntity as video } from "../ui/test-fixtures/steve-jobs-d-conference-localhost-copy";
import { createChatThreadViewMessages } from "./chat-thread-message-view";

describe("createChatThreadViewMessages", () => {
  it("restores a provider question's page once without changing the prompt", () => {
    const [question] = buildPersistedSteveJobsThread().messages;
    question.content.metadata = {
      memex: { reference_content_entity_ids: [video.id, video.id] },
    };

    const [sent] = createChatThreadViewMessages([question]);

    expect(sent.content.content).toEqual([
      { type: "memex-reference", attrs: { contentId: video.id } },
      { type: "paragraph", content: question.content.parts },
    ]);
    expect(sent.llmMessage?.content).toBe("summarize the first 3min:");
  });

  it("keeps the original position of a page in a saved editor document", () => {
    const [question] = buildPersistedSteveJobsThread().messages;
    const [sent] = createChatThreadViewMessages([question]);

    expect(sent.content).toEqual(getChatMessageEditorContent(question));
  });

  it("keeps a page already embedded in the prompt inline", () => {
    const [question] = buildPersistedSteveJobsThread().messages;
    question.content.parts = [
      {
        type: "text",
        text:
          getChatMessageText(question) +
          " " +
          createStoredReferenceToken(video.id),
      },
    ];
    question.content.metadata = {
      memex: { reference_content_entity_ids: [video.id] },
    };

    const [sent] = createChatThreadViewMessages([question]);

    expect(sent.content.content).toMatchObject([
      {
        type: "paragraph",
        content: [
          { type: "text" },
          { type: "memex-inline-reference", attrs: { contentId: video.id } },
        ],
      },
    ]);
  });

  it("opens a saved question even when some page IDs are malformed", () => {
    const [question] = buildPersistedSteveJobsThread().messages;
    const ids = [null, 42, " ", video.id] as unknown as string[];
    question.content.metadata = {
      memex: { reference_content_entity_ids: ids },
    };

    const [sent] = createChatThreadViewMessages([question]);

    expect(sent.content.content).toEqual([
      { type: "memex-reference", attrs: { contentId: video.id } },
      { type: "paragraph", content: question.content.parts },
    ]);
  });

  it("does not add page links to a draft or to the answer", () => {
    const [question, answer] = buildPersistedSteveJobsThread().messages;
    const metadata = { reference_content_entity_ids: [video.id] };
    question.content.metadata = { memex: { ...metadata, draft: true } };
    answer.content.metadata = { memex: metadata };

    const [draft, reply] = createChatThreadViewMessages([question, answer]);

    expect(draft.llmMessage).toBeUndefined();
    for (const message of [draft, reply]) {
      expect(message.content.content).not.toContainEqual({
        type: "memex-reference",
        attrs: { contentId: video.id },
      });
    }
  });
});
