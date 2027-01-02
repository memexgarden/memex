import { invokeDirectFunction } from "./direct-invoke";
import { isRegisteredUnaryFunctionName } from "../../cloud-functions/utils/registry";
import type { BackendSentryServiceInterface } from "../../error-handling/types";
import { MemexV1ImportCollectionLogic } from "../../memex-v1-migration/logic/memex-v1-import-collection-logic";
import { MemexV1MigrationStorage } from "../../memex-v1-migration/storage/memex-v1-migration-storage";
import {
  MemexV1PdfStorage,
  type MemexV1PdfStorageConfig,
} from "../../memex-v1-migration/storage/memex-v1-pdf-storage";
import { MEMEX_V1_FIREBASE_PROJECT_ID } from "../../memex-v1-migration/utils/contracts";
import { createDatabaseWriteLimitedFetch } from "../../memex-v1-migration/utils/database-write-limited-fetch";
import {
  createFirebaseIdToken,
  createServiceAccountAccessToken,
  MemexV1FirestoreSource,
  parseMemexV1ServiceAccount,
} from "../../memex-v1-migration/utils/source";
import { claimSaveRequest } from "../../page-interactions/utils/run-in-save-turn";
import { createAdminDatabaseClient } from "./admin-database-client";
import type { FunctionHandlerDeps } from "../handlers/types";
import type { BackendContext } from "../handlers/wrapper-types";
import { getEnv } from "../utils/env";
import { backendLogger } from "./backend-logger";
import { createBackendServices } from "./backend-services";
import { createProcessSentryService } from "./create-process-sentry-service";
import { createObjectStorageAccess } from "./object-storage";
import { createConfiguredBackendStorage as createBackendStorage } from "./setup-storage";
import { createBackendWorkflows } from "./workflows";

type MigrationWorkerOptions = {
  pdfSourceStorageBucket: string;
  serviceAccountJson: string;
  v1FirebaseApiKey: string;
  v1PdfStorage: MemexV1PdfStorageConfig;
  backendSentry?: BackendSentryServiceInterface;
};

/**
 * Queues V1 libraries for the regular bulk import. Has its own database
 * client, which limits how many writes run at once.
 */
export function createMemexV1ImportCollection(
  options: MigrationWorkerOptions,
): MemexV1ImportCollectionLogic {
  const db = createAdminDatabaseClient({
    logger: backendLogger,
    fetch: createDatabaseWriteLimitedFetch(),
  });
  const serviceAccount = parseMemexV1ServiceAccount(options.serviceAccountJson);
  const source = new MemexV1FirestoreSource({
    projectId: MEMEX_V1_FIREBASE_PROJECT_ID,
    getAccessToken: () => createServiceAccountAccessToken(serviceAccount),
    getFirebaseIdToken: (legacyFirebaseUid) =>
      createFirebaseIdToken({
        serviceAccount,
        apiKey: options.v1FirebaseApiKey,
        legacyFirebaseUid,
      }),
    pdfStorage: new MemexV1PdfStorage(options.v1PdfStorage),
  });
  const getServerTimestamp = () => Date.now();
  const services = createBackendServices({ db, memexV1Source: source });
  const storage = createBackendStorage({
    initDb: () => {
      throw new Error(
        "Direct database access is no longer supported. Use the database client instead.",
      );
    },
    db,
    ...createObjectStorageAccess({ logger: services.logger }),
    getServerTimestamp,
  });
  const backendContext: BackendContext = {
    db,
    services,
    storage,
    getServerTimestamp,
    ...createBackendWorkflows({
      pdfSourceStorageBucket: options.pdfSourceStorageBucket,
      db,
      storage,
      services,
      getServerTimestamp,
    }),
  };
  const backendSentry = options.backendSentry ?? createProcessSentryService();
  return new MemexV1ImportCollectionLogic({
    db,
    source,
    imports: new MemexV1MigrationStorage({ db }),
    backendSentry,
    createFunctionDeps: (userId) =>
      createMigrationFunctionDeps({ backendContext, backendSentry, userId }),
    claimSaveRequest,
  });
}

function createMigrationFunctionDeps(params: {
  backendContext: BackendContext;
  backendSentry: BackendSentryServiceInterface;
  userId: string;
}): FunctionHandlerDeps {
  const { backendContext, backendSentry, userId } = params;
  const request = new Request(
    "https://migration-worker.internal/save-content-entity",
  );
  const buildDeps = (resolvedUserId: string | null): FunctionHandlerDeps => {
    const deps: FunctionHandlerDeps = {
      ...backendContext,
      request,
      userId: resolvedUserId,
      isServiceRequest: true,
      getApiUrl: () => getEnv("MEMEX_API_URL"),
      backgroundTaskTracker: {
        track: ({ functionName, promise, contextLabel, payload }) => {
          void promise.catch((error: unknown) => {
            backendContext.services.logger.error(
              "[user-data-migration-worker] background task failed",
              { functionName, contextLabel, error },
            );
            backendSentry.captureException(error, {
              context: "memex-v1-migration.background-task",
              extras: {
                functionName,
                contextLabel,
                destinationUserId: resolvedUserId,
                ...payload,
              },
            });
          });
        },
      },
    };
    deps.invokeRegisteredFunction = async (name, input, invokeOptions) => {
      if (!isRegisteredUnaryFunctionName(name)) {
        throw new Error(`Function "${name}" is not registered`);
      }
      return invokeDirectFunction(
        name,
        input as never,
        buildDeps(invokeOptions?.userId ?? resolvedUserId),
      );
    };
    return deps;
  };

  return buildDeps(userId);
}
