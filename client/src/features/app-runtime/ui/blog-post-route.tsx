import { ConsoleLoggerService } from "@app/common/features/core/services/console-logger-service";
import type { FC } from "@/features/core/logic/react-types";
import { getDatabaseClient } from "@/features/core/live/setup/database-client";
import { BlogBackgroundLogic } from "@/features/blog/logic/blog-background-logic";
import type { BlogBackgroundRemoteInterface } from "@/features/blog/logic/types";
import { BlogStorage } from "@app/common/features/blog/storage/blog-storage";
import { BlogPostPage } from "@/features/blog/ui";
import { BackgroundSentryErrorHandlingService } from "@/features/error-handling/services/background-sentry-error-handling-service";

const errorHandling = new BackgroundSentryErrorHandlingService({
  logger: new ConsoleLoggerService({ minLevel: "debug" }),
});

let blogBackground: BlogBackgroundRemoteInterface | undefined;

// The page reads the post again when it gets another background, so all renders
// share one. The website server loads this file for pages without a database
// client, so the first blog page creates the background.
function getBlogBackground(): BlogBackgroundRemoteInterface {
  blogBackground ??= new BlogBackgroundLogic({
    storage: new BlogStorage({ storage: getDatabaseClient() }),
  });
  return blogBackground;
}

export const BlogPostRoute: FC = () => (
  <BlogPostPage
    background={getBlogBackground()}
    errorHandling={errorHandling}
  />
);
