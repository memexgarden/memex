// Git pathspecs for the mobile app bundle and the web pages the app loads.
//
// MOBILE_APP_BUNDLE_PATHSPECS is derived from Metro's actual resolution for
// client/touchpoints/mobile (metro.config.js, babel.config.js, tsconfig.json):
// - mobile entry, routes, source, assets, Expo config and Metro/Babel/package config
// - the specific client/src files imported via the `@/` alias
// - shared workspace sources imported via `@app/common/` (`common/src/**`)
// Tests, docs, store listings and fastlane metadata are excluded so edits there
// never trigger OTA hashes or mobile app rebuilds.

export const MOBILE_APP_BUNDLE_PATHSPECS = [
  "client/touchpoints/mobile/index.js",
  "client/touchpoints/mobile/app/**",
  "client/touchpoints/mobile/src/**",
  "client/touchpoints/mobile/assets/**",
  "client/touchpoints/mobile/app.config.ts",
  "client/touchpoints/mobile/app.base.json",
  "client/touchpoints/mobile/metro.config.js",
  "client/touchpoints/mobile/babel.config.js",
  "client/touchpoints/mobile/package.json",
  "client/src/features/error-handling/services/diagnostic-logger-service.ts",
  "common/src/**",
  ":(exclude,glob)**/*.test.*",
  ":(exclude,glob)**/*.spec.*",
  ":(exclude,glob)**/__tests__/**",
  ":(exclude,glob)**/*.e2e.ts",
];

// The web code that receives a shared item from the mobile share sheet.
export const MOBILE_SHARE_RECEPTOR_PATHSPECS = [
  "client/touchpoints/web/mobile-saved-page-main.tsx",
  "client/src/features/mobile-saved-page/**",
  "common/src/features/mobile-saved-page/**",
  "client/src/features/mobile-bottom-sheet/**",
];

// The lists below hold the web code that works with the phone's shell: it
// exchanges messages with it, keeps state across it, or receives a share. A
// change of only the look of a web page is not an input of the phone tests,
// because a browser at phone width shows the same page.
export const MOBILE_BROWSER_PATHSPECS = [
  "client/touchpoints/in-page-runtimes/**",
  "client/build-config/in-page-runtimes/**",
  "client/touchpoints/web/mobile-sidebar-main.tsx",
  "client/src/features/core/live/create-mobile-sidebar-page-runtime.ts",
  "client/src/features/in-page-ui/logic/**",
  "client/src/features/in-page-ui/services/**",
  "client/src/features/in-page-ui/storage/**",
  "client/src/features/in-page-ui/utils/live-text-selection.ts",
  "client/src/features/in-page-ui/utils/sidebar-mode.ts",
  "client/src/features/in-page-ui/utils/sidebar-open-request.ts",
  "client/src/features/in-page-ui/ui/in-page-ui-root-logic.ts",
  "client/src/features/in-page-ui/ui/root.tsx",
  "client/src/features/in-page-ui/ui/highlighting-tooltip/index.tsx",
  "client/src/features/in-page-ui/ui/highlighting-tooltip/system-tooltip-preference.ts",
  "client/src/features/in-page-ui/ui/page-helper/**",
  // Its buttons call the app, and the app hears when its sheets close.
  "client/src/features/in-page-ui/ui/phone-shell/**",
  "client/src/features/in-page-ui/ui/sidebar-runtime/**",
  "client/src/features/in-page-ui/ui/sidebar/use-*mobile*",
  "client/src/features/in-page-ui/ui/sidebar/index.tsx",
  "client/src/features/in-page-ui/ui/sidebar/logic-state.ts",
  "client/src/features/in-page-ui/ui/sidebar/sidebar-dashboard-events.ts",
  "client/src/features/in-page-ui/ui/sidebar/sidebar-display-state.ts",
  "client/src/features/in-page-ui/ui/sidebar/sidebar-logic.ts",
  "client/src/features/in-page-ui/ui/sidebar/sidebar-surface-content.tsx",
  "client/src/features/in-page-ui/ui/sidebar/sidebar-surfaces.tsx",
  "client/src/features/in-page-ui/ui/sidebar/sidebar-ui-events.ts",
  "client/src/features/in-page-ui/ui/sidebar/sidebar-view-plugin.ts",
  "client/src/features/in-page-ui/ui/sidebar/use-sidebar-logic-and-settings.ts",
  "client/src/features/in-page-ui/ui/sidebar/use-sidebar-page-context.ts",
  // The selection of the phone's WebView starts these.
  "client/src/features/in-page-ui/ui/highlighting-tooltip/highlight-creation.ts",
  "client/src/features/in-page-ui/ui/highlighting-tooltip/logic.ts",
  "client/src/features/in-page-ui/ui/highlighting-tooltip/positioning.ts",
  "client/src/features/in-page-ui/ui/highlighting-tooltip/selection-anchor.ts",
  "client/src/features/in-page-ui/ui/highlighting-tooltip/tooltip-ask-ai.ts",
  "client/src/features/in-page-ui/ui/highlighting-tooltip/tooltip-core.ts",
  "client/src/features/in-page-ui/ui/highlighting-tooltip/tooltip-document-listeners.ts",
  "client/src/features/in-page-ui/ui/highlighting-tooltip/tooltip-loader.ts",
  "client/src/features/in-page-ui/ui/highlighting-tooltip/tooltip-positioning.ts",
  "client/src/features/in-page-ui/ui/highlighting-tooltip/tooltip-requests.ts",
  "client/src/features/in-page-ui/ui/highlighting-tooltip/tooltip-selection-events.ts",
  "client/src/features/in-page-ui/ui/highlighting-tooltip/tooltip-visibility.ts",
  "client/src/features/in-page-ui/ui/highlighting-tooltip/tooltip-waiting-selection.ts",
  "client/src/features/in-page-ui/ui/standby/standby-toolbar*",
  "client/src/features/mobile-sidebar-page/**",
  "client/src/features/mobile-browser/**",
  "common/src/features/mobile-browser/**",
];

export const MOBILE_AUTH_PATHSPECS = [
  "client/touchpoints/web/web-app-mobile-auth-sync.ts",
  "client/touchpoints/web/auth-page-wrapper.tsx",
  "client/src/features/auth/types.ts",
  "client/src/features/auth/logic/**",
  "client/src/features/auth/services/**",
  "client/src/features/auth/storage/**",
  "client/src/features/auth/utils/**",
  "client/src/features/auth/ui/*.ts",
];

export const MOBILE_SHARE_PATHSPECS = [
  ...MOBILE_SHARE_RECEPTOR_PATHSPECS,
  "client/touchpoints/web/public-frontend-app.ts",
  "client/src/features/mobile-share/**",
  "common/src/features/mobile-share/**",
];

export const MOBILE_SHELL_WEB_PATHSPECS = [
  "client/touchpoints/web/app-main.tsx",
  "client/touchpoints/web/frontend-app.ts",
  "client/touchpoints/web/web-platform-setup.ts",
  "client/src/features/core/ui/frontend-app-context.tsx",
  "client/touchpoints/web/mobile-*.js",
  "client/touchpoints/web/mobile-*.ts",
];

export const MOBILE_WEB_PATHSPECS = [
  ...MOBILE_SHARE_PATHSPECS,
  ...MOBILE_BROWSER_PATHSPECS,
  ...MOBILE_AUTH_PATHSPECS,
  ...MOBILE_SHELL_WEB_PATHSPECS,
  "client/touchpoints/web/vite.config.ts",
  ":(exclude,glob)**/test-fixtures/**",
  ":(exclude,glob)**/test-*.ts",
];
