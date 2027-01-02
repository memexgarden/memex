import { AuthPage as CommonAuthPage } from "@/features/auth/ui";
import type { ReactNode } from "react";
import { useLogic } from "@/features/core/logic/use-logic";
import { getNativeHostEnvironment } from "@/features/core/utils/host-environment";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import {
  AuthPageLogic,
  type AuthPageLogicDependencies,
} from "./auth-page-logic";
interface AuthPageProps<T = ExtUIEvent> extends AuthPageLogicDependencies<T> {
  /** Card footer that goes to another server; the mobile app has its own. */
  webInstanceSelection?: ReactNode;
  signInNotice?: ReactNode;
}
export default function AuthPage<T = ExtUIEvent>(props: AuthPageProps<T>) {
  const { MobileInstanceSelection, ThemePreferenceSwitch } =
    props.uiCapabilities.auth;
  const { logic, state } = useLogic({
    LogicClass: AuthPageLogic,
    deps: {
      services: props.services,
      themePreference: props.globalLogic.themePreferenceReader,
      bgModules: props.bgModules,
      storage: props.storage,
      subscriptionLogins: props.subscriptionLogins,
    },
    inputs: props,
  });
  const authPageProps = logic.getAuthPageProps(props);
  const hasNativeSelection =
    typeof window !== "undefined" &&
    getNativeHostEnvironment(window)?.capabilities.nativeInstanceSelection ===
      true;
  return (
    <CommonAuthPage
      {...authPageProps}
      signInNotice={props.signInNotice}
      themePreferenceControl={
        <ThemePreferenceSwitch
          value={state.themePreference}
          onValueChange={logic.selectThemePreference}
          size="lg"
        />
      }
      instanceSelection={
        hasNativeSelection && (
          <MobileInstanceSelection bgModules={props.bgModules} />
        )
      }
      webInstanceSelection={
        !hasNativeSelection &&
        !authPageProps.embedded &&
        !authPageProps.framed &&
        props.webInstanceSelection
      }
    />
  );
}
