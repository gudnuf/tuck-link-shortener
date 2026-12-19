// The CPython unit tests in tests/unit (in-memory D1, injected code
// generator), run here so `npm run test:integration` covers them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { ROOT } from "../support/tuck.mjs";

test("tests/unit passes under CPython", () => {
  const res = spawnSync("uv", ["run", "python", "-B", "-m", "unittest", "discover", "-s", "tests/unit", "-v"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /\nOK\n?$/);
});
