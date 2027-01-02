import { generateKeyPairSync, sign } from "node:crypto";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import migration from "../../../../functions/self-serve-user-data-migration/index";
import { MEMEX_V1_FIREBASE_PROJECT_ID } from "../types";

const KEYS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

function createIdToken(claims: object = {}): string {
  const now = Math.floor(Date.now() / 1000);
  const content = `${encode({ alg: "RS256", kid: "test-key" })}.${encode({
    iss: `https://securetoken.google.com/${MEMEX_V1_FIREBASE_PROJECT_ID}`,
    aud: MEMEX_V1_FIREBASE_PROJECT_ID,
    sub: "v1-reader",
    iat: now,
    exp: now + 60,
    ...claims,
  })}`;
  const signature = sign("sha256", Buffer.from(content), privateKey);
  return `${content}.${signature.toString("base64url")}`;
}

/** The V1 accounts that the function looked up in the database. */
let lookups: string[];
beforeEach(() => {
  lookups = [];
  vi.stubEnv("MEMEX_API_URL", "http://127.0.0.1:54321");
  vi.stubEnv("MEMEX_SERVICE_ROLE_KEY", "service-key");
  vi.stubEnv("MEMEX_STORAGE_KEY", "storage-key");
  vi.stubEnv("V1_FIREBASE_PROJECT_ID", MEMEX_V1_FIREBASE_PROJECT_ID);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href === KEYS_URL) {
      const key = publicKey.export({ format: "jwk" });
      return Response.json({
        keys: [{ ...key, kid: "test-key", alg: "RS256", use: "sig" }],
      });
    }
    if (url.pathname.endsWith("/content_processing_requests")) {
      lookups.push(
        ...url.searchParams.getAll("result_payload->>legacyFirebaseUid"),
      );
      return Response.json([]);
    }
    throw new Error(`Unexpected request to ${url.origin}${url.pathname}`);
  });
  onTestFinished(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});

const preflight = (firebaseIdToken: string) =>
  migration(
    new Request(
      "http://127.0.0.1:54321/api/v1/functions/self-serve-user-data-migration",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "preflight", firebaseIdToken }),
      },
    ),
  );

it("looks up the V1 account that signed in", async () => {
  const response = await preflight(` ${createIdToken()} `);
  expect(await response.json()).toEqual({ preflight: "available" });
  expect(lookups).toContain("eq.v1-reader");
});

it.each([
  ["an empty token", () => " "],
  ["another Firebase project", () => createIdToken({ aud: "other-project" })],
  ["another issuer", () => createIdToken({ iss: "https://example.com" })],
  ["an expired token", () => createIdToken({ exp: 1 })],
  ["a token without an account", () => createIdToken({ sub: " " })],
  ["a changed token", () => `${createIdToken()}AAAA`],
])("refuses %s without a lookup", async (_name, createToken) => {
  const response = await preflight(createToken());
  expect(response.ok).toBe(false);
  expect(lookups).toEqual([]);
});

it.each(["", "other-project"])(
  "refuses every token when the server names the V1 project %j",
  async (projectId) => {
    vi.stubEnv("V1_FIREBASE_PROJECT_ID", projectId);
    const response = await preflight(createIdToken());
    expect(response.ok).toBe(false);
    expect(lookups).toEqual([]);
  },
);
