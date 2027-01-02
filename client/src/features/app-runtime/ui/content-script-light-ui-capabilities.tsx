import { type ComponentProps, type ComponentType, lazy } from "react";
import { ConsoleLoggerService } from "@app/common/features/core/services/console-logger-service";
import {
  checkAISubscriptionSetupIfMissing,
  showAISubscriptionSetupIfMissing,
} from "@/features/ai-runtime/ui/provider-connection-required";
import { hasConnectedAIProvider } from "@/features/ai-runtime/types";
import { fullScreenOverlayRegistry } from "@/features/app-runtime/ui/full-screen-overlay-registry";
import { editorUICapabilities } from "@/features/core/live/ui/editor-ui-capabilities";
import type { ExtUICapabilities } from "@/features/core/live/ui/ui-capabilities";
import { SourceIcon } from "@/features/core/ui/components/source-icon";
import { lazySurface } from "@/features/core/ui/lazy-surface";
import {
  hslToRgb,
  parseRgb,
  rgbToHsl,
} from "@/features/core/utils/color-conversion";
import { ResolvedImage } from "@/features/image-support/ui/resolved-image";
import { useResolvedImageCandidateWithBgModules } from "@/features/image-support/ui/use-resolved-image-candidate";
import { isDirectUiSafeImageUrl } from "@/features/image-support/utils/allowed-remote-image-hosts";
import { LazyTagPicker } from "@/features/core/live/ui/lazy-tag-picker";

const HighlightingTooltip = lazy(() =>
  import("@/features/in-page-ui/ui/highlighting-tooltip").then((module) => ({
    default: module.HighlightingTooltip,
  })),
);
const YouTubeInjection = lazy(() =>
  import("@/features/in-page-ui/ui/youtube-injections").then((module) => ({
    default: module.YouTubeInjection,
  })),
);
const SaveNotification = lazySurface(
  async () =>
    (await import("@/features/in-page-ui/ui/save-notification"))
      .SaveNotification,
);
// The tag picker opens it from a tag's menu.
const AutoTaggingManagerOverlay = lazySurface(
  async () =>
    (await import("@/features/auto-tagging/ui")).AutoTaggingManagerOverlay,
);
// The two credit overlays show these. The direct import keeps the entries of
// `lazy-app-ui-modules.ts` out of this runtime.
const SelfHostedCreditPrices = lazySurface(
  async () =>
    (await import("@/features/entitlements/ui/credit-price-table"))
      .SelfHostedCreditPrices,
);
const ResultCardFrame = lazySurface(
  async () =>
    (await import("@/features/search/ui/result-cards/result-card-frame"))
      .ResultCardFrame,
);

const supportChatLogger = new ConsoleLoggerService({ minLevel: "debug" });
const loadSupportChat = () =>
  import("@/features/help/utils/open-featurebase-chat");

type LightUICapabilities = Pick<
  ExtUICapabilities,
  | "aiRuntime"
  | "autoTagging"
  | "browserDeviceInfo"
  | "editor"
  | "icons"
  | "imageSupport"
  | "supportChat"
> & {
  annotations: Pick<ExtUICapabilities["annotations"], "colorUtils">;
  entitlements: Pick<
    ExtUICapabilities["entitlements"],
    "SelfHostedCreditPrices"
  >;
  inPageUi: Omit<ExtUICapabilities["inPageUi"], "Sidebar">;
  search: {
    ResultCardFrame: ComponentType<
      ComponentProps<ExtUICapabilities["search"]["ResultCardFrame"]>
    >;
  };
};

/**
 * The app UI that the extension renders on a page before the sidebar opens:
 * the tooltip, the site tools, the messages and the in-page overlays. The
 * search, the dashboard, the agent chat and the account menu show only in the
 * sidebar, which brings the full capabilities (`createAppUICapabilities`).
 */
export function createContentScriptLightUICapabilities(): ExtUICapabilities {
  const capabilities: LightUICapabilities = {
    editor: editorUICapabilities,
    browserDeviceInfo: editorUICapabilities.browserDeviceInfo,
    icons: { SourceIcon },
    imageSupport: {
      ResolvedImage,
      useResolvedImageCandidateWithBgModules,
      isDirectUiSafeImageUrl,
    },
    inPageUi: {
      HighlightingTooltip,
      YouTubeInjection,
      fullScreenOverlayRegistry,
      TagPicker: LazyTagPicker,
      SaveNotification,
    },
    autoTagging: { ManagerOverlay: AutoTaggingManagerOverlay },
    entitlements: { SelfHostedCreditPrices },
    search: { ResultCardFrame },
    supportChat: {
      openSupportChat: async (params) =>
        (await loadSupportChat()).openFeaturebaseSupportChat(
          supportChatLogger,
          params,
        ),
      toggleSupportChat: async (params) =>
        (await loadSupportChat()).toggleFeaturebaseSupportChat(
          supportChatLogger,
          params,
        ),
    },
    annotations: { colorUtils: { hslToRgb, parseRgb, rgbToHsl } },
    aiRuntime: {
      hasConnectedAIProvider,
      checkAISubscriptionSetupIfMissing,
      showAISubscriptionSetupIfMissing,
    },
  };
  return capabilities as ExtUICapabilities;
}
