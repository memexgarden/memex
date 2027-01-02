import { applyTemporaryInlineStyles } from "./temporary-inline-styles";

// YouTube can replace these elements during playback. Keep its original DOM
// (including event listeners) so hiding the toolbar restores the native page.
const mobileLayout = [
  [
    "#app",
    [
      ["position", "relative"],
      ["z-index", "3"],
    ],
  ],
  [
    "#app ytm-mobile-topbar-renderer#header-bar, #app .mobile-topbar-header-background, #app .page-container",
    [["display", "none", "important"]],
  ],
  ["ytm-app", [["padding-top", "0"]], ".sticky-player"],
  [
    ".player-container",
    [
      ["position", "relative"],
      ["top", "0", "important"],
      ["z-index", "2"],
    ],
    ".sticky-player",
  ],
] as const;

export function createMobileYoutubeChromeLayout() {
  const applied = mobileLayout.map(() => new Map<HTMLElement, () => void>());
  return {
    sync(document: Document) {
      mobileLayout.forEach(([selector, styles, condition], index) => {
        const snapshots = applied[index]!;
        const current = new Set(
          document.querySelectorAll<HTMLElement>(selector),
        );
        for (const [element, restore] of snapshots) {
          if (!current.has(element)) {
            restore();
            snapshots.delete(element);
          }
        }
        for (const element of current) {
          if (!snapshots.has(element)) {
            // A class change alone can toggle sticky mode on the same player.
            // Keep watching the node while its native styles are restored.
            let snapshot:
              ReturnType<typeof applyTemporaryInlineStyles> | undefined;
            const update = () => {
              if (
                !element.matches(selector) ||
                (condition && !element.matches(condition))
              ) {
                snapshot?.restore();
                snapshot = undefined;
              } else if (snapshot) {
                snapshot.reapply();
              } else {
                snapshot = applyTemporaryInlineStyles(element, styles);
              }
            };
            update();
            const observer = new MutationObserver(update);
            observer.observe(element, {
              attributes: true,
              attributeFilter: ["style", "class", "id"],
            });
            snapshots.set(element, () => {
              observer.disconnect();
              snapshot?.restore();
            });
          }
        }
      });
    },
    restore() {
      for (const snapshots of applied) {
        for (const restore of snapshots.values()) restore();
        snapshots.clear();
      }
    },
  };
}
