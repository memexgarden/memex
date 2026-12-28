import { expect, vi } from "vitest";
import { AUTO_MODE_STORAGE_KEY } from "@/features/in-page-ui/storage/auto-mode-storage";
import {
  PAGE_URL,
  setupStandby,
} from "@/features/in-page-ui/ui/standby/test-in-page-standby";

/** The UI loads while the status read of the standby has no answer. */
export async function setupHeldStatusRead() {
  const held = Promise.withResolvers<{
    reached: Promise<unknown>;
    release(): void;
  }>();
  const app = await setupStandby({
    prepare: async (background) => {
      await background.savePage(PAGE_URL);
      await background.services.localStorage.setItem(
        AUTO_MODE_STORAGE_KEY,
        "true",
      );
      held.resolve(background.holdNext("get_personal_page_status"));
    },
  });
  await vi.waitFor(() => expect(app.starts).toHaveLength(1));
  const { reached, release } = await held.promise;
  await reached;
  return { ...app, release };
}
