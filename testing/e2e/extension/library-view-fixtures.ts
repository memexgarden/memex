import type { ExtensionTestUser } from "./fixture-types.ts";
import {
  gatewayJson,
  namespaceEnvironment,
  signInExtensionTestAccountToken,
} from "./fixture-gateway.ts";
import type { ExtensionNamespace } from "./namespace.ts";

/** A view of the whole library (prerequisite), through the app's own function. */
export async function createLibraryView(
  namespace: ExtensionNamespace,
  user: ExtensionTestUser,
  title: string,
): Promise<void> {
  const env = await namespaceEnvironment(namespace);
  const token = await signInExtensionTestAccountToken(namespace, env, user);
  await gatewayJson(namespace, "/api/v1/functions/create-view", {
    method: "POST",
    headers: {
      "x-memex-key": env.MEMEX_PUBLISHABLE_KEY,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      title,
      scope: { version: 1, expression: { type: "library" } },
    }),
    operation: "Prerequisite view creation",
  });
}
