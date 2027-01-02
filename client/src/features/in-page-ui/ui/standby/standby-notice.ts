import type { PageWakeSettings } from "../../types";

const HOST_ID = "memex-in-page-standby-host";

/** The colours of the browser, because the theme would be in each tab. */
const STYLES = `
:host { all: initial; }
div {
  position: fixed; right: 8px; bottom: 8px; z-index: 2147483000;
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  max-width: calc(100vw - 16px); box-sizing: border-box; padding: 8px 12px;
  border: 1px solid GrayText; border-radius: 8px;
  background: Canvas; color: CanvasText; font: 14px/20px system-ui, sans-serif;
}
div.top { top: 8px; bottom: auto; }
button { font: inherit; cursor: pointer; }
`;

/**
 * Tells the person why Memex does not come. Nothing is on the page before that.
 * Returns the function that takes it away.
 * It is made by hand, without the stock parts. Reviewed: RX-13
 */
export function showStandbyNotice({
  message,
  action,
  onClose,
  settings,
}: {
  message: string;
  action: { label: string; run(): void };
  onClose(): void;
  settings: PageWakeSettings | null;
}): () => void {
  document.getElementById(HOST_ID)?.remove();
  const host = document.createElement("div");
  host.id = HOST_ID;
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = STYLES;
  const notice = document.createElement("div");
  notice.setAttribute("role", "status");
  // A press would let go of the selected text, which "Try again" can need.
  notice.addEventListener("mousedown", (event) => event.preventDefault());
  notice.className = settings?.trigger?.position ?? "bottom";
  const theme = settings?.theme ?? "system";
  notice.style.colorScheme = theme === "system" ? "light dark" : theme;
  const text = document.createElement("span");
  text.textContent = message;
  const createButton = (label: string, run: () => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", () => {
      host.remove();
      run();
    });
    return button;
  };
  notice.append(
    text,
    createButton(action.label, action.run),
    createButton("Close", onClose),
  );
  shadow.append(style, notice);
  document.documentElement.append(host);
  return () => host.remove();
}
