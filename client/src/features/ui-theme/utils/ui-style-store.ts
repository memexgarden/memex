import {
  UI_CHUNK_SHEETS_KEY,
  type UiChunkRules,
  type UiChunkSheet,
} from "./chunk-sheets";
import { SharedSheetRules, StyleTextRules } from "./ui-style-rules";

/** Marks the foundation styles of a root or document. */
export const FOUNDATION_STYLE_ATTRIBUTE = "data-memex-ui-styles";
const CHUNK_STYLE_ATTRIBUTE = "data-memex-ui-chunk-styles";
const BUILD_ATTRIBUTE = "data-memex-ui-build";

type StyleTarget = ShadowRoot | Document;

const isDocument = (target: StyleTarget): target is Document =>
  "head" in target;

/**
 * Whether one constructed sheet can style the shadow roots of this page and
 * take rules later.
 */
function canShareSheets(shadowRoot: ShadowRoot): boolean {
  // Obsidian can move a pane into a window of its own. A shadow root loses its
  // adopted sheets when its document changes, but it keeps its elements.
  if (import.meta.env.VITE_IS_OBSIDIAN) {
    return false;
  }
  const before = shadowRoot.adoptedStyleSheets;
  try {
    const probe = new CSSStyleSheet();
    probe.replaceSync("@layer memex-probe{}");
    (probe.cssRules[0] as CSSGroupingRule).insertRule("a{}", 0);
    shadowRoot.adoptedStyleSheets = [...before, probe];
    shadowRoot.adoptedStyleSheets = [...shadowRoot.adoptedStyleSheets].filter(
      (sheet) => sheet !== probe,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Holds the utilities of all chunks that have loaded and keeps every styled
 * root and document up to date with them.
 *
 * A build has one sheet, with each rule once and in the order of the build.
 * All shadow roots share it, so a root costs no CSS of its own. Sheets of
 * different builds follow each other in the order in which they came, so a
 * newer version of the runtime on the same page wins over an older one.
 */
export class UiStyleStore {
  /** The chunks since the last update of the styles. */
  private waiting: UiChunkRules[] = [];
  private isUpdateDue = false;
  private readonly shared = new Map<string, SharedSheetRules>();
  private readonly texts = new Map<string, StyleTextRules>();
  private readonly links: string[] = [];
  private readonly targets = new Set<WeakRef<StyleTarget>>();
  /** Unknown until the first shadow root. */
  private canShare: boolean | null = null;

  push(sheet: UiChunkSheet): void {
    if ("href" in sheet) {
      this.links.push(sheet.href);
      this.forEachTarget((target) => this.addLink(target, sheet.href));
      return;
    }
    this.waiting.push(sheet);
    if (this.canShare == null || this.isUpdateDue) {
      return;
    }
    // The chunks of one import register one after the other. The update still
    // comes before the code that waits for the import.
    this.isUpdateDue = true;
    queueMicrotask(() => {
      this.isUpdateDue = false;
      this.update();
    });
  }

  attach(target: StyleTarget): void {
    if (!isDocument(target)) {
      this.canShare ??= canShareSheets(target);
      this.update();
      this.adoptSharedSheets(target);
      for (const [build, rules] of this.texts) {
        this.setStyleText(target, build, rules.text);
      }
    }
    for (const href of this.links) {
      this.addLink(target, href);
    }
    this.targets.add(new WeakRef(target));
  }

  private update(): void {
    // `Map.groupBy` is not in iOS 16.4.
    const chunks = new Map<string, UiChunkRules[]>();
    for (const chunk of this.waiting) {
      chunks.set(chunk.build, [...(chunks.get(chunk.build) ?? []), chunk]);
    }
    this.waiting = [];
    for (const [build, buildChunks] of chunks) {
      if (this.canShare) {
        this.updateSharedSheet(build, buildChunks);
      } else {
        this.updateStyleText(build, buildChunks);
      }
    }
  }

  private updateSharedSheet(build: string, chunks: UiChunkRules[]): void {
    const known = this.shared.get(build);
    if (known) {
      known.add(chunks);
      return;
    }
    const rules = new SharedSheetRules();
    rules.add(chunks);
    this.shared.set(build, rules);
    this.forEachTarget((target) => {
      if (!isDocument(target)) {
        this.adoptSharedSheets(target);
      }
    });
  }

  private adoptSharedSheets(shadowRoot: ShadowRoot): void {
    const adopted = [...shadowRoot.adoptedStyleSheets];
    const missing = [...this.shared.values()]
      .map(({ sheet }) => sheet)
      .filter((sheet) => !adopted.includes(sheet));
    if (missing.length > 0) {
      shadowRoot.adoptedStyleSheets = [...adopted, ...missing];
    }
  }

  private updateStyleText(build: string, chunks: UiChunkRules[]): void {
    const rules = this.texts.get(build) ?? new StyleTextRules();
    rules.add(chunks);
    this.texts.set(build, rules);
    this.forEachTarget((target) => {
      if (!isDocument(target)) {
        this.setStyleText(target, build, rules.text);
      }
    });
  }

  private setStyleText(
    shadowRoot: ShadowRoot,
    build: string,
    text: string,
  ): void {
    let style = shadowRoot.querySelector(
      `style[${BUILD_ATTRIBUTE}="${build}"]`,
    );
    if (style == null) {
      style = shadowRoot.ownerDocument.createElement("style");
      style.setAttribute(BUILD_ATTRIBUTE, build);
      this.append(shadowRoot, style);
    }
    style.textContent = text;
  }

  private addLink(target: StyleTarget, href: string): void {
    const link = (
      isDocument(target) ? target : target.ownerDocument
    ).createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    this.append(target, link);
  }

  /** Puts a node after the foundation styles and the nodes before it. */
  private append(target: StyleTarget, node: Element): void {
    node.setAttribute(CHUNK_STYLE_ATTRIBUTE, "true");
    const parent = isDocument(target) ? target.head : target;
    const nodes = parent.querySelectorAll(`[${CHUNK_STYLE_ATTRIBUTE}]`);
    const last =
      nodes[nodes.length - 1] ??
      parent.querySelector(`style[${FOUNDATION_STYLE_ATTRIBUTE}]`);
    if (last != null) {
      last.after(node);
    } else {
      parent.prepend(node);
    }
  }

  private forEachTarget(callback: (target: StyleTarget) => void): void {
    for (const ref of this.targets) {
      const target = ref.deref();
      if (target == null) {
        this.targets.delete(ref);
      } else {
        callback(target);
      }
    }
  }
}

/**
 * The one store of the page. A chunk can register before this module runs, so
 * the global object holds a plain queue until then. Every copy of this module
 * on the page uses the same store, because a store keeps no CSS text that a
 * second one could read.
 */
export function getUiStyleStore(): UiStyleStore {
  const key = Symbol.for(UI_CHUNK_SHEETS_KEY);
  const queued: UiChunkSheet[] | UiStyleStore | undefined = Reflect.get(
    globalThis,
    key,
  );
  if (queued != null && !Array.isArray(queued)) {
    return queued;
  }
  const store = new UiStyleStore();
  for (const sheet of queued ?? []) {
    store.push(sheet);
  }
  Reflect.set(globalThis, key, store);
  return store;
}
