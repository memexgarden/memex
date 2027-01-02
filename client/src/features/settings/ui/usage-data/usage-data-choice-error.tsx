import { Alert, AlertDescription } from "@/features/core/ui/coss/alert";

/** The buttons were gone while the choice was saved, and the focus with them. */
const returnFocus = (alert: HTMLDivElement | null) => {
  if (alert && document.activeElement?.contains(alert))
    alert.focus({ preventScroll: true });
};

export function UsageDataChoiceError() {
  return (
    <Alert ref={returnFocus} tabIndex={-1} variant="error" className="mb-4">
      <AlertDescription>Couldn’t save your choice. Try again.</AlertDescription>
    </Alert>
  );
}
