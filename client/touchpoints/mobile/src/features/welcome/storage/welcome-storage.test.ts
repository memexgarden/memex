import { runInThisContext } from "node:vm";
import { WelcomeStorage } from "./welcome-storage";

const page = window as unknown as {
  __MEMEX_MOBILE_PENDING_SHARE__?: { items: unknown[]; nonce: string };
};
const unreadItems = () => page.__MEMEX_MOBILE_PENDING_SHARE__?.items;
const photo = (fileName: string) => ({ kind: "image", value: "x", fileName });
const inject = (nonce: string, ...items: unknown[]) =>
  // The WebView evaluates this source in the page.
  runInThisContext(
    new WelcomeStorage(
      {} as ConstructorParameters<typeof WelcomeStorage>[0],
    ).buildSharePayloadInjectionScript({ sharedPayload: { nonce, items } }),
  );

describe("buildSharePayloadInjectionScript", () => {
  beforeEach(() => {
    delete page.__MEMEX_MOBILE_PENDING_SHARE__;
  });

  it("adds a share to one that the page did not read yet", () => {
    inject("1", photo("a.png"));
    inject("2", photo("b.png"));
    expect(page.__MEMEX_MOBILE_PENDING_SHARE__).toEqual({
      nonce: "2",
      items: [photo("a.png"), photo("b.png")],
    });
  });

  it("does not repeat a share that arrives twice, or one that the page read", () => {
    inject("1", photo("a.png"));
    inject("1", photo("a.png"));
    expect(unreadItems()).toHaveLength(1);
    delete page.__MEMEX_MOBILE_PENDING_SHARE__;
    inject("2", photo("b.png"));
    expect(unreadItems()).toEqual([photo("b.png")]);
  });

  it("keeps a link in storage next to an unread share", () => {
    const link = { kind: "url", value: "https://example.com/pic.png" };
    const stored = () =>
      window.localStorage.getItem("memex-mobile-pending-share-url");
    inject("1", { kind: "image-placeholder", id: "p" });
    inject("2", link);
    expect(unreadItems()).toHaveLength(2);
    expect(JSON.parse(stored() ?? "")).toEqual({ nonce: "2", items: [link] });
    inject("3", photo("a.png"));
    expect(stored()).toContain(link.value);
  });
});
