// @effect-diagnostics nodeBuiltinImport:off -- this gate shells out to git diff.
// Compatibility gate for the bot seam. It does not merge upstream and it does not sign a release.
import * as NodeChildProcess from "node:child_process";
import * as NodeProcess from "node:process";

import { contractDiffViolations, persistenceTouched } from "@t3tools/bots/seam";

const root = NodeProcess.cwd();
const diffFiles = NodeChildProcess.execFileSync("git", ["diff", "--name-only", "main...HEAD"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\n")
  .filter((file) => file !== "");
const contractDiff = NodeChildProcess.execFileSync(
  "git",
  ["diff", "-U0", "main...HEAD", "--", "packages/contracts"],
  { cwd: root, encoding: "utf8" },
);

const persistence = persistenceTouched(diffFiles);
const contracts = contractDiffViolations(contractDiff);
const failed = persistence.length > 0 || contracts.length > 0;

if (persistence.length > 0) {
  NodeProcess.stderr.write(`Persistence files changed:\n${persistence.join("\n")}\n`);
}
if (contracts.length > 0) {
  NodeProcess.stderr.write(`Contracts diff is outside managedByBotId:\n${contracts.join("\n")}\n`);
}
if (!failed) {
  NodeProcess.stdout.write("bots-compat: seam ok\n");
}
NodeProcess.exit(failed ? 1 : 0);
