import { statSync } from "node:fs";

function serviceOwner(stateRoot) {
  return process.getuid?.() === 0 ? statSync(stateRoot) : undefined;
}

export function serviceOwnership(stateRoot, target) {
  const owner = serviceOwner(stateRoot);
  return owner ? ["-R", `${owner.uid}:${owner.gid}`, target] : undefined;
}
