import { randomUUID } from "node:crypto";
import { readdirSync, writeFileSync } from "node:fs";
import { migrationId } from "../../server/scripts/database/migration-plan.mjs";

const [, , name, extra] = process.argv;
if (!name || extra !== undefined || !/^[a-z][a-z0-9_]{0,119}$/.test(name)) {
  throw new Error("Usage: pnpm run db:migration add_search_index");
}
const dir = "server/database/migrations";
// The timestamp orders migrations within one pull request. The UUID lets
// separate worktrees start from the same clock reading.
const latest = readdirSync(dir).filter(migrationId).sort().at(-1);
let now = new Date();
if (latest) {
  const stamp = latest.slice(1, 18);
  const date = stamp.replace(
    /^(....)(..)(..)(..)(..)(..)(...)$/,
    "$1-$2-$3T$4:$5:$6.$7Z",
  );
  now = new Date(Math.max(now.getTime(), Date.parse(date) + 1));
}
const time = now.toISOString().replace(/\D/g, "");
const file = `${dir}/m${time}_${randomUUID().replaceAll("-", "")}_${name}.sql`;
writeFileSync(file, "", { flag: "wx" });
process.stdout.write(file + "\n");
