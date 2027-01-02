import { createHash, randomBytes } from "node:crypto";
import { Effect } from "effect";
import { issueSession } from "./operation.mjs";
import {
  authError,
  invalidSession,
  readOnlyDemoError,
} from "./session-wire.mjs";

// Paths and codes mirror common/src/features/auth/utils/extension-session-link.ts,
// which this image cannot import. Keep both in step.
const linkPath = "/api/v1/auth/extension-link";
const sessionPath = linkPath + "/session";
const missingCode = "extension_link_not_found";
const cookieName = "memex_extension_link";
const linkLifetimeSeconds = 30 * 24 * 60 * 60;

const digest = (token) => createHash("sha256").update(token).digest();

/**
 * Signs the web app and the browser extension of one browser in to each
 * other. sessions.mjs gives ambient cookies no authority; these endpoints
 * are the one narrow exception. The cookie is not a session: it holds an
 * opaque token whose digest names a link record. The record is valid while
 * the session that recorded it is. Its holder receives a new, separate
 * session only from the instance's own web origins or an allowed extension.
 */
export function createExtensionSessionLinkTransport({
  auth,
  accountStorage,
  publicOrigin,
  sessionTransport,
  linkOrigins,
}) {
  const secure = new URL(publicOrigin).protocol === "https:";

  function cookie(value, maxAge) {
    return [
      `${cookieName}=${value}`,
      `Path=${linkPath}`,
      `Max-Age=${maxAge}`,
      "HttpOnly",
      "SameSite=Lax",
      ...(secure ? ["Secure"] : []),
    ].join("; ");
  }

  function readToken(request) {
    for (const pair of (request.headers.get("cookie") || "").split(";")) {
      const [name, value] = pair.trim().split("=", 2);
      if (name === cookieName && /^[A-Za-z0-9_-]{43}$/.test(value || ""))
        return value;
    }
    return null;
  }

  const cleared = (response) => {
    response.headers.append("set-cookie", cookie("", 0));
    return response;
  };

  const record = Effect.fnUntraced(function* (request) {
    const active = yield* sessionTransport.accessSession(request);
    if (!active) return invalidSession();
    if (active.readOnlyDemo) return readOnlyDemoError();
    if (active.user.is_anonymous) {
      return authError(
        403,
        "extension_link_unavailable",
        "Guest sessions are not linked across the browser.",
      );
    }
    const token = randomBytes(32).toString("base64url");
    const previous = readToken(request);
    const saved = yield* accountStorage.replaceExtensionLink({
      tokenDigest: digest(token),
      previousDigest: previous ? digest(previous) : null,
      userId: active.user.id,
      sessionId: active.session.id,
      lifetimeSeconds: linkLifetimeSeconds,
    });
    if (!saved) return readOnlyDemoError();
    return new Response(null, {
      status: 204,
      headers: {
        "cache-control": "no-store",
        "set-cookie": cookie(token, linkLifetimeSeconds),
      },
    });
  });

  const session = Effect.fnUntraced(function* (request) {
    if (!linkOrigins.has(request.headers.get("origin"))) {
      return authError(
        403,
        "origin_not_allowed",
        "This application cannot use the browser sign-in link.",
      );
    }
    const token = readToken(request);
    const missing = authError(
      401,
      missingCode,
      "No signed-in Memex session to link in this browser.",
    );
    if (!token) return missing;
    const link = yield* accountStorage.findExtensionLink(digest(token));
    if (!link) return cleared(missing);
    return yield* issueSession({
      auth,
      request,
      userId: link.user_id,
      respond: (bearer) =>
        sessionTransport.sessionResponse(
          bearer,
          link.provider,
          link.mfa_verified,
        ),
    });
  });

  const remove = Effect.fnUntraced(function* (request) {
    const token = readToken(request);
    if (token) yield* accountStorage.deleteExtensionLink(digest(token));
    return cleared(
      new Response(null, {
        status: 204,
        headers: { "cache-control": "no-store" },
      }),
    );
  });

  const handle = Effect.fnUntraced(function* (request) {
    const { pathname } = new URL(request.url);
    if (pathname === linkPath && request.method === "POST")
      return yield* record(request);
    if (pathname === linkPath && request.method === "DELETE")
      return yield* remove(request);
    if (pathname === sessionPath && request.method === "POST")
      return yield* session(request);
    return null;
  });

  return { handle };
}
