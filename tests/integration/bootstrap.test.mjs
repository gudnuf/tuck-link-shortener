// scripts/bootstrap refuses a busy port and suggests another. The suggestion
// must not be the busy port itself. In a real terminal it migrates a fresh
// database without asking for confirmation, and leaves node_modules alone.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { after, test } from "node:test";
import { freePort, removeState, ROOT, tempState } from "../support/tuck.mjs";

const state = tempState("tuck-busy-port");
const ttyState = tempState("tuck-tty");
const server = createServer();

after(() => {
  server.close();
  removeState(state);
  removeState(ttyState);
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

// Wrangler prompts before applying migrations only when stdout is a terminal,
// so the check needs a pseudo-terminal. BSD and util-linux `script` differ.
function underTerminal(argv) {
  const which = spawnSync("sh", ["-c", "command -v script"]);
  if (which.status !== 0) return null;
  if (process.platform === "darwin") return ["script", ["-q", "/dev/null", ...argv]];
  return ["script", ["-qec", argv.map((a) => `'${a}'`).join(" "), "/dev/null"]];
}

test("bootstrap migrates a fresh database in a terminal without a prompt", async (t) => {
  const cmd = underTerminal(["bash", join(ROOT, "scripts/bootstrap")]);
  if (!cmd) return t.skip("`script` is not available");
  const port = await freePort();
  const wrangler = join(ROOT, "node_modules/.bin/wrangler");
  const before = statSync(wrangler).ino;

  // stdin is /dev/null, so nobody can answer a prompt. Once the server
  // starts, SIGTERM to bootstrap runs its trap, which stops the server's
  // process group.
  const child = spawn(cmd[0], cmd[1], {
    env: { ...process.env, TUCK_PORT: String(port), TUCK_STATE: ttyState, TUCK_SKIP_INSTALL: "1", NO_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let out = "";
  const done = new Promise((ok) => child.on("close", ok));
  const started = new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(new Error(`no dev server after 60 s:\n${out}`)), 60_000);
    const read = (chunk) => {
      out += chunk;
      if (out.includes("starting dev server")) {
        clearTimeout(timer);
        ok();
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("close", () => {
      clearTimeout(timer);
      ok();
    });
  });
  try {
    await started;
    spawnSync("pkill", ["-TERM", "-P", String(child.pid)]);
    await done;
  } finally {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }

  // Other test files run `npx wrangler` (through pywrangler) at the same time,
  // so an `npm ci` here deletes their wrangler mid-run.
  assert.equal(statSync(wrangler).ino, before, "bootstrap reinstalled node_modules");
  assert.doesNotMatch(out, /About to apply/);
  assert.match(out, /0001_links\.sql.*✅/);
  const stray = spawnSync("pgrep", ["-f", ttyState], { encoding: "utf8" });
  assert.equal(stray.stdout.trim(), "", "no process outlives bootstrap");
});
