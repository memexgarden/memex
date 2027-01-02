import { Effect } from "effect";

export function waitForState<Value>(
  logic: { subscribe(listener: () => void): () => void },
  read: () => Value | undefined,
): Effect.Effect<Value> {
  return Effect.callback<Value>((resume) => {
    const finish = () => {
      const value = read();
      if (value === undefined) return false;
      resume(Effect.succeed(value));
      return true;
    };
    if (finish()) return;
    const unsubscribe = logic.subscribe(() => {
      if (finish()) unsubscribe();
    });
    return Effect.sync(unsubscribe);
  });
}
