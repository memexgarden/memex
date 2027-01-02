import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readJsonBody } from "./http";

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const requestOf = (url: string, body: string) =>
  Object.assign(Readable.from([Buffer.from(body)]), {
    method: "POST",
    url,
  }) as unknown as IncomingMessage;

it("accepts a request above the planned limit, and reports its size", async () => {
  const body = { text: "x".repeat(1024 * 1024) };
  const text = JSON.stringify(body);
  const read = await readJsonBody(
    requestOf("/executions/0f8a-1/steer?after=1", text),
  );
  expect(read).toEqual(body);
  expect(console.warn).toHaveBeenCalledExactlyOnceWith(
    "[provider-runtime] request_body_over_planned_limit",
    { method: "POST", path: "/executions/:id/steer", bytes: text.length },
  );
});

it("does not report a normal request", async () => {
  await readJsonBody(requestOf("/executions", '{"taskKind":"chat"}'));
  expect(console.warn).not.toHaveBeenCalled();
});
