import { Effect } from "effect";
import { cacheRead, runCacheRead } from "@/features/core/utils/cache-read";
import type { BrowserDeviceInfo } from "@/features/ui-environment/types";
import { scheduleAfterIdle } from "@/features/core/utils/schedule-after-idle";
import { waitForNextPaint } from "@/features/core/utils/wait-for-next-paint";

type MemexEditorModule = typeof import("@/features/editor/ui");
type AnnotationEditorModule =
  typeof import("@/features/annotations/ui/annotation-editor");
type MemexStaticContentModule =
  typeof import("@/features/editor/ui/static-content");
type SearchResultCardsModule =
  typeof import("@/features/search/ui/result-cards");
type ContentTypeBodiesModule =
  typeof import("@/features/search/ui/result-cards/content-type-bodies");
type MarkdownContentModule =
  typeof import("@/features/search/ui/result-cards/utils");
type TagPickerModule = typeof import("@/features/tag-picker/ui");
type ContentEntityOverlaysModule =
  typeof import("@/features/content-entity-actions/ui/overlays");
type ResultCardActionMenuModule =
  typeof import("@/features/search/ui/result-cards/action-menu-overlays");
type ResultCardTemplateEditorModule =
  typeof import("@/features/app-runtime/ui/result-card-template-editor");
type ResultCardMobileActionSheetModule =
  typeof import("@/features/app-runtime/ui/result-card-mobile-action-sheet");
type ResultCardTransferModule =
  typeof import("@/features/obsidian/utils/result-card-format");
type EditorVoiceInputModule =
  typeof import("@/features/voice-input/ui/editor-voice-input");
type VoiceInputControlsModule =
  typeof import("@/features/voice-input/ui/voice-input-controls");
type MarkdownParserModule = typeof import("marked");
type MobileShareFlowModule =
  typeof import("@/features/mobile-share/ui/share-flow");

/**
 * A UI module that loads the first time a component needs it, so it stays out
 * of the dashboard's first frame. Components render it directly once loaded
 * instead of suspending.
 */
export interface LazyUIModule<Module> {
  /** Shares the load promise across callers. A later call can retry after a rejection. */
  load: () => Promise<Module>;
  /** The loaded module, so a later mount renders it at once. */
  getLoaded: () => Module | null;
}

type PreloadableUIModule<Module> = LazyUIModule<Module> & {
  /** Source path relative to the features directory in the build manifest. */
  source: string;
};

export const createLazyUIModule = <Module>(
  source: string,
  importModule: () => Promise<Module>,
): PreloadableUIModule<Module> => {
  let promise: Promise<Module> | null = null;
  let loaded: Module | null = null;
  return {
    source,
    load: () => {
      promise ??= importModule().then(
        (module) => {
          loaded = module;
          return module;
        },
        (error) => {
          promise = null;
          throw error;
        },
      );
      return promise;
    },
    getLoaded: () => loaded,
  };
};

/**
 * A module with the companions that its first frame shows. It counts as loaded
 * once all of them are.
 */
const withCompanions = <Module>(
  main: LazyUIModule<Module>,
  ...companions: LazyUIModule<unknown>[]
): LazyUIModule<Module> => ({
  load: () =>
    Promise.all([main.load(), ...companions.map(({ load }) => load())]).then(
      ([module]) => module,
    ),
  getLoaded: () =>
    companions.every(({ getLoaded }) => getLoaded() != null)
      ? main.getLoaded()
      : null,
});

/**
 * Loads parts that a surface shows only after a press, together with that
 * surface. Only the web app does this: it fetches them over the network, and
 * the in-page UI would take their memory in each open tab.
 */
export const loadWithSurfaceInWebApp = (
  ...modules: LazyUIModule<unknown>[]
): Promise<unknown>[] =>
  import.meta.env.VITE_IS_WEB_APP ? modules.map(({ load }) => load()) : [];

/** The note editor with tiptap, ProseMirror and KaTeX. */
export const lazyMemexEditor = createLazyUIModule<MemexEditorModule>(
  "editor/index.tsx",
  () => import("@/features/editor/ui"),
);

/**
 * Note and highlight documents rendered without an editor (tiptap, ProseMirror
 * and the static renderer).
 */
export const lazyMemexStaticContent =
  createLazyUIModule<MemexStaticContentModule>(
    "editor/ui/static-content.tsx",
    () => import("@/features/editor/ui/static-content"),
  );

/** The recorder and its footer. The microphone button loads it. */
export const lazyEditorVoiceInput = createLazyUIModule<EditorVoiceInputModule>(
  "voice-input/ui/editor-voice-input/index.tsx",
  () => import("@/features/voice-input/ui/editor-voice-input"),
);

/** The microphone buttons of the chat composers and the note editors. */
export const lazyVoiceInputControls =
  createLazyUIModule<VoiceInputControlsModule>(
    "voice-input/ui/voice-input-controls.tsx",
    () => import("@/features/voice-input/ui/voice-input-controls"),
  );

/** The composer around the note editor. It loads the editor itself on mount. */
export const lazyAnnotationEditor = createLazyUIModule<AnnotationEditorModule>(
  "annotations/ui/annotation-editor/index.tsx",
  () => import("@/features/annotations/ui/annotation-editor"),
);

/**
 * All that a note card needs to become an editor. A card keeps showing its
 * note until this is loaded, so it does not go blank on Edit.
 */
export const lazyNoteCardEditor = withCompanions(
  lazyAnnotationEditor,
  lazyMemexEditor,
  lazyVoiceInputControls,
);

/** The Markdown parser. Rendering needs it at once, so its callers load it with their data. */
export const lazyMarkdownParser = createLazyUIModule<MarkdownParserModule>(
  "marked",
  () => import("marked"),
);

/** The result cards render note and highlight content statically until editing. */
export const lazySearchResultCards =
  createLazyUIModule<SearchResultCardsModule>(
    "search/ui/result-cards/index.tsx",
    () =>
      Promise.all([
        import("@/features/search/ui/result-cards"),
        ...loadWithSurfaceInWebApp(lazyMarkdownParser),
      ]).then(([module]) => module),
  );

/** The bodies of the result cards of all content except notes and highlights. */
export const lazyContentTypeBodies =
  createLazyUIModule<ContentTypeBodiesModule>(
    "search/ui/result-cards/content-type-bodies.ts",
    () => import("@/features/search/ui/result-cards/content-type-bodies"),
  );

/** A result card outside a result list, for any type of content. */
export const lazyUniversalResultCard = withCompanions(
  lazySearchResultCards,
  lazyContentTypeBodies,
  lazyMarkdownParser,
);

/** Markdown text in the style of the result cards, also shown in the chat. */
export const lazyMarkdownContent = withCompanions(
  createLazyUIModule<MarkdownContentModule>(
    "search/ui/result-cards/utils.tsx",
    () => import("@/features/search/ui/result-cards/utils"),
  ),
  lazyMarkdownParser,
);

/** The desktop tag picker popup opened from a result card. */
export const lazyTagPicker = createLazyUIModule<TagPickerModule>(
  "tag-picker/ui/index.tsx",
  () => import("@/features/tag-picker/ui"),
);

/** The touch and fullscreen overlays with the tags or notes of a content entity. */
export const lazyContentEntityOverlays =
  createLazyUIModule<ContentEntityOverlaysModule>(
    "content-entity-actions/ui/overlays.tsx",
    () =>
      // The overlay shows the tag picker at once, so both load together.
      Promise.all([
        import("@/features/content-entity-actions/ui/overlays"),
        lazyTagPicker.load(),
      ]).then(([module]) => module),
  );

/** The desktop action menu opened from a result card. */
export const lazyResultCardActionMenu =
  createLazyUIModule<ResultCardActionMenuModule>(
    "search/ui/result-cards/action-menu-overlays.tsx",
    () => import("@/features/search/ui/result-cards/action-menu-overlays"),
  );

/** The result copy-template editor dialog opened from a result card action menu. */
export const lazyResultCardTemplateEditor =
  createLazyUIModule<ResultCardTemplateEditorModule>(
    "app-runtime/ui/result-card-template-editor.tsx",
    () => import("@/features/app-runtime/ui/result-card-template-editor"),
  );

/** The mobile action sheet opened when tapping or long-pressing a result card. */
export const lazyResultCardMobileActionSheet =
  createLazyUIModule<ResultCardMobileActionSheetModule>(
    "app-runtime/ui/result-card-mobile-action-sheet.tsx",
    () => import("@/features/app-runtime/ui/result-card-mobile-action-sheet"),
  );

/** Copy, drag, and Obsidian transfer formatting helpers for result cards. */
export const lazyResultCardTransfer =
  createLazyUIModule<ResultCardTransferModule>(
    "obsidian/utils/result-card-format.ts",
    () => import("@/features/obsidian/utils/result-card-format"),
  );

/** Native mobile share flow triggered from a result card's mobile sheet. */
export const lazyMobileShareFlow = createLazyUIModule<MobileShareFlowModule>(
  "mobile-share/ui/share-flow.ts",
  () => import("@/features/mobile-share/ui/share-flow"),
);

type LazyLoadErrorHandler = (error: unknown, context: string) => void;

type ResultCardPreloadOptions = {
  usesTouchOverlays?: boolean;
  includeAnnotationEditor?: boolean;
  includeSecondaryOverlays?: boolean;
  onError?: LazyLoadErrorHandler;
};

const usesTouchOverlays = (deviceInfo: BrowserDeviceInfo): boolean =>
  deviceInfo.isTouchDevice ||
  deviceInfo.presentation === "touch" ||
  deviceInfo.isMobilePreview;

/**
 * The web app and touch devices warm parts before someone comes near them. The
 * in-page UI takes its memory in each open tab, so with a pointer a part loads
 * there when the pointer or the focus reaches its button.
 */
export const warmsPartsEarly = (deviceInfo: BrowserDeviceInfo): boolean =>
  Boolean(import.meta.env.VITE_IS_WEB_APP) || usesTouchOverlays(deviceInfo);

/** Loads a part ahead of its first use. A later use can retry a failed load. */
export function preloadLazyUIModule(
  module: LazyUIModule<unknown>,
  onError: (error: unknown) => void,
): void {
  if (module.getLoaded() != null) return;
  void module.load().catch((error) => reportLazyLoadErrorOnce(error, onError));
}

function getResultCardPreloads(options?: ResultCardPreloadOptions) {
  const modules: [PreloadableUIModule<unknown>, string][] = [
    [lazyMemexStaticContent, "static-content"],
  ];
  if (options?.usesTouchOverlays) {
    modules.push(
      [lazyContentEntityOverlays, "tag-picker-overlay"],
      [lazyResultCardMobileActionSheet, "mobile-action-sheet"],
    );
  } else {
    modules.push(
      [lazyTagPicker, "tag-picker"],
      [lazyResultCardActionMenu, "action-menu"],
    );
  }
  modules.push([lazyResultCardTransfer, "transfer"]);
  if (options?.includeAnnotationEditor) {
    modules.push(
      [lazyMemexEditor, "memex-editor"],
      [lazyAnnotationEditor, "annotation-editor"],
      [lazyVoiceInputControls, "voice-input-controls"],
    );
  }
  if (options?.usesTouchOverlays) {
    modules.push([lazyMobileShareFlow, "mobile-share-flow"]);
  } else if (options?.includeSecondaryOverlays) {
    modules.push([lazyResultCardTemplateEditor, "template-editor"]);
  }
  if (options?.includeSecondaryOverlays) {
    modules.push([lazyEditorVoiceInput, "voice-recorder"]);
  }
  return modules;
}

/**
 * Loads modules immediately when a card receives hover or keyboard focus. The
 * drag data must be there when a drag starts. In the in-page UI, the other
 * parts load from their own buttons.
 */
export function preloadResultCardInteractiveModules(
  options?: ResultCardPreloadOptions,
): void {
  const modules: [LazyUIModule<unknown>, string][] =
    import.meta.env.VITE_IS_WEB_APP || options?.usesTouchOverlays
      ? getResultCardPreloads(options)
      : [[lazyResultCardTransfer, "transfer"]];
  for (const [module, name] of modules) {
    preloadLazyUIModule(module, (cause) =>
      options?.onError?.(cause, `result-card:preload-${name}`),
    );
  }
}

let preloadManifest: Promise<Record<string, string[]>> | undefined;
const assetPreloads = new Map<string, Promise<void>>();

function preloadAsset(path: string): Promise<void> {
  const href = new URL(path, import.meta.url).href;
  const existing = assetPreloads.get(href);
  if (existing) return existing;
  if (document.querySelector(`link[href="${href}"], script[src="${href}"]`)) {
    return Promise.resolve();
  }
  const preload = new Promise<void>((resolve, reject) => {
    const link = document.createElement("link");
    link.href = href;
    link.fetchPriority = "low";
    link.crossOrigin = "";
    const isStyle = path.endsWith(".css");
    if (isStyle || !link.relList.supports("modulepreload")) {
      link.rel = "preload";
      link.as = isStyle ? "style" : "script";
    } else {
      link.rel = "modulepreload";
    }
    link.onload = () => resolve();
    link.onerror = () => {
      link.remove();
      reject(new Error(`Could not preload UI asset ${path}`));
    };
    document.head.append(link);
  }).catch((error) => {
    assetPreloads.delete(href);
    throw error;
  });
  assetPreloads.set(href, preload);
  return preload;
}

async function fetchPreloadManifest(): Promise<Record<string, string[]>> {
  const manifestUrl = new URL(import.meta.url);
  manifestUrl.pathname += ".preloads.json";
  const response = await fetch(manifestUrl, { priority: "low" });
  if (!response.ok) {
    throw new Error(`UI preload manifest returned ${response.status}`);
  }
  return response.json();
}

/** The manifest of the build. Each surface shares one request for it. */
function loadPreloadManifest(): Promise<Record<string, string[]>> {
  return (preloadManifest ??= fetchPreloadManifest().catch((error) => {
    preloadManifest = undefined;
    throw error;
  }));
}

/** Notes each scroll while the scope is open. */
const trackScroll = (scrollRoot?: HTMLElement | null) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const scroll = { lastAt: -Infinity };
      const onScroll = () => {
        scroll.lastAt = performance.now();
      };
      const listening = { capture: true, passive: true };
      window.addEventListener("scroll", onScroll, listening);
      scrollRoot?.addEventListener("scroll", onScroll, listening);
      return { scroll, onScroll };
    }),
    ({ onScroll }) =>
      Effect.sync(() => {
        window.removeEventListener("scroll", onScroll, true);
        scrollRoot?.removeEventListener("scroll", onScroll, true);
      }),
  ).pipe(Effect.map(({ scroll }) => scroll));

const nextIdle = Effect.callback<void>((resume) => {
  const cancel = scheduleAfterIdle(() => resume(Effect.void), null);
  return Effect.sync(() => cancel());
});

type BackgroundPreloadOptions = {
  signal: AbortSignal;
  deviceInfo: BrowserDeviceInfo;
  scrollRoot?: HTMLElement | null;
  isBusy?: () => boolean;
  onError: LazyLoadErrorHandler;
};

/** Warms one module at a time after a committed frame. Interaction calls load directly. */
export function preloadResultCardModulesInBackground(
  options: BackgroundPreloadOptions,
): Promise<void> {
  if (!warmsPartsEarly(options.deviceInfo)) return Promise.resolve();
  return runCacheRead(
    Effect.scoped(preloadResultCardModulesEffect(options)),
    options.signal,
  ).catch((error) => {
    // The work reports its own failures, so this is the stop or a defect.
    if (!options.signal.aborted) options.onError(error, "result-card:preload");
  });
}

function preloadResultCardModulesEffect({
  signal,
  deviceInfo,
  scrollRoot,
  isBusy,
  onError,
}: BackgroundPreloadOptions) {
  const report = (name: string) =>
    Effect.catch((error: unknown) =>
      Effect.sync(() =>
        reportLazyLoadErrorOnce(error, (cause) =>
          onError(cause, `result-card:preload-${name}`),
        ),
      ),
    );
  return Effect.gen(function* () {
    const scroll = yield* trackScroll(scrollRoot);
    const isInUse = () => isBusy?.() || performance.now() - scroll.lastAt < 120;
    const waitForIdle = Effect.gen(function* () {
      yield* nextIdle;
      while (isInUse()) {
        yield* Effect.sleep(32);
        yield* nextIdle;
      }
    });

    yield* Effect.promise(() => waitForNextPaint(signal));
    const modules = getResultCardPreloads({
      usesTouchOverlays: usesTouchOverlays(deviceInfo),
      includeAnnotationEditor: true,
      includeSecondaryOverlays: true,
    });
    let assets: Record<string, string[]> = {};
    if (import.meta.env.PROD && import.meta.env.VITE_IS_WEB_APP) {
      yield* waitForIdle;
      assets = yield* cacheRead(loadPreloadManifest);
    }
    // Downloads run in parallel at low priority (no main-thread work);
    // only evaluating the code is spread over idle slots, one at a time.
    const downloads = new Map<PreloadableUIModule<unknown>, Promise<unknown>>();
    for (const [module] of modules) {
      const paths = assets[module.source];
      if (!paths?.length || module.getLoaded() != null) continue;
      const download = Promise.all(paths.map(preloadAsset));
      // Marks the rejection as handled until the loop below awaits it
      // and reports it; an aborted run has nothing left to report.
      download.catch(() => undefined);
      downloads.set(module, download);
    }
    for (const [module, name] of modules) {
      if (module.getLoaded() != null) continue;
      yield* Effect.gen(function* () {
        yield* cacheRead(async () => downloads.get(module));
        yield* waitForIdle;
        // Other surfaces can wait for the same load, so it continues.
        if (module.getLoaded() == null) yield* cacheRead(() => module.load());
      }).pipe(report(name));
    }
  }).pipe(report("manifest"));
}

const reportedLoadErrors = new WeakSet<object>();

/**
 * Reports a lazy module's load failure once, although the pane and every card
 * awaiting the same load receive the same error.
 */
export function reportLazyLoadErrorOnce(
  error: unknown,
  report: (error: unknown) => void,
): void {
  if (typeof error === "object" && error != null) {
    if (reportedLoadErrors.has(error)) return;
    reportedLoadErrors.add(error);
  }
  report(error);
}
