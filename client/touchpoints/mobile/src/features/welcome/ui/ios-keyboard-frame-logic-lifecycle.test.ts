import { expect, it, onTestFinished } from "vitest";
import type { KeyboardEvent } from "react-native";
import { NativeHostEnvironmentService } from "../services/native-host-environment-service";
import type { NativeKeyboardFrame } from "../services/types";
import { IosKeyboardFrameLogic } from "./ios-keyboard-frame-logic";

/** The keyboard as React Native reports it. */
class FakeKeyboard {
  shown: NativeKeyboardFrame | undefined;
  private readonly listeners = new Set<{
    type: string;
    listener: (event?: KeyboardEvent) => void;
  }>();

  metrics = () => this.shown;

  addListener = (type: string, listener: (event?: KeyboardEvent) => void) => {
    const entry = { type, listener };
    this.listeners.add(entry);
    return { remove: () => void this.listeners.delete(entry) };
  };

  emit(type: string, endCoordinates: NativeKeyboardFrame) {
    this.shown = type === "keyboardWillHide" ? undefined : endCoordinates;
    for (const entry of this.listeners) {
      if (entry.type === type) entry.listener({ endCoordinates } as never);
    }
  }
}

const docked = { screenY: 538, height: 336 };
const emoji = { screenY: 494, height: 380 };
const offScreen = { screenY: 874, height: 336 };

function setup(params: { enabled: boolean; shown?: NativeKeyboardFrame }) {
  const keyboard = new FakeKeyboard();
  keyboard.shown = params.shown;
  const logic = new IosKeyboardFrameLogic({
    enabled: params.enabled,
    nativeHostEnvironment: new NativeHostEnvironmentService({
      platform: "ios",
      isPad: false,
      isMacCatalyst: false,
      interfaceIdiom: undefined,
      nativeModule: undefined,
      dimensions: {
        get: () => ({ width: 402, height: 874, scale: 3, fontScale: 1 }),
        addEventListener: () => ({ remove: () => undefined }),
      },
      keyboard,
    }),
  });
  onTestFinished(() => logic.cleanup());
  return { keyboard, logic };
}

it("starts from a keyboard that is already open and follows it", async () => {
  const { keyboard, logic } = setup({ enabled: true, shown: docked });
  expect(logic.state.keyboardFrame).toEqual(docked);

  await logic.initialize();
  keyboard.emit("keyboardWillChangeFrame", emoji);
  expect(logic.state.keyboardFrame).toEqual(emoji);
  keyboard.emit("keyboardWillHide", offScreen);
  expect(logic.state.keyboardFrame).toBeNull();
  keyboard.emit("keyboardWillShow", docked);
  expect(logic.state.keyboardFrame).toEqual(docked);

  await logic.cleanup();
  keyboard.emit("keyboardWillChangeFrame", emoji);
  expect(logic.state.keyboardFrame).toEqual(docked);
});

it("ignores the keyboard while it is off", async () => {
  const { keyboard, logic } = setup({ enabled: false, shown: docked });
  await logic.initialize();
  keyboard.emit("keyboardWillShow", docked);
  expect(logic.state.keyboardFrame).toBeNull();
});
