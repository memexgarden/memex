import { CircleAlertIcon } from "@/features/icons/ui";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/features/core/ui/coss/alert";
import { Badge } from "@/features/core/ui/coss/badge";
import { Button } from "@/features/core/ui/coss/button";
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardPanel,
  CardTitle,
} from "@/features/core/ui/coss/card";
import { Separator } from "@/features/core/ui/coss/separator";
import { Spinner } from "@/features/core/ui/coss/spinner";
import { useUIContext } from "@/features/core/live/ui/context-provider";
import { useLogic } from "@/features/core/logic/use-logic";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import type {
  MemexBackendProfile,
  MemexPendingConnectRequestSummary,
} from "../utils/profiles";
import type { ExtensionConnectPromptServiceInterface } from "../services/types";
import { ExtensionConnectPromptLogic } from "./extension-connect-prompt-logic";

/** The popup in which the user accepts or denies servers that ask to connect. */
export function ExtensionConnectPrompt({
  connectPrompt,
}: {
  connectPrompt: ExtensionConnectPromptServiceInterface;
}) {
  const { bgModules, services } = useUIContext();
  const { logic, state } = useLogic({
    LogicClass: ExtensionConnectPromptLogic,
    deps: { bgModules, services: { logger: services.logger, connectPrompt } },
  });
  const saves = useLogicState(logic.plugins.saves);
  const requests = logic.getShownRequests(state, saves);
  const servers = logic.getShownServers(state, saves);
  const hasRequests = requests.length > 0;

  return (
    <main className="h-screen overflow-y-auto bg-background text-foreground scrollbar-gutter-both">
      <div className="mx-auto flex min-h-full w-full max-w-md flex-col gap-4 p-4">
        {logic.getErrorsOfGoneItems(state, saves).map(({ key, message }) => (
          <Alert key={key} variant="error">
            <AlertDescription>{message}</AlertDescription>
          </Alert>
        ))}
        {state.loadError ? (
          <Alert variant="error">
            <CircleAlertIcon />
            <AlertTitle>Could not load your Memex servers</AlertTitle>
            <AlertDescription>{state.loadError}</AlertDescription>
            <AlertAction>
              <Button
                aria-label="Retry"
                loading={state.loadState === "running"}
                onClick={() => void logic.load()}
                size="sm"
                variant="outline"
              >
                Retry
              </Button>
            </AlertAction>
          </Alert>
        ) : null}
        {hasRequests ? (
          <>
            <h1 className="font-heading font-semibold text-lg leading-none">
              {requests.length === 1
                ? "Connection request"
                : "Connection requests"}
            </h1>
            {requests.map((request) => (
              <ConnectRequestCard
                key={request.requestId}
                request={request}
                action={logic.getRunningAction(state, saves, request.requestId)}
                error={saves.errorsByKey[request.requestId]}
                onAccept={logic.acceptRequest}
                onDeny={logic.denyRequest}
              />
            ))}
            <Separator />
          </>
        ) : null}
        {state.store ? (
          <Card>
            <CardHeader>
              <CardTitle render={hasRequests ? <h2 /> : <h1 />}>
                Connected servers
              </CardTitle>
              <CardDescription>
                The active server stores and processes your data.
              </CardDescription>
            </CardHeader>
            <CardPanel>
              <ul
                aria-label="Connected servers"
                className="flex flex-col gap-4"
              >
                {servers.map((profile) => (
                  <ServerRow
                    key={profile.id}
                    profile={profile}
                    isActive={state.store?.activeProfileId === profile.id}
                    isRemovable={logic.canRemoveServer(state, profile)}
                    compatibility={state.compatibility[profile.id]}
                    action={logic.getRunningAction(state, saves, profile.id)}
                    error={saves.errorsByKey[profile.id]}
                    onUse={logic.useServer}
                    onRemove={logic.removeServer}
                  />
                ))}
              </ul>
            </CardPanel>
          </Card>
        ) : state.loadError ? null : (
          <div className="flex flex-1 items-center justify-center">
            <Spinner className="size-5" />
          </div>
        )}
      </div>
    </main>
  );
}

type RunningAction = ReturnType<
  ExtensionConnectPromptLogic["getRunningAction"]
>;

function ConnectRequestCard(props: {
  request: MemexPendingConnectRequestSummary;
  action: RunningAction;
  error: string | undefined;
  onAccept: (requestId: string) => Promise<void>;
  onDeny: (requestId: string) => Promise<void>;
}) {
  const { requestId, displayName, origin, isAlreadyConnected } = props.request;
  const titleId = `connect-request-${requestId}`;
  return (
    <Card role="group" aria-labelledby={titleId}>
      <CardHeader>
        <CardTitle id={titleId} className="wrap-anywhere" render={<h2 />}>
          {displayName}
        </CardTitle>
        <CardDescription>
          {isAlreadyConnected
            ? "wants to switch your active Memex server"
            : "wants to connect to your Memex extension"}
        </CardDescription>
      </CardHeader>
      <CardPanel>
        <div className="flex flex-col gap-3">
          {/* A server chooses its own name, so its address must stand out. */}
          <p className="wrap-anywhere font-medium text-sm">{origin}</p>
          <p className="text-muted-foreground text-sm">
            If you accept, this extension saves and reads your data on this
            server.
          </p>
          {props.error ? (
            <Alert variant="error">
              <AlertDescription>{props.error}</AlertDescription>
            </Alert>
          ) : null}
        </div>
      </CardPanel>
      <CardFooter className="justify-end">
        <div className="flex gap-2">
          <Button
            aria-label="Deny"
            disabled={props.action !== null}
            onClick={() => void props.onDeny(requestId)}
            variant="outline"
          >
            Deny
          </Button>
          <Button
            aria-label="Accept"
            disabled={props.action !== null}
            loading={props.action === "approve-connect"}
            onClick={() => void props.onAccept(requestId)}
            variant="default"
          >
            Accept
          </Button>
        </div>
      </CardFooter>
    </Card>
  );
}

function ServerRow(props: {
  profile: MemexBackendProfile;
  isActive: boolean;
  isRemovable: boolean;
  compatibility: { blocked: boolean; message: string } | undefined;
  action: RunningAction;
  error: string | undefined;
  onUse: (profileId: string) => Promise<void>;
  onRemove: (profileId: string) => Promise<void>;
}) {
  const { id, discovery } = props.profile;
  const nameId = `connected-server-${id}`;
  return (
    <li aria-labelledby={nameId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span id={nameId} className="wrap-anywhere font-medium text-sm">
              {discovery.displayName}
            </span>
            {props.isActive ? <Badge variant="success">Active</Badge> : null}
          </div>
          <span className="wrap-anywhere text-muted-foreground text-sm">
            {discovery.publicOrigin}
          </span>
        </div>
        <div className="flex gap-2">
          {props.isActive ? null : (
            <Button
              aria-label="Use"
              disabled={props.action !== null}
              loading={props.action === "switch"}
              onClick={() => void props.onUse(id)}
              size="sm"
              variant="outline"
            >
              Use
            </Button>
          )}
          {props.isRemovable ? (
            <Button
              aria-label="Remove"
              disabled={props.action !== null}
              onClick={() => void props.onRemove(id)}
              size="sm"
              variant="destructive-outline"
            >
              Remove
            </Button>
          ) : null}
        </div>
      </div>
      {props.compatibility?.blocked ? (
        <Alert variant="warning">
          <AlertDescription>{props.compatibility.message}</AlertDescription>
        </Alert>
      ) : null}
      {props.error ? (
        <Alert variant="error">
          <AlertDescription>{props.error}</AlertDescription>
        </Alert>
      ) : null}
    </li>
  );
}
