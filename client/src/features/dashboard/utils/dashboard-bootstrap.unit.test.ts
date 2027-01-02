import { Effect } from "effect";
import { expect, it } from "vitest";
import { WEB_STORAGE_AREA_KEY_PREFIX } from "@/features/local-storage/storage/types";
import { PageLocalStorage } from "../storage/page-local-storage";
import {
  loadDashboardBootstrap,
  readDashboardBootstrapSync,
} from "./dashboard-bootstrap";
import {
  DASHBOARD_STATE_CACHE_STORAGE_KEY,
  getDefaultDashboardStateCache,
} from "./state-cache";

const params = {
  initialBootstrap: {} as never,
  shouldUsePersistedDashboardState: true,
  dashboardSearchViewModeStorageKey: "view-mode",
  effectiveInitialRoute: undefined,
  explicitInitialSurfaceLayoutState: null,
  defaultDashboardStateCache: getDefaultDashboardStateCache(),
  context: undefined as never,
};
const pageStorage = (value: string | null) =>
  new PageLocalStorage({
    localStorage: {
      getItem: (key) =>
        key ===
        `${WEB_STORAGE_AREA_KEY_PREFIX}${DASHBOARD_STATE_CACHE_STORAGE_KEY}`
          ? value
          : null,
    },
  });
const readSync = (value: string | null) =>
  readDashboardBootstrapSync({
    ...params,
    storage: pageStorage(value),
    getUserId: () => undefined,
  })!;

it("opens with defaults and says why when the page storage is damaged", () => {
  const { unreadableError: none, ...defaults } = readSync(null);
  expect(none).toBeUndefined();
  const { unreadableError, ...opened } = readSync('{"search":');
  expect(opened).toEqual(defaults);
  expect(unreadableError?.cause).toBeInstanceOf(SyntaxError);
});

it("opens with defaults and says why when the stored values cannot be read", async () => {
  const failure = new Error("Storage unavailable");
  const { unreadableError, ...opened } = await Effect.runPromise(
    loadDashboardBootstrap({
      ...params,
      localStorage: {
        getItem: async () => {
          throw failure;
        },
      } as never,
      loadUserId: async () => undefined,
    }),
  );
  const { unreadableError: _none, ...defaults } = readSync(null);
  expect(opened).toEqual(defaults);
  expect(unreadableError).toEqual({ cause: failure });
});
