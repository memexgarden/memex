import {
  findButtonContainer,
  findClosestElementInComposedTree,
  findInfoRow,
  findRedditRows,
  isButtonContainer,
  isInfoRow,
  isRowOrPost,
  isSameRedditPost,
  POST_TAG,
  REDDIT_ROW_AND_POST_ATTRIBUTES,
  resolvePostPermalink,
} from "../utils/reddit-page-elements";

/**
 * No event reports a shadow root that an element attaches after it joined the
 * page. For posts `checkWaitingPosts` looks for it. For all other elements the
 * whole page is searched again, at most once in this time and only after the
 * page changed.
 */
const FULL_SCAN_INTERVAL_MS = 3_000;
/**
 * A hidden tab gets no animation frame, so changes wait until it is visible.
 * Above this number one full scan replaces them, so they cannot keep an
 * unlimited number of removed elements in memory.
 */
const MAX_WAITING_ELEMENTS = 5_000;
const FIRST_POST_CHECK_MS = 100;
const LONGEST_POST_CHECK_MS = 3_000;

export interface RedditPostButton {
  container: HTMLElement;
  remove(): void;
}

interface PlacedButton extends RedditPostButton {
  permalink: string;
}

/** Keeps one button in the action row of each post, also in shadow roots. */
export class RedditPostButtons {
  private readonly observer = new MutationObserver((mutations) =>
    this.handleMutations(mutations),
  );
  private readonly observedRoots = new WeakSet<Node>();
  private readonly changedElements = new Set<Element>();
  private readonly buttons = new Map<Element, PlacedButton>();
  private readonly rowOfContainer = new WeakMap<Element, Element>();
  private readonly containerOfPost = new WeakMap<Element, HTMLElement>();
  /** Posts whose component did not load yet. */
  private readonly waitingPosts = new Set<Element>();
  private postCheckTimer: number | null = null;
  private postCheckDelay = FIRST_POST_CHECK_MS;
  private scanAnimationFrame: number | null = null;
  private fullScanTimer: number | null = null;
  private isFullScanDue = true;
  private scannedPath: string | null = null;

  constructor(
    private readonly createButton: (permalink: string) => RedditPostButton,
  ) {}

  start(): void {
    this.observeNode(document.body);
    this.scheduleScan();
  }

  stop(): void {
    this.observer.disconnect();
    if (this.scanAnimationFrame != null) {
      window.cancelAnimationFrame(this.scanAnimationFrame);
    }
    if (this.fullScanTimer != null) window.clearTimeout(this.fullScanTimer);
    if (this.postCheckTimer != null) window.clearTimeout(this.postCheckTimer);
    this.changedElements.clear();
    this.waitingPosts.clear();
    for (const button of this.buttons.values()) button.remove();
    this.buttons.clear();
  }

  private handleMutations(mutations: MutationRecord[]): void {
    let hasNewContent = false;
    let hasRemovals = false;
    for (const mutation of mutations) {
      if (mutation.type === "attributes") {
        const element = mutation.target as Element;
        if (!isRowOrPost(element)) continue;
        this.addChangedElement(element);
        hasNewContent = true;
        continue;
      }
      if (mutation.removedNodes.length > 0) hasRemovals = true;
      for (const node of mutation.addedNodes) {
        if (!(node instanceof Element) || isButtonContainer(node)) continue;
        this.addChangedElement(node);
        hasNewContent = true;
      }
    }
    if (hasNewContent || hasRemovals) this.scheduleScan();
    if (hasNewContent) this.scheduleLaterFullScan();
  }

  private addChangedElement(element: Element): void {
    if (this.isFullScanDue) return;
    this.changedElements.add(element);
    if (this.changedElements.size > MAX_WAITING_ELEMENTS) {
      this.isFullScanDue = true;
      this.changedElements.clear();
    }
  }

  private scheduleLaterFullScan(): void {
    this.fullScanTimer ??= window.setTimeout(() => {
      this.fullScanTimer = null;
      this.isFullScanDue = true;
      this.changedElements.clear();
      this.scheduleScan();
    }, FULL_SCAN_INTERVAL_MS);
  }

  private scheduleScan(): void {
    this.scanAnimationFrame ??= window.requestAnimationFrame(() => {
      this.scanAnimationFrame = null;
      this.scanChanges();
    });
  }

  private observeNode(node: Node): void {
    if (this.observedRoots.has(node)) return;
    this.observer.observe(node, {
      childList: true,
      subtree: true,
      attributeFilter: REDDIT_ROW_AND_POST_ATTRIBUTES,
    });
    this.observedRoots.add(node);
  }

  private scanChanges(): void {
    for (const button of this.buttons.values()) {
      if (button.container.isConnected) continue;
      // Reddit removes posts far from the view and puts the same elements back
      // later. A container left in them would block the new button.
      this.removeButton(button);
      const row = this.rowOfContainer.get(button.container);
      if (row) this.addChangedElement(row);
    }
    this.checkWaitingPosts();

    // A row without a post takes its address from the page, so a navigation
    // inside the page can change every row.
    const { pathname } = window.location;
    const isFullScan = this.isFullScanDue || pathname !== this.scannedPath;
    const changedElements = isFullScan
      ? [document.body]
      : [...this.changedElements].filter((element) => element.isConnected);
    this.scannedPath = pathname;
    this.isFullScanDue = false;
    this.changedElements.clear();

    const rows = findRedditRows(changedElements, {
      onButtonContainer: (container) => {
        // A script from before an update left it, or Reddit copied the post.
        if (!this.buttons.has(container)) container.remove();
      },
      onPost: (post) => {
        if (!post.shadowRoot) this.waitingPosts.add(post);
      },
      onShadowRoot: (root) => this.observeNode(root),
    });
    for (const row of rows) this.placeButton(row);
    this.scheduleFirstPostCheck();
  }

  /**
   * Reddit loads the component of its posts after the posts. The world of this
   * script does not see `customElements`, and the page tells nothing, so this
   * looks at the few posts that wait until they have their shadow root.
   */
  private checkWaitingPosts(): boolean {
    let hasNewRoot = false;
    for (const post of this.waitingPosts) {
      if (post.shadowRoot) {
        hasNewRoot = true;
        this.addChangedElement(post);
      } else if (
        post.isConnected &&
        !this.hasButton(post) &&
        !post.matches(":defined")
      ) {
        continue;
      }
      this.waitingPosts.delete(post);
    }
    return hasNewRoot;
  }

  private scheduleFirstPostCheck(): void {
    if (this.postCheckTimer != null) return;
    this.postCheckDelay = FIRST_POST_CHECK_MS;
    this.schedulePostCheck();
  }

  private schedulePostCheck(): void {
    // This drops the posts that need no more checks.
    if (this.checkWaitingPosts()) {
      this.scheduleScan();
      // The elements in the new roots can load their component later.
      this.scheduleLaterFullScan();
    }
    if (this.waitingPosts.size === 0) return;
    this.postCheckTimer = window.setTimeout(() => {
      this.postCheckTimer = null;
      this.schedulePostCheck();
    }, this.postCheckDelay);
    this.postCheckDelay = Math.min(
      this.postCheckDelay * 2,
      LONGEST_POST_CHECK_MS,
    );
  }

  private hasButton(postEl: Element): boolean {
    return (
      findButtonContainer(postEl) != null ||
      this.containerOfPost.get(postEl)?.isConnected === true
    );
  }

  private placeButton(row: Element): void {
    if (findClosestElementInComposedTree(row, "shreddit-comment")) return;
    const postEl = findClosestElementInComposedTree(row, POST_TAG);
    const permalink = resolvePostPermalink(postEl);
    if (!permalink) return;

    const rowContainer = findButtonContainer(row);
    if (rowContainer) {
      const button = this.buttons.get(rowContainer);
      if (!button || isSameRedditPost(button.permalink, permalink)) return;
      // Reddit reused this element for another post.
      this.removeButton(button);
    } else if (postEl) {
      if (this.hasButton(postEl)) return;
      if (!isInfoRow(row) && findInfoRow(postEl)) return;
    }

    const button = this.createButton(permalink);
    const { container } = button;
    row.prepend(container);
    this.rowOfContainer.set(container, row);
    if (postEl) this.containerOfPost.set(postEl, container);
    this.buttons.set(container, { ...button, permalink });
  }

  private removeButton(button: PlacedButton): void {
    button.remove();
    this.buttons.delete(button.container);
  }
}
