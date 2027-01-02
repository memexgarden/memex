import type { SiteButtonsId } from "./site-buttons-pages";

/** How a press goes. The button shows it. */
export type SitePressState = "running" | "done" | "failed";

export type SitePressListener = (state: SitePressState) => void;

/**
 * What answers the buttons of a site: the standby while no app is loaded, and
 * the Logic of the site after that. The buttons do not see the change.
 */
export interface SiteButtonsHost<Request extends object> {
  /** The person comes near a button that needs the app, so the app loads. */
  prepare(): void;
  /**
   * The person used a button. `onChange` hears "running" at once, and "done"
   * or "failed" at the end. "running" can follow "failed", when the person
   * tries again.
   *
   * Until the Logic is there, a press waits under its request object. A button
   * that passes the same object at each press runs only once then. The request
   * holds all that the press needs from the page, which can change meanwhile.
   */
  use(request: Request, onChange?: SitePressListener): void;
  /** Opens a page of Memex in a new tab, without the app. */
  openTab(url: string): void;
}

export interface SiteButtonsPage<Request extends object> {
  document: Document;
  host: SiteButtonsHost<Request>;
  /** The origin of the Memex server that the person uses. */
  memexOrigin: string;
  /**
   * Aborts when the buttons leave the page. They take their elements,
   * listeners and observers away then.
   */
  signal: AbortSignal;
}

/**
 * The buttons of one site, in plain DOM. An idle tab holds this module, so it
 * imports no React, Effect, Logic, RPC client, settings or UI component
 * (`site-buttons-static-imports.unit.test.ts`). Its file name ends with
 * `-buttons.ts`.
 */
export interface SiteButtons<Request extends object> {
  id: SiteButtonsId;
  /**
   * Adds the buttons and listens to the page. A script from before an update
   * of the extension can have left its elements, which this replaces.
   */
  mount(page: SiteButtonsPage<Request>): void;
  /**
   * Whether the person pressed a button of the site itself, such as its Like.
   * They did not ask for Memex, so a notice that they closed stays closed.
   * Without it every press is on a button of Memex.
   */
  isSitePress?(request: Request): boolean;
}

/** The buttons that stand on the page before the app comes. */
export interface StandingSiteButtons {
  /**
   * The Logic answers these buttons from now on, first a `prepare` and the
   * presses that waited. Returns the function that takes them off the page, or null when
   * they do not stand there. The Logic then adds them itself.
   */
  connect<Request extends object>(
    buttons: SiteButtons<Request>,
    host: SiteButtonsHost<Request>,
  ): (() => void) | null;
  /**
   * The Logic of the site cannot load. No press waits for it, and the person
   * hears that theirs did nothing.
   */
  handleLogicFailure(): void;
  remove(): void;
}

/**
 * Why the standby loads the app: the person is near a button, used it, used
 * one of the site itself, or waits for nothing ("page").
 */
export type SiteButtonsLoadReason = "page" | "hint" | "use" | "site-use";

/** The buttons without an app, for the standby. */
export interface SiteButtonsStage extends StandingSiteButtons {
  /** Adds the buttons with these ids, and takes away all others. */
  show(ids: readonly SiteButtonsId[]): void;
  /** Tells the waiting presses that the app loads, or that it could not. */
  tellWaiting(state: "running" | "failed"): void;
  /** Forgets the waiting presses, whose buttons then offer a new try. */
  dropWaiting(): void;
}
