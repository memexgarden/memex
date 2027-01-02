import { lazyTagPicker } from "./lazy-ui-modules";
import { lazySurface } from "@/features/core/ui/lazy-surface";

/**
 * The tag picker shows only after "Add tag" or in the filters, so its code
 * loads apart. A `React.lazy` part would show up to 300 ms late, also with
 * its code loaded.
 */
export const LazyTagPicker = lazySurface(
  async () => (await lazyTagPicker.load()).TagPicker,
);
