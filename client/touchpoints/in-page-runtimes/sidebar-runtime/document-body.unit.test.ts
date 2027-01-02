// @vitest-environment happy-dom
import { Effect, Fiber } from "effect";
import { expect, it } from "vitest";
import { waitForDocumentBody } from "./runtime-globals";

it("waits for the body of a page that has no root element yet", async () => {
  const root = document.documentElement;
  root.remove();
  const waiting = Effect.runFork(waitForDocumentBody);
  try {
    expect(waiting.pollUnsafe()).toBeUndefined();
  } finally {
    document.append(root);
  }
  await Effect.runPromise(Fiber.join(waiting));
  expect(document.body).not.toBeNull();
});
