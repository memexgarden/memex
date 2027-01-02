type TextRun = { node: Text; start: number };
type TextBlock = { text: string; runs: TextRun[] };

// A phrase can span inline markup (including saved highlights), but cannot
// straddle paragraphs. Walking the light DOM also excludes the reader chrome.
function readPageText(document: Document): TextBlock[] {
  const blocks: TextBlock[] = [];
  let block: TextBlock | undefined;
  function visit(node: Node): void {
    if (node instanceof Text) {
      if (!node.length) return;
      if (!block) {
        block = { text: "", runs: [] };
        blocks.push(block);
      }
      block.runs.push({ node, start: block.text.length });
      block.text += node.data;
      return;
    }
    if (
      !(node instanceof Element) ||
      node.matches(
        "script,style,noscript,template,textarea,input,select,[hidden],[inert],[aria-hidden=true],[contenteditable=true]",
      )
    )
      return;
    const style = getComputedStyle(node);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.contentVisibility === "hidden"
    )
      return;
    const separatesText =
      node.tagName === "BR" ||
      (style.display !== "inline" && style.display !== "contents");
    if (separatesText) block = undefined;
    // Closed details show only their summary, which has no style of its own.
    const summary =
      node instanceof HTMLDetailsElement && !node.open
        ? node.querySelector(":scope > summary")
        : undefined;
    if (summary) visit(summary);
    else if (summary === undefined) node.childNodes.forEach(visit);
    if (separatesText) block = undefined;
  }
  visit(document.body);
  return blocks;
}

function findRanges(
  document: Document,
  blocks: TextBlock[],
  query: string,
): Range[] {
  const escaped = query
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "\\s+");
  const pattern = new RegExp(escaped, "giu");
  const ranges: Range[] = [];
  for (const { text, runs } of blocks) {
    let cursor = 0;
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      while (runs[cursor + 1]?.start <= start) cursor++;
      const range = document.createRange();
      range.setStart(runs[cursor].node, start - runs[cursor].start);
      while (runs[cursor + 1]?.start < end) cursor++;
      range.setEnd(runs[cursor].node, end - runs[cursor].start);
      ranges.push(range);
    }
  }
  return ranges;
}

function revealMatch(range: Range, document: Document) {
  // Reveal inner scroll panes first. Each scroll changes the range's
  // position relative to its outer panes and finally the phone viewport.
  for (
    let box = range.startContainer.parentElement;
    box && box !== document.scrollingElement;
    box = box.parentElement
  ) {
    if (
      box.scrollHeight <= box.clientHeight &&
      box.scrollWidth <= box.clientWidth
    )
      continue;
    const style = getComputedStyle(box);
    const rect = range.getBoundingClientRect();
    const bounds = box.getBoundingClientRect();
    const vertical =
      /^(auto|scroll|overlay)$/.test(style.overflowY) &&
      (rect.top < bounds.top || rect.bottom > bounds.bottom);
    const horizontal =
      /^(auto|scroll|overlay)$/.test(style.overflowX) &&
      (rect.left < bounds.left || rect.right > bounds.right);
    if (vertical || horizontal) {
      box.scrollBy({
        top: vertical
          ? rect.top - bounds.top + (rect.height - bounds.height) / 2
          : 0,
        left: horizontal
          ? rect.left - bounds.left + (rect.width - bounds.width) / 2
          : 0,
        behavior: "instant",
      });
    }
  }
  const view = document.defaultView;
  if (!view) return;
  const rect = range.getBoundingClientRect();
  const top = view.visualViewport?.offsetTop ?? 0;
  const height = view.visualViewport?.height ?? view.innerHeight;
  if (rect.top < top + 64 || rect.bottom > top + height - 80) {
    view.scrollBy({
      top: rect.top - top + (rect.height - height) / 2,
      behavior: "instant",
    });
  }
}

const ALL = "memex-page-find";
const ACTIVE = "memex-page-find-current";

/** Temporary paint only. Never change the website's DOM or native selection. */
export class MobilePageFind {
  private blocks?: TextBlock[];
  private ranges: Range[] = [];
  private index = 0;
  private query = "";
  private sheet?: CSSStyleSheet;
  private observer: MutationObserver;

  constructor(
    private readonly document: Document,
    onRefresh?: (result: { current: number; total: number }) => void,
  ) {
    this.observer = new MutationObserver(() => {
      this.blocks = undefined;
      if (!this.query || !onRefresh) return;
      this.refresh();
      onRefresh(this.showMatch(false));
    });
    this.observer.observe(document.body, {
      childList: true,
      characterData: true,
      attributeFilter: [
        "hidden",
        "open",
        "inert",
        "aria-hidden",
        "contenteditable",
        "class",
        "style",
      ],
      subtree: true,
    });
    if (typeof Highlight !== "undefined" && CSS.highlights) {
      this.sheet = new CSSStyleSheet();
      this.sheet.replaceSync(`
        ::highlight(${ALL}) { background-color: Mark; color: MarkText; }
        ::highlight(${ACTIVE}) { background-color: Highlight; color: HighlightText; }
      `);
      document.adoptedStyleSheets.push(this.sheet);
    }
  }

  search(query: string) {
    this.index = 0;
    this.query = query.trim();
    this.refresh();
    return this.showMatch(true);
  }

  private refresh() {
    if (this.observer.takeRecords().length) this.blocks = undefined;
    this.ranges = this.query
      ? findRanges(
          this.document,
          (this.blocks ??= readPageText(this.document)),
          this.query,
        )
      : [];
    if (this.sheet) {
      const marks = new Highlight();
      for (const range of this.ranges) marks.add(range);
      CSS.highlights.set(ALL, marks);
    }
    this.index = Math.min(this.index, Math.max(0, this.ranges.length - 1));
  }

  move(delta: number) {
    if (!this.blocks || this.observer.takeRecords().length) {
      this.blocks = undefined;
      this.refresh();
    }
    const total = this.ranges.length;
    if (total) this.index = (this.index + delta + total) % total;
    return this.showMatch(true);
  }

  private showMatch(scroll: boolean) {
    const total = this.ranges.length;
    if (this.sheet) CSS.highlights.delete(ACTIVE);
    if (!total) return { current: 0, total };
    const range = this.ranges[this.index];
    if (this.sheet) {
      const current = new Highlight(range);
      current.priority = 1;
      CSS.highlights.set(ACTIVE, current);
    }
    if (scroll) revealMatch(range, this.document);
    return { current: this.index + 1, total };
  }

  dispose() {
    this.observer.disconnect();
    if (!this.sheet) return;
    CSS.highlights.delete(ALL);
    CSS.highlights.delete(ACTIVE);
    this.document.adoptedStyleSheets = this.document.adoptedStyleSheets.filter(
      (sheet) => sheet !== this.sheet,
    );
  }
}
