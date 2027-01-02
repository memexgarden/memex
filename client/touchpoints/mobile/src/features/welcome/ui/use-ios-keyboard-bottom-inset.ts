import { useNativeLogic } from "~/features/core/logic/use-native-logic";
import type {
  NativeHostEnvironmentServiceInterface,
  NativeKeyboardFrame,
} from "../services/types";
import { IosKeyboardFrameLogic } from "./ios-keyboard-frame-logic";

/**
 * Maximum gap between the bottom of the keyboard frame and the bottom of the
 * window before we treat the keyboard as floating/undocked (e.g. iPad) and
 * avoid shrinking the WebView underneath it.
 */
const MAX_DOCKED_KEYBOARD_BOTTOM_GAP_PT = 16;

/**
 * Computes how many points of the bottom of the app window are overlapped by a
 * docked iOS keyboard. `RCTKeyboardObserver` converts `endCoordinates` into
 * the key `UIWindow`'s coordinate space, so `windowHeight - screenY` matches
 * the exact overlap regardless of top safe-area insets.
 */
export function computeIosKeyboardBottomInset(params: {
  windowHeight: number;
  endCoordinates?: NativeKeyboardFrame | null;
}): number {
  const { windowHeight, endCoordinates } = params;
  if (!endCoordinates || !Number.isFinite(windowHeight) || windowHeight <= 0) {
    return 0;
  }
  const { screenY, height } = endCoordinates;
  if (
    !Number.isFinite(screenY) ||
    !Number.isFinite(height) ||
    height <= 0 ||
    screenY <= 0 ||
    screenY >= windowHeight
  ) {
    return 0;
  }
  if (windowHeight - (screenY + height) > MAX_DOCKED_KEYBOARD_BOTTOM_GAP_PT) {
    return 0;
  }
  return Math.min(
    Math.round(height),
    Math.max(0, Math.round(windowHeight - screenY)),
  );
}

export function useIosKeyboardBottomInset(params: {
  nativeHostEnvironment: NativeHostEnvironmentServiceInterface;
  enabled: boolean;
  windowHeight: number;
}): number {
  const { nativeHostEnvironment, enabled, windowHeight } = params;
  // `enabled` is a dep: each switch starts over, because the keyboard can move
  // unseen while the hook is off.
  const { state } = useNativeLogic({
    LogicClass: IosKeyboardFrameLogic,
    deps: { nativeHostEnvironment, enabled },
  });
  return computeIosKeyboardBottomInset({
    windowHeight,
    endCoordinates: state.keyboardFrame,
  });
}
