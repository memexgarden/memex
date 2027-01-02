import { Effect } from "effect";
import { cacheRead } from "@/features/core/utils/cache-read";
import type { ErrorHandlingBackgroundRemoteInterface } from "@/features/error-handling/logic/types";
import { Logic, type TaskState } from "@app/common/features/core/logic/logic";
import type { PublicUserProfile } from "@app/common/features/users/handlers/types";

interface AnnotationAuthorProfileLookup {
  loadPublicUserProfileById(userId: string): Promise<PublicUserProfile | null>;
}

export interface AnnotationAuthorIdentityLogicDependencies {
  userId: string;
  cachedProfile?: PublicUserProfile;
  profileLookup?: AnnotationAuthorProfileLookup;
  errorHandling?: ErrorHandlingBackgroundRemoteInterface;
}

export interface AnnotationAuthorIdentityLogicState {
  loadProfileState: TaskState;
  loadProfileError: string | null;
  loadedProfileState: {
    userId: string;
    profile: PublicUserProfile;
  } | null;
}

export class AnnotationAuthorIdentityLogic extends Logic<
  AnnotationAuthorIdentityLogicDependencies,
  AnnotationAuthorIdentityLogicState
> {
  constructor(deps: AnnotationAuthorIdentityLogicDependencies) {
    super({
      deps,
      initialState: {
        loadedProfileState: null,
        loadProfileState: "pristine",
        loadProfileError: null,
      },
    });
  }

  protected async onInitialize(): Promise<void> {
    await this.refreshProfile();
  }

  private async refreshProfile(): Promise<void> {
    const { cachedProfile, profileLookup, userId } = this.deps;
    if (!userId || cachedProfile || !profileLookup) {
      this.setState({
        loadProfileState: "pristine",
        loadProfileError: null,
      });
      return;
    }

    const { signal } = this;
    await this.executeTask("loadProfile", () =>
      cacheRead(() => profileLookup.loadPublicUserProfileById(userId)).pipe(
        Effect.map((profile) => {
          if (profile) {
            this.setState({ loadedProfileState: { userId, profile } });
          }
        }),
        // The card shows the fallback name, so nobody else sees this failure.
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (signal.aborted) return;
            this.deps.errorHandling?.events.emitDetached({
              type: "captureError",
              error,
              options: {
                context: "result-card:load-author-profile",
                errorClass: "yellow",
              },
            });
          }),
        ),
      ),
    );
  }

  getLoadedProfile(
    state: Readonly<AnnotationAuthorIdentityLogicState>,
  ): PublicUserProfile | undefined {
    const { loadedProfileState } = state;
    return loadedProfileState?.userId === this.deps.userId
      ? loadedProfileState.profile
      : undefined;
  }

  requestProfile = (userId: string): Promise<PublicUserProfile | null> => {
    if (!this.deps.profileLookup) {
      return Promise.reject(
        new Error("Public profile lookup is not configured"),
      );
    }
    return this.deps.profileLookup.loadPublicUserProfileById(userId);
  };
}
