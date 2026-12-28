import { TriangleAlertIcon } from "@/features/icons/ui";
import {
  Alert,
  AlertTitle,
  AlertAction,
  AlertDescription,
} from "@/features/core/ui/coss/alert";
import { Button } from "@/features/core/ui/coss/button";
import { MessagePanel } from "@/features/core/ui/components/message-panel";
import { Spinner } from "@/features/core/ui/coss/spinner";
import type { TaskState } from "@app/common/features/core/logic/logic";

export function PriceStatus({
  title = "Prices unavailable",
  loadState,
  retry,
}: {
  title?: string;
  loadState: TaskState;
  retry: () => void;
}) {
  if (loadState === "error" || loadState === "success")
    return (
      <MessagePanel
        size="compact"
        title={title}
        primaryAction={{ label: "Try again", onClick: retry }}
      />
    );
  return (
    <output
      className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground"
      aria-label="Loading prices"
    >
      <Spinner aria-hidden="true" />
      Loading prices…
    </output>
  );
}

export function PriceRefreshAlert({
  loadState,
  retry,
  partial,
  managedStale,
}: {
  loadState: TaskState;
  retry: () => void;
  partial?: boolean;
  managedStale?: boolean;
}) {
  if (
    loadState !== "error" &&
    !((partial || managedStale) && loadState === "success")
  )
    return null;
  return (
    <Alert variant="error">
      <TriangleAlertIcon aria-hidden="true" />
      <AlertTitle>
        {loadState === "error"
          ? "Couldn’t refresh prices"
          : managedStale
            ? "Couldn’t refresh connected service prices"
            : "Connected service prices unavailable"}
      </AlertTitle>
      <AlertDescription>
        {loadState === "error" || managedStale
          ? "Showing the last available prices."
          : "Local prices are still available."}
      </AlertDescription>
      <AlertAction>
        <Button size="sm" variant="outline" onClick={retry}>
          Try again
        </Button>
      </AlertAction>
    </Alert>
  );
}
