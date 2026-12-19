// A real local Tuck with a fresh temp state directory, removed again on
// shutdown. Playwright's webServer passes TUCK_PORT, because its config needs
// the URL up front; without it the harness picks a free port itself.
//   TUCK_PORT=8810 node tests/support/serve.mjs
// TUCK_VARS, a JSON object, becomes Worker env bindings (paid mode).
// Prints "tuck ready on <origin> (state <dir>)" once it answers.
import { removeState, startTuck, tempState } from "./tuck.mjs";

const port = process.env.TUCK_PORT ? Number(process.env.TUCK_PORT) : undefined;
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

tuck = await startTuck({ stateDir, port, vars: JSON.parse(process.env.TUCK_VARS ?? "{}") });
console.log(`tuck ready on ${tuck.origin} (state ${stateDir})`);
