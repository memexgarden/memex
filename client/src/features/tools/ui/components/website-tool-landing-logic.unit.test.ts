import { describe, expect, it } from "vitest";
import { LANDING_DEMO_WEB_SOURCE_URL } from "@/features/demo-mode/types";
import { InMemoryErrorHandlingService } from "@/features/error-handling/services/in-memory-error-handling-service";
import { openToolPage } from "./test-tool-session";
import { WebsiteToolLandingLogic } from "./website-tool-landing-logic";

const TOOL_PATH = "/tools/website-annotate-export";
const OPEN_LINK_PATH = `${TOOL_PATH}?openUrl=${encodeURIComponent(LANDING_DEMO_WEB_SOURCE_URL)}`;

describe("WebsiteToolLandingLogic", () => {
  it("only starts a session when the address has no link", async () => {
    const page = await openToolPage(TOOL_PATH);
    const errorHandling = new InMemoryErrorHandlingService();
    const logic = new WebsiteToolLandingLogic({
      errorHandling,
      initialInputs: page,
    });

    await logic.initialize();

    expect(await page.currentUserId()).toBe(page.userId);
    expect(await page.library()).toEqual([]);
    expect(page.window.location.pathname).toBe(TOOL_PATH);
  }, 30000);

  it("saves the link of the address and opens the reader", async () => {
    const page = await openToolPage(OPEN_LINK_PATH);
    const errorHandling = new InMemoryErrorHandlingService();
    const logic = new WebsiteToolLandingLogic({
      errorHandling,
      initialInputs: page,
    });

    await logic.initialize();

    const library = await page.library();
    expect(library).toEqual([
      {
        id: expect.any(String),
        type: "web",
        url: LANDING_DEMO_WEB_SOURCE_URL,
      },
    ]);
    expect(page.window.location.pathname).toBe(`/read/${library[0].id}`);
  }, 30000);

  it("saves no link for an account that signs in after the session starts", async () => {
    const page = await openToolPage(OPEN_LINK_PATH);
    const errorHandling = new InMemoryErrorHandlingService();
    const logic = new WebsiteToolLandingLogic({
      errorHandling,
      initialInputs: {
        ...page,
        loadWebPlatform: async () => {
          const { bgModules } = await page.loadWebPlatform();
          return {
            bgModules: {
              errorHandling: bgModules.errorHandling,
              pageInteractions: bgModules.pageInteractions,
              auth: {
                ensureAnonymousUser: async () => {
                  const user = await bgModules.auth.ensureAnonymousUser();
                  await page.signInOtherAccount();
                  return user;
                },
              },
            },
          };
        },
      },
    });

    await logic.initialize();

    expect(page.capturedErrors).toMatchObject([
      {
        type: "captureError",
        options: { context: "Failed to open a link in the website tool" },
      },
    ]);
    // The background already reported it.
    expect(errorHandling.errors).toEqual([]);
    expect(await page.library()).toEqual([]);
    expect(page.window.location.pathname).toBe(TOOL_PATH);
    expect(logic.state.isAutoOpening).toBe(false);
  }, 30000);

  it.each([
    [
      "shows the form with an error",
      OPEN_LINK_PATH,
      "Unable to initialize the reader. Please try again.",
    ],
    ["shows no error without a link", TOOL_PATH, null],
  ])(
    "reports a session that does not start and %s",
    async (_, path, error) => {
      const page = await openToolPage(path);
      const errorHandling = new InMemoryErrorHandlingService();
      const logic = new WebsiteToolLandingLogic({
        errorHandling,
        initialInputs: {
          ...page,
          loadWebPlatform: () => Promise.reject(new Error("offline")),
        },
      });

      await logic.initialize();

      expect(logic.state).toMatchObject({
        isAutoOpening: false,
        sessionState: "error",
        error,
      });
      expect(errorHandling.errors).toEqual([new Error("offline")]);
      expect(await page.library()).toEqual([]);
    },
    30000,
  );
});
