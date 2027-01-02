import { Alert, AlertDescription } from "@/features/core/ui/coss/alert";
import { Button } from "@/features/core/ui/coss/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/features/core/ui/coss/empty";
import { Input } from "@/features/core/ui/coss/input";
import type { RefObject } from "react";
import type { AIChatModelSelectorDropdownLogic } from "./ai-chat-model-selector-dropdown-logic";
import { ProviderIcon } from "./model-provider-icon";

export interface AIChatModelPickerOpenRouterKey {
  hasKey: boolean;
  draft: string;
  isSaving: boolean;
  /** Why the saved key does not work, if it does not. */
  error: string | null;
  onDraftChange: (value: string) => void;
  onSave: () => void;
}

export const ModelPickerOpenRouterKeyForm = (props: {
  openRouterKey: AIChatModelPickerOpenRouterKey;
  modelLoadError: string | null | undefined;
  initialInputRef: RefObject<HTMLInputElement | null>;
  logic: AIChatModelSelectorDropdownLogic;
}) => {
  const { openRouterKey, initialInputRef, logic } = props;
  // On a desktop the form has a fixed height, so one message takes the place of
  // the icon. More would push the key field out of view.
  const error = openRouterKey.error ?? props.modelLoadError;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-gutter-stable">
      <Empty className="justify-start">
        <EmptyHeader>
          {error ? null : (
            <EmptyMedia variant="icon">
              <ProviderIcon
                model={{
                  id: "openrouter",
                  provider: "openrouter",
                }}
              />
            </EmptyMedia>
          )}
          <EmptyTitle>Add OpenRouter key</EmptyTitle>
          <EmptyDescription>
            Pick from hundreds of models. Get a key{" "}
            <a
              href="https://openrouter.ai/settings/keys"
              target="_blank"
              rel="noopener noreferrer"
            >
              here
            </a>
            .
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          {error ? (
            <Alert variant="error">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <div className="flex w-full items-center gap-2">
            <Input
              ref={initialInputRef}
              value={openRouterKey.draft}
              aria-label="OpenRouter API key"
              placeholder="sk-or-v1-..."
              onChange={(event) =>
                openRouterKey.onDraftChange(event.target.value)
              }
              onKeyDown={logic.handleOpenRouterKeyKeyDown}
            />
            <Button
              size="sm"
              loading={openRouterKey.isSaving}
              onClick={openRouterKey.onSave}
            >
              Save key
            </Button>
          </div>
        </EmptyContent>
      </Empty>
    </div>
  );
};
