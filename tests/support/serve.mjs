// Playwright webServer entry: a real local Tuck on TUCK_PORT with a fresh temp
// state directory, removed again on shutdown.
//   TUCK_PORT=8810 node tests/support/serve.mjs
import { removeState, startTuck, tempState } from "./tuck.mjs";

const port = Number(process.env.TUCK_PORT);
if (!port) throw new Error("TUCK_PORT is required");
const stateDir = tempState("tuck-e2e");
const tuck = await startTuck({ stateDir, port });
console.log(`tuck ready on ${tuck.origin} (state ${stateDir})`);

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await tuck.stop();
  removeState(stateDir);
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGHUP", shutdown);
