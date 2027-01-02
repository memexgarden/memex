// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  lazyMemexStaticContent,
  lazyResultCardActionMenu,
  lazyResultCardTransfer,
  lazyTagPicker,
  preloadResultCardInteractiveModules,
  preloadResultCardModulesInBackground,
  type LazyUIModule,
} from "./lazy-ui-modules";

beforeEach(() => vi.stubEnv("VITE_IS_WEB_APP", "true"));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function startPreload(isBusy?: () => boolean) {
  const loading = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<never>();
  vi.spyOn(lazyMemexStaticContent, "load").mockImplementation(() => {
    loading.resolve();
    return reply.promise;
  });
  const owner = new AbortController();
  const errors: { error: unknown; context: string }[] = [];
  const done = preloadResultCardModulesInBackground({
    signal: owner.signal,
    deviceInfo: { isTouchDevice: false } as never,
    isBusy,
    onError: (error, context) => {
      errors.push({ error, context });
      owner.abort();
    },
  });
  return { loading: loading.promise, reply, owner, errors, done };
}

it("reports a module that cannot load", async () => {
  const { loading, reply, errors, done } = startPreload();
  await loading;
  const error = new Error("The chunk is gone");
  reply.reject(error);
  await done;
  expect(errors).toEqual([
    { error, context: "result-card:preload-static-content" },
  ]);
});

it("reports nothing for a load that fails after the owner closed", async () => {
  const { loading, reply, owner, errors, done } = startPreload();
  await loading;
  owner.abort();
  reply.reject(new Error("The chunk is gone"));
  await done;
  await new Promise((resolve) => setTimeout(resolve));
  expect(errors).toEqual([]);
});

it("reports an unexpected error of the preload itself", async () => {
  const error = new Error("The view state is broken");
  const { errors, done } = startPreload(() => {
    throw error;
  });
  await done;
  expect(errors).toEqual([{ error, context: "result-card:preload" }]);
});

it("warms nothing in the in-page UI of a device with a pointer", async () => {
  vi.stubEnv("VITE_IS_WEB_APP", "");
  const { owner, errors, done } = startPreload();
  await done;
  expect(lazyMemexStaticContent.load).not.toHaveBeenCalled();
  expect(errors).toEqual([]);
  owner.abort();
});

const watchCardParts = () => {
  const parts: Record<string, LazyUIModule<unknown>> = {
    content: lazyMemexStaticContent,
    tags: lazyTagPicker,
    menu: lazyResultCardActionMenu,
    drag: lazyResultCardTransfer,
  };
  const loads = Object.entries(parts).map(([name, part]) => {
    vi.spyOn(part, "getLoaded").mockReturnValue(null);
    const load = vi.spyOn(part, "load").mockReturnValue(new Promise(() => {}));
    return { name, load };
  });
  return () =>
    loads.flatMap(({ name, load }) => (load.mock.calls.length ? [name] : []));
};

it("loads only the drag data when the pointer reaches a card in the in-page UI", () => {
  vi.stubEnv("VITE_IS_WEB_APP", "");
  const readLoaded = watchCardParts();
  preloadResultCardInteractiveModules();
  expect(readLoaded()).toEqual(["drag"]);
});

it("loads each part of a card at its hover in the web app", () => {
  const readLoaded = watchCardParts();
  preloadResultCardInteractiveModules();
  expect(readLoaded()).toEqual(["content", "tags", "menu", "drag"]);
});
