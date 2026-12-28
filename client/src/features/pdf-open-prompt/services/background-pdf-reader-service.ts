import { Effect } from "effect";
import {
  OPEN_PDF_MESSAGE,
  type OpenPdfMessage,
  type OpenPdfResponse,
  type PdfReaderServiceInterface,
} from "../types";

/** The background knows the Memex server and the account. */
export class BackgroundPdfReaderService implements PdfReaderServiceInterface {
  constructor(
    private readonly deps: {
      runtime: Pick<typeof chrome.runtime, "id" | "sendMessage">;
    },
  ) {}

  open(url: string): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { runtime } = this.deps;
      // Chrome takes the ID away from the script of an older version.
      if (!runtime.id) {
        return yield* Effect.fail(
          new Error("Memex was updated. Reload this tab to use it."),
        );
      }
      const message: OpenPdfMessage = { type: OPEN_PDF_MESSAGE, url };
      const response = yield* Effect.tryPromise({
        try: (): Promise<OpenPdfResponse | undefined> =>
          runtime.sendMessage(message),
        catch: (cause) =>
          new Error("Memex could not open this PDF. Try again.", { cause }),
      });
      if (response?.status !== "success") {
        return yield* Effect.fail(
          new Error(response?.message ?? "Memex did not answer. Try again."),
        );
      }
    });
  }
}
