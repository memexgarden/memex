import type { AuthSessionPayload } from "@app/common/features/auth/services/types";
import {
  MOBILE_STORED_SESSION_REQUEST_MESSAGE_TYPE,
  MOBILE_STORED_SESSION_RESULT_EVENT_TYPE,
  type MobileStoredSessionBridgeResult,
} from "@app/common/features/auth/types";
import { Effect } from "effect";
import { requestNativeAppEffect } from "@/features/core/utils/native-app-request";
import type { NativeStoredSessionServiceInterface } from "./types";

export class NativeStoredSessionService implements NativeStoredSessionServiceInterface {
  constructor(private readonly deps: { window: Window }) {}

  getSession(): Effect.Effect<AuthSessionPayload | null, unknown> {
    return requestNativeAppEffect<MobileStoredSessionBridgeResult>({
      windowObject: this.deps.window,
      resultEventType: MOBILE_STORED_SESSION_RESULT_EVENT_TYPE,
      request: {
        type: MOBILE_STORED_SESSION_REQUEST_MESSAGE_TYPE,
        requestId: `stored-session-${Date.now()}`,
      },
    }).pipe(Effect.map(({ session }) => session));
  }
}
