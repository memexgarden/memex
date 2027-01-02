import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { ExtensionNamespace } from "../extension/namespace.ts";

/**
 * A server that the job installed, with the address that people use for it.
 *
 * - `E2E_SELF_HOSTED_ORIGIN`: that address.
 * - `E2E_SELF_HOSTED_API`: the address for reads by the test itself, when the
 *   first one exists only in the test browser (the Railway test).
 * - `E2E_SELF_HOSTED_BROWSER`: a JSON file with the host rules and certificate
 *   pins that give the browser that address.
 * - `E2E_EXTENSION_DIR`: the unpacked production build of the extension.
 */
export function installedServerNamespace(
  env: NodeJS.ProcessEnv = process.env,
): ExtensionNamespace {
  const repoRoot = resolve(import.meta.dirname, "../../..");
  const home = resolve(repoRoot, ".cache/e2e/self-hosted");
  const extensionDir = env.E2E_EXTENSION_DIR?.trim();
  if (!extensionDir) throw new Error("Set E2E_EXTENSION_DIR.");
  const serverOrigin =
    env.E2E_SELF_HOSTED_ORIGIN?.trim() || "http://localhost:8088";
  const browserFile = env.E2E_SELF_HOSTED_BROWSER?.trim();
  const { hostRules = [], certificatePins = [] } = (
    browserFile ? JSON.parse(readFileSync(browserFile, "utf8")) : {}
  ) as { hostRules?: string[]; certificatePins?: string[] };
  mkdirSync(home, { recursive: true });
  return {
    name: "self-hosted",
    portOffset: 0,
    repoRoot,
    home,
    extensionDir: resolve(extensionDir),
    profileDir: resolve(home, "chrome-profile-shared"),
    profileName: "shared",
    profileMode: "shared",
    serverOrigin,
    gatewayOrigin: env.E2E_SELF_HOSTED_API?.trim() || serverOrigin,
    // The production build starts on Memex Cloud. A test must not reach it.
    hostRules: [
      "MAP memex.garden ~NOTFOUND",
      "MAP *.memex.garden ~NOTFOUND",
      ...hostRules,
    ],
    certificatePins,
  };
}

/** The account and the note, which the later steps look for again. */
interface Journey {
  email: string;
  password: string;
  note: string;
}

/** Makes the journey at the first step and reads it at each later one. */
export function journeyOf({ home }: ExtensionNamespace): Journey {
  const file = resolve(home, "journey.json");
  if (existsSync(file))
    return JSON.parse(readFileSync(file, "utf8")) as Journey;
  const id = randomUUID().slice(0, 8);
  const journey = {
    // On Railway the operator names the admin before the first start.
    email:
      process.env.E2E_SELF_HOSTED_ADMIN_EMAIL?.trim() ||
      `self-hosted-${id}@testing.memex.garden`,
    password: `Journey-${randomUUID()}`,
    note: `Why does a 204 carry no body? ${id}`,
  };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(journey), { mode: 0o600 });
  return journey;
}

/**
 * Signs in and gives a reader for the texts of the notes that the server has
 * for the account. It asks the server's API, so it never sees a copy of the
 * browser.
 */
export async function openServerNotes(
  { gatewayOrigin }: ExtensionNamespace,
  { email, password }: Journey,
): Promise<() => Promise<string[]>> {
  const read = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const response = await fetch(new URL(path, gatewayOrigin), {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error(`${path.split("?")[0]} answered ${response.status}`);
    }
    return (await response.json()) as T;
  };
  const { publishableKey } = await read<{ publishableKey: string }>(
    "/.well-known/mem?schemaVersion=2",
  );
  const session = await read<{ access_token: string }>(
    "/api/v1/auth/token?grant_type=password",
    {
      method: "POST",
      headers: {
        "x-memex-key": publishableKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({ email, password }),
    },
  );
  return async () => {
    const notes = await read<{ text: string | null }[]>(
      "/api/v1/rest/content_entities?type=eq.annotation&select=text:metadata->>text",
      {
        headers: {
          "x-memex-key": publishableKey,
          authorization: `Bearer ${session.access_token}`,
        },
      },
    );
    return notes.flatMap(({ text }) => text ?? []);
  };
}
