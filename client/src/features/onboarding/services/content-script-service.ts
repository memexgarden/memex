import { Effect } from "effect";
import { readPagePdfUrl } from "@/features/core/utils/page-pdf-url";
import type { ContentScriptServiceInterface } from "./types";

/** Chrome runs this function in the same isolated world as content-script.tsx. */
function hasContentScript(): boolean {
  return Boolean(
    Reflect.get(globalThis, "__memex_content_script_starting") ||
    Reflect.get(globalThis, "__memex_content_script_main_in_flight") ||
    Reflect.get(globalThis, "__memex_content_script_running"),
  );
}

/** Finds and adds the content script of the extension in open tabs. */
export class ContentScriptService implements ContentScriptServiceInterface {
  constructor(
    private readonly deps: { webExtAPIs: Pick<typeof chrome, "scripting"> },
  ) {}

  readDocument(tabId: number) {
    return Effect.tryPromise({
      try: () =>
        this.deps.webExtAPIs.scripting.executeScript({
          target: { tabId },
          func: hasContentScript,
        }),
      catch: (error) => error,
    }).pipe(
      Effect.map(([page]) =>
        typeof page?.result === "boolean"
          ? { documentId: page.documentId, hasContentScript: page.result }
          : null,
      ),
    );
  }

  readPdfUrl(tabId: number): Effect.Effect<string | null, unknown> {
    return Effect.tryPromise({
      try: () =>
        this.deps.webExtAPIs.scripting.executeScript({
          target: { tabId },
          func: readPagePdfUrl,
        }),
      catch: (error) => error,
    }).pipe(
      Effect.map(([page]) =>
        typeof page?.result === "string" ? page.result : null,
      ),
    );
  }

  inject({
    tabId,
    documentId,
  }: Parameters<ContentScriptServiceInterface["inject"]>[0]): Effect.Effect<
    void,
    unknown
  > {
    return Effect.tryPromise({
      try: () =>
        this.deps.webExtAPIs.scripting.executeScript({
          target: documentId ? { tabId, documentIds: [documentId] } : { tabId },
          files: ["content-script.js"],
        }),
      catch: (error) => error,
    }).pipe(Effect.asVoid);
  }
}
