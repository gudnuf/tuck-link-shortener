// Persistence across restarts (PLAN.md §8 M3): stop and restart on the same
// state directory keeps the count and destination; a second directory does
// not contain the code; reopening the first directory still has its data.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { client } from "../support/http.mjs";
import { removeState, startTuck, tempState } from "../support/tuck.mjs";

const DEST = "https://example.com/persist?k=v#here";
const first = tempState("tuck-restart-a");
const second = tempState("tuck-restart-b");
let running;

after(async () => {
  await running?.stop();
  removeState(first);
  removeState(second);
});

async function boot(stateDir) {
  await running?.stop();
  running = await startTuck({ stateDir });
  return client(running.origin);
}

test("data survives a restart and stays in its own state directory", { timeout: 600_000 }, async () => {
  let c = await boot(first);
  const code = await c.create(DEST);
  for (let i = 0; i < 3; i++) assert.equal((await c.request(`/${code}`)).status, 302);
  assert.equal((await c.row(code)).count, 3);

  c = await boot(first);
  const again = await c.request(`/${code}`, { method: "HEAD" });
  assert.equal(again.status, 302);
  assert.equal(again.headers.get("location"), DEST);
  assert.equal((await c.row(code)).count, 3);

  c = await boot(second);
  assert.equal((await c.request(`/${code}`, { method: "HEAD" })).status, 404);
  assert.equal((await c.rows()).length, 0);

  c = await boot(first);
  assert.equal((await c.request(`/${code}`)).status, 302);
  assert.equal((await c.row(code)).count, 4);
});
