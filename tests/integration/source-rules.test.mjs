// Source guardrails that need no server (PLAN.md §8 "AI-risk guardrails").
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { contractNames, cssNames, tsNames, violations } from "../contract-check.mjs";
import { ROOT } from "../support/tuck.mjs";

function pythonSources() {
  const dir = join(ROOT, "src");
  return readdirSync(dir, { recursive: true })
    .filter((f) => f.endsWith(".py"))
    .map((f) => ({ file: f, text: readFileSync(join(dir, f), "utf8") }));
}

// Python string literals (single, double and triple quoted): where SQL lives.
// Whole-line comments go first so an apostrophe in prose cannot open a string.
function stringLiterals(text) {
  text = text.replace(/^\s*#.*$/gm, "");
  const re = /("""|\'\'\'|"|')((?:\\.|(?!\1)[\s\S])*?)\1/g;
  return [...text.matchAll(re)].map((m) => m[2].replace(/\s+/g, " "));
}

test("clicks is changed only by the one UPDATE … RETURNING statement", () => {
  const sql = pythonSources().flatMap((s) => stringLiterals(s.text));
  const writer = "UPDATE links SET clicks = clicks + 1 WHERE code = ? RETURNING url";
  assert.equal(sql.filter((s) => s.includes(writer)).length, 1, "the redirect statement appears exactly once");
  const writes = sql.filter((s) => /\b(UPDATE|INSERT|REPLACE|UPSERT)\b/i.test(s) && /\bclicks\b/i.test(s));
  assert.deepEqual(writes, [writer], "no other statement writes clicks");
});

test("CODE_RE and RESERVED are defined only in src/links.py", () => {
  for (const { file, text } of pythonSources()) {
    const defines = /^(CODE_RE|RESERVED)\b[^=\n]*=/m.test(text);
    assert.equal(defines, file === "links.py", file);
  }
});

// The contract check itself must be able to fail (run: npm run check:contract).
test("contract check rejects names absent from contract.html", () => {
  const names = contractNames(readFileSync(join(ROOT, "tests/fixtures/contract.html"), "utf8"));
  assert.deepEqual(violations(names, cssNames(".copy[data-state=\"copied\"], #link-42 { color: #fff }"), "ok.css"), []);
  assert.deepEqual(violations(names, cssNames(".nope, #bad, [data-x], #links[data-state=\"weird\"] {}"), "bad.css"), [
    'bad.css: class "nope" is not in tests/fixtures/contract.html',
    'bad.css: id "bad" is not in tests/fixtures/contract.html',
    'bad.css: data "data-x" is not in tests/fixtures/contract.html',
    'bad.css: state "weird" is not in tests/fixtures/contract.html',
  ]);
  const ts = 'el.classList.add("zz"); document.querySelector(`#link-${id}`); el.dataset.fooBar = "1";';
  assert.deepEqual(violations(names, tsNames(ts), "bad.ts"), [
    'bad.ts: class "zz" is not in tests/fixtures/contract.html',
    'bad.ts: data "data-foo-bar" is not in tests/fixtures/contract.html',
  ]);
});

test("every lh length in tuck.css follows a rem fallback for the same property", () => {
  // Browsers without the lh unit drop the declaration; the line before keeps
  // the error slot's height. The form error's line-height is 1.125rem.
  const fallback = { "min-height: 2lh;": "min-height: 2.25rem;", "min-height: 1lh;": "min-height: 1.125rem;" };
  const lines = readFileSync(join(ROOT, "public/assets/tuck.css"), "utf8").split("\n").map((l) => l.trim());
  const uses = lines.flatMap((line, i) => (/\d+lh\b/.test(line) ? [i] : []));
  assert.equal(uses.length, 2);
  for (const i of uses) assert.equal(lines[i - 1], fallback[lines[i]], `tuck.css line ${i + 1}`);
});
