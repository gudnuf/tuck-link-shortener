// The real paid stack for the opt-in live suites (`npm run test:paid-live`,
// `npm run test:nostr`): the wallet service on loopback against live Testnut,
// a paid-mode Tuck, and the payer helper (wallet/examples/payer.rs).
// Secrets and the test mnemonic are generated per run into a 0700 temp
// directory, reach the processes through the environment or a 0600 env file,
// and are never printed. Needs the dev shell (cargo): `nix develop -c ...`.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { ROOT, freePort, removeState, startTuck, tempState } from "./tuck.mjs";

const BIN = join(ROOT, "target", "debug");

// The test-hooks build reads TUCK_WALLET_TEST_CRASH_AT; without it set, it
// behaves like the release wallet.
export function buildRust() {
  const r = spawnSync(
    "cargo",
    ["build", "--locked", "-p", "wallet", "--features", "test-hooks", "--bin", "wallet", "--example", "payer"],
    { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"] },
  );
  if (r.error) throw new Error(`cargo not found (${r.error.code}); run inside \`nix develop\``);
  if (r.status !== 0) throw new Error(`cargo build failed (${r.status})`);
}

function listening(port) {
  return new Promise((ok) => {
    const s = connect(port, "127.0.0.1");
    s.once("connect", () => s.end(() => ok(true)));
    s.once("error", () => ok(false));
  });
}

function startWallet(dir, port, secret, crashAt) {
  const env = {
    ...process.env,
    TUCK_WALLET_SECRET: secret,
    TUCK_WALLET_TEST_MNEMONIC: readFileSync(join(dir, "wallet.mnemonic"), "utf8"),
    TUCK_WALLET_STATE: join(dir, "wallet"),
    TUCK_WALLET_ADDR: `127.0.0.1:${port}`,
    NO_COLOR: "1",
  };
  if (crashAt) env.TUCK_WALLET_TEST_CRASH_AT = crashAt;
  const child = spawn(join(BIN, "wallet"), [], { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const exited = new Promise((ok) => child.once("exit", (code) => ok(code)));
  return { child, exited, log: () => log };
}

export async function startPaidStack({ label = "tuck-paid" } = {}) {
  const dir = tempState(label);
  chmodSync(dir, 0o700);
  const secret = randomBytes(32).toString("hex");
  const botSecret = randomBytes(32).toString("hex");
  const made = spawnSync(join(BIN, "wallet"), ["new-test-mnemonic", join(dir, "wallet.mnemonic")]);
  if (made.status !== 0) throw new Error("wallet new-test-mnemonic failed");
  const port = await freePort(9100, 9600);
  const url = `http://127.0.0.1:${port}`;
  const envFile = join(dir, "worker.env");
  writeFileSync(envFile, `PAID_MODE=on\nWALLET_URL=${url}\nWALLET_SECRET=${secret}\nBOT_SECRET=${botSecret}\n`,
    { mode: 0o600 });

  const logs = [];
  let wallet;
  // A failed run must not leave a wallet listening.
  process.on("exit", () => {
    try {
      process.kill(-wallet.child.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  });
  async function up(crashAt) {
    wallet = startWallet(dir, port, secret, crashAt);
    const deadline = Date.now() + 60_000;
    while (!(await listening(port))) {
      if (wallet.child.exitCode !== null || Date.now() > deadline) {
        throw new Error(`wallet did not start:\n${wallet.log()}`);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    logs.push(wallet.log);
    return wallet;
  }
  async function down() {
    if (wallet.child.exitCode === null && wallet.child.signalCode === null) {
      process.kill(-wallet.child.pid, "SIGTERM");
    }
    await wallet.exited;
  }
  await up();
  const tuck = await startTuck({ stateDir: join(dir, "d1"), envFile });

  async function walletGet(path) {
    const res = await fetch(url + path, { headers: { authorization: `Bearer ${secret}` } });
    return { status: res.status, body: await res.json() };
  }

  return {
    tuck,
    botSecret,
    payerDir: join(dir, "payer"),
    wallet: () => wallet,
    // Restarts the wallet on the same port, state and seed.
    async restartWallet(crashAt) {
      await down();
      return up(crashAt);
    },
    async balance() {
      const { status, body } = await walletGet("/v1/balance");
      if (status !== 200) throw new Error(`balance: ${status} ${body.code}`);
      return body;
    },
    // Runs the payer helper; it prints one JSON line with no token in it.
    payer(...args) {
      const r = spawnSync(join(BIN, "examples", "payer"), [join(dir, "payer"), ...args.map(String)],
        { encoding: "utf8", timeout: 120_000 });
      const out = JSON.parse(r.stdout || "{}");
      if (r.status !== 0) throw new Error(`payer ${args[0]}: ${out.error ?? r.stderr}`);
      return out;
    },
    // Every wallet log line so far, for the "no secrets in logs" checks.
    walletLogs: () => logs.map((l) => l()).join(""),
    secrets: () => [secret, botSecret, readFileSync(join(dir, "wallet.mnemonic"), "utf8").trim()],
    async stop() {
      await tuck.stop();
      await down();
      removeState(dir);
    },
  };
}
