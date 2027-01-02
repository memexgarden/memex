import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Effect } from "effect";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMemexServicesClient } from "./create-memex-services-client";

it("cancels a connected quote while the provider is still sending its response", async () => {
  const closed = Promise.withResolvers<void>();
  const server = createServer((request, response) => {
    request.resume();
    response.once("close", () => closed.resolve());
    response.writeHead(200, { "content-type": "application/json" });
    response.write('{"contentFetchMicros":');
  });
  const body = vi.spyOn(Response.prototype, "json");
  onTestFinished(() => {
    body.mockRestore();
    server.close();
    server.closeAllConnections();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const controller = new AbortController();
  const client = createMemexServicesClient(
    { kind: "instance-token", value: crypto.randomUUID() },
    `http://127.0.0.1:${port}`,
  );
  const result = Effect.runPromiseExit(client.getPrices(), {
    signal: controller.signal,
  });
  await expect.poll(() => body.mock.calls.length).toBe(1);
  controller.abort();
  expect((await result)._tag).toBe("Failure");
  await closed.promise;
}, 5000);
