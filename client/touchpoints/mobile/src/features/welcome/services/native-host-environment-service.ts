import { NATIVE_TABLET_MIN_WIDTH } from "@app/common/features/ui-environment/utils/viewport-size";
import type { KeyboardEvent, ScaledSize } from "react-native";
import type {
  NativeHostEnvironmentServiceInterface,
  NativeKeyboardFrame,
  NativeWindowDimensions,
} from "./types";

export interface NativeHostEnvironmentServiceDependencies {
  platform: "ios" | "android";
  isPad: boolean;
  isMacCatalyst: boolean;
  interfaceIdiom: string | undefined;
  nativeModule:
    | {
        isIOSAppOnMac?: boolean;
      }
    | undefined;
  dimensions: {
    get(dimension: "window" | "screen"): ScaledSize;
    addEventListener(
      type: "change",
      listener: (event: { window: ScaledSize }) => void,
    ): { remove(): void };
  };
  keyboard: {
    metrics(): NativeKeyboardFrame | null | undefined;
    addListener(
      type: "keyboardWillShow" | "keyboardWillChangeFrame" | "keyboardWillHide",
      listener: (event?: KeyboardEvent) => void,
    ): { remove(): void };
  };
}

export class NativeHostEnvironmentService implements NativeHostEnvironmentServiceInterface {
  constructor(
    private readonly deps: NativeHostEnvironmentServiceDependencies,
  ) {}

  isNativeDesktopHost(): boolean {
    return (
      this.deps.platform === "ios" &&
      (this.deps.nativeModule?.isIOSAppOnMac === true ||
        this.deps.isMacCatalyst ||
        this.deps.interfaceIdiom === "mac")
    );
  }

  isNativeTabletHost(): boolean {
    if (this.deps.platform === "ios") return this.deps.isPad;
    // Android has no name for a tablet, only its size. A phone on its side has a
    // wide window but a small screen. A tablet in a narrow split screen has a
    // large screen but only room for the phone layout.
    const screen = this.deps.dimensions.get("screen");
    return (
      Math.min(
        screen.width,
        screen.height,
        this.deps.dimensions.get("window").width,
      ) >= NATIVE_TABLET_MIN_WIDTH
    );
  }

  getWindowDimensions(): NativeWindowDimensions {
    return this.deps.dimensions.get("window");
  }

  subscribeToWindowDimensions(
    listener: (dimensions: NativeWindowDimensions) => void,
  ): () => void {
    const subscription = this.deps.dimensions.addEventListener(
      "change",
      (event) => listener(event.window),
    );
    return () => subscription.remove();
  }

  getKeyboardFrame(): NativeKeyboardFrame | null {
    return this.deps.keyboard.metrics() ?? null;
  }

  subscribeToKeyboardFrame(
    listener: (frame: NativeKeyboardFrame | null) => void,
  ): () => void {
    const { keyboard } = this.deps;
    const subscriptions = [
      keyboard.addListener("keyboardWillShow", (event) =>
        listener(event?.endCoordinates ?? null),
      ),
      keyboard.addListener("keyboardWillChangeFrame", (event) =>
        listener(event?.endCoordinates ?? null),
      ),
      keyboard.addListener("keyboardWillHide", () => listener(null)),
    ];
    return () => {
      for (const subscription of subscriptions) {
        subscription.remove();
      }
    };
  }
}
