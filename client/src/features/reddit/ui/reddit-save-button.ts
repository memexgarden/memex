import { followButtonIntent } from "@/features/core/live/site-buttons/follow-button-intent";
import type {
  SiteButtonsHost,
  SitePressState,
} from "@/features/core/live/site-buttons/types";
import { ICON_EXT_PATH_REGISTRY } from "@/features/icons/utils/constants";
import { REDDIT_BUTTON_CONTAINER_CLASS } from "../utils/reddit-page-elements";
import { followButtonTooltip } from "./reddit-button-tooltip";
import { REDDIT_SAVE_BUTTON_STYLES } from "./reddit-save-button-styles";

/** The person pressed the button that Memex adds to a post. */
export interface RedditPostSaveRequest {
  source: "memex-button";
  /** As Reddit writes it: relative or absolute. */
  permalink: string;
  /** Aborts when the button leaves the page. */
  buttonGone: AbortSignal;
  /** Comes before "failed". The button then tells why. */
  showReason(message: string): void;
}

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const LOGO_SIZE = "18";
/** The paths of the icons of the app, which are React components. */
const CHECK_PATH = "M20 6 9 17l-5-5";
const SPINNER_PATH = "M21 12a9 9 0 1 1-6.219-8.56";
const SAVE_LABEL = "Save to Memex";

const LABELS: Record<SitePressState | "pristine", string> = {
  pristine: SAVE_LABEL,
  running: SAVE_LABEL,
  done: "Saved to Memex!",
  failed: "Error saving post",
};

/** After an update of the extension, nothing can read the addresses. */
export const readLogoUrls = () => {
  const { runtime } = chrome;
  return {
    light: runtime.getURL(ICON_EXT_PATH_REGISTRY.memexLogoBlack ?? ""),
    dark: runtime.getURL(ICON_EXT_PATH_REGISTRY.memexLogo ?? ""),
  };
};

function createIcon(path: string): SVGSVGElement {
  const icon = document.createElementNS(SVG_NAMESPACE, "svg");
  for (const [name, value] of Object.entries({
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  })) {
    icon.setAttribute(name, value);
  }
  const line = document.createElementNS(SVG_NAMESPACE, "path");
  line.setAttribute("d", path);
  icon.append(line);
  return icon;
}

function createSpinner(): SVGSVGElement {
  const spinner = createIcon(SPINNER_PATH);
  spinner.classList.add("spinner");
  spinner.setAttribute("role", "status");
  spinner.setAttribute("aria-label", "Loading");
  return spinner;
}

function createCheck(): SVGSVGElement {
  const check = createIcon(CHECK_PATH);
  check.setAttribute("aria-hidden", "true");
  return check;
}

function createLogo(src: string): HTMLImageElement {
  const logo = document.createElement("img");
  logo.alt = "";
  logo.setAttribute("aria-hidden", "true");
  logo.setAttribute("width", LOGO_SIZE);
  logo.setAttribute("height", LOGO_SIZE);
  logo.src = src;
  return logo;
}

/** The button of one post, in a shadow root that the styles of Reddit miss. */
export function createRedditSaveButton({
  host,
  isDark,
  logoUrls,
  permalink,
}: {
  host: Pick<SiteButtonsHost<RedditPostSaveRequest>, "prepare" | "use">;
  isDark: boolean;
  logoUrls: ReturnType<typeof readLogoUrls>;
  permalink: string;
}) {
  const removal = new AbortController();
  const { signal } = removal;
  const container = document.createElement("div");
  container.className = REDDIT_BUTTON_CONTAINER_CLASS;
  container.style.zIndex = "1";
  const button = document.createElement("button");
  button.type = "button";
  const logo = createLogo("");
  let state: SitePressState | "pristine" = "pristine";
  let reason = "";

  const readLabel = () => (state === "failed" && reason) || LABELS[state];
  const render = (): void => {
    button.setAttribute("aria-label", readLabel());
    button.disabled = state === "done";
    button.classList.toggle("running", state === "running");
    if (state === "running") button.replaceChildren(createSpinner());
    else if (state === "done") button.replaceChildren(createCheck());
    else button.replaceChildren(logo);
    if (state !== "failed") return;
    const label = document.createElement("span");
    label.textContent = "error";
    button.append(label);
  };
  const setDark = (isDark: boolean): void => {
    container.classList.toggle("dark", isDark);
    container.style.colorScheme = isDark ? "dark" : "light";
    logo.src = isDark ? logoUrls.dark : logoUrls.light;
  };

  const request: RedditPostSaveRequest = {
    source: "memex-button",
    permalink,
    buttonGone: signal,
    showReason: (message) => {
      reason = message;
    },
  };
  // Reddit opens the post at a click on its row.
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (state === "running") return;
    reason = "";
    host.use(request, (next) => {
      state = next;
      render();
    });
  });
  followButtonIntent(button, host, signal);
  followButtonTooltip(button, readLabel, signal);

  const styles = document.createElement("style");
  styles.textContent = REDDIT_SAVE_BUTTON_STYLES;
  const slot = document.createElement("div");
  slot.className = "slot";
  slot.append(button);
  container.attachShadow({ mode: "open" }).append(styles, slot);
  setDark(isDark);
  render();
  return {
    container,
    setDark,
    remove(): void {
      removal.abort();
      container.remove();
    },
  };
}
