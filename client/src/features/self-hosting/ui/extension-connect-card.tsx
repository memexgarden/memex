import type { ComponentType, ReactNode } from "react";
import { Alert, AlertDescription } from "@/features/core/ui/coss/alert";
import { Button } from "@/features/core/ui/coss/button";
import { useLogic } from "@/features/core/logic/use-logic";
import { useUIContext } from "@/features/core/live/ui/context-provider";
import type { OptionsContextType } from "@/features/core/live/options-script/types";
import { ExtensionConnectCardLogic } from "./extension-connect-card-logic";

function focusIfLost(button: HTMLButtonElement | null) {
  if (
    button &&
    button.ownerDocument.activeElement === button.ownerDocument.body
  ) {
    button.focus();
  }
}

export function ExtensionConnectCard(props: {
  auth: OptionsContextType["bgModules"]["auth"];
  AuthPanel: ComponentType<{
    icon: null;
    logoSrc?: string;
    title: string;
    description: string | null;
    children: ReactNode;
  }>;
  email: string | null;
  initialError: string | null;
  onContinue: () => void;
  onSignedOut: () => void;
}) {
  const { AuthPanel } = props;
  const { services, bgModules, globalLogic } = useUIContext();
  const { logic, state } = useLogic({
    LogicClass: ExtensionConnectCardLogic,
    deps: {
      auth: props.auth,
      bgModules,
      extensionPairing: services.extensionPairing,
      globalLogic,
    },
    inputs: {
      initialError: props.initialError,
      onConnected: props.onContinue,
      onSignedOut: props.onSignedOut,
    },
  });
  const isConnecting = state.connectState === "running";
  const isSigningOut = state.signOutState === "running";
  const error = state.connectError ?? state.signOutError;

  return (
    <div className="relative flex min-h-dvh w-full items-center justify-center p-4">
      <AuthPanel
        icon={null}
        logoSrc={services.icons.getIconURL("memexLogo")}
        title="Connect browser extension"
        description={
          props.email
            ? `Use ${state.serverHost} as ${props.email} in the extension.`
            : `Use ${state.serverHost} in the extension.`
        }
      >
        {error && (
          <Alert role="alert" aria-live="polite" variant="error">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {isConnecting && (
          <Alert role="status" aria-live="polite">
            <AlertDescription>
              Connecting the extension. If it opens a window, accept the request
              there.
            </AlertDescription>
          </Alert>
        )}
        {state.isDenied && (
          <Alert role="status" aria-live="polite" variant="warning">
            <AlertDescription>
              The request was denied in the extension, so it keeps its server.
            </AlertDescription>
          </Alert>
        )}
        <Button
          ref={
            !isConnecting && (state.connectError || state.isDenied)
              ? focusIfLost
              : undefined
          }
          onClick={() => void logic.connect()}
          loading={isConnecting}
          disabled={isSigningOut}
          className="w-full"
        >
          {state.connectError ? "Try again" : "Connect extension"}
        </Button>
        <div className="flex flex-col gap-2">
          <Button
            onClick={props.onContinue}
            disabled={isSigningOut || isConnecting}
            variant="outline"
            className="w-full"
          >
            Continue without connecting
          </Button>
          <Button
            onClick={() => void logic.signOutForOtherAccount()}
            loading={isSigningOut}
            disabled={isConnecting}
            variant="ghost"
            className="w-full"
          >
            Use another account
          </Button>
        </div>
      </AuthPanel>
    </div>
  );
}
