// @vitest-environment happy-dom
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { ContentExtractionService } from "./content-extraction-service";

afterEach(() => void vi.unstubAllGlobals());

it("cancels the image request of a stopped caller", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise(() => {}));
  vi.stubGlobal("fetch", fetch);
  const service = new ContentExtractionService({ document } as never);
  const owner = new AbortController();
  const stopped = expect(
    Effect.runPromise(service.fetchImage("https://memex.garden/image.png"), {
      signal: owner.signal,
    }),
  ).rejects.toThrow();
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  owner.abort();
  await stopped;
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
});

it.each([
  "https://chatgpt.com/c/9a05de43-68ff-43f4-bfe1-628dbcaeff4c",
  "https://chatgpt.com/g/g-p-garden/c/9a05de43-68ff-43f4-bfe1-628dbcaeff4c",
  "https://claude.ai/chat/99ffbd43-4bdb-4560-ba71-b6bfa9e152de",
])(
  "reads the messages of a chat without the list of other chats: %s",
  (url) => {
    const page = new DOMParser().parseFromString(
      `<title>Window garden</title>
     <nav><a href="/c/1">Plans for a birthday</a></nav>
     <main>
       <div data-message-author-role="user">What should we plant by the window?</div>
       <div data-message-author-role="assistant"><p>We planted calendula beside the basil. A week later the first green shoots poked through the soil.</p></div>
       <form><textarea>An unsent question</textarea></form>
     </main>`,
      "text/html",
    );
    Object.defineProperty(page, "location", { value: new URL(url) });

    const { cleanedHtml } = new ContentExtractionService({
      document: page,
    } as never).getCurrentPageContent();

    expect(cleanedHtml).toContain("What should we plant by the window?");
    expect(cleanedHtml).toContain("We planted calendula beside the basil.");
    expect(cleanedHtml).not.toContain("Plans for a birthday");
    expect(cleanedHtml).not.toContain("An unsent question");
  },
);
