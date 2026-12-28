import type { ProductAnalyticsEvent } from "@app/common/features/product-analytics/types";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { expect, test } from "vitest";
import { DirectRpcTransport } from "@/features/web-extension-rpc/utils/transports/direct";
import {
  createRpcClient,
  createRpcServer,
} from "@/features/web-extension-rpc/utils/web-extension-rpc";
import { trackExtensionActions } from "./track-extension-actions";

const MARKER = "sekret";

test("notes the action and if it worked, never what it saved", async () => {
  const tracked: ProductAnalyticsEvent[] = [];
  const transport = new DirectRpcTransport();
  let time = 0;
  const pageInteractions = {
    events: new EventEmitter<never>(),
    remoteInterface: {
      saveCurrentPage: async (page: { url: string }) => {
        if (page.url.endsWith("broken")) throw new Error(MARKER);
        return `${MARKER} saved`;
      },
      getPageTags: async () => [MARKER],
    },
  };
  createRpcServer(
    trackExtensionActions(
      transport,
      (event) => tracked.push(event),
      () => (time += 5),
    ),
    { pageInteractions } as never,
  );
  const client = createRpcClient<{
    pageInteractions: {
      saveCurrentPage(page: { url: string }): Promise<string>;
      getPageTags(): Promise<string[]>;
    };
  }>(transport as never);

  const url = `https://${MARKER}.example/`;
  await expect(client.pageInteractions.saveCurrentPage({ url })).resolves.toBe(
    `${MARKER} saved`,
  );
  await expect(
    client.pageInteractions.saveCurrentPage({ url: `${url}broken` }),
  ).rejects.toThrow();
  await client.pageInteractions.getPageTags();

  const action = { name: "extension_action", action: "save page" };
  expect(tracked).toEqual([
    { ...action, succeeded: true, duration_ms: 5 },
    { ...action, succeeded: false, duration_ms: 5 },
  ]);
});
