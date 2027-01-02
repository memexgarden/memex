import type { Locator, Screen } from "e2e";

/**
 * The extension's window that asks for access to websites
 * (`prompt.html?mode=permissions`). Locates by role only; never asserts.
 */
export class ExtensionPermissionPromptPageObject {
  readonly autoUpdateHeading: Locator;
  readonly videoTranscriptionHeading: Locator;
  readonly grantPermission: Locator;
  readonly error: Locator;

  constructor(screen: Pick<Screen, "getByRole">) {
    this.autoUpdateHeading = screen.getByRole(
      "heading",
      "Enable Automatic Re-injection",
    );
    this.videoTranscriptionHeading = screen.getByRole(
      "heading",
      "Enable Video Transcription",
    );
    this.grantPermission = screen.getByRole("button", "Grant Permission");
    this.error = screen.getByRole("alert");
  }
}
