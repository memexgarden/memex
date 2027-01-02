// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { getPageAddress, isOpenPage } from "./page-address";

function setUrl(url: string): void {
  (
    window as unknown as { happyDOM: { setURL(next: string): void } }
  ).happyDOM.setURL(url);
}

describe("page-address", () => {
  it("treats X /i/status/<id> and /<user>/status/<id> as the same page", () => {
    setUrl("https://x.com/i/status/1234567890");
    const initialAddress = getPageAddress(window);

    setUrl("https://x.com/memexgarden/status/1234567890");
    expect(getPageAddress(window)).toBe(initialAddress);
    expect(isOpenPage("https://x.com/i/status/1234567890")).toBe(true);
    expect(isOpenPage("https://x.com/i/status/9999999999")).toBe(false);
  });

  it("ignores hash changes on normal pages and LinkedIn posts while distinguishing different paths", () => {
    setUrl("https://en.wikipedia.org/wiki/Hypertext");
    expect(isOpenPage("https://en.wikipedia.org/wiki/Hypertext#History")).toBe(
      true,
    );
    expect(isOpenPage("https://en.wikipedia.org/wiki/Memex")).toBe(false);

    setUrl("https://www.linkedin.com/feed/update/urn:li:activity:1234567890/");
    const postAddress = getPageAddress(window);
    setUrl(
      "https://www.linkedin.com/feed/update/urn:li:activity:1234567890/#comment",
    );
    expect(getPageAddress(window)).toBe(postAddress);
  });

  it("distinguishes fragment routes on Gmail and Telegram", () => {
    setUrl("https://mail.google.com/mail/u/0/#inbox/msg-1");
    const firstMail = getPageAddress(window);
    setUrl("https://mail.google.com/mail/u/0/#inbox/msg-2");
    expect(getPageAddress(window)).not.toBe(firstMail);
    expect(isOpenPage("https://mail.google.com/mail/u/0/#inbox/msg-1")).toBe(
      false,
    );

    setUrl("https://web.telegram.org/k/#@alice");
    const firstChat = getPageAddress(window);
    setUrl("https://web.telegram.org/k/#@bob");
    expect(getPageAddress(window)).not.toBe(firstChat);
    expect(isOpenPage("https://web.telegram.org/k/#@alice")).toBe(false);
  });
});
