import { isReplayHost, recordedFetch } from "../page-recordings.ts";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  gatewayJson,
  namespaceEnvironment,
  signInExtensionTestAccountToken,
  type NamespaceEnvironment,
} from "./fixture-gateway.ts";
import { test as webTest, type Browser, type WebFixtures } from "@e2e-dev/web";
import {
  expect,
  type Screen,
  type TestAPI,
  type TestFixtures,
  type WorkerFixtures,
} from "e2e";
import { Pool } from "pg";
import { evidenceFixture, type Evidence } from "../evidence.ts";
import type { ExtensionEngineFixtures } from "./engine.ts";
import { ExtensionHarness } from "./helpers.ts";
import { RefusingServer } from "./refusing-server.ts";
import { RestartedBrowser } from "./restarted-browser.ts";
import { SecondServer } from "./second-server.ts";
import {
  signInAndAcceptSecondServer,
  type SecondServerSetup,
} from "./second-server-setup.ts";
import { ExtensionSignInPageObject } from "../page-objects/extension-sign-in-page-object.ts";
import {
  resolveExtensionNamespace,
  type ExtensionNamespace,
} from "./namespace.ts";

/**
 * Extension-only fixtures. Prerequisites only: the action under test always
 * goes through the extension UI. The database reads here are post-action
 * evidence, never a replacement for the UI action.
 */

import type { ExtensionDatabase, ExtensionTestUser } from "./fixture-types.ts";

export type { ExtensionDatabase, ExtensionTestUser };
export {
  createCitedPageChatThreadAsAccount,
  createCitedPageChatThreadWithBackoffAsAccount,
} from "./fixtures-cited-chat.ts";

/**
 * Brings a new account past onboarding so it lands on the dashboard.
 * TEMPORARY COPY of `markOnboardingComplete` in testing/e2e/fixtures.ts (the
 * web harness owns it and does not export it); replace with an import once
 * it is exported.
 */
async function completeOnboarding(
  namespace: ExtensionNamespace,
  env: NamespaceEnvironment,
  user: ExtensionTestUser,
): Promise<void> {
  const session = await gatewayJson<{ access_token: string }>(
    namespace,
    "/api/v1/auth/token?grant_type=password",
    {
      method: "POST",
      headers: {
        "x-memex-key": env.MEMEX_PUBLISHABLE_KEY,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email: user.email,
        password: user.password,
      }),
      operation: "Password sign-in",
    },
  );
  const headers = {
    "x-memex-key": env.MEMEX_PUBLISHABLE_KEY,
    authorization: `Bearer ${session.access_token}`,
    "content-type": "application/json",
  };
  await gatewayJson(namespace, "/api/v1/functions/initialize-user", {
    method: "POST",
    headers,
    body: JSON.stringify({ userId: user.id }),
    operation: "Test account initialization",
  });
  await gatewayJson(namespace, "/api/v1/functions/complete-onboarding", {
    method: "POST",
    headers,
    body: "{}",
    operation: "Test account onboarding completion",
  });
  const completedAt = new Date().toISOString();
  await gatewayJson(
    namespace,
    `/api/v1/rest/user_profiles?id=eq.${encodeURIComponent(user.id)}`,
    {
      method: "PATCH",
      headers: {
        "x-memex-key": env.MEMEX_SERVICE_ROLE_KEY,
        authorization: `Bearer ${env.MEMEX_SERVICE_ROLE_KEY}`,
        "content-type": "application/json",
        prefer: "return=minimal",
      },
      body: JSON.stringify({
        onboarding_path: {
          version: 3,
          status: "in_progress",
          questionnaire: {
            features: [],
            savingTargets: [],
            integrations: [],
            customIntegrationText: null,
            goals: [],
            customGoalText: null,
          },
          progress: {
            questionnaire: completedAt,
            onboarding_complete: completedAt,
            pricing: completedAt,
          },
        },
      }),
      operation: "Test account dashboard readiness",
    },
  );
}

/**
 * The account the extension is signed in with: a confirmed email account
 * past onboarding, made through the auth admin API (a prerequisite, not the
 * action under test). It is remembered next to the browser profile, so every
 * worker of the run (a worker restarts after a failed test) uses the account
 * the shared profile is signed in with. prepare.ts deletes it with the
 * profile file; the namespace database keeps the row.
 */
async function profileTestUser(
  namespace: ExtensionNamespace,
  env: NamespaceEnvironment,
): Promise<ExtensionTestUser> {
  const file = `${namespace.profileDir}.user.json`;
  try {
    return JSON.parse(await readFile(file, "utf8")) as ExtensionTestUser;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  const email = `extension-e2e-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}@testing.memex.garden`;
  const password = `Ext-${randomUUID()}`;
  const created = await gatewayJson<{ id: string }>(
    namespace,
    "/api/v1/auth/admin/users",
    {
      method: "POST",
      headers: {
        "x-memex-key": env.MEMEX_SERVICE_ROLE_KEY,
        authorization: `Bearer ${env.MEMEX_SERVICE_ROLE_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email,
        password,
        email_confirm: true,
        app_metadata: { ui_e2e_managed: true },
        user_metadata: {
          ui_e2e_managed: true,
          full_name: "Extension E2E",
        },
      }),
      operation: "Test account creation",
    },
  );
  const user = { id: created.id, email, password };
  await completeOnboarding(namespace, env, user);
  await writeFile(file, JSON.stringify(user), { mode: 0o600 });
  return user;
}

/**
 * Creates a fresh confirmed test account past onboarding for multi-user
 * extension scenarios without touching the shared browser profile user.
 */
export async function createExtensionTestAccount(
  namespace: ExtensionNamespace,
  name = "Extension E2E Peer",
): Promise<ExtensionTestUser> {
  const env = await namespaceEnvironment(namespace);
  const email = `extension-e2e-peer-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}@testing.memex.garden`;
  const password = `Ext-${randomUUID()}`;
  const created = await gatewayJson<{ id: string }>(
    namespace,
    "/api/v1/auth/admin/users",
    {
      method: "POST",
      headers: {
        "x-memex-key": env.MEMEX_SERVICE_ROLE_KEY,
        authorization: `Bearer ${env.MEMEX_SERVICE_ROLE_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email,
        password,
        email_confirm: true,
        app_metadata: { ui_e2e_managed: true },
        user_metadata: {
          ui_e2e_managed: true,
          full_name: name,
        },
      }),
      operation: "Peer test account creation",
    },
  );
  const user = { id: created.id, email, password };
  await completeOnboarding(namespace, env, user);
  return user;
}

/**
 * Leaves the second server active, with the extension signed in there as
 * `account`, or as a new account (prerequisite). Returns that account.
 */
export async function connectSecondServer({
  account,
  ...setup
}: Omit<SecondServerSetup, "account"> &
  Partial<Pick<SecondServerSetup, "account">>): Promise<ExtensionTestUser> {
  const user =
    account ?? (await createExtensionTestAccount(setup.extension.namespace));
  await signInAndAcceptSecondServer({ ...setup, account: user });
  return user;
}

/**
 * Highlights an existing passage as a second account through the real
 * `save-content-entity` application API (same contract as the extension).
 */
export async function highlightPassageAsAccount(
  namespace: ExtensionNamespace,
  user: ExtensionTestUser,
  params: {
    pageId: string;
    pageUrl: string;
    pageTitle: string;
    selector: {
      id: string;
      externalId: string;
      quote: string;
      prefix?: string | null;
      suffix?: string | null;
      start?: number | null;
      end?: number | null;
      color?: number;
    };
  },
): Promise<{ annotationId: string; selectorId: string }> {
  const env = await namespaceEnvironment(namespace);
  const accessToken = await signInExtensionTestAccountToken(
    namespace,
    env,
    user,
  );
  const annotationId = randomUUID();
  const color = params.selector.color ?? 1;
  const response = await gatewayJson<{
    entity?: { id?: string };
    entities?: Array<{ id?: string; type?: string }>;
  }>(namespace, "/api/v1/functions/save-content-entity", {
    method: "POST",
    headers: {
      "x-memex-key": env.MEMEX_PUBLISHABLE_KEY,
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      data: {
        id: annotationId,
        type: "annotation",
        content: {
          type: "doc",
          content: [
            {
              type: "memex-reference",
              attrs: { contentId: params.selector.id },
            },
          ],
        },
        tag_ids: [],
      },
      relatedContentIds: [params.selector.id, params.pageId],
      unsavedReferences: [
        {
          clientReferenceId: params.pageId,
          entity: {
            id: params.pageId,
            type: "web",
            url: params.pageUrl,
            external_id: params.selector.externalId,
            title: params.pageTitle,
          },
        },
        {
          clientReferenceId: params.selector.id,
          entity: {
            id: params.selector.id,
            type: "selector",
            selector_type: "text_selector",
            target_id: params.pageId,
            external_id: params.selector.externalId,
            quote: params.selector.quote,
            ...(params.selector.prefix != null
              ? { prefix: params.selector.prefix }
              : {}),
            ...(params.selector.suffix != null
              ? { suffix: params.selector.suffix }
              : {}),
            ...(params.selector.start != null
              ? { start: params.selector.start }
              : {}),
            ...(params.selector.end != null
              ? { end: params.selector.end }
              : {}),
            color,
          },
        },
      ],
    }),
    operation: "Save highlight annotation as peer account",
  });
  const savedSelector = response.entities?.find(
    (entity) => entity.type === "selector",
  );
  return {
    annotationId: response.entity?.id ?? annotationId,
    selectorId: savedSelector?.id ?? params.selector.id,
  };
}

/**
 * Saves a web page as another account with the page HTML the extension sends
 * (the recorded HTML for replay hosts), through the real
 * `save-content-entity` application API. Prerequisite for multi-user
 * scenarios; returns the saved page's content entity id.
 */
export async function savePageWithBrowserCopyAsAccount(
  namespace: ExtensionNamespace,
  user: ExtensionTestUser,
  params: { url: string },
): Promise<string> {
  const env = await namespaceEnvironment(namespace);
  const accessToken = await signInExtensionTestAccountToken(
    namespace,
    env,
    user,
  );
  const page = isReplayHost(new URL(params.url).hostname)
    ? recordedFetch(new Request(params.url))
    : await fetch(params.url, {
        signal: AbortSignal.timeout(60_000),
      });
  if (!page.ok) {
    throw new Error(
      `The page ${params.url} answered with status ${page.status}`,
    );
  }
  const html = await page.text();
  const response = await gatewayJson<{ entity?: { id?: string } }>(
    namespace,
    "/api/v1/functions/save-content-entity",
    {
      method: "POST",
      headers: {
        "x-memex-key": env.MEMEX_PUBLISHABLE_KEY,
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        data: { type: "web", url: params.url, html },
      }),
      operation: "Save page with browser copy as peer account",
    },
  );
  const id = response.entity?.id;
  if (!id) {
    throw new Error("The peer save returned no content entity id");
  }
  return id;
}

/**
 * Reads a highlight selector's colour for `user` through the same page
 * annotations RPC the extension uses when loading highlights on a page.
 */
export async function readPageHighlightColorForAccount(
  namespace: ExtensionNamespace,
  user: ExtensionTestUser,
  params: { pageId: string; selectorId: string },
): Promise<number | null> {
  const env = await namespaceEnvironment(namespace);
  const accessToken = await signInExtensionTestAccountToken(
    namespace,
    env,
    user,
  );
  const grouped = await gatewayJson<{
    references?: Array<{
      referenced_payload?: Array<{
        referenced_content_id?: string;
        payload?: { color?: unknown };
      }>;
    }>;
  }>(namespace, "/api/v1/rest/rpc/get_current_user_page_annotations_grouped", {
    method: "POST",
    headers: {
      "x-memex-key": env.MEMEX_PUBLISHABLE_KEY,
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      p_content_entity_ids: [params.pageId],
      p_include_relationships: false,
      p_selector_scope: "page",
      p_current_content_entity_id: params.pageId,
    }),
    operation: "Read page annotations for account",
  });
  for (const reference of grouped?.references ?? []) {
    for (const item of reference.referenced_payload ?? []) {
      if (item.referenced_content_id === params.selectorId) {
        const color = item.payload?.color;
        return typeof color === "number" ? color : null;
      }
    }
  }
  return null;
}

/** A self-hosted server of its own, for each fixture that uses this. */
async function secondServerFixture(
  { extensionNamespace }: { extensionNamespace: ExtensionNamespace },
  use: (server: SecondServer) => Promise<void>,
): Promise<void> {
  const server = await SecondServer.start(extensionNamespace.serverOrigin);
  try {
    await use(server);
  } finally {
    await server.close();
  }
}

async function signInProfile({
  browser,
  screen,
  extension,
  account,
}: {
  browser: Browser;
  screen: Screen;
  extension: ExtensionHarness;
  account: ExtensionTestUser;
}) {
  const { serverOrigin } = extension.namespace;
  await extension.openAuth(browser);
  const signIn = new ExtensionSignInPageObject(screen);
  await expect(signIn.heading).toBeVisible();
  await signIn.logInWithEmail(account.email, account.password);
  await browser.waitForURL(`${serverOrigin}/dashboard`);
  // The page alone proves only the sign-in of the website.
  await expect
    .poll(
      async () => (await extension.storedServers()).accounts[serverOrigin],
      { timeout: 20_000 },
    )
    .toBe(account.email);
}
const base = webTest as TestAPI<
  TestFixtures & WebFixtures & ExtensionEngineFixtures,
  WorkerFixtures
>;

export const test = base.extend<
  {
    extension: ExtensionHarness;
    signedInExtension: ExtensionTestUser;
    isolatedSignedInExtension: ExtensionTestUser;
    evidence: Evidence;
    secondServer: SecondServer;
    /** For scenarios in which two servers ask at the same time. */
    thirdServer: SecondServer;
    refusingServer: RefusingServer;
    restartBrowser: () => Promise<RestartedBrowser>;
  },
  {
    extensionNamespace: ExtensionNamespace;
    extensionUser: ExtensionTestUser;
    extensionDb: ExtensionDatabase;
  }
>({
  extensionNamespace: [
    // oxlint-disable-next-line no-empty-pattern
    async ({}, use) => {
      await use(resolveExtensionNamespace());
    },
    { scope: "worker" },
  ],
  extensionUser: [
    async ({ extensionNamespace }, use) => {
      await use(
        await profileTestUser(
          extensionNamespace,
          await namespaceEnvironment(extensionNamespace),
        ),
      );
    },
    { scope: "worker" },
  ],
  extensionDb: [
    async ({ extensionNamespace }, use) => {
      const env = await namespaceEnvironment(extensionNamespace);
      const pool = new Pool({
        connectionString: env.DATABASE_URL,
        max: 2,
      });
      await use({
        async query(sql, params = []) {
          const client = await pool.connect();
          try {
            // Evidence only: a probe can never write.
            await client.query("begin read only");
            const { rows } = await client.query(sql, params);
            await client.query("rollback");
            return rows;
          } finally {
            client.release();
          }
        },
      });
      await pool.end();
    },
    { scope: "worker" },
  ],
  secondServer: secondServerFixture,
  thirdServer: secondServerFixture,
  // oxlint-disable-next-line no-empty-pattern
  refusingServer: async ({}, use) => {
    const server = await RefusingServer.start();
    try {
      await use(server);
    } finally {
      await server.close();
    }
  },
  restartBrowser: async ({ extensionNamespace, extensionVideo }, use) => {
    const started: RestartedBrowser[] = [];
    try {
      await use(async () => {
        await extensionVideo.finishBeforeRestart();
        const restarted = await RestartedBrowser.start(extensionNamespace);
        started.push(restarted);
        return restarted;
      });
    } finally {
      for (const restarted of started) await restarted.close();
    }
  },
  extension: async ({ extensionNamespace }, use) => {
    const extension = new ExtensionHarness(extensionNamespace);
    try {
      await use(extension);
    } finally {
      await extension.closeConnectPrompt();
    }
  },
  isolatedSignedInExtension: async ({ browser, screen, extension }, use) => {
    if (extension.namespace.profileMode === "shared") {
      throw new Error("An isolated account needs a fresh extension profile.");
    }
    const account = await createExtensionTestAccount(extension.namespace);
    await signInProfile({ browser, screen, extension, account });
    await use(account);
  },
  /**
   * The extension signed in as `extensionUser`, for `signed-in/` scenarios.
   * The shared profile keeps the sign-in, so only the run's first scenario
   * signs in, through the web sign-in page (prerequisite;
   * `fresh-install/sign-in.e2e.ts` is the scenario that tests it). Right
   * after that sign-in the active tab shows the web dashboard; navigate where
   * the scenario starts.
   */
  signedInExtension: async (
    { browser, screen, extension, extensionUser },
    use,
  ) => {
    const { profileMode, profileDir } = extension.namespace;
    if (profileMode !== "shared") {
      throw new Error(
        "signedInExtension belongs to scenarios/extension/signed-in/ (shared profile)",
      );
    }
    // Signed in already, the sign-in page goes on to the dashboard, so the
    // harness records the profile's sign-in instead of probing the UI.
    const marker = `${profileDir}.signed-in`;
    if (!existsSync(marker)) {
      await signInProfile({
        browser,
        screen,
        extension,
        account: extensionUser,
      });
      await writeFile(marker, extensionUser.id);
    }
    await use(extensionUser);
  },
  // Declared after signedInExtension, so the sign-in runs before the
  // evidence width and theme apply.
  evidence: evidenceFixture,
});

export { siteCopies } from "../site-copies.ts";
export { withLibraryOffline } from "./library-outage.ts";
export function kindleClippings(namespace: ExtensionNamespace) {
  return resolve(
    namespace.repoRoot,
    "testing/e2e/files/walden-tom-sawyer-my-clippings.txt",
  );
}
