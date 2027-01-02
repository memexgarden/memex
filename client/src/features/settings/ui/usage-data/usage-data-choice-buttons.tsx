import type { AnalyticsConsent } from "@app/common/features/product-analytics/types";
import { Button } from "@/features/core/ui/coss/button";

/** Both answers look the same, so neither is suggested. */
export function UsageDataChoiceButtons({
  onChoose,
}: {
  onChoose: (consent: NonNullable<AnalyticsConsent>) => unknown;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        className="flex-1"
        variant="outline"
        onClick={() => onChoose("denied")}
      >
        No thanks
      </Button>
      <Button
        className="flex-1"
        variant="outline"
        onClick={() => onChoose("granted")}
      >
        Allow
      </Button>
    </div>
  );
}
