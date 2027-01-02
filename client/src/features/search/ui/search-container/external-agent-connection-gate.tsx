import { useOverlay } from "@/features/core/ui/components/overlay";
import { Dialog, DialogPopup } from "@/features/core/ui/coss/dialog";
import type {
  AgentPluginId,
  AgentPluginLaunchContext,
} from "@/features/external-agent-handoff/types";
import { useUICapabilities } from "@/features/core/live/ui/ui-capabilities";
import type { SearchResultsCore } from "./search-results-core-types";
import { MobileBottomSheetPortal } from "@/features/mobile-bottom-sheet/ui/lazy";

const ExternalAgentConnectionGate = (props: {
  isMobilePhone: boolean;
  shadowRoot?: ShadowRoot | null;
  initialAgentPlugin?: AgentPluginId;
  initialAgentConnectionEstablished: boolean;
  onConnected: (
    agentPlugin: AgentPluginId,
    launchContext?: AgentPluginLaunchContext,
  ) => void;
  onUseOpenRouter?: () => void;
  onClose: () => void;
}) => {
  const { AgentPluginSetup } = useUICapabilities().externalAgents;
  const searchOverlay12 = useOverlay({
    kind: "dialog",
    deferClose: true,
    isOpen: !props.isMobilePhone,
    onClose: props.onClose,
    portalContainer: props.shadowRoot ?? undefined,
    documentSurface: props.shadowRoot ? "injected" : "owned",
  });
  if (props.isMobilePhone && typeof document !== "undefined") {
    return (
      <MobileBottomSheetPortal
        portalContainer={props.shadowRoot ?? document.body}
        documentSurface={props.shadowRoot ? "injected" : "owned"}
        ariaLabel="Connect an AI agent"
        contentVariant="content"
        bodyPadding="none"
        onClose={props.onClose}
      >
        <AgentPluginSetup
          source="dashboard-ask"
          initialTitle="Connect your AI to use Ask"
          initialSubtitle="Connect Memex to your AI so it can answer from your library."
          initialAgentPlugin={props.initialAgentPlugin}
          initialAgentConnectionEstablished={
            props.initialAgentConnectionEstablished
          }
          useExternalAppSetupForGrok
          isMobile
          onUseOpenRouter={props.onUseOpenRouter}
          onConnected={props.onConnected}
          onClose={props.onClose}
        />
      </MobileBottomSheetPortal>
    );
  }
  return (
    <Dialog {...searchOverlay12.rootProps} {...searchOverlay12.modalProps}>
      <DialogPopup
        {...searchOverlay12.popupProps}
        {...searchOverlay12.focusProps}
        portalProps={searchOverlay12.portalProps}
        aria-label="Connect an AI agent"
        showCloseButton={false}
      >
        <AgentPluginSetup
          source="dashboard-ask"
          initialTitle="Connect your AI to use Ask"
          initialSubtitle="Connect Memex to your AI so it can answer from your library."
          initialAgentPlugin={props.initialAgentPlugin}
          initialAgentConnectionEstablished={
            props.initialAgentConnectionEstablished
          }
          useExternalAppSetupForGrok
          onUseOpenRouter={props.onUseOpenRouter}
          onConnected={props.onConnected}
          onClose={props.onClose}
        />
      </DialogPopup>
    </Dialog>
  );
};

/** Asks which AI takes the request of the results, while that request waits. */
export const SearchExternalAgentGate = ({
  logic,
  state,
  isMobilePhone,
  shadowRoot,
}: Pick<SearchResultsCore, "logic" | "state"> & {
  isMobilePhone: boolean;
  shadowRoot?: ShadowRoot | null;
}) =>
  state.isExternalAgentConnectionGateOpen ? (
    <ExternalAgentConnectionGate
      isMobilePhone={isMobilePhone}
      shadowRoot={shadowRoot}
      initialAgentPlugin={
        state.externalAgentConnectionGateProvider ?? undefined
      }
      initialAgentConnectionEstablished={
        state.isExternalAgentConnectionGateSubscriptionConnected
      }
      onUseOpenRouter={
        state.isOpenRouterOfferedInAgentSetup
          ? logic.continueRequestWithOpenRouter
          : undefined
      }
      onConnected={logic.resumeExternalAgentRequest}
      onClose={logic.closeExternalAgentConnectionGate}
    />
  ) : null;
