import type { FC } from "react";
import { Alert, AlertDescription } from "@/features/core/ui/coss/alert";
import { MessagePanel } from "@/features/core/ui/registry/message-panel/message-panel";

/** Shown in place of the app when the session or the profile cannot be read. */
export const UnreachableAccountPanel: FC<{
  /** No answer says whether the person is still signed in. */
  isSessionUnknown: boolean;
  isRetrying: boolean;
  isSigningOut: boolean;
  hasSignOutFailed: boolean;
  onRetry: () => void;
  onSignOut: () => void;
}> = ({
  isSessionUnknown,
  isRetrying,
  isSigningOut,
  hasSignOutFailed,
  onRetry,
  onSignOut,
}) => (
  <MessagePanel
    title="Could not reach your account"
    subtitle={
      isSessionUnknown
        ? "Check your connection, then try again."
        : "You are still signed in. Check your connection, then try again."
    }
    primaryAction={{
      label: "Retry",
      onClick: onRetry,
      loading: isRetrying,
      disabled: isSigningOut,
    }}
    secondaryAction={{
      label: "Sign out",
      onClick: onSignOut,
      loading: isSigningOut,
    }}
  >
    {hasSignOutFailed && (
      <Alert variant="error">
        <AlertDescription>Could not sign out. Try again.</AlertDescription>
      </Alert>
    )}
  </MessagePanel>
);
