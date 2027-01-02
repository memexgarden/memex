import { useLogic } from "@/features/core/logic/use-logic";
import { Alert, AlertDescription } from "@/features/core/ui/coss/alert";
import { GroupSeparator } from "@/features/core/ui/coss/group";
import {
  GlassButton,
  GlassGroup,
} from "@/features/core/ui/project-registry/overlay-button/glass";
import { BookOpenIcon, XIcon } from "@/features/icons/ui";
import { PdfOpenPromptLogic } from "./pdf-open-prompt-logic";

export function PdfOpenPrompt(
  deps: ConstructorParameters<typeof PdfOpenPromptLogic>[0],
) {
  const { logic, state } = useLogic({ LogicClass: PdfOpenPromptLogic, deps });
  const { openError, openState } = state;
  return (
    <div className="flex flex-col items-end gap-2">
      <GlassGroup aria-label="Memex" variant="plain">
        <GlassButton
          aria-label="Open in Memex"
          loading={openState === "running"}
          // Scripts of the page reach this button, and it opens the PDF in Memex.
          onClick={({ isTrusted }) => isTrusted && void logic.open()}
          size="sm"
        >
          <BookOpenIcon />
          Open in Memex
        </GlassButton>
        <GroupSeparator />
        <GlassButton aria-label="Close" onClick={logic.dismiss} size="icon-sm">
          <XIcon />
        </GlassButton>
      </GlassGroup>
      {openError && (
        <div className="max-w-64 rounded-xl bg-popover shadow-lg/5">
          <Alert variant="error">
            <AlertDescription>{openError}</AlertDescription>
          </Alert>
        </div>
      )}
    </div>
  );
}
