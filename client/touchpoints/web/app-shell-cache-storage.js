const SHELL_CACHE = "memex-app-shell-v1";
export const ASSET_CACHE_PREFIX = "memex-app-assets-";
export const RUNTIME_ASSET_CACHE = `${ASSET_CACHE_PREFIX}runtime`;
export const STATIC_CACHE = "memex-app-static-v1";
export const SAVED_PAGE_CACHE = "memex-mobile-saved-page-v1";
export const RUNTIME_CONFIG_CACHE = "memex-app-runtime-config-v1";
const SHELL_KEY = "/__memex-app-shell__";
const SHELL_META_KEY = "/__memex-app-shell-meta__";
const VERSION_HEADER = "X-Memex-Shell-Version";
const CACHED_AT_HEADER = "X-Memex-Shell-Cached-At";
// This isolate has one SHELL_CACHE name. Instances over the same storage
// share in-flight reads and invalidate the same snapshot.
const shellReads = new WeakMap();
const OWN_CACHE_PREFIXES = [
  "memex-app-shell-",
  ASSET_CACHE_PREFIX,
  "memex-app-static-",
  "memex-mobile-saved-page-",
  "memex-app-runtime-config-",
];

export class AppShellCacheStorage {
  constructor(cacheStorage) {
    this.cacheStorage = cacheStorage;
  }

  async readShell() {
    let read = shellReads.get(this.cacheStorage);
    if (!read) {
      read = this.loadShell();
      shellReads.set(this.cacheStorage, read);
    }
    let shell;
    try {
      shell = await read;
    } finally {
      // Retry misses and failures. A late read must never overwrite a
      // newer snapshot after a write or reset.
      if (!shell && shellReads.get(this.cacheStorage) === read) {
        shellReads.delete(this.cacheStorage);
      }
    }
    return (
      shell && {
        response: new Response(shell.body, shell.init),
        meta: { ...shell.meta },
      }
    );
  }

  async loadShell() {
    const options = { cacheName: SHELL_CACHE };
    const response = await this.cacheStorage.match(SHELL_KEY, options);
    if (!response) {
      return null;
    }
    const headers = new Headers(response.headers);
    const version = headers.get(VERSION_HEADER);
    const cachedAt = headers.get(CACHED_AT_HEADER);
    let meta;
    if (version !== null && cachedAt !== null) {
      meta = { version, cachedAt: Number(cachedAt) };
    } else {
      const legacy = await this.cacheStorage.match(SHELL_META_KEY, options);
      if (!legacy) {
        return null;
      }
      meta = await legacy.json();
    }
    headers.delete(VERSION_HEADER);
    headers.delete(CACHED_AT_HEADER);
    return {
      body: await response.arrayBuffer(),
      init: {
        status: response.status,
        statusText: response.statusText,
        headers,
      },
      meta,
    };
  }

  async writeShell(body, headers, meta) {
    const cache = await this.cacheStorage.open(SHELL_CACHE);
    await this.storeShell(cache, body, { headers }, meta);
  }

  async storeShell(cache, body, init, meta, renewedRead) {
    const headers = new Headers(init.headers);
    headers.set(VERSION_HEADER, meta.version);
    headers.set(CACHED_AT_HEADER, String(meta.cachedAt));
    await cache.put(SHELL_KEY, new Response(body, { ...init, headers }));
    if (renewedRead && shellReads.get(this.cacheStorage) === renewedRead) {
      shellReads.set(this.cacheStorage, Promise.resolve({ body, init, meta }));
    } else {
      shellReads.delete(this.cacheStorage);
    }
    await cache.delete(SHELL_META_KEY);
  }

  async renewShell(version, cachedAt) {
    const read = shellReads.get(this.cacheStorage);
    if (!read) {
      return;
    }
    const shell = await read;
    const cache = await this.cacheStorage.open(SHELL_CACHE);
    if (
      shell?.meta.version === version &&
      shellReads.get(this.cacheStorage) === read
    ) {
      await this.storeShell(
        cache,
        shell.body,
        shell.init,
        { version, cachedAt },
        read,
      );
    }
  }

  async deleteShell() {
    await this.cacheStorage.delete(SHELL_CACHE);
    shellReads.delete(this.cacheStorage);
  }

  match(request, options) {
    return this.cacheStorage.match(request, options);
  }

  async put(cacheName, request, response) {
    const cache = await this.cacheStorage.open(cacheName);
    await cache.put(request, response);
  }

  async deleteAssetCachesExcept(keepCacheNames) {
    const names = await this.cacheStorage.keys();
    await Promise.all(
      names
        .filter(
          (name) =>
            name.startsWith(ASSET_CACHE_PREFIX) &&
            !keepCacheNames.includes(name),
        )
        .map((name) => this.cacheStorage.delete(name)),
    );
  }

  async deleteAll() {
    const names = await this.cacheStorage.keys();
    await Promise.all(
      names
        .filter((name) =>
          OWN_CACHE_PREFIXES.some((prefix) => name.startsWith(prefix)),
        )
        .map((name) =>
          name === SHELL_CACHE
            ? this.deleteShell()
            : this.cacheStorage.delete(name),
        ),
    );
    shellReads.delete(this.cacheStorage);
  }
}
