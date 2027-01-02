import { describe, expect, it } from "vitest";
import { InMemoryErrorHandlingService } from "@/features/error-handling/services/in-memory-error-handling-service";
import { openToolPage } from "./test-tool-session";
import { YoutubeToolLandingLogic } from "./youtube-tool-landing-logic";

const TOOL_PATH = "/tools/youtube-transcriber";

describe("YoutubeToolLandingLogic", () => {
  it("starts an anonymous session", async () => {
    const page = await openToolPage(TOOL_PATH);
    const errorHandling = new InMemoryErrorHandlingService();
    const logic = new YoutubeToolLandingLogic({
      errorHandling,
      initialInputs: { ...page, mode: "transcript" },
    });

    await logic.initialize();

    expect(await page.currentUserId()).toBe(page.userId);
    expect(logic.state.sessionState).toBe("success");
    expect(errorHandling.errors).toEqual([]);
  }, 30000);

  it("reports why the session did not start", async () => {
    const page = await openToolPage(TOOL_PATH);
    const errorHandling = new InMemoryErrorHandlingService();
    const logic = new YoutubeToolLandingLogic({
      errorHandling,
      initialInputs: {
        ...page,
        mode: "transcript",
        loadWebPlatform: () => Promise.reject(new Error("offline")),
      },
    });

    await logic.initialize();

    expect(await page.currentUserId()).toBeUndefined();
    expect(logic.state).toMatchObject({
      sessionState: "error",
      sessionError: "offline",
    });
    expect(errorHandling.errors).toEqual([new Error("offline")]);
  }, 30000);
});
