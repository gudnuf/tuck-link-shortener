// Second-origin destination page for redirect tests (PLAN.md §4 files, §8 E2E).
// Echoes the exact request path and query; a tiny inline script shows the
// fragment, which browsers never send to servers. No dependencies.
//   node tests/fixtures/destination/server.mjs [port]   (default 8788)
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? process.env.DEST_PORT ?? 8788);

function escape(s) {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const server = createServer((req, res) => {
  const target = req.url ?? "/";
  const q = target.indexOf("?");
  const path = q === -1 ? target : target.slice(0, q);
  const query = q === -1 ? "" : target.slice(q);
  const body = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Destination</title></head>
<body>
<h1>Destination</h1>
<dl>
  <dt>Path</dt><dd id="path">${escape(path)}</dd>
  <dt>Query</dt><dd id="query">${escape(query)}</dd>
  <dt>Fragment</dt><dd id="fragment"></dd>
</dl>
<script>document.getElementById("fragment").textContent = location.hash;</script>
</body>
</html>
`;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(req.method === "HEAD" ? undefined : body);
});

server.listen(port, () => {
  console.log(`destination fixture listening on http://localhost:${port}`);
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => server.close(() => process.exit(0)));
