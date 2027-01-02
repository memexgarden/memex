import type { AgentSource } from "@app/common/features/page-interactions/handlers/types";

const BLOCK_START = "\n\n<memex_references>\n";
const BLOCK_END = "\n</memex_references>";

/**
 * A running reply takes only text, and only its own run can give a source a
 * citation number. So the text names the saved items, and the agent reads them
 * with the action that gives the same content as the start of a turn.
 */
export function addSteeredReferences(
  text: string,
  sources: Pick<AgentSource, "contentEntityId" | "title">[],
): string {
  const contentIds = sources.map((source) => source.contentEntityId);
  const items = sources.map(({ contentEntityId, title }) =>
    JSON.stringify({ contentId: contentEntityId, title }),
  );
  return [
    text,
    BLOCK_START,
    "The user attached these saved Memex items to this message. Before you answer it, read their full content with the Memex read tool: path library.inspect_contents, input ",
    JSON.stringify({ contentIds }),
    ".\n",
    items.join("\n"),
    BLOCK_END,
  ].join("");
}

/** The part of a steered message that the user wrote. */
export function getSteeredMessageText(text: string): string {
  const start = text.lastIndexOf(BLOCK_START);
  return start >= 0 && text.endsWith(BLOCK_END) ? text.slice(0, start) : text;
}
