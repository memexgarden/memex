import { isResponseObject } from "@app/common/features/core/utils/response-object";
import type { MemexAuthSession, MemexAuthUser } from "../types";
import { InstanceAuthRequestError } from "./instance-api";

function isAuthUser(value: unknown): value is MemexAuthUser {
  return isResponseObject(value) && typeof value.id === "string" && !!value.id;
}

export function readUser(value: unknown): MemexAuthUser {
  const user = isResponseObject(value) && "user" in value ? value.user : value;
  if (!isAuthUser(user)) {
    throw new Error("The auth server returned an invalid user.");
  }
  return user;
}

export function readSession(value: unknown): MemexAuthSession {
  if (
    !isResponseObject(value) ||
    typeof value.access_token !== "string" ||
    !value.access_token ||
    typeof value.refresh_token !== "string" ||
    !value.refresh_token ||
    typeof value.expires_at !== "number" ||
    !Number.isFinite(value.expires_at) ||
    typeof value.expires_in !== "number" ||
    !Number.isFinite(value.expires_in) ||
    typeof value.token_type !== "string" ||
    !isAuthUser(value.user)
  ) {
    throw new Error("Invalid Memex auth session.");
  }
  return {
    ...value,
    access_token: value.access_token,
    refresh_token: value.refresh_token,
    expires_at: value.expires_at,
    expires_in: value.expires_in,
    token_type: value.token_type,
    user: value.user,
  };
}

/** The session text on this device is no session. A new read gives the same. */
class DamagedSessionError extends Error {
  constructor(cause: unknown) {
    super("The stored sign-in on this device is damaged.", { cause });
    this.name = "DamagedSessionError";
  }
}

export function parseStoredSession(
  value: string | null,
): MemexAuthSession | null {
  if (value === null) return null;
  try {
    return readSession(JSON.parse(value));
  } catch (error) {
    throw new DamagedSessionError(error);
  }
}

export function isDamagedSession(error: unknown): boolean {
  return error instanceof DamagedSessionError;
}

export function isMissingSession(error: unknown): boolean {
  return (
    error instanceof InstanceAuthRequestError &&
    error.code === "session_not_found"
  );
}

export function signedInSession(
  session: MemexAuthSession | null,
): MemexAuthSession {
  if (!session) throw new Error("No user logged in");
  return session;
}
