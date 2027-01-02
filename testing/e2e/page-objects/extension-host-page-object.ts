import type { Browser } from "@e2e-dev/web";
import type { Locator } from "e2e";
import {
  FIRST_TOOLBAR_HOST_SELECTOR,
  IN_PAGE_HOSTS_SELECTOR,
  IN_PAGE_NOTICE_HOST_SELECTOR,
  IN_PAGE_UI_HOST_SELECTOR,
} from "../extension/in-page-ui.ts";

/**
 * The website the extension runs on (outside the extension's shadow root):
 * selecting its text the way a person drags the mouse, and the highlights the
 * extension paints into it. Never asserts.
 *
 * Highlights are `<memex-highlight>` elements the extension wraps around the
 * highlighted text; they carry no role or name, so they are the one CSS
 * locator here (the same element the extension renders for every highlight).
 */
export class ExtensionHostPageObject {
  readonly highlights: Locator;
  /**
   * The first paragraph of the article. Paragraphs have no ARIA role and
   * the page is a third-party site, so this is a CSS locator on its markup.
   */
  readonly firstParagraph: Locator;

  constructor(private readonly browser: Browser) {
    this.highlights = browser.locator("memex-highlight");
    this.firstParagraph = browser.locator("main p").first();
  }

  /**
   * Whether a person can leave the page without a warning. While a save runs,
   * Memex asks them to stay. The rows of the save can be in the database
   * before that, so they do not show that the save has ended.
   */
  canLeave(): Promise<boolean> {
    return this.browser.evaluate(() =>
      window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    );
  }

  /** The n-th (0-based) paragraph of the article; see `firstParagraph`. */
  paragraph(index: number): Locator {
    return this.browser.locator("main p").nth(index);
  }

  /** The page's main heading (its title); a CSS locator like the paragraphs. */
  get mainHeading(): Locator {
    return this.browser.locator("h1").first();
  }

  /** Scrolls the page to its footer, like a person scrolling down. */
  async scrollToPageEnd(): Promise<void> {
    await this.browser.locator("footer").last().scrollIntoView();
  }

  /** Scrolls the page back to its title. */
  async scrollToPageTop(): Promise<void> {
    await this.mainHeading.scrollIntoView();
  }

  /** The article paragraph whose text contains `text`. */
  paragraphWith(text: string): Locator {
    return this.browser.locator("main p").filter({ hasText: text }).first();
  }

  textOnPage(text: string): Locator {
    return this.browser.locator("body").getByText(text).first();
  }

  /** The highlight marks whose text contains `text`. */
  highlightOf(text: string): Locator {
    return this.highlights.filter({ hasText: text });
  }

  /**
   * Selects text of `block` by dragging the mouse across its first line,
   * from its start to `widthPx` to the right, like a person would. Returns
   * the selected text as the browser reports it (the page's words).
   */
  async dragSelectFirstLine(block: Locator, widthPx = 400): Promise<string> {
    await block.scrollIntoView();
    const box = await block.boundingBox();
    if (!box) {
      throw new Error("The text block to select has no box");
    }
    const y = box.y + 8;
    await this.browser.mouse.move(box.x + 2, y);
    await this.browser.mouse.down();
    await this.browser.mouse.move(box.x + widthPx / 2, y + 2);
    await this.browser.mouse.move(box.x + widthPx, y + 2);
    await this.browser.mouse.up();
    return this.selectedText();
  }

  /**
   * Starts to select the first line of `block` and keeps the button down, for
   * what happens while a person still selects. `release` lets go.
   */
  async holdSelectionOfFirstLine(
    block: Locator,
  ): Promise<{ release(): Promise<void> }> {
    await block.scrollIntoView();
    const box = await block.boundingBox();
    if (!box) {
      throw new Error("The text block to select has no box");
    }
    const { mouse } = this.browser;
    await mouse.move(box.x + 2, box.y + 8);
    await mouse.down();
    await mouse.move(box.x + 200, box.y + 10);
    return { release: () => mouse.up() };
  }

  /**
   * Selects text of the article paragraph that contains `text` by dragging
   * the mouse from the start of its first line to the middle of its second
   * line, so the selection wraps. Returns the selected text as the browser
   * reports it.
   */
  async dragSelectIntoSecondLine(text: string): Promise<string> {
    const block = this.paragraphWith(text);
    await block.scrollIntoView();
    const box = await block.boundingBox();
    if (!box) {
      throw new Error("The text block to select has no box");
    }
    const lineHeight = await this.browser.evaluate((wanted: string) => {
      const paragraph = Array.from(document.querySelectorAll("main p")).find(
        (element) => element.textContent?.includes(wanted),
      );
      return paragraph ? parseFloat(getComputedStyle(paragraph).lineHeight) : 0;
    }, text);
    if (!lineHeight) {
      throw new Error("The text block to select has no line height");
    }
    const y = box.y + 8;
    await this.browser.mouse.move(box.x + 2, y);
    await this.browser.mouse.down();
    await this.browser.mouse.move(box.x + box.width / 2, y + 2);
    await this.browser.mouse.move(box.x + box.width / 2, y + lineHeight);
    await this.browser.mouse.up();
    return this.selectedText();
  }

  /**
   * Selects from the last line above the first picture of the article to the
   * first line below it by dragging the mouse, so the selection holds the
   * picture. Waits for the picture first, because it moves the text below it.
   * Both lines are in view: a drag past the edge of the window scrolls the page
   * and selects more, as far as the speed of the computer lets it.
   */
  async dragSelectAroundFirstPicture(): Promise<string> {
    const picture = this.browser.locator("main p img").first();
    await picture.scrollIntoView();
    await this.browser.evaluate(async () => {
      await document.querySelector<HTMLImageElement>("main p img")?.decode();
      return true;
    });
    const lines = await this.browser.evaluate(() => {
      const block = document.querySelector("main p img")?.closest("p");
      const above = block?.previousElementSibling;
      const below = block?.nextElementSibling;
      if (!above || !below) return null;
      // Low in the window, because the header of the page covers its top.
      window.scrollBy({
        top: below.getBoundingClientRect().top - window.innerHeight + 40,
        behavior: "instant",
      });
      return {
        left: above.getBoundingClientRect().left,
        above: above.getBoundingClientRect().bottom - 8,
        below: below.getBoundingClientRect().top + 8,
      };
    });
    if (!lines) {
      throw new Error("The picture has no text above and below it");
    }
    await this.browser.mouse.move(lines.left + 2, lines.above);
    await this.browser.mouse.down();
    await this.browser.mouse.move(lines.left + 100, lines.above + 2);
    await this.browser.mouse.move(lines.left + 200, lines.below);
    await this.browser.mouse.up();
    return this.selectedText();
  }

  /** The current text selection of the page. */
  async selectedText(): Promise<string> {
    return this.browser.evaluate(() => window.getSelection()?.toString() ?? "");
  }

  /** Preserve object identity across a same-document navigation without changing the DOM. */
  async rememberHighlights(): Promise<void> {
    await this.highlights.first().waitFor({ state: "visible" });
    await this.browser.evaluate(() => {
      return Reflect.set(
        window,
        "__memexObservedMarks",
        Array.from(document.querySelectorAll("memex-highlight")),
      );
    });
  }

  async highlightsStillAttached(): Promise<boolean> {
    return this.browser.evaluate(() => {
      const marks = Reflect.get(window, "__memexObservedMarks") as
        Element[] | undefined;
      return Boolean(marks?.length && marks.every((mark) => mark.isConnected));
    });
  }

  /**
   * From now on, notes each place that the toolbar has at the start of a frame.
   * The browser can still correct it before it draws the frame. A role locator
   * cannot read every frame, so this reads the elements with the role and the
   * accessible name of the toolbar.
   */
  async followToolbarAtFrameStarts(): Promise<void> {
    await this.browser.evaluate((name: string) => {
      const places: string[] = [];
      Reflect.set(window, "__memexToolbarPlaces", places);
      const follow = () => {
        const shown = Array.from(document.documentElement.children)
          .flatMap((host) => [
            ...(host.shadowRoot?.querySelectorAll("*") ?? []),
          ])
          .filter(
            ({ role, ariaLabel }) => role === "toolbar" && ariaLabel === name,
          )
          .filter((toolbar) => {
            const { visibility, opacity } = getComputedStyle(toolbar);
            return visibility === "visible" && opacity !== "0";
          })
          .map((toolbar) => {
            const { x, y } = toolbar.getBoundingClientRect();
            return `${Math.round(x)},${Math.round(y)}`;
          });
        const now = [...new Set(shown)].join(" and ");
        if (places.at(-1) !== now) places.push(now);
        requestAnimationFrame(follow);
      };
      follow();
      return true;
    }, "Highlight selection actions");
  }

  /** Whether the toolbar for selected text is there and does not grow into place any more. */
  async isToolbarAtRest(): Promise<boolean> {
    return this.browser.evaluate((name: string) => {
      const roots = Array.from(document.documentElement.children)
        .flatMap(({ shadowRoot }) => shadowRoot ?? [])
        .filter((root) => root.querySelector(`[aria-label="${name}"]`));
      return (
        roots.length > 0 &&
        // A finished animation that holds its last frame is still in the list.
        roots.every((root) =>
          root
            .getAnimations()
            .every(({ playState }) => playState === "finished"),
        )
      );
    }, "Highlight selection actions");
  }

  /** The places since `followToolbarAtFrameStarts`. Empty text is a frame that starts without it. */
  async toolbarPlacesAtFrameStarts(): Promise<string[]> {
    return this.browser.evaluate(
      () => Reflect.get(window, "__memexToolbarPlaces") as string[],
    );
  }

  /** The painted background colour of the first highlight mark. */
  async firstHighlightBackground(): Promise<string> {
    await this.highlights.first().waitFor({ state: "visible" });
    return this.browser.evaluate(() => {
      const mark = document.querySelector("memex-highlight");
      return mark ? getComputedStyle(mark).backgroundColor : "";
    });
  }

  /**
   * The width the website lays its content out in (its root element), which
   * shrinks when the extension's sidebar sits beside the page.
   */
  async contentWidth(): Promise<number> {
    return this.browser.evaluate(() =>
      Math.round(document.documentElement.getBoundingClientRect().width),
    );
  }

  /** The browser window's viewport in CSS pixels. */
  async viewportSize(): Promise<{ width: number; height: number }> {
    return this.browser.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
    }));
  }

  /**
   * Whether a click at the point would land on the website itself rather
   * than on the extension's in-page UI (its shadow host is what the page
   * sees for anything the extension draws there).
   */
  async pageReceivesPointerAt(x: number, y: number): Promise<boolean> {
    return this.browser.evaluate(
      ({ x, y }: { x: number; y: number }) => {
        const hit = document.elementFromPoint(x, y);
        return hit != null && hit.closest("#memex-in-page-ui-host") == null;
      },
      { x, y },
    );
  }

  /**
   * Whether Memex has nothing at all on the page: no in-page UI, no notice and
   * no toolbar. A page that nobody saved stays like that until its first use.
   */
  async isMemexAsleep(): Promise<boolean> {
    const { ui, notice, toolbar } = await this.memexHosts();
    return !ui && !notice && !toolbar;
  }

  /** Whether the in-page UI is there. The first toolbar and a notice come without it. */
  async hasInPageUi(): Promise<boolean> {
    return (await this.memexHosts()).ui;
  }

  async hasOnlyInPageUi(): Promise<boolean> {
    const { ui, notice } = await this.memexHosts();
    return ui && !notice;
  }

  private memexHosts() {
    return this.browser.evaluate(
      (hosts: { ui: string; notice: string; toolbar: string }) => ({
        ui: document.querySelector(hosts.ui) !== null,
        notice: document.querySelector(hosts.notice) !== null,
        toolbar: document.querySelector(hosts.toolbar) !== null,
      }),
      {
        ui: IN_PAGE_UI_HOST_SELECTOR,
        notice: IN_PAGE_NOTICE_HOST_SELECTOR,
        toolbar: FIRST_TOOLBAR_HOST_SELECTOR,
      },
    );
  }

  /**
   * Presses Tab nine times from the last link in the footer of the website,
   * which Memex follows, and names its controls that took the focus. The first
   * press loads the in-page UI on a page where Memex sleeps, so its controls
   * can be missing until a later call.
   */
  async tabStopsInMemex(): Promise<string[]> {
    const footer = this.browser.locator("body").getByRole("contentinfo");
    await footer.getByRole("link").last().focus();
    const stops: string[] = [];
    for (let press = 0; press < 9; press++) {
      await this.browser.keyboard.press("Tab");
      const name = await this.browser.evaluate((hosts: string) => {
        const host = document.activeElement;
        if (!host?.matches(hosts)) return null;
        const control = host.shadowRoot?.activeElement;
        return control?.ariaLabel ?? control?.textContent ?? "";
      }, IN_PAGE_HOSTS_SELECTOR);
      if (name !== null) stops.push(name);
    }
    return stops;
  }

  focusedShadowControl(): Promise<string | null> {
    return this.browser.evaluate(() => {
      const control = document.activeElement?.shadowRoot?.activeElement;
      return control ? (control.ariaLabel ?? control.textContent) : null;
    });
  }

  /** Clicks the first highlight mark whose text contains `text`. */
  async clickHighlight(text: string): Promise<void> {
    await this.highlightOf(text).first().tap();
  }
  /**
   * Every highlight mark on the page with its text and painted colours
   * (computed style), whether it is the focused one and whether it sits
   * in or around a link, in document order. Colours are `rgb(…)` strings.
   */
  async highlightMarkStyles(): Promise<HighlightMarkStyle[]> {
    return this.browser.evaluate(() =>
      Array.from(document.querySelectorAll("memex-highlight")).map((mark) => {
        const style = getComputedStyle(mark);
        const box = mark.getBoundingClientRect();
        return {
          text: mark.textContent ?? "",
          backgroundColor: style.backgroundColor,
          color: style.color,
          outlineColor: style.outlineColor,
          outlineStyle: style.outlineStyle,
          focused: mark.classList.contains("memex-highlight-focused"),
          inLink:
            mark.closest("a[href]") != null ||
            mark.querySelector("a[href]") != null,
          inView:
            box.bottom > 0 && box.top < window.innerHeight && box.width > 0,
        };
      }),
    );
  }

  /**
   * Every highlight mark on the page with the box it paints (top and
   * height relative to the page, in CSS pixels), its outline and bottom
   * border widths and its background colour, in document order.
   */
  async highlightMarkBoxes(): Promise<HighlightMarkBox[]> {
    return this.browser.evaluate(() =>
      Array.from(document.querySelectorAll("memex-highlight")).map((mark) => {
        const style = getComputedStyle(mark);
        const box = mark.getBoundingClientRect();
        return {
          text: mark.textContent ?? "",
          top: box.top + window.scrollY,
          height: box.height,
          outlineWidth:
            style.outlineStyle === "none" ? 0 : parseFloat(style.outlineWidth),
          borderBottomWidth:
            style.borderBottomStyle === "none"
              ? 0
              : parseFloat(style.borderBottomWidth),
          backgroundColor: style.backgroundColor,
          color: style.color,
          focused: mark.classList.contains("memex-highlight-focused"),
          inLink:
            mark.closest("a[href]") != null ||
            mark.querySelector("a[href]") != null,
        };
      }),
    );
  }

  /**
   * On a page that renders a PDF with PDF.js (page canvases under a
   * transparent text layer), the extension paints each highlight as an SVG
   * shape over the canvas, and a selected highlight as a copy of that shape
   * drawn on top. Per shape, in document order: its fill and its selected
   * copy's fill (`null` when not selected), as computed `rgb(…)` strings.
   */
  async pdfHighlightShapes(): Promise<PdfHighlightShape[]> {
    return this.browser.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          "svg.memex-highlight-layer rect:not([data-is-focused])",
        ),
      ).map((shape) => {
        const id = shape.getAttribute("data-focused-id");
        const copy = id
          ? shape.parentElement?.querySelector(
              `[data-focused-id="${id}"][data-is-focused]`,
            )
          : null;
        return {
          fill: getComputedStyle(shape).fill,
          selectedFill: copy ? getComputedStyle(copy).fill : null,
        };
      }),
    );
  }

  /**
   * The text colour the page paints `text` in: the computed colour of the
   * innermost element whose own text contains it (a highlight mark when
   * the words are highlighted).
   */
  async textColorOf(text: string): Promise<string | null> {
    return this.browser.evaluate((wanted: string) => {
      const walker = document.createTreeWalker(
        document.body,
        NodeFilter.SHOW_TEXT,
      );
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent?.includes(wanted) && node.parentElement) {
          return getComputedStyle(node.parentElement).color;
        }
      }
      return null;
    }, text);
  }
}

/** One highlight mark as the page paints it; see `highlightMarkStyles`. */
export type HighlightMarkStyle = {
  text: string;
  backgroundColor: string;
  color: string;
  outlineColor: string;
  outlineStyle: string;
  focused: boolean;
  inLink: boolean;
  inView: boolean;
};

/** One PDF highlight shape; see `pdfHighlightShapes`. */
export type PdfHighlightShape = {
  fill: string;
  selectedFill: string | null;
};

export type HighlightMarkBox = {
  text: string;
  top: number;
  height: number;
  outlineWidth: number;
  borderBottomWidth: number;
  backgroundColor: string;
  color: string;
  focused: boolean;
  inLink: boolean;
};
