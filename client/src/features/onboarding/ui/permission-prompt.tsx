import { Alert, AlertDescription } from "@/features/core/ui/coss/alert";
import { Button } from "@/features/core/ui/coss/button";
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardPanel,
  CardTitle,
} from "@/features/core/ui/coss/card";
import { Spinner } from "@/features/core/ui/coss/spinner";
import { useUIContext } from "@/features/core/live/ui/context-provider";
import { useLogic } from "@/features/core/logic/use-logic";
import type { PermissionReason } from "@/features/web-extension-api/logic/types";
import type { ExtensionPermissionPromptServiceInterface } from "../services/types";
import { PermissionPromptLogic } from "./permission-prompt-logic";

const PERMISSION_COPY: Record<
  PermissionReason,
  { title: string; text: string }
> = {
  "auto-update": {
    title: "Enable Automatic Re-injection",
    text: "To enable automatic re-injection of Memex after updates, we need permission to access websites.",
  },
  "video-transcription": {
    title: "Enable Video Transcription",
    text: "To extract audio from videos for transcription, Memex needs permission to access websites.",
  },
};

/** The popup that asks Chrome for access to websites. */
export function PermissionPrompt({
  reason,
  permissionPrompt,
}: {
  reason: PermissionReason;
  permissionPrompt: ExtensionPermissionPromptServiceInterface;
}) {
  const { bgModules, services } = useUIContext();
  const { logic, state } = useLogic({
    LogicClass: PermissionPromptLogic,
    deps: {
      bgModules,
      services: { logger: services.logger, permissionPrompt },
    },
  });
  const { title, text } = PERMISSION_COPY[reason];
  const isWaitingForClick =
    !state.isGranted &&
    (state.grantState === "success" || state.grantState === "error");

  return (
    <main
      aria-busy={!isWaitingForClick}
      className="flex min-h-screen items-center justify-center bg-background p-4 text-foreground"
    >
      {isWaitingForClick ? (
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle render={<h1 />}>{title}</CardTitle>
            <CardDescription>{text}</CardDescription>
          </CardHeader>
          {state.grantError ? (
            <CardPanel>
              <Alert variant="error">
                <AlertDescription>{state.grantError}</AlertDescription>
              </Alert>
            </CardPanel>
          ) : null}
          <CardFooter className="justify-end">
            <div className="flex gap-2">
              <Button onClick={logic.cancel} variant="outline">
                Cancel
              </Button>
              <Button onClick={() => void logic.grantPermission()}>
                Grant Permission
              </Button>
            </div>
          </CardFooter>
        </Card>
      ) : (
        <Spinner className="size-5" />
      )}
    </main>
  );
}
