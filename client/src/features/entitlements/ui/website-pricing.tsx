import {
  CalendarIcon,
  ClockIcon,
  CodeIcon,
  CommentIcon,
} from "@/features/icons/ui";
import { useLogic } from "@/features/core/logic/use-logic";
import { useWebsiteDependencies } from "@/features/core/ui/website-dependencies";
import { useUIContext } from "@/features/core/live/ui/context-provider";
import {
  BOOK_CALL_URL,
  MarketingPricingLogic,
  type PricingSupportChat,
} from "./marketing-pricing-logic";
import { Badge } from "@/features/core/ui/coss/badge";
import { Card, CardPanel, CardTitle } from "@/features/core/ui/coss/card";
import { FeatureTitle } from "@/features/core/ui/project-registry/feature-title/feature-title";
import { Alert, AlertTitle } from "@/features/core/ui/coss/alert";
import { CopyButtonWithFeedback } from "@/features/core/ui/components/copy-button";
import { getWebsiteUrl } from "@/features/core/utils/website/site-config";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import { Button } from "@/features/core/ui/coss/button";
import { Input } from "@/features/core/ui/coss/input";
import { Tabs, TabsList, TabsTab } from "@/features/core/ui/coss/tabs";
import { CreditsPricingCard } from "./credits-pricing-card";

const installCommand = `curl -fsSL ${getWebsiteUrl("/install.sh")} | sh`;

export function useWebsitePricing(supportChat: PricingSupportChat) {
  const { bgModules, services } = useUIContext();
  const { errorHandling, pricingNavigation } = useWebsiteDependencies();
  const { logic: pricingLogic } = useLogic({
    LogicClass: MarketingPricingLogic,
    deps: {
      auth: bgModules.auth,
      supportChat,
      navigation: pricingNavigation,
      services: { logger: services.logger },
      errorHandling,
    },
    inputs: {
      preloadSupportChat: true,
      onCompletePricing: undefined,
      getAuthenticatedEntitlements: undefined,
    },
  });

  return pricingLogic;
}

export function WebsitePricing({
  pricingLogic,
}: {
  pricingLogic: MarketingPricingLogic;
}) {
  const { hosting, copyFailed } = useLogicState(pricingLogic);
  return (
    <Tabs
      id="self-hosted"
      value={hosting}
      onValueChange={pricingLogic.selectHosting}
      className="mx-auto w-full scroll-mt-16 items-center"
    >
      <TabsList className="mb-4" aria-label="Hosting for pricing">
        <TabsTab value="hosted">We host</TabsTab>
        <TabsTab value="self">Self-hosted</TabsTab>
      </TabsList>
      <CreditsPricingCard
        startFree={pricingLogic.handleStartFree}
        install={
          hosting === "self" && (
            <section
              aria-label="Install via terminal or agent"
              className="mt-6 flex min-w-0 flex-col gap-2"
            >
              <div className="mb-2 px-2.5">
                <CardTitle render={<h3 />}>
                  Install via terminal or agent
                </CardTitle>
              </div>
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <Input
                    aria-label="Install command"
                    size="sm"
                    value={installCommand}
                    readOnly
                    onFocus={(event) => event.currentTarget.select()}
                  />
                </div>
                <CopyButtonWithFeedback
                  textToCopy={installCommand}
                  onCopyResult={pricingLogic.onInstallCopy}
                />
              </div>
              {copyFailed && (
                <Alert variant="error">
                  <AlertTitle>
                    Couldn’t copy. Select the command and copy it manually.
                  </AlertTitle>
                </Alert>
              )}
            </section>
          )
        }
      />
      <div className="mt-4 grid w-full gap-4 md:grid-cols-2">
        <Card>
          <CardPanel className="flex flex-1 flex-col items-start sm:m-2">
            <Badge variant="success" size="lg">
              <ClockIcon aria-hidden />
              2h
            </Badge>
            <FeatureTitle size="lg" className="mt-4">
              Personalised onboarding &amp; productivity coaching
            </FeatureTitle>
            <p className="mt-4 text-pretty text-lg text-muted-foreground">
              Get the most out of Memex ASAP and an action plan for your AI
              productivity.
            </p>
            <div className="mt-auto flex w-full flex-wrap items-center justify-between gap-3 pt-6">
              <div className="flex items-baseline gap-2">
                <span className="font-heading text-4xl tracking-tight">
                  $250
                </span>
                <span className="text-muted-foreground">one-time</span>
              </div>
              <link
                rel="stylesheet"
                href="https://assets.calendly.com/assets/external/widget.css"
              />
              <script
                async
                src="https://assets.calendly.com/assets/external/widget.js"
              />
              <Button
                size="xl"
                render={
                  <a
                    href={BOOK_CALL_URL}
                    aria-label="Book call"
                    onClick={pricingLogic.handleBookCall}
                  />
                }
              >
                <CalendarIcon aria-hidden />
                Book call
              </Button>
            </div>
          </CardPanel>
        </Card>
        <Card>
          <CardPanel className="flex flex-1 flex-col items-start sm:m-2">
            <Badge variant="info" size="lg">
              <CodeIcon aria-hidden />
              On request
            </Badge>
            <FeatureTitle size="lg" className="mt-4">
              Custom Features
            </FeatureTitle>
            <p className="mt-4 text-pretty text-lg text-muted-foreground">
              Turn a recurring task into a feature for your own copy of Memex.
            </p>
            <div className="mt-auto pt-6">
              <Button size="xl" onClick={pricingLogic.handleHelpClick}>
                <CommentIcon aria-hidden />
                Contact us
              </Button>
            </div>
          </CardPanel>
        </Card>
      </div>
    </Tabs>
  );
}
