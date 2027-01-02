/*
 * Serve the cached dashboard while checking the manifest. Switch only after
 * the new shell matches it and all critical assets load. Try the network
 * before serving an expired shell. A disabled manifest removes the worker.
 * Sign-in and setup need current config after a reinstall. Other pages
 * refresh it in the background, like saved pages, fonts and icons.
 * Hashed assets use the cache first. Other requests go to the network.
 */
import { combineSignals } from "@app/common/features/core/utils/combine-signals";
import { Effect } from "effect";
import {
  ASSET_CACHE_PREFIX,
  AppShellCacheStorage,
  RUNTIME_ASSET_CACHE,
  RUNTIME_CONFIG_CACHE,
  SAVED_PAGE_CACHE,
  STATIC_CACHE,
} from "./app-shell-cache-storage.js";

const RUNTIME_CONFIG_URL = "/runtime-config.js";
const SAVED_PAGE_URL = "/mobile-saved-page/";
const LEGACY_MOBILE_OFFLINE_CACHE = "memex-mobile-dashboard-runtime-v1";
const MANIFEST_URL = "/app-shell/manifest.json";
const MANIFEST_PROTOCOL_VERSION = 1;
const SHELL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const RESET_MESSAGE = "MEMEX_APP_SHELL_RESET";
const WARM_SAVED_PAGE_MESSAGE = "MEMEX_WARM_MOBILE_SAVED_PAGE";
const LEGACY_WARM_MOBILE_MESSAGE = "MEMEX_WARM_MOBILE_DASHBOARD_OFFLINE_CACHE";

class AppShellNetworkService {
  constructor(fetchImpl) {
    this.fetchImpl = fetchImpl;
  }

  fetch(request, init) {
    return this.fetchImpl(request, init);
  }
}

class AppShellBackground {
  constructor({ storage, network, origin, now }) {
    this.storage = storage;
    this.network = network;
    this.origin = origin;
    this.now = now;
    this.refreshPromise = null;
    this.refreshController = null;
    this.resetPromise = null;
  }

  isAppNavigation(request, url) {
    return (
      request.mode === "navigate" &&
      url.origin === this.origin &&
      (url.pathname === "/dashboard" || url.pathname.startsWith("/dashboard/"))
    );
  }

  isSavedPageNavigation(request, url) {
    return (
      request.mode === "navigate" &&
      url.origin === this.origin &&
      url.pathname.replace(/\/+$/, "") === "/mobile-saved-page"
    );
  }

  isHashedAsset(url) {
    return url.origin === this.origin && url.pathname.startsWith("/assets/");
  }

  isStaticFile(url) {
    return (
      url.origin === this.origin &&
      (url.pathname.startsWith("/public/files/") ||
        /^\/[^/]+\.(?:woff2?|ttf)$/.test(url.pathname))
    );
  }

  isRuntimeConfig(url) {
    return url.origin === this.origin && url.pathname === RUNTIME_CONFIG_URL;
  }

  getSavedPageRequest() {
    return new Request(new URL(SAVED_PAGE_URL, this.origin));
  }

  getHtmlAssetUrls(html) {
    const urls = new Set();
    const attributePattern = /(?:src|href)=["']([^"']+)["']/gi;
    let match;

    while ((match = attributePattern.exec(html))) {
      const value = match[1];
      if (!value) {
        continue;
      }
      const url = new URL(value, this.origin);
      if (this.isHashedAsset(url)) {
        urls.add(url.toString());
      }
    }

    return [...urls];
  }

  readCacheEffect(read) {
    return Effect.tryPromise({
      try: () => read(),
      catch: (error) => error,
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          console.error("App shell cache is unreadable", error);
          return undefined;
        }),
      ),
    );
  }

  readCache(read) {
    return Effect.runPromise(this.readCacheEffect(read));
  }

  matchCache(request, options) {
    return this.readCache(() => this.storage.match(request, options));
  }

  async cacheSavedPageResponse(response) {
    const contentType = response.headers.get("Content-Type") ?? "";
    if (!response.ok || !contentType.includes("text/html")) {
      return;
    }
    const html = await response.clone().text();
    // A failed asset keeps the old page.
    await Promise.all(
      this.getHtmlAssetUrls(html).map(async (assetUrl) => {
        const request = new Request(assetUrl);
        if (await this.storage.match(request)) {
          return;
        }
        const asset = await this.network.fetch(request);
        if (asset.status !== 200 || asset.type !== "basic") {
          throw new Error("Saved page asset failed");
        }
        await this.storage.put(RUNTIME_ASSET_CACHE, request, asset);
      }),
    );
    await this.storage.put(
      SAVED_PAGE_CACHE,
      this.getSavedPageRequest(),
      response,
    );
  }

  async warmSavedPage() {
    const response = await this.network.fetch(this.getSavedPageRequest(), {
      cache: "no-store",
    });
    await this.cacheSavedPageResponse(response);
  }

  async handleSavedPageNavigation(request, waitUntil) {
    const cacheRequest = this.getSavedPageRequest();
    const cached = await this.matchCache(cacheRequest, {
      cacheName: SAVED_PAGE_CACHE,
    });
    const network = this.network
      .fetch(request)
      .then((response) => {
        waitUntil(
          this.cacheSavedPageResponse(response.clone()).catch((error) =>
            console.error("Saved page refresh failed", error?.name),
          ),
        );
        return response;
      })
      .catch(() => undefined);
    if (cached) {
      waitUntil(network);
      return cached;
    }
    return (await network) ?? Response.error();
  }

  async handleNavigation(request, url, waitUntil) {
    if (url.searchParams.has("swBypass")) {
      return this.network.fetch(request);
    }
    const cached = await this.readCache(() => this.storage.readShell());
    const isFresh =
      cached != null && this.now() - cached.meta.cachedAt < SHELL_MAX_AGE_MS;
    if (isFresh) {
      waitUntil(this.refreshShellLogged());
      return cached.response;
    }
    try {
      const response = await this.network.fetch(request);
      waitUntil(this.refreshShellLogged());
      return response;
    } catch (error) {
      if (cached) {
        return cached.response;
      }
      throw error;
    }
  }

  refreshShellLogged() {
    return this.refreshShell().catch((error) => {
      // The cached version keeps running; the next load tries again.
      console.error("App shell refresh failed", error);
    });
  }

  /** Caches the deployed version's assets, then switches the cached shell. */
  refreshShell() {
    if (this.resetPromise) {
      return this.resetPromise;
    }
    if (!this.refreshPromise) {
      this.refreshController = new AbortController();
      const { signal } = this.refreshController;
      this.refreshPromise = this.refreshShellOnce(signal)
        .catch((error) => {
          if (!signal.aborted || error !== signal.reason) {
            throw error;
          }
        })
        .finally(() => {
          this.refreshPromise = null;
          this.refreshController = null;
        });
    }
    return this.refreshPromise;
  }

  async readManifest(signal) {
    const manifestResponse = await this.network.fetch(MANIFEST_URL, {
      cache: "no-store",
      signal,
    });
    const contentType = manifestResponse.headers.get("Content-Type") ?? "";
    if (!manifestResponse.ok || !contentType.includes("application/json")) {
      return;
    }
    return manifestResponse.json();
  }

  async installAssetRoutes(event) {
    const manifest = await this.readManifest();
    if (
      !manifest ||
      manifest.enabled === false ||
      manifest.protocolVersion !== MANIFEST_PROTOCOL_VERSION
    ) {
      return;
    }
    // The build emits root-relative paths. Only use literal URLPattern
    // characters so a filename can never broaden a route.
    const paths = manifest.assets.filter(
      (path) =>
        /^\/assets\/[\w./-]+$/.test(path) &&
        new URL(path, this.origin).pathname === path,
    );
    if (paths.length) {
      await this.precacheAssets(manifest.version, paths);
      await event.addRoutes(
        paths.map((path) => ({
          condition: {
            urlPattern: {
              baseURL: this.origin,
              pathname: path,
              search: "",
            },
            requestMethod: "GET",
          },
          // Shared hashes can move between versioned caches.
          source: "cache",
        })),
      );
    }
  }

  async refreshShellOnce(signal) {
    const manifest = await this.readManifest(signal);
    if (!manifest || signal.aborted) {
      return;
    }
    if (manifest.enabled === false) {
      await this.storage.deleteAll();
      await self.registration.unregister();
      return;
    }
    if (manifest.protocolVersion !== MANIFEST_PROTOCOL_VERSION) {
      await this.storage.deleteShell();
      return;
    }
    const cached = await this.storage.readShell();
    if (signal.aborted) {
      return;
    }
    if (cached?.meta.version === manifest.version) {
      await this.storage.renewShell(manifest.version, this.now());
      return;
    }

    const assetCacheName = await this.precacheAssets(
      manifest.version,
      manifest.assets,
      signal,
    );

    const shellResponse = await this.network.fetch(manifest.shellUrl, {
      cache: "no-store",
      credentials: "same-origin",
      signal,
    });
    const contentType = shellResponse.headers.get("Content-Type") ?? "";
    if (!shellResponse.ok || !contentType.includes("text/html")) {
      return;
    }
    const body = await shellResponse.text();
    // A deploy between the manifest and the shell request: wait for the
    // next load rather than cache a shell whose assets are not cached.
    if (
      signal.aborted ||
      !manifest.entryUrls.every((entryUrl) => body.includes(entryUrl))
    ) {
      return;
    }
    await this.storage.writeShell(
      body,
      { "Content-Type": contentType },
      { version: manifest.version, cachedAt: this.now() },
    );
    await this.storage.deleteAssetCachesExcept([
      assetCacheName,
      RUNTIME_ASSET_CACHE,
      ...(cached ? [`${ASSET_CACHE_PREFIX}${cached.meta.version}`] : []),
    ]);
  }

  async precacheAssets(version, assets, signal) {
    const assetCacheName = `${ASSET_CACHE_PREFIX}${version}`;
    await Promise.all(
      assets.map(async (assetUrl) => {
        const request = new Request(new URL(assetUrl, this.origin));
        // Activation often finds the install already warmed this version.
        if (
          await this.storage.match(request, {
            cacheName: assetCacheName,
          })
        ) {
          return;
        }
        const existing = await this.storage.match(request);
        const response =
          existing ?? (await this.network.fetch(request, { signal }));
        if (!response.ok) {
          throw new Error(`App shell asset failed: ${assetUrl}`);
        }
        await this.storage.put(assetCacheName, request, response);
      }),
    );

    return assetCacheName;
  }

  async handleHashedAsset(request, waitUntil) {
    const cached = await this.matchCache(request);
    if (cached) {
      return cached;
    }
    const response = await this.network.fetch(request);
    if (response.status === 200 && response.type === "basic") {
      waitUntil(
        this.storage.put(RUNTIME_ASSET_CACHE, request, response.clone()),
      );
    }
    return response;
  }

  async handleStaticFile(request, waitUntil) {
    const cached = await this.matchCache(request);
    const network = this.network.fetch(request).then((response) => {
      if (response.ok && response.type === "basic") {
        waitUntil(this.storage.put(STATIC_CACHE, request, response.clone()));
      }
      return response;
    });
    if (cached) {
      waitUntil(network.catch(() => undefined));
      return cached;
    }
    return network;
  }

  handleRuntimeConfigEffect(request, waitUntil) {
    const cacheRequest = new Request(new URL(RUNTIME_CONFIG_URL, this.origin));
    return Effect.gen({ self: this }, function* () {
      const cached = yield* this.readCacheEffect(() =>
        this.storage.match(cacheRequest, {
          cacheName: RUNTIME_CONFIG_CACHE,
        }),
      );
      const fetchAndCache = (awaitCacheWrite) =>
        Effect.gen({ self: this }, function* () {
          const response = yield* Effect.tryPromise({
            try: (signal) =>
              this.network.fetch(request, {
                cache: "no-store",
                signal: request.signal
                  ? combineSignals(request.signal, signal)
                  : signal,
              }),
            catch: (error) => error,
          });
          const contentType = response.headers.get("Content-Type") ?? "";
          if (
            response.status === 200 &&
            response.type === "basic" &&
            contentType.includes("javascript")
          ) {
            const cacheWrite = this.storage.put(
              RUNTIME_CONFIG_CACHE,
              cacheRequest,
              response.clone(),
            );
            if (awaitCacheWrite) {
              yield* Effect.tryPromise({
                try: () => cacheWrite,
                catch: (error) => error,
              });
            } else {
              waitUntil(cacheWrite);
            }
            return response;
          }
          return cached ?? response;
        });
      // A reinstall can give the same origin a different instance and public key.
      if (cached && request.referrer) {
        const path = new URL(request.referrer).pathname;
        if (path === "/auth" || path === "/get-started") {
          return yield* fetchAndCache(false).pipe(
            Effect.catch(() => Effect.succeed(cached)),
          );
        }
      }
      if (cached) {
        waitUntil(Effect.runPromise(Effect.ignore(fetchAndCache(true))));
        return cached;
      }
      return yield* fetchAndCache(false);
    });
  }

  handleRuntimeConfig(request, waitUntil) {
    return Effect.runPromise(
      this.handleRuntimeConfigEffect(request, waitUntil),
    );
  }

  reset() {
    this.refreshController?.abort();
    this.resetPromise ??= Promise.allSettled([this.refreshPromise])
      .then(() => this.storage.deleteShell())
      .finally(() => {
        this.resetPromise = null;
      });
    return this.resetPromise;
  }
}

const background = new AppShellBackground({
  storage: new AppShellCacheStorage(caches),
  network: new AppShellNetworkService(fetch.bind(self)),
  origin: self.location.origin,
  now: () => Date.now(),
});

self.addEventListener("install", (event) => {
  if (typeof event.addRoutes === "function") {
    event.waitUntil(
      background.installAssetRoutes(event).catch((error) => {
        console.warn("App shell native asset routes unavailable", error);
      }),
    );
  }
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  // The first load ran before this worker took control: warm the shell now
  // so the next load already starts from the cache.
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      background.refreshShellLogged(),
      caches.delete(LEGACY_MOBILE_OFFLINE_CACHE).catch(() => false),
    ]),
  );
});

self.addEventListener("message", (event) => {
  const messageType = event.data?.type;
  if (messageType === RESET_MESSAGE) {
    event.waitUntil(
      background.reset().then(() => event.ports[0]?.postMessage("done")),
    );
    return;
  }
  if (
    messageType === WARM_SAVED_PAGE_MESSAGE ||
    messageType === LEGACY_WARM_MOBILE_MESSAGE
  ) {
    event.waitUntil(
      background.warmSavedPage().catch(() => {
        // Saved-page warming is best-effort and must not disrupt the app shell.
      }),
    );
  }
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") {
    return;
  }
  const url = new URL(request.url);
  const waitUntil = (promise) => event.waitUntil(promise);

  if (background.isSavedPageNavigation(request, url)) {
    event.respondWith(background.handleSavedPageNavigation(request, waitUntil));
    return;
  }
  if (background.isAppNavigation(request, url)) {
    event.respondWith(background.handleNavigation(request, url, waitUntil));
    return;
  }
  if (background.isHashedAsset(url)) {
    event.respondWith(background.handleHashedAsset(request, waitUntil));
    return;
  }
  if (background.isRuntimeConfig(url)) {
    event.respondWith(background.handleRuntimeConfig(request, waitUntil));
    return;
  }
  if (background.isStaticFile(url)) {
    event.respondWith(background.handleStaticFile(request, waitUntil));
  }
});
