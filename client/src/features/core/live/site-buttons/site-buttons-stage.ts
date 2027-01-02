import type { SiteButtonsId } from "./site-buttons-pages";
import type {
  SiteButtons,
  SiteButtonsHost,
  SiteButtonsLoadReason,
  SiteButtonsStage,
  SitePressListener,
} from "./types";

/** The stage only passes a request on. The buttons and their Logic know it. */
type AnyRequest = never;

interface Stand {
  connect(host: SiteButtonsHost<AnyRequest>): void;
  tellWaiting(state: "running" | "failed"): void;
  dropWaiting(): void;
  refuse(): void;
  remove(): void;
}

function standButtons(
  buttons: SiteButtons<AnyRequest>,
  {
    loadApp,
    memexOrigin,
    openTab,
  }: Pick<SiteButtonsStageDeps, "loadApp" | "memexOrigin" | "openTab">,
): Stand {
  const removal = new AbortController();
  const waiting = new Map<AnyRequest, SitePressListener>();
  let logic: SiteButtonsHost<AnyRequest> | null = null;
  let isRefused = false;
  let isPersonNear = false;
  const tellWaiting = (state: "running" | "failed"): void => {
    for (const onChange of waiting.values()) onChange(state);
  };
  const dropWaiting = (): void => {
    tellWaiting("failed");
    waiting.clear();
  };
  buttons.mount({
    document,
    memexOrigin,
    signal: removal.signal,
    host: {
      prepare: () => {
        if (logic) logic.prepare();
        else if (!isRefused) {
          isPersonNear = true;
          loadApp("hint");
        }
      },
      use: (request, onChange = () => {}) => {
        if (logic) {
          logic.use(request, onChange);
          return;
        }
        const reason = buttons.isSitePress?.(request) ? "site-use" : "use";
        if (isRefused) {
          onChange("failed");
          loadApp(reason);
          return;
        }
        waiting.set(request, onChange);
        onChange("running");
        loadApp(reason);
      },
      openTab: (url) => {
        if (logic) logic.openTab(url);
        else openTab(url);
      },
    },
  });
  return {
    connect(host) {
      logic = host;
      // A pointer that rests on a button already tells nothing again.
      if (isPersonNear) host.prepare();
      const presses = [...waiting];
      waiting.clear();
      for (const [request, onChange] of presses) host.use(request, onChange);
    },
    tellWaiting,
    dropWaiting,
    refuse() {
      isRefused = true;
      const hadPress = waiting.size > 0;
      dropWaiting();
      if (hadPress) loadApp("use");
    },
    remove() {
      waiting.clear();
      removal.abort();
    },
  };
}

interface SiteButtonsStageDeps {
  loadButtons(id: SiteButtonsId): Promise<SiteButtons<AnyRequest>>;
  /**
   * Loads the app, whose Logic then connects to the buttons. After a failure of
   * that Logic, a use tells the person that their press did nothing.
   */
  loadApp(reason: SiteButtonsLoadReason): void;
  memexOrigin: string;
  openTab(url: string): void;
  onLoadFailure(error: unknown): void;
}

/**
 * Holds the buttons of the open site while no app is loaded.
 * Its promises run without Effect. Reviewed: RX-15
 */
export function createSiteButtonsStage(
  deps: SiteButtonsStageDeps,
): SiteButtonsStage {
  /** Null while the code of the buttons loads. */
  const stands = new Map<SiteButtonsId, Stand | null>();
  /** A Logic that came first added the buttons itself. */
  const taken = new Set<SiteButtonsId>();
  /** The app has to add these. A new load here would only start it again. */
  const failed = new Set<SiteButtonsId>();

  const add = (id: SiteButtonsId): void => {
    stands.set(id, null);
    deps.loadButtons(id).then(
      (buttons) => {
        // The person left the page of these buttons in the meantime.
        if (stands.get(id) !== null || taken.has(id)) return;
        stands.set(id, standButtons(buttons, deps));
      },
      (error: unknown) => {
        if (stands.get(id) === null) stands.delete(id);
        failed.add(id);
        deps.onLoadFailure(error);
      },
    );
  };
  const forEach = (work: (stand: Stand) => void): void => {
    for (const stand of stands.values()) if (stand) work(stand);
  };

  return {
    show(ids) {
      for (const [id, stand] of stands) {
        if (ids.includes(id)) continue;
        stand?.remove();
        stands.delete(id);
      }
      for (const id of failed) if (!ids.includes(id)) failed.delete(id);
      for (const id of ids) if (!stands.has(id) && !failed.has(id)) add(id);
    },
    connect(buttons, host) {
      const { id } = buttons;
      const stand = stands.get(id);
      if (!stand) {
        taken.add(id);
        return null;
      }
      stand.connect(host as SiteButtonsHost<AnyRequest>);
      return () => {
        stand.remove();
        if (stands.get(id) === stand) stands.delete(id);
      };
    },
    tellWaiting: (state) => forEach((stand) => stand.tellWaiting(state)),
    dropWaiting: () => forEach((stand) => stand.dropWaiting()),
    handleLogicFailure: () => forEach((stand) => stand.refuse()),
    remove() {
      forEach((stand) => stand.remove());
      stands.clear();
      taken.clear();
    },
  };
}
