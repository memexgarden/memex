/**
 * The apps that may call Memex Auth from their own origin, with the real
 * service and database.
 */
import { Pool } from "pg";
import { expect, it, onTestFinished } from "vitest";
import { resolveTestStack } from "../../core/tests";
import { jsonRequest, startMemexAuth } from "./test-memex-auth";

// Obsidian runs every plugin on this origin.
const OBSIDIAN_ORIGIN = "app://obsidian.md";

it("lets the Obsidian plugin read its session, without the cookies of the browser", async () => {
  const { databaseUrl } = await resolveTestStack();
  const { url } = await startMemexAuth(databaseUrl);
  const signUp = await fetch(`${url}/signup`, jsonRequest("POST", {}));
  const session = (await signUp.json()) as {
    access_token: string;
    user: { id: string };
  };
  onTestFinished(async () => {
    const db = new Pool({ connectionString: databaseUrl, max: 1 });
    await db.query('delete from memex_auth."user" where id = $1', [
      session.user.id,
    ]);
    await db.end();
  });
  const send = (path: string, method: string, origin = OBSIDIAN_ORIGIN) =>
    fetch(`${url}${path}`, {
      method,
      headers: { origin, authorization: `Bearer ${session.access_token}` },
    });

  const preflight = await send("/user", "OPTIONS");
  const user = await send("/user", "GET");

  expect(preflight.status).toBe(204);
  expect(user.status).toBe(200);
  expect(await user.json()).toMatchObject({ id: session.user.id });
  for (const { headers } of [preflight, user]) {
    expect(headers.get("access-control-allow-origin")).toBe(OBSIDIAN_ORIGIN);
    expect(headers.get("access-control-allow-credentials")).toBeNull();
  }

  // The link signs a client in from a cookie alone.
  for (const [method, path] of [
    ["POST", "/extension-link"],
    ["DELETE", "/extension-link"],
    ["POST", "/extension-link/session"],
  ] as const) {
    const link = await send(path, method);
    expect(link.status, `${method} ${path}`).toBe(403);
    expect(await link.json()).toEqual({
      message: "Unregistered application origin",
    });
  }

  const stranger = await send("/user", "GET", "https://example.com");
  expect(stranger.status).toBe(403);
});
