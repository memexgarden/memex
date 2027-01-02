import { MemexV1ImportRecoveryLogic } from "../../memex-v1-migration/logic/memex-v1-import-recovery-logic";
import { MemexV1MigrationWorkerAdminLogic } from "../../memex-v1-migration/logic/memex-v1-migration-worker-admin-logic";
import { MigrationWorkerHttpService } from "../../memex-v1-migration/services/migration-worker-http-service";
import { MemexV1MigrationStorage } from "../../memex-v1-migration/storage/memex-v1-migration-storage";
import { createAdminDatabaseClient } from "./admin-database-client";
import { createConsoleLogger } from "./create-console-logger";

/** What starts an import in the user-data migration worker, and the HTTP server in front of it. */
export function createMigrationWorkerAdmin(
  deps: ConstructorParameters<typeof MemexV1MigrationWorkerAdminLogic>[0],
) {
  const logger = createConsoleLogger();
  return {
    httpService: new MigrationWorkerHttpService({ logger }),
    adminLogic: new MemexV1MigrationWorkerAdminLogic(deps),
  };
}

/** Kept apart from the collection itself, which loads the whole save pipeline. */
export function createMigrationRecoveryLogic(): MemexV1ImportRecoveryLogic {
  const logger = createConsoleLogger();
  return new MemexV1ImportRecoveryLogic({
    imports: new MemexV1MigrationStorage({
      db: createAdminDatabaseClient({ logger }),
    }),
    storage: {},
    services: { logger },
  });
}
