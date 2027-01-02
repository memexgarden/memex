export type HostPageTheme = "dark" | "light" | "unknown";

/** The theme of the website, as its classes and colours show it. */
export function detectHostPageTheme(): HostPageTheme {
  const classTheme = detectPageThemeFromClasses();
  if (classTheme !== "unknown") return classTheme;

  const cssTheme = detectPageThemeFromCSS();
  if (cssTheme !== "unknown") return cssTheme;

  const bgTheme = detectPageThemeFromBackground();
  if (bgTheme !== "unknown") return bgTheme;

  return "unknown";
}

function detectPageThemeFromClasses(): HostPageTheme {
  const body = document.body;
  const html = document.documentElement;

  const themeClasses = [
    "dark",
    "dark-mode",
    "dark-theme",
    "light",
    "light-mode",
    "light-theme",
    "theme-dark",
    "theme-light",
  ];

  for (const className of themeClasses) {
    if (
      body?.classList.contains(className) ||
      html?.classList.contains(className)
    ) {
      return className.includes("dark") ? "dark" : "light";
    }
  }

  return "unknown";
}

function detectPageThemeFromCSS(): HostPageTheme {
  const root = document.documentElement;
  if (!root) return "unknown";
  const computedStyle = window.getComputedStyle(root);

  // Check for common theme variable patterns
  const bgColor =
    computedStyle.getPropertyValue("--background-color").trim() ||
    computedStyle.getPropertyValue("--bg-color").trim() ||
    computedStyle.backgroundColor;

  if (bgColor && bgColor !== "rgba(0, 0, 0, 0)") {
    return isColorDark(bgColor) ? "dark" : "light";
  }

  return "unknown";
}

function detectPageThemeFromBackground(): HostPageTheme {
  const body = document.body;
  const html = document.documentElement;

  if (!body || !html) return "unknown";

  const bodyBg = window.getComputedStyle(body).backgroundColor;
  const htmlBg = window.getComputedStyle(html).backgroundColor;

  // If body has a solid background, use that; otherwise check html
  const bgColor =
    bodyBg !== "rgba(0, 0, 0, 0)" && bodyBg !== "transparent" ? bodyBg : htmlBg;

  if (bgColor && bgColor !== "rgba(0, 0, 0, 0)" && bgColor !== "transparent") {
    return isColorDark(bgColor) ? "dark" : "light";
  }

  return "unknown";
}

function isColorDark(color: string): boolean {
  const rgbMatch = color.match(
    /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*[\d.]+)?\)/,
  );
  if (rgbMatch) {
    const [r, g, b] = rgbMatch.slice(1, 4).map(Number);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance < 0.5;
  }

  if (color.startsWith("#")) {
    const hex = color.substring(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      return luminance < 0.5;
    } else if (hex.length === 6) {
      const r = parseInt(hex.substring(0, 2), 16);
      const g = parseInt(hex.substring(2, 4), 16);
      const b = parseInt(hex.substring(4, 6), 16);
      const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      return luminance < 0.5;
    }
  }

  // Default to light for unknown formats
  return false;
}

/** Calls back when the website can have changed its theme. */
export function followHostPageTheme(
  onChange: () => void,
  signal: AbortSignal,
): void {
  const observer = new MutationObserver(onChange);
  for (const element of [document.documentElement, document.body]) {
    if (!element) continue;
    observer.observe(element, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
  }
  signal.addEventListener("abort", () => observer.disconnect(), {
    once: true,
  });
}
