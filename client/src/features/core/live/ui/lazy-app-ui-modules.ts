import {
  createLazyUIModule,
  lazyAnnotationEditor,
  lazyEditorVoiceInput,
  lazyMemexStaticContent,
  lazyTagPicker,
  lazyVoiceInputControls,
  loadWithSurfaceInWebApp,
} from "./lazy-ui-modules";

type ShareDisplayNameGateModule =
  typeof import("@/features/app-runtime/ui/share-display-name-gate");
type SearchContainerModule =
  typeof import("@/features/search/ui/search-container");
type EntityResultListModule =
  typeof import("@/features/search/ui/search-container/entity-result-list");
type NotesListModule = typeof import("@/features/notes-list/ui");
type AgentPluginSetupModule =
  typeof import("@/features/app-runtime/ui/agent-plugin-setup");
type CreditPricesModule =
  typeof import("@/features/entitlements/ui/credit-price-table");
type SelfHostingAdminPageModule =
  typeof import("@/features/self-hosting/ui/admin-page");
type ServerUpdateNoticeModule =
  typeof import("@/features/self-hosting/ui/server-update-notice");

// The lazy modules that only the full app shows. `ui-capabilities.tsx` imports
// `lazy-ui-modules.ts`, so each runtime contains the entries of that file. The
// viewer content runtime is one file and would also contain their code.

/** The full search surface, also shown as a reference picker in a composer. */
export const lazySearchContainer = createLazyUIModule<SearchContainerModule>(
  "search/ui/search-container/index.tsx",
  () => import("@/features/search/ui/search-container"),
);

/**
 * The result cards of known entities, such as the notes of a page. The cards
 * and the note renderer load with it, so it shows its first cards at once. It
 * loads a part that failed again, and reports it.
 */
export const lazyEntityResultList = createLazyUIModule<EntityResultListModule>(
  "search/ui/search-container/entity-result-list.tsx",
  () =>
    Promise.all([
      import("@/features/search/ui/search-container/entity-result-list"),
      import("@/features/search/ui/search-container/prepaint-text-height")
        .then((module) => module.loadSearchResultCardsModule())
        .catch(() => undefined),
      lazyMemexStaticContent.load().catch(() => undefined),
    ]).then(([module]) => module),
);

/** The dialog that asks for a display name before a share. */
export const lazyShareDisplayNameGate =
  createLazyUIModule<ShareDisplayNameGateModule>(
    "app-runtime/ui/share-display-name-gate/index.tsx",
    () => import("@/features/app-runtime/ui/share-display-name-gate"),
  );

/** The notes of a content entity. */
export const lazyNotesList = createLazyUIModule<NotesListModule>(
  "notes-list/ui/index.tsx",
  () =>
    // The composer shows in the first frame, and a press in it shows the
    // microphone button. Other parts load from their own buttons.
    Promise.all([
      import("@/features/notes-list/ui"),
      lazyAnnotationEditor.load(),
      lazyVoiceInputControls.load(),
      ...loadWithSurfaceInWebApp(
        lazyEntityResultList,
        lazyTagPicker,
        lazyShareDisplayNameGate,
        lazyEditorVoiceInput,
      ),
    ]).then(([module]) => module),
);

/** The setup of an AI agent plugin. */
export const lazyAgentPluginSetup = createLazyUIModule<AgentPluginSetupModule>(
  "app-runtime/ui/agent-plugin-setup.tsx",
  () => import("@/features/app-runtime/ui/agent-plugin-setup"),
);

/** The credit price of each kind of item. */
export const lazyCreditPrices = createLazyUIModule<CreditPricesModule>(
  "entitlements/ui/credit-price-table.tsx",
  () => import("@/features/entitlements/ui/credit-price-table"),
);

/** The admin page of a self-hosted server, shown in the settings. */
export const lazySelfHostingAdminPage =
  createLazyUIModule<SelfHostingAdminPageModule>(
    "self-hosting/ui/admin-page.tsx",
    () =>
      // The page shows the credit prices, so both load together.
      Promise.all([
        import("@/features/self-hosting/ui/admin-page"),
        lazyCreditPrices.load(),
      ]).then(([module]) => module),
  );

/** The notice of the in-page sidebar about a server that is too old. */
export const lazyServerUpdateNotice =
  createLazyUIModule<ServerUpdateNoticeModule>(
    "self-hosting/ui/server-update-notice.tsx",
    () => import("@/features/self-hosting/ui/server-update-notice"),
  );
