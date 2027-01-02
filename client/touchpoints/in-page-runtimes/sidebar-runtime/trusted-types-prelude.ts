type TrustedTypesPolicyOptions = {
  createHTML?: (value: string) => string;
  createScriptURL?: (value: string) => string | null;
};

/** The YouTube player API, the only script that the page tools load. */
const PLAYER_SCRIPT_ORIGIN = "https://www.youtube.com/";

type TrustedTypesGlobal = Window & {
  trustedTypes?: {
    defaultPolicy?: unknown;
    createPolicy(name: string, options: TrustedTypesPolicyOptions): unknown;
  };
};

const windowWithTrustedTypes =
  typeof window === "undefined"
    ? null
    : (window as unknown as TrustedTypesGlobal);

if (
  windowWithTrustedTypes?.trustedTypes?.createPolicy &&
  !windowWithTrustedTypes.trustedTypes.defaultPolicy
) {
  try {
    // The policy also applies to the page's own code. Without `createScript`,
    // and with null for a script URL, the site keeps its own protection. HTML
    // stays open: React, the editor and the page extraction write any HTML.
    windowWithTrustedTypes.trustedTypes.createPolicy("default", {
      createHTML: (value) => value,
      createScriptURL: (value) =>
        value.startsWith(PLAYER_SCRIPT_ORIGIN) ? value : null,
    });
  } catch {
    // Trusted Types support is best-effort in embedded mobile pages.
  }
}

export {};
