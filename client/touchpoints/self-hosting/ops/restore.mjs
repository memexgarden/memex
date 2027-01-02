/* global process */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import {
  createBackupLocation,
  readBackupSettings,
} from "./backup-location.mjs";
import { messageOf } from "../../../../server/launcher/operations-lock.mjs";
import { restoreServiceFiles } from "../../../../server/launcher/restore-files.mjs";
import {
  OperatorError,
  quotePostgresIdentifier,
  readRestoreTarget,
} from "./restore-target.mjs";

const DECRYPTION_FAILURE_PATTERN =
  /bad decrypt|bad magic number|wrong final block length|error getting password|can't read password|not in gzip format|unrecognized archive format/i;

function wrongRecoveryKeyError(backupId, passphrase) {
  const keyHint = passphrase.filePath
    ? `backup-recovery-key in the state folder (${passphrase.filePath})`
    : "MEMEX_BACKUP_PASSPHRASE (or backup-recovery-key in the state folder)";
  return new OperatorError(
    `Backup ${backupId} could not be decrypted. Check that ${keyHint} matches the recovery key of the server that made the backup. No data was changed.`,
  );
}

export async function runRestoreBackup(
  backupId,
  {
    stateRoot,
    backupsDirectory,
    installRoot,
    operationsEnv,
    log,
    run,
    atomicJson,
    pathExists,
    resolvePostgresTool,
    postgresConnectionArguments,
    postgresEnvironment,
    backupPassphrase,
    storageBackupRoot,
    stopWriterServices,
    startAllServices,
    waitForPublicReadiness,
  },
) {
  if (!/^[A-Za-z0-9_.-]+$/.test(backupId)) {
    throw new OperatorError("Backup ID is invalid");
  }
  const restoreRoot = path.join(stateRoot, "restore", backupId);
  await rm(restoreRoot, { recursive: true, force: true });
  await mkdir(restoreRoot, { recursive: true });
  let source = path.join(backupsDirectory, backupId, "backup.tar.gz.enc");
  if (!(await pathExists(source))) {
    const location = createBackupLocation(
      await readBackupSettings(stateRoot),
      installRoot,
    );
    if (!location) throw new OperatorError(`Backup ${backupId} not found`);
    source = path.join(restoreRoot, "backup.tar.gz.enc");
    log(`Fetching backup ${backupId} from ${location.id}`);
    await location.download(backupId, source);
  }
  const archivePath = path.join(restoreRoot, "backup.tar.gz");
  const passphrase = backupPassphrase();
  // Decrypt and unpack before stopping services or touching database/storage
  // so a wrong recovery key never alters instance data.
  try {
    await run(
      "openssl",
      [
        "enc",
        "-d",
        "-aes-256-cbc",
        "-pbkdf2",
        "-iter",
        "250000",
        "-in",
        source,
        "-out",
        archivePath,
        "-pass",
        passphrase.argument,
      ],
      { env: passphrase.env, quiet: true },
    );
    await run("tar", ["-xzf", archivePath, "-C", restoreRoot], { quiet: true });
  } catch (error) {
    await rm(restoreRoot, { recursive: true, force: true }).catch(
      () => undefined,
    );
    if (
      error?.code !== "ENOENT" &&
      DECRYPTION_FAILURE_PATTERN.test(messageOf(error))
    ) {
      throw wrongRecoveryKeyError(backupId, passphrase);
    }
    throw error;
  }
  const managedDeployment = operationsEnv.MEMEX_MANAGED_DEPLOYMENT === "true";

  const { databaseNameValue, databaseOwnerValue } =
    readRestoreTarget(operationsEnv);
  const databaseName = quotePostgresIdentifier(databaseNameValue);
  const databaseOwner = quotePostgresIdentifier(databaseOwnerValue);
  // The database superuser renames and recreates the database.
  const adminUser = "postgres";
  const restoreSuffix = randomUUID().replaceAll("-", "");
  const previousDatabaseValue = `memex_previous_${restoreSuffix}`;
  const previousDatabase = quotePostgresIdentifier(previousDatabaseValue);
  const psql = await resolvePostgresTool("psql");
  const pgRestore = await resolvePostgresTool("pg_restore");
  const postgresPassword = postgresEnvironment();
  const runAdminSql = (...commands) =>
    run(
      psql,
      [
        ...postgresConnectionArguments("template1", adminUser),
        "--set",
        "ON_ERROR_STOP=1",
        ...commands.flatMap((command) => ["--command", command]),
      ],
      { env: postgresPassword, quiet: true },
    );
  const terminateConnections = (name) =>
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${name}' AND pid <> pg_backend_pid()`;
  const restoredStorageRoot = path.join(restoreRoot, "storage");
  const storageRoot = storageBackupRoot();
  const storageSnapshotRoot = path.join(
    storageRoot,
    `.memex-before-restore-${restoreSuffix}`,
  );
  const hasLocalStorage = await pathExists(restoredStorageRoot);
  let originalDatabaseDisabled = false;
  let originalDatabaseRenamed = false;
  let storageSnapshotCreated = false;
  let storageSnapshotComplete = false;
  let restartingServices = false;

  if (!managedDeployment) {
    try {
      await stopWriterServices();
    } catch (error) {
      throw new Error(
        "Could not prepare Memex services for restore. Memex services may be stopped. Run memex start to start them again.",
        { cause: error },
      );
    }
  }

  try {
    await runAdminSql(
      `ALTER DATABASE ${databaseName} WITH ALLOW_CONNECTIONS false`,
    );
    originalDatabaseDisabled = true;
    await runAdminSql(
      terminateConnections(databaseNameValue),
      `ALTER DATABASE ${databaseName} RENAME TO ${previousDatabase}`,
    );
    originalDatabaseRenamed = true;
    // pg_cron can only be restored into the database named by cron.database_name.
    await runAdminSql(
      `CREATE DATABASE ${databaseName} WITH OWNER ${databaseOwner} TEMPLATE template0`,
    );
    await run(
      pgRestore,
      [
        ...postgresConnectionArguments(databaseNameValue, adminUser),
        "--exit-on-error",
        path.join(restoreRoot, "database.dump"),
      ],
      { env: postgresPassword },
    );

    if (hasLocalStorage) {
      await mkdir(storageRoot, { recursive: true });
      await mkdir(storageSnapshotRoot);
      storageSnapshotCreated = true;
      for (const entry of await readdir(storageRoot)) {
        if (path.join(storageRoot, entry) === storageSnapshotRoot) {
          continue;
        }
        await rename(
          path.join(storageRoot, entry),
          path.join(storageSnapshotRoot, entry),
        );
      }
      storageSnapshotComplete = true;
      await restoreServiceFiles(
        stateRoot,
        restoredStorageRoot,
        storageRoot,
        run,
      );
    }

    if (!managedDeployment) {
      restartingServices = true;
      await startAllServices();
      await waitForPublicReadiness();
    }
    await atomicJson(path.join(stateRoot, "last-restore.json"), {
      backupId,
      completedAt: new Date().toISOString(),
      configurationRestored: false,
      localStorageRestored: hasLocalStorage,
    });
  } catch (error) {
    if (restartingServices) {
      try {
        await stopWriterServices();
      } catch (stopError) {
        const storageSnapshot = storageSnapshotCreated
          ? ` Storage snapshot kept at "${storageSnapshotRoot}".`
          : "";
        throw new Error(
          `Restore failed. Rollback did not run because Memex writer services could not be stopped safely (${stopError}). Rollback database "${previousDatabaseValue}" was kept.${storageSnapshot}`,
          { cause: error },
        );
      }
    }
    if (originalDatabaseDisabled) {
      await runAdminSql(
        ...(originalDatabaseRenamed
          ? [
              `DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`,
              `ALTER DATABASE ${previousDatabase} RENAME TO ${databaseName}`,
            ]
          : []),
        `ALTER DATABASE ${databaseName} WITH ALLOW_CONNECTIONS true`,
      ).catch((rollbackError) => {
        log(`Database rollback failed: ${rollbackError}`);
      });
    }
    if (storageSnapshotCreated) {
      if (storageSnapshotComplete) {
        for (const entry of await readdir(storageRoot)) {
          if (path.join(storageRoot, entry) === storageSnapshotRoot) {
            continue;
          }
          await rm(path.join(storageRoot, entry), {
            recursive: true,
            force: true,
          });
        }
      }
      for (const entry of await readdir(storageSnapshotRoot)) {
        await rename(
          path.join(storageSnapshotRoot, entry),
          path.join(storageRoot, entry),
        );
      }
      await rm(storageSnapshotRoot, { recursive: true, force: true });
    }
    if (!managedDeployment) {
      await startAllServices().catch((restartError) =>
        log(`Service restart failed: ${restartError}`),
      );
    }
    throw error;
  }
  // After the success record is written, a cleanup error must never roll back the restore.
  await runAdminSql(`DROP DATABASE ${previousDatabase} WITH (FORCE)`);
  if (storageSnapshotCreated) {
    await rm(storageSnapshotRoot, { recursive: true, force: true });
  }
  await rm(restoreRoot, { recursive: true, force: true });
  log(
    `Restore ${backupId} completed${managedDeployment ? ". Start the services that you stopped" : ""}`,
  );
}
