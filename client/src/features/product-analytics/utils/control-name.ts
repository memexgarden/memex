import { toSafePath, toSafeWord } from "./safe-values";

const CONTROL_SELECTOR =
  "[data-analytics], [data-testid], button, a, input, textarea, select, summary, label, [role]";

/**
 * Labels that Memex writes on its own controls. A click is only named after
 * its label when the label is one of these, because a button can also show a
 * saved title, a tag or a person. Leave out single names that are likely tags.
 */
const KNOWN_LABELS = new Set([
  "Add credits",
  "Add extension",
  "Add to Chrome",
  "Ask AI",
  "Cancel",
  "Close",
  "Close settings",
  "Continue",
  "Continue with Apple",
  "Continue with ChatGPT",
  "Continue with Claude",
  "Continue with GitHub",
  "Continue with Google",
  "Continue with Grok",
  "Continue with X",
  "Continue without extension",
  "Copy",
  "Delete",
  "Delete account",
  "Download for Android",
  "Download for iOS",
  "Download Obsidian plugin",
  "Edit",
  "Finish",
  "Get started",
  "How it works",
  "Import URLs",
  "Install browser extension",
  "Install Chrome extension",
  "Install extension",
  "Install the extension",
  "Login with X",
  "Manage",
  "More options",
  "Next",
  "Open account menu",
  "Previous",
  "Pricing",
  "Remove",
  "Resume onboarding",
  "Retry",
  "Save",
  "Save note",
  "Search",
  "See pricing",
  "Settings",
  "Show more",
  "Show notes",
  "Show transcript",
  "Sign in",
  "Sign out",
  "Sign up",
  "Sign up for Memex",
  "Sign up with Apple",
  "Sign up with GitHub",
  "Sign up with Google",
  "Sign up with X",
  "Skip",
  "Start interactive onboarding",
  "Summarize",
  "Try again",
  "View on GitHub",
]);

const KNOWN_SITES: Record<string, string> = {
  "chromewebstore.google.com": "link: Chrome Web Store",
  "apps.apple.com": "link: App Store",
  "play.google.com": "link: Google Play",
  "github.com": "link: GitHub",
};

function getLinkName(link: HTMLAnchorElement): string {
  if (!URL.canParse(link.href)) return "";
  const { origin, hostname, pathname } = new URL(link.href);
  if (origin === link.ownerDocument.location.origin)
    return `link: ${toSafePath(pathname)}`;
  return KNOWN_SITES[hostname] ?? "link: other site";
}

/** What was clicked, in words that Memex wrote. Never a title, a text or an address of a saved item. */
export function getControlName(target: EventTarget | null): string {
  const element = target instanceof Element ? target : null;
  if (!element) return "other";
  if (element.closest("[data-recording-block]")) return "content";
  const control = element.closest(CONTROL_SELECTOR);
  if (!control) return "background";
  const given = control.getAttribute("data-analytics");
  if (given) return toSafeWord(given) || "other";
  for (const label of [
    control.getAttribute("aria-label"),
    control.textContent,
  ]) {
    const text = label?.trim() ?? "";
    if (KNOWN_LABELS.has(text)) return text;
  }
  const testId = control.getAttribute("data-testid") ?? "";
  if (/^[a-z]+(?:-[a-z]+)*$/.test(testId) && testId.length <= 60) return testId;
  if (control instanceof HTMLAnchorElement)
    return getLinkName(control) || "link";
  return `unnamed ${control.tagName.toLowerCase()}`;
}
