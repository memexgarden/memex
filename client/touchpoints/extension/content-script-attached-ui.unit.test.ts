import { expect, it, vi } from "vitest";
import type { SaveContentFunctionInput } from "@app/common/features/page-interactions/handlers/types";
import { resolveCurrentContentEntity } from "@/features/core/utils/content-entity-cache";
import type { SiteShellAttachment } from "@/features/in-page-ui/ui/site-shell/types";
import { attachInPageUi } from "./content-script-attached-ui";
import { SHELL_HOST, setupShellPage } from "./test-site-shell-page";

// The build makes these styles.
vi.mock("@/features/ui-theme/utils/shadow-root-styles", () => ({
  attachUiStylesToShadowRoot: () => {},
}));

const SITES = [
  ["arxiv", "https://arxiv.org/list/cs/new"],
  ["facebook", "https://www.facebook.com/memex/posts/1"],
  ["instagram", "https://www.instagram.com/p/abc123/"],
  ["linkedin", "https://www.linkedin.com/feed/"],
  ["reddit", "https://www.reddit.com/r/memex/comments/abc123/post/"],
  ["tiktok", "https://www.tiktok.com/@memex/video/1"],
  ["twitter", "https://x.com/memex/status/1"],
] as const;

it.each(SITES)(
  "attaches the full UI on %s, and keeps the parts that are there",
  async (site, url) => {
    let attached: SiteShellAttachment | undefined;
    let attachedUi: Promise<void> | undefined;
    const shell = await setupShellPage({
      url,
      attachInPageUi: (attachment) => {
        attached = attachment;
        attachedUi = attachInPageUi(attachment);
        return attachedUi;
      },
    });
    const trigger = await shell.findTrigger();
    const host = document.querySelector(SHELL_HOST);
    const container = host?.shadowRoot?.querySelector(
      "#memex-in-page-ui-container",
    );
    const parts = container?.firstElementChild;
    trigger.click();
    await vi.waitFor(() => expect(attachedUi).toBeDefined());
    const siteLogic = attached?.services[site];
    expect(siteLogic).toBeDefined();
    await attachedUi;
    expect(globalThis).toHaveProperty("globalLogic");
    expect(document.querySelector(SHELL_HOST)).toBe(host);
    expect(container?.isConnected).toBe(true);
    expect(container?.firstElementChild).toBe(parts);
    // The full UI builds no second logic for the site.
    expect(attached?.services[site]).toBe(siteLogic);
    expect(
      host?.shadowRoot?.querySelector("#memex-in-page-full-ui-container"),
    ).toBeTruthy();
  },
);

it("keeps the buttons of arXiv, and they still save", async () => {
  let attachedUi: Promise<void> | undefined;
  const shell = await setupShellPage({
    url: "https://arxiv.org/abs/2401.00001",
    html: '<ul><li><a class="abs-button download-pdf" href="/pdf/2401.00001">View PDF</a></li></ul>',
    attachInPageUi: (attachment) => {
      attachedUi = attachInPageUi(attachment);
      return attachedUi;
    },
  });
  const trigger = await shell.findTrigger();
  const findSave = () => document.querySelector(".memex-arxiv-save-button");
  await vi.waitFor(() => expect(findSave()).toBeTruthy());
  const save = findSave() as HTMLElement;
  trigger.click();
  await vi.waitFor(() => expect(attachedUi).toBeDefined(), {
    timeout: 10_000,
  });
  await attachedUi;
  expect(globalThis).toHaveProperty("globalLogic");
  expect(findSave()).toBe(save);
  const savedUrls: unknown[] = [];
  shell.cloud.setMockResponse(
    "save-content-entity",
    async (input: SaveContentFunctionInput) => {
      if (!("data" in input)) throw new Error("Expected one paper");
      savedUrls.push(input.data.url);
      if (input.responseMode === "receipt")
        return { ok: true, processingRequestId: crypto.randomUUID() };
      const entity = {
        ...input.data,
        id: crypto.randomUUID(),
        created_at: 1,
        updated_at: 1,
        tag_ids: input.tag_ids ?? [],
      };
      return { entity, entities: [entity], isNew: true };
    },
  );
  save.click();
  await vi.waitFor(() =>
    expect(savedUrls).toEqual([expect.stringContaining("2401.00001")]),
  );
});

it.each([
  ["opens", "the saved post", "save-1"],
  ["does not open", "a later save", "save-2"],
])(
  "%s the tags after a press before the full UI is ready, when the message is about %s",
  async (opens, _message, lastSave) => {
    let attached: SiteShellAttachment | undefined;
    let attachedUi: Promise<void> | undefined;
    const readyDone = Promise.withResolvers<void>();
    const showSave = (id: string) => {
      for (const status of ["saving", "success"] as const) {
        attached?.app.events.emitDetached({
          type: "showSaveNotification",
          notificationType: "reddit",
          status,
          saveRequest: { id, url: "https://www.reddit.com/r/memex/" },
        } as never);
      }
    };
    const shell = await setupShellPage({
      attachInPageUi: (attachment) => {
        attached = attachment;
        showSave("save-1");
        attachedUi = attachInPageUi({
          ...attachment,
          handleUiReady: (logic) => {
            void (async () => {
              const findAddTag = () =>
                [
                  ...attachment.mount.shadow.querySelectorAll<HTMLElement>(
                    "#memex-in-page-full-ui-container button",
                  ),
                ].find((button) => button.textContent?.includes("Add Tag"));
              await vi.waitFor(() => expect(findAddTag()).toBeDefined());
              findAddTag()?.click();
              if (lastSave !== "save-1") showSave(lastSave);
              attachment.handleUiReady(logic);
            })().then(readyDone.resolve, readyDone.reject);
          },
        });
        return attachedUi;
      },
    });
    (await shell.findTrigger()).click();
    await vi.waitFor(() => expect(attachedUi).toBeDefined(), {
      timeout: 10_000,
    });
    await attachedUi;
    await readyDone.promise;
    const getState = () => attached!.app.state;
    await vi.waitFor(
      () =>
        expect(getState().saveNotification).toMatchObject({
          saveRequest: { id: lastSave },
          status: "success",
        }),
      { timeout: 10_000 },
    );
    expect(globalThis).toHaveProperty("globalLogic");
    if (opens === "opens") {
      await vi.waitFor(() =>
        expect(getState().saveNotificationTagPicker?.requestId).toBe("save-1"),
      );
    } else {
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(getState().saveNotificationTagPicker).toBeUndefined();
    }
  },
);

it.each(["saved", "deleted"])(
  "shows that the page was %s elsewhere after the small app read it",
  async (status) => {
    const url = "https://arxiv.org/list/cs/new";
    let attached: SiteShellAttachment | undefined;
    let attachedUi: Promise<void> | undefined;
    const isUnsaved = () => {
      const state = attached?.app.state;
      const page = state && resolveCurrentContentEntity(state);
      // A saved page can come without this field.
      return page && page.unsaved === true;
    };
    const wasSaved = status === "deleted";
    const changeElsewhere = Promise.withResolvers<() => Promise<unknown>>();
    const shell = await setupShellPage({
      url,
      prepare: async ({ savePage, sql }) => {
        if (wasSaved) await savePage(url);
        changeElsewhere.resolve(() =>
          wasSaved
            ? sql.query("delete from public.user_content_entities")
            : savePage(url),
        );
      },
      attachInPageUi: (attachment) => {
        attached = attachment;
        attachedUi = (async () => {
          await vi.waitFor(() => expect(isUnsaved()).toBe(!wasSaved));
          const change = await changeElsewhere.promise;
          await change();
          await attachInPageUi(attachment);
        })();
        return attachedUi;
      },
    });
    // The note of a saved page loads the full UI without a click.
    if (!wasSaved) (await shell.findTrigger()).click();
    await vi.waitFor(() => expect(attachedUi).toBeDefined(), {
      timeout: 10_000,
    });
    await attachedUi;
    await vi.waitFor(() => expect(isUnsaved()).toBe(wasSaved), {
      timeout: 10_000,
    });
  },
);
