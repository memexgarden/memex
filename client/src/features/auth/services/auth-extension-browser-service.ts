import type {
  AuthBrowserTabMethod,
  AuthExtensionBrowserServiceInterface,
} from "./types";

export class AuthExtensionBrowserService implements AuthExtensionBrowserServiceInterface {
  constructor(
    private readonly deps: {
      browser: typeof chrome;
    },
  ) {}

  hasTabs(): boolean {
    return Boolean(this.deps.browser.tabs);
  }

  hasTabMethod(method: AuthBrowserTabMethod): boolean {
    return Boolean(this.deps.browser.tabs[method]);
  }

  createTab(params: { url: string; active?: boolean }) {
    return this.deps.browser.tabs.create(params);
  }

  queryTabs() {
    return this.deps.browser.tabs.query({});
  }

  getTab(tabId: number) {
    return this.deps.browser.tabs.get(tabId);
  }

  updateTab(tabId: number, params: { url?: string; active?: boolean }) {
    return this.deps.browser.tabs.update(tabId, params);
  }

  removeTab(tabId: number) {
    return this.deps.browser.tabs.remove(tabId);
  }

  hasWindowUpdate(): boolean {
    return Boolean(this.deps.browser.windows?.update);
  }

  updateWindow(windowId: number, params: { focused: boolean }) {
    return this.deps.browser.windows.update(windowId, params);
  }

  hasCompletedNavigationEvent(): boolean {
    return Boolean(this.deps.browser.webNavigation?.onCompleted);
  }
}
