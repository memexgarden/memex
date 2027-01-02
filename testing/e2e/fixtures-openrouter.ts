import type { WebApp } from "@e2e-dev/web";
import type { Screen } from "e2e";
import { FAKE_OPENROUTER_KEY } from "./fake-openrouter/key.ts";
import { SettingsAiPageObject } from "./page-objects/settings-ai-page-object.ts";

/** Connects the fake OpenRouter in the settings, as a chat needs a provider. */
export async function connectOpenRouter(
  app: WebApp,
  screen: Screen,
): Promise<void> {
  const settings = new SettingsAiPageObject(app, screen);
  await settings.goto();
  // Settings has finished loading the (still empty) account list.
  await settings.noLinkedAccountsMessage.waitFor({ state: "visible" });
  await settings.connectApiKey("OpenRouter", FAKE_OPENROUTER_KEY);
  await settings.addProviderDialog.waitFor({ state: "hidden" });
}
