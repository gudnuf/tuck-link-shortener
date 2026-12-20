// Boots a private Tuck (fresh state) for specs that need an empty database or
// must break it, by running tests/support/serve.mjs as a child process.
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { test } from "./fixtures";

interface OwnServer {
  origin: string;
  // Runs SQL against this server's local D1 (e.g. to cause a real failure).
  sql(command: string): void;
  stop(): Promise<void>;
}

// Boots the server before the first test of the enclosing file or describe
// and stops it after the last; the returned object reads the running one.
export function useOwnServer(): Omit<OwnServer, "stop"> {
  let server: OwnServer | undefined;
  test.beforeAll(async () => {
    test.setTimeout(240_000);
    server = await startOwnServer();
  });
  test.afterAll(async () => {
    await server?.stop();
  });
  return {
    get origin() {
      return server!.origin;
    },
    sql: (command) => server!.sql(command),
  };
}

async function startOwnServer(): Promise<OwnServer> {
  // No TUCK_PORT: the harness picks the port, and picks again if it was taken.
  const { TUCK_PORT: _, ...env } = process.env;
  const child: ChildProcess = spawn(process.execPath, ["tests/support/serve.mjs"], {
    env: { ...env, TUCK_EXIT_WITH_STDIN: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let log = "";
  const [origin, stateDir] = await new Promise<[string, string]>((resolve, reject) => {
    child.stdout!.on("data", (d: Buffer) => {
      log += d;
      const ready = log.match(/tuck ready on (\S+) \(state (.+)\)/);
      if (ready) resolve([ready[1], ready[2]]);
    });
    child.stderr!.on("data", (d: Buffer) => (log += d));
    child.once("exit", (code) => reject(new Error(`serve.mjs exited (${code}) before ready:\n${log}`)));
  });
  const exited = new Promise((r) => child.once("exit", r));
  return {
    origin,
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
