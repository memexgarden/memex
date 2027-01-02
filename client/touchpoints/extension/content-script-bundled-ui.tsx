import { lazy } from "react";
import { getUntracked } from "proxy-compare";
import { Logic } from "@app/common/features/core/logic/logic";
import { createContentScriptLightUICapabilities } from "@/features/app-runtime/ui/content-script-light-ui-capabilities";
import { getUIFrontendRuntime } from "@/features/core/live/ui/frontend-app-runtime";
import { UIFrontendAppProvider } from "@/features/core/live/ui/frontend-app-runtime";
import type { ExtUICapabilities } from "@/features/core/live/ui/ui-capabilities";
import { useLogic } from "@/features/core/logic/use-logic";
import { LazySidebarShell } from "@/features/in-page-ui/ui/lazy-sidebar-shell";
import { InPageUiRoot } from "@/features/in-page-ui/ui/root";
import { mountComponent } from "@/features/in-page-ui/ui/shadow-dom-mount";
import { isLinkedInHost } from "@/features/linkedin/utils/content-script-host";
import type {
  ContentScriptUiMountContext,
  MountedInPageUi,
} from "./content-script-ui-types";

const LinkedInPostTagPickerBridge = lazy(async () => ({
  default: (await import("@/features/linkedin/ui/post-tag-picker-bridge"))
    .LinkedInPostTagPickerBridge,
}));

type InitialCapabilities = { uiCapabilities: ExtUICapabilities };

/** Holds the capabilities of the page: the light ones until the sidebar loads. */
class BundledInPageUiLogic extends Logic<
  { initialInputs: InitialCapabilities },
  InitialCapabilities
> {
  constructor(deps: { initialInputs: InitialCapabilities }) {
    super({
      deps,
      initialState: { uiCapabilities: deps.initialInputs.uiCapabilities },
    });
  }

  upgradeCapabilities = (uiCapabilities: ExtUICapabilities): void =>
    this.setState({ uiCapabilities });
}

function BundledInPageUiRoot({
  context,
  initialCapabilities,
}: {
  context: ContentScriptUiMountContext;
  initialCapabilities: ExtUICapabilities;
}) {
  const { logic, state } = useLogic({
    LogicClass: BundledInPageUiLogic,
    deps: {},
    initialInputs: { uiCapabilities: initialCapabilities },
  });

  return (
    <InPageUiRoot
      events={context.events}
      globalLogic={context.globalLogic}
      bgModules={context.bgModules}
      services={context.services}
      // The tracked state would give each component as a proxy.
      uiCapabilities={
        getUntracked(state.uiCapabilities) ?? state.uiCapabilities
      }
      shadowRoot={context.shadowRoot}
      renderLinkedInPostTagPickerBridge={
        isLinkedInHost(window.location)
          ? LinkedInPostTagPickerBridge
          : undefined
      }
      SidebarComponent={LazySidebarShell}
      onFullCapabilitiesLoaded={logic.upgradeCapabilities}
      onSidebarReady={context.onSidebarReady}
      onToolbarReady={context.onToolbarReady}
      onToolbarShown={context.onToolbarShown}
      standbyTrigger={context.standbyTrigger}
      siteButtons={context.siteButtons}
      showsSiteParts={context.showsSiteParts}
      openSaveTagPicker={context.openSaveTagPicker}
      onErrorListenerReady={
        // The small app told it already: a message can wait for this UI.
        context.showsSiteParts === false
          ? undefined
          : context.services.xVideoSummary?.onErrorListenerReady
      }
    />
  );
}

export function mountBundledInPageUi(
  context: ContentScriptUiMountContext,
): MountedInPageUi {
  const uiCapabilities =
    context.uiCapabilities ?? createContentScriptLightUICapabilities();
  context.globalLogic.setUiCapabilities(uiCapabilities);
  const root = mountComponent(
    context.mount,
    <UIFrontendAppProvider context={context}>
      <BundledInPageUiRoot
        context={context}
        initialCapabilities={uiCapabilities}
      />
    </UIFrontendAppProvider>,
    getUIFrontendRuntime(context).app,
  );

  return {
    dispose: () => {
      root.unmount();
    },
  };
}
