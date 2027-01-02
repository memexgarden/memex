import {
  MemexEditorContext,
  MemexReferenceEmbedModeContext,
} from "@/features/editor/ui/contexts";
import { LazyTagPicker } from "./lazy-tag-picker";
import {
  getBrowserDeviceInfoSnapshot,
  getDefaultBrowserDeviceInfo,
  subscribeToBrowserDeviceInfo,
} from "@/features/core/utils/device-info";
import { resolveSelectorHighlightColorValue } from "@/features/core/utils/annotation-colors/highlight-colors";
import type { ExtUICapabilities } from "./ui-capabilities";

export const editorUICapabilities: ExtUICapabilities["editor"] = {
  MemexEditorContext,
  MemexReferenceEmbedModeContext,
  TagPicker: LazyTagPicker,
  browserDeviceInfo: {
    subscribe: subscribeToBrowserDeviceInfo,
    getSnapshot: getBrowserDeviceInfoSnapshot,
    getServerSnapshot: getDefaultBrowserDeviceInfo,
  },
  resolveSelectorHighlightColorValue,
};
