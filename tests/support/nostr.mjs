// `npm run test:nostr`: gates bot/ on fmt and clippy, starts a real local
// Tuck with a temp state directory, then runs `cargo test -p bot` against it.
// The Rust tests start their own nostr-rs-relay per test. Needs the dev shell:
//   nix develop -c npm run test:nostr
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { ROOT, removeState, startTuck, tempState } from "./tuck.mjs";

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

const stateDir = tempState("tuck-nostr");
let status = 1;
try {
  const tuck = await startTuck({ stateDir });
  try {
    status = run(["test", "--manifest-path", manifest, "-p", "bot"], {
      ...process.env,
      TUCK_BOT_TEST_WORKER: tuck.origin,
    });
  } finally {
    await tuck.stop();
  }
} finally {
  removeState(stateDir);
}
process.exit(status);
