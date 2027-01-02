export function applyTemporaryInlineStyles(
  element: HTMLElement,
  declarations: ReadonlyArray<
    readonly [property: string, value: string, priority?: string]
  >,
) {
  const { style } = element;
  const snapshots = declarations.map(([property, value, priority]) => {
    const previousValue = style.getPropertyValue(property);
    const previousPriority = style.getPropertyPriority(property);
    style.setProperty(property, value, priority);
    return {
      property,
      previousValue,
      previousPriority,
      appliedValue: style.getPropertyValue(property),
      appliedPriority: style.getPropertyPriority(property),
    };
  });
  return {
    element,
    reapply: () => {
      for (const snapshot of snapshots) {
        const { property, appliedValue, appliedPriority } = snapshot;
        const value = style.getPropertyValue(property);
        const priority = style.getPropertyPriority(property);
        if (value === appliedValue && priority === appliedPriority) continue;
        // Restore the latest layout requested by the host when we leave.
        snapshot.previousValue = value;
        snapshot.previousPriority = priority;
        style.setProperty(property, appliedValue, appliedPriority);
      }
    },
    restore: () => {
      for (const snapshot of snapshots) {
        const { property, previousValue, previousPriority } = snapshot;
        if (
          style.getPropertyValue(property) === snapshot.appliedValue &&
          style.getPropertyPriority(property) === snapshot.appliedPriority
        ) {
          style.setProperty(property, previousValue, previousPriority);
        }
      }
    },
  };
}
