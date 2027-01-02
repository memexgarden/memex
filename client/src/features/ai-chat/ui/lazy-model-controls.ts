import { lazySurface } from "@/features/core/ui/lazy-surface";

/** The model picker. It opens from the model button, which preloads it. */
export const AIChatModelSelectorDropdown = lazySurface(
  async () => (await import("./model-controls")).AIChatModelSelectorDropdown,
);

/** The OpenRouter key dialog. It loads when it first opens. */
export const AIChatModelPickerOverlay = lazySurface(
  async () => (await import("./model-picker-overlay")).AIChatModelPickerOverlay,
);
