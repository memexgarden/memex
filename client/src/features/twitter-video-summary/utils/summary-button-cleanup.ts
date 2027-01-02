import { SUMMARY_BUTTON_CLASS } from "./summary-button-search";

export const INJECTED_ATTRIBUTE = "data-memex-x-video-summary-injected";
const ANCHOR_NAME_PREFIX = "--memex-x-play-";

/** Those of a script from before an update, which nobody answers any more. */
export function removeOutdatedButtons(document: Document): void {
  for (const button of document.querySelectorAll(`.${SUMMARY_BUTTON_CLASS}`)) {
    button.remove();
  }
  for (const play of document.querySelectorAll<HTMLElement>(
    `[${INJECTED_ATTRIBUTE}]`,
  )) {
    play.removeAttribute(INJECTED_ATTRIBUTE);
    if (
      play.style.getPropertyValue("anchor-name").startsWith(ANCHOR_NAME_PREFIX)
    ) {
      play.style.removeProperty("anchor-name");
      play.style.removeProperty("translate");
    }
  }
}

// A scrolling feed may discard hundreds of players before the script stops.
export class SummaryButtonCleanup {
  private readonly buttons = new WeakSet<HTMLButtonElement>();
  private readonly restore = new WeakMap<HTMLButtonElement, () => void>();

  track(play: HTMLButtonElement, summary: HTMLButtonElement): void {
    this.buttons.add(summary);
    if (!this.restore.has(play)) {
      const anchor = play.style.getPropertyValue("anchor-name");
      const translate = play.style.translate;
      this.restore.set(play, () => {
        play.removeAttribute(INJECTED_ATTRIBUTE);
        if (
          !play.style
            .getPropertyValue("anchor-name")
            .startsWith(ANCHOR_NAME_PREFIX)
        )
          return;
        play.style.setProperty("anchor-name", anchor);
        play.style.translate = translate;
      });
    }
  }

  remove(document: Document): void {
    for (const button of document.querySelectorAll<HTMLButtonElement>(
      `.${SUMMARY_BUTTON_CLASS}, [${INJECTED_ATTRIBUTE}]`,
    )) {
      if (this.buttons.has(button)) button.remove();
      this.restore.get(button)?.();
      this.restore.delete(button);
    }
  }
}
