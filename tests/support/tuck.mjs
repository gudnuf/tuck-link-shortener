// Owns a real local Tuck process: migrate D1, start `pywrangler dev` on a free
// port with an absolute state directory, wait until it answers, and stop the
// whole process group (workerd included) on stop() or on exit.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

const ENV = { ...process.env, WRANGLER_SEND_METRICS: "false", NO_COLOR: "1", FORCE_COLOR: "0" };
const live = new Set();

// Ports 8787-8799 belong to other lanes; Lane D stays at 8800 and above.
function portIsFree(port) {
  return new Promise((ok) => {
    const s = createServer();
    s.once("error", () => ok(false));
    s.listen(port, () => s.close(() => ok(true)));
  });
}

export async function freePort(lo = 8800, hi = 9700) {
  for (let i = 0; i < 200; i++) {
    const port = lo + Math.floor(Math.random() * (hi - lo));
    if (await portIsFree(port)) return port;
  }
  throw new Error("no free port");
}

export function tempState(label = "tuck-state") {
  return mkdtempSync(join(tmpdir(), `${label}-`));
}

export function removeState(dir) {
  rmSync(dir, { recursive: true, force: true });
}

function killGroup(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch {
    // Group already gone.
  }
}

process.on("exit", () => {
  for (const child of live) killGroup(child, "SIGKILL");
  if (holdingLock) rmSync(SYNC_LOCK, { recursive: true, force: true });
});
// Ctrl-C or a runner's SIGTERM skips "exit" handlers unless we exit ourselves.
// A caller with its own handlers (serve.mjs) cleans up itself.
function exitOnSignals() {
  for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    if (process.listenerCount(sig) === 0) process.once(sig, () => process.exit(code));
  }
}

// `pywrangler dev` syncs .venv-workers and python_modules when they are
// missing. node --test and Playwright start several servers at once, and on a
// fresh clone they race to create the same venv ("A virtual environment already
// exists"). So sync once under a cross-process lock first: the holder does the
// real work, and each later run finds the sync tokens current and returns.
const SYNC_LOCK = join(tmpdir(), `tuck-sync-${createHash("sha256").update(ROOT).digest("hex").slice(0, 12)}.lock`);
let synced;
let holdingLock = false;

async function syncOnce() {
  synced ??= (async () => {
    const deadline = Date.now() + 600_000;
    for (;;) {
      try {
        mkdirSync(SYNC_LOCK);
        holdingLock = true;
        break;
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
      }
      // A holder killed mid-sync leaves the lock behind; a sync never takes this long.
      try {
        if (Date.now() - statSync(SYNC_LOCK).mtimeMs > 300_000) rmSync(SYNC_LOCK, { recursive: true, force: true });
      } catch {
        // Released between the two calls.
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${SYNC_LOCK}`);
      await new Promise((r) => setTimeout(r, 200));
    }
    try {
      const res = spawnSync("uv", ["run", "pywrangler", "sync"], { cwd: ROOT, env: ENV, encoding: "utf8" });
      if (res.status !== 0) throw new Error(`pywrangler sync failed (${res.status}):\n${res.stdout}\n${res.stderr}`);
    } finally {
      rmSync(SYNC_LOCK, { recursive: true, force: true });
      holdingLock = false;
    }
  })();
  return synced;
}

// Starts `pywrangler dev` on one port and waits until our own wrangler holds
// it and answers. Resolves either way; the caller decides what a failure means.
async function launch(stateDir, port, vars, envFile, readyTimeoutMs) {
  const inspector = await freePort(9700, 9999);
  const child = spawn(
    "uv",
    ["run", "pywrangler", "dev", "--persist-to", stateDir, "--port", String(port),
      "--inspector-port", String(inspector),
      ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`]),
      ...(envFile ? ["--env-file", envFile] : [])],
    { cwd: ROOT, env: ENV, detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  live.add(child);
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const exited = new Promise((ok) => child.once("exit", ok));

  const origin = `http://localhost:${port}`;
  const deadline = Date.now() + readyTimeoutMs;
  let ready = false;
  while (!ready && Date.now() < deadline) {
    if (child.exitCode !== null) break;
    // Other lanes run Tuck on ports in this range too. Until our own wrangler
    // says it holds the port, an answer there may come from someone else's
    // server and its database.
    if (!log.includes(`Ready on ${origin}`)) {
      await new Promise((r) => setTimeout(r, 250));
      continue;
    }
    try {
      const res = await fetch(`${origin}/`, { redirect: "manual" });
      await res.arrayBuffer();
      ready = res.status < 500;
    } catch {
      // Not listening yet.
    }
    if (!ready) await new Promise((r) => setTimeout(r, 250));
  }
  return { child, exited, origin, ready, log: () => log };
}

// `vars` become `--var KEY:VALUE` flags (Worker env bindings), e.g. paid mode.
// `envFile` is passed as `--env-file`: secrets go there, off the command line.
export async function startTuck({ stateDir, port, vars = {}, envFile, readyTimeoutMs = 180_000 } = {}) {
  exitOnSignals();
  await syncOnce();
  stateDir = resolve(stateDir ?? tempState());
  const migrate = spawnSync(
    "uv",
    ["run", "pywrangler", "d1", "migrations", "apply", "DB", "--local", "--persist-to", stateDir],
    { cwd: ROOT, env: ENV, encoding: "utf8" },
  );
  if (migrate.status !== 0) {
    throw new Error(`migrations failed (${migrate.status}):\n${migrate.stdout}\n${migrate.stderr}`);
  }

  // freePort() can only say a port was free a moment ago; a parallel test file
  // or another lane may bind it before wrangler does. Wrangler then exits with
  // "Address already in use", and a port we picked ourselves can be re-picked.
  const pickPort = port === undefined;
  let child, exited, origin, log, ready;
  for (let attempt = 1; ; attempt++) {
    const tryPort = pickPort ? await freePort() : port;
    ({ child, exited, origin, log, ready } = await launch(stateDir, tryPort, vars, envFile, readyTimeoutMs));
    if (ready) break;
    killGroup(child, "SIGKILL");
    live.delete(child);
    if (!(pickPort && attempt < 5 && log().includes("Address already in use"))) {
      throw new Error(`Tuck did not become ready on ${origin}:\n${log()}`);
    }
  }
  port = Number(new URL(origin).port);

  async function stop() {
    if (child.exitCode === null && child.signalCode === null) {
      killGroup(child, "SIGTERM");
      const timer = setTimeout(() => killGroup(child, "SIGKILL"), 10_000);
      await exited;
      clearTimeout(timer);
    }
    // workerd may outlive the parent briefly; reap the rest of the group.
    killGroup(child, "SIGKILL");
    live.delete(child);
    for (let i = 0; i < 40 && !(await portIsFree(port)); i++) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  // Runs SQL against this instance's local D1 (used to cause a real database
  // failure, e.g. renaming the links table away and back).
  function sql(command) {
    const res = spawnSync(
      "uv",
      ["run", "pywrangler", "d1", "execute", "DB", "--local", "--persist-to", stateDir, "--command", command],
      { cwd: ROOT, env: ENV, encoding: "utf8" },
    );
    if (res.status !== 0) throw new Error(`d1 execute failed (${res.status}):\n${res.stdout}\n${res.stderr}`);
  }

  return { origin, port, stateDir, stop, sql, log };
}
