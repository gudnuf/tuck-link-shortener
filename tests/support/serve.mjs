// Playwright webServer entry: a real local Tuck on TUCK_PORT with a fresh temp
// state directory, removed again on shutdown.
//   TUCK_PORT=8810 node tests/support/serve.mjs
// Prints "tuck ready on <origin>" once it answers.
import { removeState, startTuck, tempState } from "./tuck.mjs";

const port = Number(process.env.TUCK_PORT);
if (!port) throw new Error("TUCK_PORT is required");
const stateDir = tempState("tuck-e2e");
let tuck;
let stopping = false;

// Handlers go in before the boot so a signal during startup still cleans up.
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await tuck?.stop();
  removeState(stateDir);
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGHUP", shutdown);
// A spec that spawns this script sets TUCK_EXIT_WITH_STDIN, so the server
// also goes away if the spec process dies without signalling.
if (process.env.TUCK_EXIT_WITH_STDIN) {
  process.stdin.on("end", shutdown);
  process.stdin.resume();
}

tuck = await startTuck({ stateDir, port });
console.log(`tuck ready on ${tuck.origin} (state ${stateDir})`);
