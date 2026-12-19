// `npm run test:nostr`: gates bot/ on fmt and clippy, starts the paid stack
// (paid-mode Tuck, the wallet service on live Testnut, a funded disposable
// payer; see paid-stack.mjs), then runs `cargo test -p bot` against it.
// The Rust tests start their own nostr-rs-relay per test. Needs the dev shell:
//   nix develop -c npm run test:nostr
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { buildRust, startPaidStack, step } from "./paid-stack.mjs";
import { ROOT } from "./tuck.mjs";

const manifest = join(ROOT, "bot", "Cargo.toml");

function run(args, env = process.env) {
  const r = spawnSync("cargo", args, { cwd: ROOT, env, stdio: "inherit" });
  if (r.error) throw new Error(`cargo not found (${r.error.code}); run inside \`nix develop\``);
  return r.status ?? 1;
}

if (spawnSync("nostr-rs-relay", ["--version"]).error) {
  throw new Error("nostr-rs-relay not on PATH; run inside `nix develop`");
}
for (const args of [
  ["fmt", "--manifest-path", manifest, "--check"],
  ["clippy", "--manifest-path", manifest, "--all-targets", "--", "-D", "warnings"],
]) {
  const status = run(args);
  if (status !== 0) process.exit(status);
}

await step("cargo build", () => buildRust());
const stack = await startPaidStack({ label: "tuck-nostr" });
let status = 1;
try {
  await step("payer funding", () => stack.payer("fund", 32));
  const before = await stack.balance();
  status = run(["test", "--manifest-path", manifest, "-p", "bot"], {
    ...process.env,
    TUCK_BOT_TEST_WORKER: stack.tuck.origin,
    TUCK_BOT_TEST_SECRET: stack.botSecret,
    TUCK_BOT_TEST_PAYER: join(ROOT, "target", "debug", "examples", "payer"),
    TUCK_BOT_TEST_PAYER_STATE: stack.payerDir,
  });
  // The DM checkout settled once, read from the wallet's own state.
  const now = await stack.balance();
  const delta = now.merchant_sat - before.merchant_sat;
  console.log(`wallet: merchant +${delta} sat over the bot tests`);
  if (status === 0 && delta !== 10) {
    console.error(`expected merchant +10, got +${delta}`);
    status = 1;
  }
} finally {
  await stack.stop();
}
process.exit(status);
