// Fails if public/assets/tuck.css or client/app.ts uses a class, id or data-
// attribute name (or a data-state value) that tests/fixtures/contract.html
// does not define (PLAN.md §4 "Frozen UI contract").
//   node tests/contract-check.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("..", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");

export function contractNames(html) {
  const names = { class: new Set(), id: new Set(), data: new Set(), state: new Set(), idPrefixes: new Set() };
  html = html.replace(/<!--[\s\S]*?-->/g, "");
  for (const [, v] of html.matchAll(/\sclass="([^"]*)"/g)) v.split(/\s+/).filter(Boolean).forEach((c) => names.class.add(c));
  for (const [, v] of html.matchAll(/\sid="([^"]*)"/g)) {
    names.id.add(v);
    // #link-<id>: any numeric suffix is the same name.
    const m = v.match(/^(.*-)\d+$/);
    if (m) names.idPrefixes.add(m[1]);
  }
  for (const [, v] of html.matchAll(/\s(data-[\w-]+)/g)) names.data.add(v);
  for (const [, v] of html.matchAll(/\sdata-state="([^"]*)"/g)) names.state.add(v);
  // Fixture-only scaffolding is not part of the product contract.
  for (const c of [...names.class]) if (c.startsWith("contract-")) names.class.delete(c);
  names.data.delete("data-contract");
  return names;
}

// Names referenced by one CSS selector (or selector-like string).
export function selectorNames(sel) {
  const out = [];
  sel = sel.replace(/"[^"]*"|'[^']*'/g, (q) => q.replace(/[.#]/g, " ")); // dots in attr values
  for (const [, n] of sel.matchAll(/\.(-?[A-Za-z_][\w-]*)/g)) out.push(["class", n]);
  for (const [, n] of sel.matchAll(/#(-?[A-Za-z_][\w-]*)/g)) out.push(["id", n]);
  return out;
}

function attrNames(text) {
  const out = [];
  for (const [, n, v] of text.matchAll(/\[\s*(data-[\w-]+)\s*(?:[~|^$*]?=\s*["']?([^"'\]]*)["']?)?\s*\]/g)) {
    out.push(["data", n]);
    if (n === "data-state" && v !== undefined) out.push(["state", v]);
  }
  return out;
}

export function cssNames(css) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = [];
  // A prelude is the text before "{" since the previous "{", "}" or ";".
  for (const [, prelude] of css.matchAll(/([^{};]*)\{/g)) {
    const p = prelude.trim();
    if (!p || p.startsWith("@")) continue;
    out.push(...selectorNames(p.replace(/\[[^\]]*\]/g, " ")), ...attrNames(p));
  }
  return out;
}

export function tsNames(ts) {
  ts = ts.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const out = [];
  const strings = [...ts.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)]
    .map((m) => (m[1] ?? m[2] ?? m[3]).replace(/\$\{[^}]*\}/g, "0"));
  for (const s of strings) {
    // Selector-like strings: no spaces-only prose, no URLs, no file names.
    if (/[.#[]/.test(s) && /^[\w\s\-.#[\]="'^$*~|:>+,()]+$/.test(s) && !/^[\w-]+\.png$/.test(s)) {
      out.push(...selectorNames(s.replace(/\[[^\]]*\]/g, " ")), ...attrNames(s));
    }
    if (/^data-[\w-]+$/.test(s)) out.push(["data", s]);
  }
  for (const [, , arg] of ts.matchAll(/classList\.(add|remove|toggle|contains|replace)\(([^)]*)\)/g)) {
    for (const [, n] of arg.matchAll(/["'`]([\w-]+)["'`]/g)) out.push(["class", n]);
  }
  for (const [, n] of ts.matchAll(/getElementById\(\s*["'`]([\w-]+)/g)) out.push(["id", n]);
  for (const [, n] of ts.matchAll(/\.className\s*=\s*["'`]([^"'`]*)/g)) n.split(/\s+/).filter(Boolean).forEach((c) => out.push(["class", c]));
  for (const [, camel] of ts.matchAll(/\.dataset\.(\w+)/g)) {
    out.push(["data", "data-" + camel.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())]);
  }
  for (const [, v] of ts.matchAll(/\.dataset\.state\s*=\s*["'`]([^"'`]*)/g)) out.push(["state", v]);
  for (const [, v] of ts.matchAll(/setAttribute\(\s*["']data-state["']\s*,\s*["'`]([^"'`]*)/g)) out.push(["state", v]);
  return out;
}

export function violations(names, used, file) {
  const bad = [];
  for (const [kind, n] of used) {
    const ok =
      kind === "id"
        ? names.id.has(n) || [...names.idPrefixes].some((p) => n.startsWith(p) && /^\d+$/.test(n.slice(p.length)))
        : names[kind].has(n);
    if (!ok) bad.push(`${file}: ${kind} "${n}" is not in tests/fixtures/contract.html`);
  }
  return [...new Set(bad)];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const names = contractNames(read("tests/fixtures/contract.html"));
  const bad = [
    ...violations(names, cssNames(read("public/assets/tuck.css")), "public/assets/tuck.css"),
    ...violations(names, tsNames(read("client/app.ts")), "client/app.ts"),
  ];
  if (bad.length) {
    console.error(bad.join("\n"));
    process.exit(1);
  }
  console.log(`contract check ok: ${names.class.size} classes, ${names.id.size} ids, ${names.data.size} data- names`);
}
