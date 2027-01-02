import {
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
} from "@/features/core/ui/coss/card";
import { HeartIcon } from "@/features/icons/ui";
import { GlassButton } from "./glass";

export function GlassButtonExamples() {
  return (
    <section aria-label="GlassButton">
      <Card>
        <CardHeader>
          <CardTitle render={<h3 />}>GlassButton</CardTitle>
          <CardDescription>
            The bottom bar uses 50 px buttons. In a six-action row narrower than
            320 px, compact-bottom-bar buttons shrink to 44 px to fit.
          </CardDescription>
        </CardHeader>
        <CardPanel>
          <div className="@container/phone-actions flex max-w-64 flex-wrap items-center gap-3">
            <GlassButton size="bottom-bar" aria-label="Save page">
              <HeartIcon />
            </GlassButton>
            <GlassButton size="compact-bottom-bar" aria-label="Save PDF">
              <HeartIcon />
            </GlassButton>
            <GlassButton
              size="compact-bottom-bar"
              aria-label="Saving PDF"
              loading
            >
              <HeartIcon />
            </GlassButton>
          </div>
        </CardPanel>
      </Card>
    </section>
  );
}
