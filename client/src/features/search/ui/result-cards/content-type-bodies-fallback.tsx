import {
  Alert,
  AlertAction,
  AlertDescription,
} from "@/features/core/ui/coss/alert";
import { Button } from "@/features/core/ui/coss/button";
import { Spinner } from "@/features/core/ui/coss/spinner";
import { CircleXIcon } from "@/features/icons/ui";

/** In place of a card whose body still loads, or did not load. */
export const ContentTypeBodiesFallback = ({
  hasFailed,
  onRetry,
}: {
  hasFailed: boolean;
  onRetry: () => void;
}) =>
  hasFailed ? (
    <Alert variant="error">
      <CircleXIcon aria-hidden="true" />
      <AlertDescription>{"Failed to load the result card"}</AlertDescription>
      <AlertAction>
        <Button variant="outline" onClick={onRetry}>
          {"Try again"}
        </Button>
      </AlertAction>
    </Alert>
  ) : (
    <div className="flex items-center gap-2 p-2">
      <Spinner className="size-3" />
    </div>
  );
