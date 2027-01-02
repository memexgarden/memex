import type { CSSProperties } from "react";
import { CreateFirstViewEmptyState } from "./create-first-view-empty-state";
import { SourceIcon } from "@/features/core/ui/components/source-icon";
import { MessagePanel } from "@/features/core/ui/components/message-panel";
import {
  CameraIcon,
  GlobeIcon,
  LibraryIcon,
  PlusIcon,
} from "@/features/icons/ui";

const DASHBOARD_EMPTY_ICON_ROWS = [
  [
    "wikipediaLogoWhite",
    "reddit",
    "youtubeLogo",
    "xLogo",
    "linkedin",
    "tiktokLogo",
    CameraIcon,
  ],
  [
    "instagramLogo",
    "adobePDF",
    "substackLogo",
    GlobeIcon,
    "spotifyLogo",
    "facebook",
  ],
  ["openAIicon", "obsidianLogo", "claude", "apple", "chrome"],
] as const;
export const DashboardInitialEmptyStateContent = (props: {
  variant: "library" | "views";
  onAddContent: () => void;
  onCreateView: () => void;
}) => {
  const isViewsVariant = props.variant === "views";
  if (isViewsVariant) {
    return <CreateFirstViewEmptyState onCreateView={props.onCreateView} />;
  }
  return (
    <div
      // UsageDataPrompt would cover "Add content" on a phone.
      data-hold-usage-question={true}
      className={
        "relative box-border h-auto min-h-(--dashboard-initial-empty-state-min-height) flex flex-col items-center justify-center gap-4 py-8 px-6 overflow-visible"
      }
      style={
        {
          "--dashboard-initial-empty-state-min-height":
            "min(560px, calc(100vh - 180px))",
        } as CSSProperties
      }
    >
      <div aria-hidden="true" className="flex flex-col items-center gap-2">
        {DASHBOARD_EMPTY_ICON_ROWS.map((icons, rowIndex) => (
          <div key={rowIndex} className="flex justify-center gap-2">
            {icons.map((icon, iconIndex) => (
              <div
                key={iconIndex}
                className="flex size-9 items-center justify-center"
              >
                <SourceIcon
                  icon={icon}
                  size="24px"
                  originalImage={
                    icon !== GlobeIcon &&
                    icon !== "openAIicon" &&
                    icon !== "xLogo"
                  }
                />
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className={"max-w-130"}>
        <MessagePanel
          size="compact"
          icon={<LibraryIcon aria-hidden="true" />}
          title={
            <>
              Save something
              <br />
              to get started
            </>
          }
          subtitle={"Bulk import or drag & drop files into here."}
          primaryAction={{
            label: (
              <>
                <PlusIcon className="shrink-0" />
                {"Add content"}
              </>
            ),
            onClick: props.onAddContent,
          }}
        />
      </div>
    </div>
  );
};
