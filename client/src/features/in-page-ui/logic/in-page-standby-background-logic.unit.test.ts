import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { SaveContentUnsavedReference } from "@app/common/features/page-interactions/handlers/types";
import type {
  KeyboardShortcut,
  UserSettings,
} from "@app/common/features/users/types";
import type { OnboardingPathDoc } from "@app/common/features/onboarding/types";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import { convertShortcutToCombo } from "@/features/keyboard-shortcuts/utils/shortcut-combo";
import { HOSTED_ORIGIN } from "@/features/self-hosting/utils/extension/test-backend-profile-runtime";
import { backfillSettings } from "@/features/settings/utils/settings-backfill";
import { AUTO_MODE_STORAGE_KEY } from "../storage/auto-mode-storage";
import { setupStandbyBackground } from "../utils/test-standby-background";

type StandbyBackground = Awaited<ReturnType<typeof setupStandbyBackground>>;

const url = "https://en.wikipedia.org/wiki/Hypertext";

const startTutorial = (
  { modules }: StandbyBackground,
  progress: Record<string, string> = {},
) =>
  modules.onboarding.saveCurrentOnboardingPath({
    version: 3,
    status: "in_progress",
    progress: {
      questionnaire: "2026-12-01T10:00:00.000Z",
      "extension-tutorial-started": "2026-12-01T10:05:00.000Z",
      ...progress,
    },
  } as unknown as OnboardingPathDoc);

const keepDraft = (
  { modules }: StandbyBackground,
  user_id: string,
  unsavedReferences: SaveContentUnsavedReference[] | null = [],
  targetPage?: { url?: string; externalId?: string },
) =>
  modules.globalUI.remoteInterface.setUnsavedAnnotationSaves({
    entries: [
      {
        annotationId: "note-1",
        targetContentId: "page-1",
        noteEntity: { id: "note-1", user_id } as never,
        unsavedReferences: unsavedReferences as SaveContentUnsavedReference[],
        targetPage,
        tag_ids: [],
        isUpdate: false,
        savedAt: 1,
      },
    ],
  });

describe("readPagePlan", () => {
  it("waits with the default settings of a new account", async () => {
    const { standby, userId } = await setupStandbyBackground();
    expect(await standby.readPagePlan({ url })).toMatchObject({
      kind: "standby",
      settings: {
        userId,
        theme: "system",
        trigger: { position: "bottom", size: "medium" },
        opensOnSelection: true,
      },
    });
  });

  it("shows nothing while nobody is signed in", async () => {
    const { signOut, standby } = await setupStandbyBackground();
    await signOut();
    expect(await standby.readPagePlan({ url })).toEqual({ kind: "signed-out" });
  });

  it("loads the UI for a page of a Memex server", async () => {
    const { standby } = await setupStandbyBackground();
    expect(
      await standby.readPagePlan({ url: `${HOSTED_ORIGIN}/dashboard` }),
    ).toEqual({ kind: "load-ui" });
  });

  it("loads the UI for a pending permission request", async () => {
    const { services, standby } = await setupStandbyBackground();
    await services.localStorage.setItem(AUTO_MODE_STORAGE_KEY, "true");
    expect(await standby.readPagePlan({ url })).toEqual({ kind: "load-ui" });
  });

  it.each<[string, (app: StandbyBackground) => Promise<unknown>]>([
    [
      "an unsaved note without the address of its page",
      (app) => keepDraft(app, app.userId),
    ],
    [
      "an unsaved note of an older version without references",
      (app) => keepDraft(app, app.userId, null),
    ],
    ["a running tutorial", (app) => startTutorial(app)],
  ])("loads the UI for %s", async (_reason, prepare) => {
    const app = await setupStandbyBackground();
    await prepare(app);
    expect(await app.standby.readPagePlan({ url })).toMatchObject({
      kind: "load-ui",
    });
  });

  const unsavedPage = (address: object): SaveContentUnsavedReference[] => [
    { clientReferenceId: "page-1", entity: { type: "web", ...address } },
  ];

  it.each([
    ["its page", url, url],
    ["another part of its page", url, `${url}#History`],
    ["its page from a campaign link", url, `${url}?utm_source=news`],
    [
      "another address of its post",
      "https://www.reddit.com/r/books/comments/1abc23/a_title/",
      "https://old.reddit.com/r/books/comments/1abc23/",
    ],
  ])("loads the UI for an unsaved note on %s", async (_, noted, opened) => {
    const app = await setupStandbyBackground();
    await keepDraft(app, app.userId, unsavedPage({ url: noted }));
    expect(await app.standby.readPagePlan({ url: opened })).toMatchObject({
      kind: "load-ui",
    });
  });

  it("finds the page of an unsaved note by its content id", async () => {
    const app = await setupStandbyBackground();
    const external_id = getContentIdForUrl(url);
    await keepDraft(app, app.userId, unsavedPage({ external_id }));
    expect(await app.standby.readPagePlan({ url })).toMatchObject({
      kind: "load-ui",
    });
  });

  it.each([
    ["the page", url, "load-ui"],
    ["another page", "https://en.wikipedia.org/wiki/Hyperlink", "standby"],
  ])(
    "knows %s of an unsaved note on a page that was saved before",
    async (_, opened, kind) => {
      const app = await setupStandbyBackground();
      await keepDraft(app, app.userId, [], { url });
      expect(await app.standby.readPagePlan({ url: opened })).toMatchObject({
        kind,
      });
    },
  );

  it("waits on the pages without the unsaved note", async () => {
    const app = await setupStandbyBackground();
    const linkedUrl = "https://en.wikipedia.org/wiki/Hyperlink";
    await keepDraft(app, app.userId, [
      ...unsavedPage({ url }),
      {
        clientReferenceId: "linked-page",
        entity: { type: "web", url: linkedUrl },
      },
    ]);
    expect(await app.standby.readPagePlan({ url: linkedUrl })).toMatchObject({
      kind: "standby",
    });
  });

  it("waits for the drafts of another account and after the tutorial", async () => {
    const app = await setupStandbyBackground();
    await keepDraft(app, app.secondUser.id);
    await startTutorial(app, {
      onboarding_complete: "2026-12-01T10:10:00.000Z",
    });
    expect(await app.standby.readPagePlan({ url })).toMatchObject({
      kind: "standby",
    });
  });

  it("keeps the theme, and the place and size of the button", async () => {
    const { changeInPageUi, modules, standby } = await setupStandbyBackground();
    await modules.settings.setLocalSetting("ui-theme", "dark");
    await changeInPageUi("sidebarTrigger", {
      localConfig: { position: "top", size: "large" },
    });
    expect(await standby.readPagePlan({ url })).toMatchObject({
      settings: { theme: "dark", trigger: { position: "top", size: "large" } },
    });
  });

  it.each([
    ["is off", { enabled: false, blocklist: [] }],
    [
      "is blocked on this site",
      { enabled: true, blocklist: ["wikipedia.org"] },
    ],
  ])(
    "hides the button and ignores selections when each %s",
    async (_, config) => {
      const { changeInPageUi, standby } = await setupStandbyBackground();
      await changeInPageUi("sidebarTrigger", { config });
      expect(await standby.readPagePlan({ url })).toMatchObject({
        settings: { trigger: null, opensOnSelection: true },
      });
      await changeInPageUi("highlightTooltip", { config });
      expect(await standby.readPagePlan({ url })).toMatchObject({
        settings: {
          trigger: { position: "bottom", size: "medium" },
          opensOnSelection: false,
        },
      });
    },
  );
});

describe("readPageStatus", () => {
  it("reads the page and the notes that the account saved", async () => {
    const { paths, savePage, standby, userId } = await setupStandbyBackground();
    const pageId = await savePage(url);
    expect(await standby.readPageStatus({ url })).toMatchObject({
      userId,
      status: { page: { id: pageId }, unsaved: false, noteCount: 1 },
    });
    expect(
      paths.filter((path) => path === "get_personal_page_status"),
    ).toHaveLength(1);
  });

  it("reports a page that only another account saved as not saved", async () => {
    const { savePage, second, standby, switchTo } =
      await setupStandbyBackground();
    await savePage(url);
    await switchTo(second);
    expect(await standby.readPageStatus({ url })).toMatchObject({
      userId: second.user.id,
      status: { page: null, unsaved: true, noteCount: 0 },
    });
  });

  it("asks for nothing while nobody is signed in", async () => {
    const { paths, signOut, standby } = await setupStandbyBackground();
    await signOut();
    expect(await standby.readPageStatus({ url })).toMatchObject({
      userId: null,
      status: { unsaved: true },
    });
    expect(paths).not.toContain("get_personal_page_status");
  });
});

describe("readPageWakeCheck", () => {
  it("waits on a page that is not saved, with the settings and the status", async () => {
    const { standby, userId, webExtAPIs } = await setupStandbyBackground();
    const setBadgeText = vi.spyOn(webExtAPIs.action, "setBadgeText");
    expect(await standby.readPageWakeCheck({ url })).toMatchObject({
      plan: {
        kind: "standby",
        settings: {
          theme: "system",
          trigger: { position: "bottom", size: "medium" },
          opensOnSelection: true,
        },
      },
      page: {
        userId,
        externalId: getContentIdForUrl(url),
        status: { unsaved: true, noteCount: 0 },
      },
    });
    expect(setBadgeText).toHaveBeenCalledWith({ text: "", tabId: undefined });
  });

  it("loads the UI for a saved page, with its status and the shortcuts", async () => {
    const { paths, savePage, standby, webExtAPIs } =
      await setupStandbyBackground();
    const setBadgeText = vi.spyOn(webExtAPIs.action, "setBadgeText");
    const pageId = await savePage(url);
    const { plan, page } = await standby.readPageWakeCheck({ url });
    expect(plan.kind).toBe("load-ui");
    expect("settings" in plan && plan.settings?.shortcuts).not.toHaveLength(0);
    expect(page?.status).toMatchObject({ page: { id: pageId }, noteCount: 1 });
    expect(setBadgeText).not.toHaveBeenCalled();
    expect(
      paths.filter((path) => path === "get_personal_page_status"),
    ).toHaveLength(1);
  });

  it("loads the UI when the status cannot be read", async () => {
    const { failRequests, standby } = await setupStandbyBackground();
    failRequests("get_personal_page_status");
    expect(await standby.readPageWakeCheck({ url })).toMatchObject({
      plan: { kind: "load-ui" },
      page: null,
    });
  });

  it("knows no shortcut and no button while nobody is signed in", async () => {
    const { signOut, standby } = await setupStandbyBackground();
    await signOut();
    expect(await standby.readPageWakeCheck({ url })).toMatchObject({
      plan: { kind: "signed-out" },
      page: { userId: null },
    });
  });

  const readShortcuts = async (
    change: Partial<UserSettings["shortcuts"]["config"]>,
    shortcut: KeyboardShortcut = ["alt", "s"],
  ) => {
    const { modules, standby } = await setupStandbyBackground();
    const settings = backfillSettings(undefined);
    const { shortcuts } = settings;
    await modules.settings.updateSettings({
      ...settings,
      shortcuts: {
        ...shortcuts,
        config: { ...shortcuts.config, ...change },
        actions: shortcuts.actions.map((action) =>
          action.id === "savePage"
            ? { ...action, config: { ...action.config, shortcut } }
            : { ...action, config: { ...action.config, enabled: false } },
        ),
      },
    });
    const { plan } = await standby.readPageWakeCheck({ url });
    return plan.kind === "standby" ? plan.settings.shortcuts : null;
  };

  const ALT_S = { code: "KeyS", alt: true, ctrl: false, meta: false };

  it.each<[KeyboardShortcut, object[]]>([
    [["alt", "s"], [{ ...ALT_S, shift: false, anyShift: true }]],
    [["ctrl", "7"], [{ code: "Digit7", ctrl: true, alt: false }]],
    [["shift", "f5"], [{ code: "F5", shift: true, alt: false }]],
    [
      ["alt", "enter"],
      [{ code: "Enter" }, { code: "NumpadEnter" }],
    ],
    [["alt", "shift"], []],
  ])(
    "gives the key codes of %s, and no disabled action",
    async (keys, codes) => {
      const shortcuts = await readShortcuts({}, keys);
      expect(shortcuts).toHaveLength(codes.length);
      expect(shortcuts).toMatchObject(
        codes.map((code) => ({ id: "savePage", ...code })),
      );
    },
  );

  it("names the keys as the shortcuts of the in-page UI do", async () => {
    const { standby } = await setupStandbyBackground();
    const { plan } = await standby.readPageWakeCheck({ url });
    const { actions } = backfillSettings(undefined).shortcuts;
    const expected = actions
      .filter(({ config }) => config.enabled)
      .map(({ id, config }) => ({
        id,
        code: convertShortcutToCombo(config.shortcut)?.split("+").at(-1),
      }));
    expect(expected).not.toHaveLength(0);
    expect(plan.kind === "standby" && plan.settings.shortcuts).toMatchObject(
      expected,
    );
  });

  it.each(["z", "0", "f12", "up", "left", "space", "esc", "backspace"])(
    "names the key %s as the shortcuts of the in-page UI do",
    async (key) => {
      const shortcuts = await readShortcuts({}, ["alt", key]);
      expect(shortcuts?.map(({ code }) => `Alt+${code}`)).toEqual([
        convertShortcutToCombo(["alt", key]),
      ]);
    },
  );

  it.each([
    ["Macintosh", "MacIntel", { meta: true, ctrl: false }],
    ["Windows", "Win32", { meta: false, ctrl: true }],
  ])("uses the main modifier of %s for Cmd", async (_, platform, modifiers) => {
    vi.stubGlobal("navigator", { ...navigator, platform });
    onTestFinished(() => void vi.unstubAllGlobals());
    expect(await readShortcuts({}, ["cmd", "k"])).toMatchObject([
      { code: "KeyK", ...modifiers },
    ]);
  });

  it.each([{ enabled: false }, { blocklist: ["wikipedia.org"] }])(
    "gives no shortcut on a page with the setting %o",
    async (change) => {
      expect(await readShortcuts(change)).toEqual([]);
    },
  );
});
