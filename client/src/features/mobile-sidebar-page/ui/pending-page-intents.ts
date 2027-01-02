import {
  addPageIntent,
  takePageIntent,
  type PageIntent,
} from "../utils/page-intents";

/** The page UI events whose commands from the app did not arrive yet. */
export class PendingPageIntents {
  private intents: PageIntent[] = [];

  clear(): void {
    this.intents = [];
  }

  add(isAccepted: boolean): void {
    this.intents = addPageIntent(this.intents, { at: Date.now(), isAccepted });
  }

  /** The event that the command which arrives now belongs to, if any. */
  take(): PageIntent | null {
    const { intent, rest } = takePageIntent(this.intents, Date.now());
    this.intents = rest;
    return intent;
  }
}
