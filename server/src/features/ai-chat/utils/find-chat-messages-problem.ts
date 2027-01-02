const isContentPart = (part: unknown) =>
  typeof (part as { type?: unknown } | null)?.type === "string";

function isChatMessage(message: unknown): boolean {
  const { role, content } = (message ?? {}) as {
    role?: unknown;
    content?: unknown;
  };
  return (
    typeof role === "string" &&
    (typeof content === "string" ||
      (Array.isArray(content) && content.every(isContentPart)))
  );
}

/** The first message of an unknown shape. Names its place, never its text. */
export function findChatMessagesProblem(messages: unknown): string | null {
  if (!Array.isArray(messages)) return "messages must be a list";
  const index = messages.findIndex((message) => !isChatMessage(message));
  return index === -1
    ? null
    : `messages[${index}] must have a role and a text or a list of parts`;
}
