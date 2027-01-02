import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import {
  buildReplacementContainerSpec,
  createDockerClient,
  DockerApiError,
} from "./docker-client.mjs";

export async function runSelfUpgrade({
  docker,
  targetContainerId,
  targetImage,
  delayMs = 1_000,
}) {
  if (!targetContainerId || !targetImage) {
    throw new DockerApiError(
      "invalid_arguments",
      "Self-upgrade requires a target container ID and pinned image",
    );
  }
  const current = await docker.inspectContainer(targetContainerId);
  const originalName = current.Name.replace(/^\/+/, "");
  const backupName = `${originalName}-previous-${Date.now()}`;
  const spec = buildReplacementContainerSpec(current, targetImage);

  // Give the calling updater HTTP handler a moment to flush before stopping it.
  if (delayMs > 0) await sleep(delayMs);
  await docker.stopContainer(current.Id, 30);
  await docker.renameContainer(current.Id, backupName);

  let created = null;
  try {
    created = await docker.createContainer(originalName, spec);
    await docker.startContainer(created.Id);
    await docker.waitContainerHealthy(created.Id, { timeoutMs: 90_000 });
    await docker
      .removeContainer(current.Id, { force: true })
      .catch(() => undefined);
  } catch (error) {
    if (created?.Id) {
      await docker.stopContainer(created.Id, 15).catch(() => undefined);
      await docker
        .removeContainer(created.Id, { force: true })
        .catch(() => undefined);
    }
    await docker.renameContainer(current.Id, originalName);
    await docker.startContainer(current.Id);
    throw error;
  }
}

async function main() {
  const [targetContainerId, targetImage] = process.argv.slice(2);
  const docker = createDockerClient();
  await runSelfUpgrade({ docker, targetContainerId, targetImage });
}

if (import.meta.main) {
  main().catch((error) => {
    const safeMessage =
      error instanceof DockerApiError
        ? `${error.code}: ${error.message}`
        : "self_upgrade_failed";
    process.stderr.write(`[memex-updater:self-upgrade] ${safeMessage}\n`);
    process.exitCode = 1;
  });
}
