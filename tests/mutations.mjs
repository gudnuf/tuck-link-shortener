// Proves the tests can fail. Each entry in tests/mutations.json plants one bug
// in a temp copy of src/ and runs only the test named to catch it. The run
// fails if that test stays green, or if the anchor text no longer matches
// exactly once (a stale mutation after a refactor). The working tree is never
// written, so an interrupted run leaves nothing to restore.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const mutations = JSON.parse(readFileSync(join(ROOT, "tests/mutations.json"), "utf8"));
const copy = mkdtempSync(join(tmpdir(), "tuck-mutations-"));
process.on("exit", () => rmSync(copy, { recursive: true, force: true }));
// Without handlers a Ctrl-C kills node before "exit" runs. With them, node
// survives until the interrupted test returns, then exits below.
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {});
for (const dir of ["src", "tests", "migrations"]) cpSync(join(ROOT, dir), join(copy, dir), { recursive: true });

// "file.test.mjs: name" is a node test; anything else is a tests/unit id.
function run(test) {
  const [file, name] = test.split(".test.mjs: ");
  const res = name
    ? spawnSync("node", ["--test", "--test-reporter=tap", `--test-name-pattern=^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, `${file}.test.mjs`],
        { cwd: copy, encoding: "utf8" })
    : spawnSync("uv", ["run", "--project", ROOT, "python", "-B", "-m", "unittest", test],
        { cwd: join(copy, "tests/unit"), encoding: "utf8" });
  // Ctrl-C also kills the test; a killed test is not a caught mutation.
  if (res.signal) process.exit(130);
  const out = res.stdout + res.stderr;
  // A pattern or id that matches nothing would otherwise look like a pass.
  const ran = name ? /^# pass 1$/m.test(out) || /^# fail 1$/m.test(out) : /^Ran 1 test/m.test(out);
  return { green: res.status === 0, ran, out };
}

const problems = [];
for (const test of new Set(mutations.map((m) => m.test))) {
  const { green, ran, out } = run(test);
  if (!green || !ran) problems.push(`baseline: ${test} must run once and pass unmutated\n${out}`);
}

for (const m of mutations.filter(() => problems.length === 0)) {
  const path = join(copy, m.file);
  const original = readFileSync(path, "utf8");
  const found = original.split(m.find).length - 1;
  if (found !== 1) {
    problems.push(`stale mutation (${m.why}): anchor found ${found} times in ${m.file}: ${m.find}`);
    continue;
  }
  writeFileSync(path, original.replace(m.find, () => m.replace));
  const { green, ran, out } = run(m.test);
  writeFileSync(path, original);
  if (/SyntaxError|IndentationError/.test(out)) problems.push(`broken mutation (${m.why}): it does not compile`);
  else if (green || !ran) problems.push(`missed (${m.why}): ${m.test} stayed green`);
  console.log(`${green ? "MISSED" : "caught"}  ${m.file}  ${m.why}\n        ${m.test}`);
}

if (problems.length) {
  console.error(`\n${problems.join("\n")}`);
  process.exit(1);
}
console.log(`\nAll ${mutations.length} mutations turned their test red.`);
