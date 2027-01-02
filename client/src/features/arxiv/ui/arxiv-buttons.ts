import { followButtonIntent } from "@/features/core/live/site-buttons/follow-button-intent";
import type {
  SiteButtons,
  SiteButtonsPage,
  SitePressState,
} from "@/features/core/live/site-buttons/types";
import { buildSharedExternalUrlPath } from "@app/common/features/core/utils/content/shared-link-url";
import { isArxivButtonsPage } from "../utils/content-script-host";

/** The person wants this paper in their library. */
export interface ArxivSaveRequest {
  pdfUrl: string;
}

const PDF_BUTTON_SELECTOR = "a.abs-button.download-pdf[href]";
const SAVE_LIST_ITEM_CLASS = "memex-arxiv-save-list-item";
const SAVE_BUTTON_CLASS = "memex-arxiv-save-button";
const VIEWER_LIST_ITEM_CLASS = "memex-arxiv-viewer-list-item";
const VIEWER_BUTTON_CLASS = "memex-arxiv-viewer-button";
const LIST_PDF_LINK_SELECTOR = 'dt a[href^="/pdf/"]';
const LIST_MEMEX_LINK_CLASS = "memex-arxiv-list-viewer-link";
const LIST_SEPARATOR = ", ";
const SAVE_BUTTON_LABEL = "Save to Memex";
const VIEWER_BUTTON_LABEL = "View in Memex";
const LIST_VIEWER_LINK_LABEL = "memex";
/** The button says "Saved" at once, and tells only when that went wrong. */
const PRESSED_LABELS: Record<SitePressState, string> = {
  running: "Saved to Memex",
  done: "Saved to Memex",
  failed: "Save failed. Try again",
};

type ArxivPage = SiteButtonsPage<ArxivSaveRequest>;

/** The buttons for a paper next to its PDF link, and the links of a list. */
export const arxivButtons: SiteButtons<ArxivSaveRequest> = {
  id: "arxiv",
  mount(page) {
    const add = () => addButtons(page);
    if (page.document.readyState !== "loading") {
      add();
      return;
    }
    page.document.addEventListener("DOMContentLoaded", add, {
      once: true,
      signal: page.signal,
    });
  },
};

function addButtons(page: ArxivPage): void {
  removeButtons(page.document);
  const { location } = window;
  if (!isArxivButtonsPage(location)) return;
  const added = location.pathname.startsWith("/list")
    ? addListLinks(page)
    : addPaperButtons(page);
  page.signal.addEventListener("abort", () => {
    for (const node of added) node.remove();
  });
}

/** Those of a script from before an update, which nobody answers any more. */
function removeButtons(document: Document): void {
  for (const element of document.querySelectorAll(
    `.${SAVE_LIST_ITEM_CLASS}, .${VIEWER_LIST_ITEM_CLASS}, .${LIST_MEMEX_LINK_CLASS}`,
  )) {
    const { previousSibling } = element;
    if (
      element.classList.contains(LIST_MEMEX_LINK_CLASS) &&
      previousSibling?.nodeType === Node.TEXT_NODE &&
      previousSibling.textContent === LIST_SEPARATOR
    ) {
      previousSibling.remove();
    }
    element.remove();
  }
}

function addPaperButtons(page: ArxivPage): ChildNode[] {
  const pdfButton =
    page.document.querySelector<HTMLAnchorElement>(PDF_BUTTON_SELECTOR);
  const pdfListItem = pdfButton?.closest("li");
  if (!pdfButton || !pdfListItem?.parentElement) return [];
  const pdfUrl = readPdfUrl(pdfButton);
  const viewerUrl = getViewerUrl(page, pdfUrl);
  const save = clonePdfListItem(pdfListItem, {
    listItemClass: SAVE_LIST_ITEM_CLASS,
    buttonClass: SAVE_BUTTON_CLASS,
    label: SAVE_BUTTON_LABEL,
    href: pdfUrl,
  });
  const viewer = clonePdfListItem(pdfListItem, {
    listItemClass: VIEWER_LIST_ITEM_CLASS,
    buttonClass: VIEWER_BUTTON_CLASS,
    label: VIEWER_BUTTON_LABEL,
    href: viewerUrl,
  });
  if (!save || !viewer) return [];
  answerSavePresses(page, save.button, { pdfUrl });
  openOnPress(page, viewer.button, viewerUrl);
  pdfListItem.after(save.listItem, viewer.listItem);
  return [save.listItem, viewer.listItem];
}

function answerSavePresses(
  { host, signal }: ArxivPage,
  button: HTMLAnchorElement,
  request: ArxivSaveRequest,
): void {
  button.addEventListener(
    "click",
    (event) => {
      event.preventDefault();
      if (button.hasAttribute("aria-busy")) return;
      host.use(request, (state) => {
        button.textContent = PRESSED_LABELS[state];
        if (state === "running") button.setAttribute("aria-busy", "true");
        else button.removeAttribute("aria-busy");
      });
    },
    { signal },
  );
  followButtonIntent(button, host, signal);
}

function addListLinks(page: ArxivPage): ChildNode[] {
  const added: ChildNode[] = [];
  for (const pdfLink of page.document.querySelectorAll<HTMLAnchorElement>(
    LIST_PDF_LINK_SELECTOR,
  )) {
    const listItem = pdfLink.closest("dt");
    if (!listItem || listItem.querySelector(`.${LIST_MEMEX_LINK_CLASS}`)) {
      continue;
    }
    const viewerUrl = getViewerUrl(page, readPdfUrl(pdfLink));
    const memexLink = page.document.createElement("a");
    memexLink.className = LIST_MEMEX_LINK_CLASS;
    memexLink.href = viewerUrl;
    memexLink.textContent = LIST_VIEWER_LINK_LABEL;
    memexLink.title = VIEWER_BUTTON_LABEL;
    openOnPress(page, memexLink, viewerUrl);
    const separator = page.document.createTextNode(LIST_SEPARATOR);
    findLastFormatLink(listItem, pdfLink).after(separator, memexLink);
    added.push(separator, memexLink);
  }
  return added;
}

function openOnPress(
  { host, signal }: ArxivPage,
  link: HTMLAnchorElement,
  url: string,
): void {
  link.addEventListener(
    "click",
    (event) => {
      event.preventDefault();
      host.openTab(url);
    },
    { signal },
  );
}

function clonePdfListItem(
  pdfListItem: HTMLLIElement,
  {
    listItemClass,
    buttonClass,
    label,
    href,
  }: {
    listItemClass: string;
    buttonClass: string;
    label: string;
    href: string;
  },
): { listItem: HTMLLIElement; button: HTMLAnchorElement } | null {
  const listItem = pdfListItem.cloneNode(true) as HTMLLIElement;
  const button =
    listItem.querySelector<HTMLAnchorElement>(PDF_BUTTON_SELECTOR) ??
    listItem.querySelector<HTMLAnchorElement>("a[href]");
  if (!button) return null;
  listItem.classList.add(listItemClass);
  button.classList.add(buttonClass);
  button.textContent = label;
  button.href = href;
  button.removeAttribute("accesskey");
  return { listItem, button };
}

/** The formats of a paper end with "other", when the list has it. */
function findLastFormatLink(
  listItem: HTMLElement,
  pdfLink: HTMLAnchorElement,
): HTMLAnchorElement {
  const arxivId = pdfLink.id.replace(/^pdf-/, "");
  const formatLinks = listItem.querySelectorAll<HTMLAnchorElement>(
    'a[href^="/format/"]',
  );
  return (
    [...formatLinks].find(
      (link) => link.getAttribute("href") === `/format/${arxivId}`,
    ) ?? pdfLink
  );
}

const readPdfUrl = (link: HTMLAnchorElement): string =>
  new URL(
    link.getAttribute("href") ?? link.href,
    window.location.origin,
  ).toString();

const getViewerUrl = ({ memexOrigin }: ArxivPage, pdfUrl: string): string =>
  memexOrigin + buildSharedExternalUrlPath({ url: pdfUrl, mode: "notes" });
