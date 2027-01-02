import type { AIChatOperationContext } from "./ai-chat-operation-context";
import { hasUnsentInput } from "./ai-chat-thread-creation";

type UnsavedInputContext = Pick<
  AIChatOperationContext,
  "deps" | "fields" | "getState" | "getViewSource"
>;

/** An open edit of a sent message that differs from what was sent. */
function hasChangedMessageEdit(ctx: UnsavedInputContext): boolean {
  const { messages } = ctx.getState();
  return [...ctx.fields.messageEditSnapshots].some(([messageId, sent]) => {
    const message = messages.find(({ id }) => String(id) === messageId);
    return (
      message != null &&
      JSON.stringify(message.content) !== JSON.stringify(sent)
    );
  });
}

/**
 * Keeps a message safe that has left the composer and that the server does not
 * have yet. It holds also when the chat closes, because the message still goes
 * out. The returned function ends it.
 */
export function holdPageReload(
  ctx: Pick<AIChatOperationContext, "deps">,
): () => void {
  const { globalLogic } = ctx.deps;
  const message = {};
  globalLogic.setUnsavedInput(message, true);
  return () => globalLogic.setUnsavedInput(message, false);
}

/** Tells the page whether a reload would lose input of this chat. */
export function watchUnsavedInput(
  ctx: UnsavedInputContext &
    Pick<AIChatOperationContext, "registerCleanup" | "subscribe">,
): void {
  const { globalLogic } = ctx.deps;
  const report = () =>
    globalLogic.setUnsavedInput(
      ctx.fields,
      hasUnsentInput(ctx) || hasChangedMessageEdit(ctx),
    );
  report();
  ctx.registerCleanup(ctx.subscribe(report));
  ctx.registerCleanup(() => globalLogic.setUnsavedInput(ctx.fields, false));
}
