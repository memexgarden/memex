import { followButtonIntent } from "@/features/core/live/site-buttons/follow-button-intent";
import { showPressWait } from "@/features/core/live/site-buttons/show-press-wait";
import type {
  SiteButtons,
  SiteButtonsPage,
} from "@/features/core/live/site-buttons/types";
import { ICON_EXT_PATH_REGISTRY } from "@/features/icons/utils/constants";
import {
  placeNextTo,
  replacePreviewPlayIcon,
  setIconSize,
} from "../utils/preview-play-button";
import {
  INJECTED_ATTRIBUTE,
  removeOutdatedButtons,
  SummaryButtonCleanup,
} from "../utils/summary-button-cleanup";
import {
  findVideoForButton,
  getPlayButtonsFromNode,
  hasExistingSummaryButton,
  PREVIEW_PLAY_BUTTON_SELECTOR,
  SUMMARY_BUTTON_CLASS,
  VIDEO_CONTROL_BUTTON_SELECTOR,
} from "../utils/summary-button-search";
import { resolveTweetUrlForButton } from "../utils/tweet-status-url";

/** What the page showed at the last press on this button. */
export interface XVideoRequest {
  button: HTMLButtonElement;
  isShiftPress: boolean;
  video: HTMLVideoElement | null;
  startTime: number | null;
  article: Element | null;
  /** Null when the page did not tell the address of the post. */
  tweetUrl: string | null;
}

interface XVideoPage extends SiteButtonsPage<XVideoRequest> {
  injected: SummaryButtonCleanup;
  logoUrl: string;
}

const SUMMARY_BUTTON_LABEL = "Memex video actions";

let previewPlayAnchorCount = 0;

/** The button of Memex next to the play button of each video. */
export const xVideoButtons: SiteButtons<XVideoRequest> = {
  id: "xVideo",
  mount(buttonsPage) {
    const { document, signal } = buttonsPage;
    const page: XVideoPage = {
      ...buttonsPage,
      injected: new SummaryButtonCleanup(),
      // After an update of the extension, nothing can read the address.
      logoUrl: chrome.runtime.getURL(
        ICON_EXT_PATH_REGISTRY.memexLogoSolid ?? "",
      ),
    };
    removeOutdatedButtons(document);
    if (document.body) {
      followPlayButtons(page, document.body);
      return;
    }
    document.addEventListener(
      "DOMContentLoaded",
      () => followPlayButtons(page, document.body),
      { once: true, signal },
    );
  },
};

function followPlayButtons(page: XVideoPage, body: HTMLElement): void {
  const { document, injected, signal } = page;
  addButtonsIn(page, document);
  // It looks only at what the page changed, before the browser paints it.
  const observer = new MutationObserver((mutations) => {
    for (const { addedNodes, target, type } of mutations) {
      if (type === "attributes") {
        if (target instanceof HTMLButtonElement) addButton(page, target);
        continue;
      }
      for (const node of addedNodes) addButtonsIn(page, node);
    }
  });
  observer.observe(body, {
    attributes: true,
    attributeFilter: ["aria-label"],
    childList: true,
    subtree: true,
  });
  // The abort disconnects at once, before later changes of the page.
  signal.addEventListener(
    "abort",
    () => {
      observer.disconnect();
      injected.remove(document);
    },
    { once: true },
  );
}

function addButtonsIn(page: XVideoPage, root: Node): void {
  for (const button of getPlayButtonsFromNode(page.document, root)) {
    addButton(page, button);
  }
}

function addButton(page: XVideoPage, playButton: HTMLButtonElement): void {
  if (!playButton.matches(VIDEO_CONTROL_BUTTON_SELECTOR)) return;
  if (!hasExistingSummaryButton(playButton)) {
    playButton.insertAdjacentElement(
      "afterend",
      createButton(page, playButton),
    );
  }
  playButton.setAttribute(INJECTED_ATTRIBUTE, "true");
}

function createButton(
  page: XVideoPage,
  playButton: HTMLButtonElement,
): HTMLButtonElement {
  const { document, host, injected, signal } = page;
  const button = playButton.cloneNode(true) as HTMLButtonElement;
  injected.track(playButton, button);
  button.type = "button";
  button.classList.add(SUMMARY_BUTTON_CLASS);
  button.setAttribute("aria-label", SUMMARY_BUTTON_LABEL);
  button.title = SUMMARY_BUTTON_LABEL;
  button.removeAttribute("id");
  button.removeAttribute("data-testid");
  button.removeAttribute(INJECTED_ATTRIBUTE);
  button.style.backgroundColor = "transparent";

  const icon = createIcon(page);
  const sourceIcon = button.querySelector("svg");
  if (sourceIcon && playButton.matches(PREVIEW_PLAY_BUTTON_SELECTOR)) {
    replacePreviewPlayIcon(document, button, sourceIcon, icon);
    placeNextTo(playButton, button, () => ++previewPlayAnchorCount);
  } else if (sourceIcon) {
    sourceIcon.replaceWith(icon);
  } else {
    button.replaceChildren(icon);
  }

  // One object for all presses: those from before the app open one menu.
  const request: XVideoRequest = {
    button,
    isShiftPress: false,
    video: null,
    startTime: null,
    article: null,
    tweetUrl: null,
  };
  const showWait = showPressWait(button);
  button.addEventListener(
    "click",
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      readPress(request, event);
      host.use(request, showWait);
    },
    { signal },
  );
  button.addEventListener(
    "mouseenter",
    () => {
      button.style.backgroundColor =
        getComputedStyle(button).getPropertyValue("--accent");
    },
    { signal },
  );
  button.addEventListener(
    "mouseleave",
    () => {
      button.style.backgroundColor = "transparent";
    },
    { signal },
  );
  followButtonIntent(button, host, signal);
  return button;
}

function createIcon({ document, logoUrl }: XVideoPage): HTMLImageElement {
  const icon = document.createElement("img");
  icon.alt = "";
  icon.src = logoUrl;
  setIconSize(icon, 18);
  icon.style.display = "block";
  icon.style.filter = "brightness(0) invert(1)";
  icon.style.objectFit = "contain";
  return icon;
}

function readPress(request: XVideoRequest, { shiftKey }: MouseEvent): void {
  const { button } = request;
  const video = findVideoForButton(button);
  const currentTime = video?.currentTime;
  const article = button.closest("article");
  Object.assign(request, {
    isShiftPress: shiftKey,
    video,
    startTime:
      currentTime != null && Number.isFinite(currentTime) ? currentTime : null,
    article,
    tweetUrl: article && resolveTweetUrlForButton({ article, button }),
  } satisfies Omit<XVideoRequest, "button">);
}
