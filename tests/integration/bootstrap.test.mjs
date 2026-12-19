// scripts/bootstrap refuses a busy port and suggests another. The suggestion
// must not be the busy port itself.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { after, test } from "node:test";
import { freePort, removeState, ROOT, tempState } from "../support/tuck.mjs";

const state = tempState("tuck-busy-port");
const server = createServer();

after(() => {
  server.close();
  removeState(state);
});

test("a busy port is refused with a suggestion of a different port", async () => {
  const busy = await freePort();
  await new Promise((ok) => server.listen(busy, "127.0.0.1", ok));

  const run = spawnSync("bash", [join(ROOT, "scripts/bootstrap")], {
    env: { ...process.env, TUCK_PORT: String(busy), TUCK_STATE: state },
    encoding: "utf8",
    timeout: 30_000,
  });

  assert.equal(run.status, 1);
  assert.match(run.stderr, new RegExp(`port ${busy} is already in use`));
  assert.match(run.stderr, new RegExp(`\\(e\\.g\\. TUCK_PORT=${busy + 1}\\)`));
});
