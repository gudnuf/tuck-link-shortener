// Prints N distinct free ports (8800 and above), one per line, for
// playwright.config.ts, which must pick its ports synchronously.
//   node tests/support/print-free-port.mjs 2
import { freePort } from "./tuck.mjs";

const want = Number(process.argv[2] ?? 1);
const ports = new Set();
while (ports.size < want) ports.add(await freePort());
console.log([...ports].join("\n"));
