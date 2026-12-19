// Boots a private Tuck (fresh state) for specs that need an empty database or
// must break it, by running tests/support/serve.mjs as a child process.
import { spawn, execFileSync, type ChildProcess } from "node:child_process";

export interface OwnServer {
  origin: string;
  port: number;
  // Runs SQL against this server's local D1 (e.g. to cause a real failure).
  sql(command: string): void;
  stop(): Promise<void>;
}

export async function startOwnServer(): Promise<OwnServer> {
  const port = Number(execFileSync(process.execPath, ["tests/support/print-free-port.mjs"], { encoding: "utf8" }).trim());
  const child: ChildProcess = spawn(process.execPath, ["tests/support/serve.mjs"], {
    env: { ...process.env, TUCK_PORT: String(port), TUCK_EXIT_WITH_STDIN: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let log = "";
  const stateDir = await new Promise<string>((resolve, reject) => {
    child.stdout!.on("data", (d: Buffer) => {
      log += d;
      const ready = log.match(/tuck ready on \S+ \(state (.+)\)/);
      if (ready) resolve(ready[1]);
    });
    child.stderr!.on("data", (d: Buffer) => (log += d));
    child.once("exit", (code) => reject(new Error(`serve.mjs exited (${code}) before ready:\n${log}`)));
  });
  const exited = new Promise((r) => child.once("exit", r));
  return {
    origin: `http://localhost:${port}`,
    port,
    sql(command) {
      // Piped, not ignored: a failed command throws with wrangler's stderr.
      execFileSync("uv", ["run", "pywrangler", "d1", "execute", "DB", "--local", "--persist-to", stateDir, "--command", command], {
        stdio: "pipe",
      });
    },
    async stop() {
      child.kill("SIGTERM");
      await exited;
    },
  };
}
