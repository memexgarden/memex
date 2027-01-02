import type { WebApp } from "@e2e-dev/web";
import { expect, type Screen } from "e2e";
import { FAKE_OPENROUTER_KEY } from "../fake-openrouter/key.ts";
import { SettingsAiPageObject } from "../page-objects/settings-ai-page-object.ts";
import { type ExtensionDatabase, type ExtensionTestUser } from "./fixtures.ts";
import { gatewayJson, namespaceEnvironment } from "./fixture-gateway.ts";
import type { ExtensionNamespace } from "./namespace.ts";

/**
 * Prerequisite: the signed-in account has a connected OpenRouter account,
 * entered through the web app's Settings like a person does (the connection
 * itself is covered by scenarios/ai-runtime/connect-provider-with-api-key.e2e.ts).
 * Without one, the in-page chat shows "Connect your AI to ask questions"
 * instead of its composer. Does nothing when the account is connected.
 * Connecting sends no AI request.
 */
export async function connectOpenRouterInSettings(
  app: WebApp,
  screen: Screen,
  namespace: ExtensionNamespace,
  db: ExtensionDatabase,
  user: ExtensionTestUser,
): Promise<void> {
  const statuses = async () =>
    (
      await db.query<{ status: string }>(
        "select status from ai_runtime_connections where user_id = $1",
        [user.id],
      )
    ).map((row) => row.status);
  if ((await statuses()).includes("connected")) return;
  const settings = new SettingsAiPageObject(app, screen);
  await settings.goto();
  await settings.connectApiKey("OpenRouter", FAKE_OPENROUTER_KEY);
  await expect(settings.addProviderDialog).toBeHidden();
  await expect.poll(statuses).toContain("connected");
}

/**
 * Prerequisite: the account has a ChatGPT login that the server lists as
 * connected. The credential is not a real one, so a question to it fails.
 */
export async function addFakeChatGptLogin(
  namespace: ExtensionNamespace,
  user: ExtensionTestUser,
): Promise<void> {
  const env = await namespaceEnvironment(namespace);
  await gatewayJson(namespace, "/api/v1/rest/ai_runtime_connections", {
    method: "POST",
    headers: {
      "x-memex-key": env.MEMEX_SERVICE_ROLE_KEY,
      authorization: `Bearer ${env.MEMEX_SERVICE_ROLE_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      user_id: user.id,
      provider: "codex",
      auth_mode: "subscription",
      display_name: "ChatGPT",
      credential_ciphertext: "not-a-credential",
      credential_iv: "not-a-credential",
      credential_hint: "subscription",
      status: "connected",
      validated_at: new Date().toISOString(),
    }),
    operation: "Fake ChatGPT login",
  });
}
