import type { Browser, WebApp } from "@e2e-dev/web";

export class EmbeddedNotePageObject {
  constructor(
    private readonly app: WebApp,
    private readonly browser: Browser,
  ) {}
  async open() {
    await this.app.open("/embedded-note-host");
  }
  private get card() {
    return this.browser.frameLocator('iframe[title="Shared note"]');
  }
  // FrameScreen can query inside a frame but has no getByTitle for the frame itself.
  playerVisible() {
    return this.browser.evaluate(() => {
      const host = Array.from(document.getElementsByTagName("iframe")).find(
        (frame) => frame.title === "Shared note",
      );
      const frames = host?.contentDocument?.getElementsByTagName("iframe");
      return Array.from(frames ?? []).some(
        (frame) =>
          (frame.title === "Referenced YouTube video" ||
            frame.title ===
              "YouTube video: How I Learned to Stop Worrying and Love Nuclear Waste") &&
          frame.checkVisibility() &&
          frame.clientHeight > 0 &&
          frame.clientWidth > 0,
      );
    });
  }
  get article() {
    return this.card.getByRole("article");
  }
  get transcriptControl() {
    return this.card.getByRole("button", {
      name: "Jump to start time 07:16",
      exact: true,
    });
  }
  get sentence() {
    return this.card.getByText("Replay ", { exact: false });
  }
  time(label: string) {
    return this.sentence.getByRole("button", { name: label });
  }
}
