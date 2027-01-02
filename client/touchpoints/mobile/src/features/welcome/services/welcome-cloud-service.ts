import { Effect } from "effect";
import type {
  SaveContentInput,
  SaveContentOutput,
} from "@app/common/features/page-interactions/handlers/types";
import { base64ToDataUrl } from "@app/common/features/core/utils/blob-utils";
import {
  attempt,
  withRequestLimit,
} from "~/features/core/utils/with-request-limit";
import {
  buildNativeSaveContentEntityRequestBody,
  buildNativeSaveImageUrlRequestBody,
} from "../utils/native-save-content-entity-request";
import type {
  WelcomeCloudImageResult,
  WelcomeCloudSaveParams,
  WelcomeCloudServiceInterface,
} from "./types";

/** The page of the note waits 20 seconds and then drops the answer. */
const NOTE_SAVE_LIMIT = {
  timeoutMs: 18_000,
  timeoutMessage:
    "Saving this note timed out. Try again when you have a connection.",
};
/** The server downloads the image first and then sends it to the phone. */
const IMAGE_SAVE_LIMIT = {
  timeoutMs: 60_000,
  timeoutMessage: "Loading the shared image timed out.",
};

const readOptionalJson = (response: Response): Effect.Effect<unknown> =>
  attempt((): Promise<unknown> => response.json()).pipe(
    Effect.orElseSucceed(() => null),
  );

function buildFunctionUrl(functionsUrl: string): string {
  const name = "save-content-entity";
  const normalizedBaseUrl = functionsUrl.replace(/\/$/, "");
  return normalizedBaseUrl.endsWith("/api/v1/functions")
    ? `${normalizedBaseUrl}/${name}`
    : `${normalizedBaseUrl}/api/v1/functions/${name}`;
}

function parseError(bodyText: string): {
  message?: string;
  errorCode?: string;
} {
  if (!bodyText.trim()) {
    return {};
  }
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    const message = [
      parsed.message,
      parsed.error,
      parsed.details,
      parsed.msg,
    ].find(
      (value): value is string =>
        typeof value === "string" && value.trim().length > 0,
    );
    return {
      message: message?.trim(),
      errorCode:
        typeof parsed.errorCode === "string" ? parsed.errorCode : undefined,
    };
  } catch {
    return { message: bodyText.trim().slice(0, 500) };
  }
}

export class WelcomeCloudService implements WelcomeCloudServiceInterface {
  constructor(private readonly deps: { fetch: typeof globalThis.fetch }) {}

  savePageAnnotation(
    params: Omit<WelcomeCloudSaveParams, "url">,
    body: SaveContentInput,
  ): Effect.Effect<SaveContentOutput, unknown> {
    return withRequestLimit({
      ...NOTE_SAVE_LIMIT,
      request: (signal) =>
        this.request(params, body, "Mobile saved page", signal).pipe(
          Effect.flatMap((response) =>
            attempt((): Promise<SaveContentOutput> => response.json()),
          ),
        ),
    });
  }

  saveContentEntity(
    params: WelcomeCloudSaveParams,
  ): Effect.Effect<{ ok: true; processingRequestId: string }, unknown> {
    // Only the save queue sets a limit, and it keeps the link on the device.
    const queued = params.timeoutMs
      ? " The link is still saved on this device."
      : "";
    return withRequestLimit({
      timeoutMs: params.timeoutMs ?? 30_000,
      timeoutMessage: `Sending this link timed out.${queued} Retry when you have a connection.`,
      request: (signal) =>
        Effect.gen({ self: this }, function* () {
          const response = yield* this.request(
            params,
            buildNativeSaveContentEntityRequestBody(params.url),
            "Mobile native save",
            signal,
          );
          const result = yield* readOptionalJson(response);
          if (!result || typeof result !== "object") {
            return yield* Effect.fail(
              new Error(
                "[Mobile native save] save-content-entity receipt response was not JSON",
              ),
            );
          }
          const ok = Reflect.get(result, "ok");
          const processingRequestId = Reflect.get(
            result,
            "processingRequestId",
          );
          if (ok !== true || typeof processingRequestId !== "string") {
            return yield* Effect.fail(
              new Error(
                "[Mobile native save] save-content-entity receipt missing processingRequestId",
              ),
            );
          }
          return { ok: true as const, processingRequestId };
        }),
    });
  }

  saveSharedImageUrl(
    params: WelcomeCloudSaveParams,
  ): Effect.Effect<WelcomeCloudImageResult | null, unknown> {
    return Effect.gen({ self: this }, function* () {
      const result = yield* withRequestLimit({
        ...IMAGE_SAVE_LIMIT,
        request: (signal) =>
          this.request(
            params,
            buildNativeSaveImageUrlRequestBody(params.url),
            "Mobile native image save",
            signal,
          ).pipe(Effect.flatMap(readOptionalJson)),
      });
      if (!result || typeof result !== "object") {
        return yield* Effect.fail(
          new Error(
            "[Mobile native image save] save-content-entity response was not JSON",
          ),
        );
      }
      const fetchedImage = Reflect.get(result, "fetchedImage");
      if (!fetchedImage || typeof fetchedImage !== "object") {
        return null;
      }
      const bytesBase64 = Reflect.get(fetchedImage, "bytesBase64");
      const mimeType = Reflect.get(fetchedImage, "mimeType");
      const fileName = Reflect.get(fetchedImage, "fileName");
      if (
        typeof bytesBase64 !== "string" ||
        typeof mimeType !== "string" ||
        !mimeType.startsWith("image/")
      ) {
        return null;
      }
      return {
        kind: "image" as const,
        value: base64ToDataUrl(bytesBase64, mimeType),
        fileName: typeof fileName === "string" ? fileName : undefined,
        mimeType,
      };
    });
  }

  private request(
    params: Omit<WelcomeCloudSaveParams, "url">,
    body: unknown,
    errorLabel: string,
    signal: AbortSignal,
  ): Effect.Effect<Response, unknown> {
    return Effect.gen({ self: this }, function* () {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.authSession.accessToken}`,
      };
      const anonKey = params.publishableKey.trim();
      if (anonKey && !anonKey.startsWith("mx_publishable_")) {
        headers["x-memex-key"] = anonKey;
      }
      const response = yield* attempt(() =>
        this.deps.fetch(buildFunctionUrl(params.functionsUrl), {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal,
        }),
      );
      if (response.ok) {
        return response;
      }
      const { message, errorCode } = parseError(
        yield* attempt(() => response.text()).pipe(
          Effect.orElseSucceed(() => ""),
        ),
      );
      const statusText = response.statusText ? ` ${response.statusText}` : "";
      const error = new Error(
        `[${errorLabel}] save-content-entity failed (${response.status}${statusText})${message ? `: ${message}` : ""}`,
      );
      if (errorCode) {
        (error as Error & { errorCode?: string }).errorCode = errorCode;
      }
      return yield* Effect.fail(error);
    });
  }
}
