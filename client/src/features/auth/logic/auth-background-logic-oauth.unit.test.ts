import { describe, expect, it } from "vitest";
import { createAuthBackground } from "../utils/test-auth-background";

describe("AuthBackgroundLogic provider requests", () => {
  it.each([{ isWebApp: true }, { isObsidian: true }])(
    "redirects the page to the provider (%o)",
    async (options) => {
      const t = createAuthBackground(options);
      await expect(t.logic.requestOAuth("google")).resolves.toEqual({
        url: "https://sign-in.example/google",
      });
      expect(t.trace).toEqual(["auth.signInWithOAuth google"]);
    },
  );
});
