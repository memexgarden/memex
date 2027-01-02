import { expect, it, onTestFinished } from "vitest";
import {
  VIEWER_CONTENT_BRIDGE_APPLY_PARENT_STATE_METHOD,
  VIEWER_CONTENT_BRIDGE_PARENT_STATE_UPDATE_EVENT,
  VIEWER_CONTENT_BRIDGE_SYNC_MODULE,
} from "@/features/content-viewer/types";
import type { MobilePageHelperChromeState } from "@/features/in-page-ui/ui/page-helper/types";
import capturedVideo from "@/features/testing/fixtures/content-types/youtube-video-steve-jobs-boCM-3W6-Sk.json";
import { DirectRpcTransport } from "@/features/web-extension-rpc/utils/transports/direct";
import { installMobilePageHelperHost } from "./bridge";

it("requires a navigation scope and accepts a restarted sidebar while dropping events from an earlier account", async () => {
  const transport = new DirectRpcTransport();
  const updates: MobilePageHelperChromeState[] = [];
  const host = installMobilePageHelperHost({
    transport,
    sidebar: { openSidebar: () => {} },
    onChromeStateUpdate: (update) => updates.push(update),
    reportError: (error) => {
      throw error;
    },
  });
  onTestFinished(() => {
    host.cleanup();
    transport.destroy();
  });
  const start = (update: unknown) =>
    transport.call(
      VIEWER_CONTENT_BRIDGE_SYNC_MODULE,
      VIEWER_CONTENT_BRIDGE_APPLY_PARENT_STATE_METHOD,
      [update],
    );
  const { url, videoId } = capturedVideo;
  const readerUrl = `https://music.youtube.com/watch?v=${videoId}`;
  const previous = {
    user: { id: crypto.randomUUID() },
    currentContentEntity: videoId,
    contentEntities: { [videoId]: { url, unsaved: false } },
  };
  await start(previous);
  expect(updates.at(-1)?.page).toBeNull();
  const saved = { ...previous, resolvedPageUrl: readerUrl };
  await start(saved);
  expect(updates.at(-1)?.page).toMatchObject({ url: readerUrl, isSaved: true });

  await start({ user: null, currentContentEntity: null });
  const current = {
    ...saved,
    user: { id: crypto.randomUUID() },
    contentEntities: { [videoId]: { url: readerUrl, unsaved: true } },
  };
  await start(current);
  await transport.emit(
    VIEWER_CONTENT_BRIDGE_SYNC_MODULE,
    VIEWER_CONTENT_BRIDGE_PARENT_STATE_UPDATE_EVENT,
    [saved],
  );
  expect(updates.at(-1)?.page).toMatchObject({
    url: readerUrl,
    isSaved: false,
  });
});
