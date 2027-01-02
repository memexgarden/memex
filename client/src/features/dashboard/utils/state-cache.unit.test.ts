// @vitest-environment happy-dom
import { Effect } from "effect";
import { expect, it } from "vitest";
import { SEARCH_FILTER_CONTENT_TYPES } from "@app/common/features/search/types";
import { setupMockChrome } from "@/features/app-runtime/utils/mock-chrome";
import { DashboardStorage } from "../storage/dashboard-storage";
import {
  DASHBOARD_STATE_CACHE_STORAGE_KEY,
  parseDashboardStateCache,
} from "./state-cache";

it.each(["contentTypes", "excludedContentTypes"] as const)(
  "restores every supported %s filter from dashboard storage",
  async (field) => {
    const { storage } = setupMockChrome({
      tabId: 1,
      baseUrl: location.origin,
      memoryOnly: true,
    });
    const dashboard = new DashboardStorage({ storageArea: storage.local });
    await Effect.runPromise(
      dashboard.updateStateCache((cache) => {
        cache.search.filters[field] = [...SEARCH_FILTER_CONTENT_TYPES];
        return cache;
      }),
    );
    const stored = await dashboard.getItem(DASHBOARD_STATE_CACHE_STORAGE_KEY);
    expect(parseDashboardStateCache(stored).search.filters[field]).toEqual(
      SEARCH_FILTER_CONTENT_TYPES,
    );
  },
);
