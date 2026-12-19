// Owns a real local Tuck process: migrate D1, start `pywrangler dev` on a free
// port with an absolute state directory, wait until it answers, and stop the
// whole process group (workerd included) on stop() or on exit.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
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
});
// Ctrl-C or a runner's SIGTERM skips "exit" handlers unless we exit ourselves.
// A caller with its own handlers (serve.mjs) cleans up itself.
function exitOnSignals() {
  for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    if (process.listenerCount(sig) === 0) process.once(sig, () => process.exit(code));
  }
}

// `vars` become `--var KEY:VALUE` flags (Worker env bindings), e.g. paid mode.
export async function startTuck({ stateDir, port, vars = {}, readyTimeoutMs = 180_000 } = {}) {
  exitOnSignals();
  stateDir = resolve(stateDir ?? tempState());
  port ??= await freePort();
  const migrate = spawnSync(
    "uv",
    ["run", "pywrangler", "d1", "migrations", "apply", "DB", "--local", "--persist-to", stateDir],
    { cwd: ROOT, env: ENV, encoding: "utf8" },
  );
  if (migrate.status !== 0) {
    throw new Error(`migrations failed (${migrate.status}):\n${migrate.stdout}\n${migrate.stderr}`);
  }

  const inspector = await freePort(9700, 9999);
  const child = spawn(
    "uv",
    ["run", "pywrangler", "dev", "--persist-to", stateDir, "--port", String(port),
      "--inspector-port", String(inspector),
      ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])],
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
    try {
      const res = await fetch(`${origin}/`, { redirect: "manual" });
      await res.arrayBuffer();
      ready = res.status < 500;
    } catch {
      // Not listening yet.
    }
    if (!ready) await new Promise((r) => setTimeout(r, 250));
  }
  if (!ready) {
    killGroup(child, "SIGKILL");
    live.delete(child);
    throw new Error(`Tuck did not become ready on ${origin}:\n${log}`);
  }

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

  return { origin, port, stateDir, stop, log: () => log };
}
