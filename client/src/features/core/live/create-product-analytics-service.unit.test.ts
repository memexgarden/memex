import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { buildMemexInstanceDiscovery } from "@app/common/features/self-hosting/utils/discovery";
import { Effect } from "effect";
import { expect, onTestFinished, test } from "vitest";
import { openProductAnalytics } from "./create-product-analytics-service";

/** A self-hosted server that answers what it can do, or nothing at all. */
async function startServer(capabilities: { usageData?: boolean } | null) {
  const server = createServer((_request, response) => {
    if (!capabilities) return void response.writeHead(503).end();
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(describe(capabilities)));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => void server.close());
  const publicOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const describe = (told: NonNullable<typeof capabilities>) =>
    buildMemexInstanceDiscovery({
      publicOrigin,
      capabilities: told,
      instanceId: crypto.randomUUID(),
      displayName: "Family",
      serverVersion: "1.0.0",
      minExtensionVersion: "1.0.0",
      maxExtensionVersion: null,
      recommendedExtensionVersion: "1.0.0",
      publishableKey: "test",
      extensionIds: ["a".repeat(32)],
    });
  return publicOrigin;
}

const openInExtension = (publicOrigin: string) =>
  Effect.runPromise(
    openProductAnalytics({
      runtimeConfig: {
        posthogProjectKey: "phc_test",
        releaseVersion: "1.0.0",
        publicOrigin,
      },
      server: "self-hosted",
      page: null,
      onError: () => {},
    }),
  );

test("the extension stops when the owner of a server switched usage data off", async () => {
  expect(
    await openInExtension(await startServer({ usageData: true })),
  ).not.toBeNull();
  for (const answer of [{ usageData: false }, {}, null])
    expect(await openInExtension(await startServer(answer))).toBeNull();
});
