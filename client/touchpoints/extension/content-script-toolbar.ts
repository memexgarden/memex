import {
  StandbyToolbar,
  type StandbyToolbarLook,
  type StandbyToolbarPress,
} from "@/features/in-page-ui/ui/standby/standby-toolbar";

// Loaded by content-script.js when somebody starts to select text. The in-page
// UI shares its code, so the browser loads that only once.
export function createStandbyToolbar(
  look: StandbyToolbarLook,
  onPress: (press: StandbyToolbarPress) => void,
): StandbyToolbar {
  return new StandbyToolbar(document, look, onPress);
}
