import { expect, it } from "vitest";
import {
  runOnTestServer,
  setupSharedContentScriptApp,
} from "./test-fixtures/shared-read-app";

runOnTestServer();

it("stops serving its remote interface after the cleanup", async () => {
  const { logic, logicRpcTransport } = await setupSharedContentScriptApp({
    url: "https://en.wikipedia.org/wiki/Memex",
  });
  expect(logicRpcTransport.registry.size).toBeGreaterThan(0);

  await logic.cleanup();

  expect(logicRpcTransport.registry.size).toBe(0);
});
