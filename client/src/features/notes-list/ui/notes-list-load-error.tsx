import { CircleXIcon } from "@/features/icons/ui";
import {
  Alert,
  AlertAction,
  AlertDescription,
} from "@/features/core/ui/coss/alert";
import { Button } from "@/features/core/ui/coss/button";

/** A failed load or refresh above the notes that still show. */
export const NotesListLoadError = (props: {
  message: string;
  onRetry: () => Promise<void>;
}) => (
  <div data-feature-part="NotesLoadError" className="flex-none p-2">
    <Alert variant="error">
      <CircleXIcon aria-hidden="true" />
      <AlertDescription>{props.message}</AlertDescription>
      <AlertAction>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void props.onRetry()}
        >
          Try again
        </Button>
      </AlertAction>
    </Alert>
  </div>
);
