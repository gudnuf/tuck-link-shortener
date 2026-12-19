// Password-protected notes (docs/notes/PLAN.md) against a real Worker and local D1.
// Expected values are literals; the known-vector hash below was computed
// with Node's crypto, independently of the Worker's WebCrypto path.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { client } from "../support/http.mjs";
import { removeState, startTuck } from "../support/tuck.mjs";

const PASSWORD = "correct horse battery";

let tuck;
let c;

before(async () => {
  tuck = await startTuck();
  c = client(tuck.origin);
}, { timeout: 240_000 });

after(async () => {
  await tuck?.stop();
  if (tuck) removeState(tuck.stateDir);
});

function form(path, fields, extra = {}) {
  const headers = { "content-type": "application/x-www-form-urlencoded", origin: tuck.origin, ...extra };
  return c.request(path, { method: "POST", headers, body: new URLSearchParams(fields).toString() });
}

async function createNote(body, alias = "", password = PASSWORD) {
  const res = await form("/notes", { body, password, alias });
  assert.equal(res.status, 303, res.body.slice(0, 300));
  return new URL(res.headers.get("location"), tuck.origin).searchParams.get("created");
}

const unlock = (code, password) => form(`/${code}`, { password });

function noteRow(code) {
  return tuck.sql(`SELECT views, failures, locked_until > unixepoch() AS locked FROM notes WHERE code = '${code}'`)[0];
}

function errorText(body) {
  const found = body.match(/<p id="form-error"[^>]*>([\s\S]*?)<\/p>/);
  assert.ok(found, "the page has #form-error");
  return found[1].replace(/<[^>]*>/g, "").trim();
}

describe("notes", () => {
  test("create, the password form, then unlock with one view counted", async () => {
    const code = await createNote("# Plans\n\nMeet at **noon**.");
    assert.match(code, /^[a-km-np-z2-9]{6}$/);
    const page = await c.request(`/${code}`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.ok(page.body.includes('<form id="unlock-form"'));
    assert.ok(!page.body.includes("Plans"));
    const head = await c.request(`/${code}`, { method: "HEAD" });
    assert.equal(head.status, 200);

    const res = await unlock(code, PASSWORD);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.ok(res.body.includes("<h1>Plans</h1>\n<p>Meet at <strong>noon</strong>.</p>"));
    assert.ok(!res.body.includes(PASSWORD));
    assert.deepEqual(noteRow(code), { views: 1, failures: 0, locked: 0 });
  });

  test("the Worker's PBKDF2 matches an independent implementation", async () => {
    // pbkdf2Sync("correct horse battery", hex 00112233…eeff, 100000, 32, "sha256")
    tuck.sql(
      "INSERT INTO notes (code, body, salt, hash, iterations) VALUES ('known-vector', 'vector body', " +
        "'00112233445566778899aabbccddeeff', " +
        "'adf1dcf6ba5942bcf129121f5caa94f62df7785bd7283f84a95b73591e671250', 100000)",
    );
    const res = await unlock("known-vector", PASSWORD);
    assert.equal(res.status, 200);
    assert.ok(res.body.includes("<p>vector body</p>"));
  });

  test("wrong passwords count down, then lock the note with 429 and Retry-After", async () => {
    const code = await createNote("secret plans");
    for (const left of ["4 tries", "3 tries", "2 tries", "1 try"]) {
      const res = await unlock(code, "wrong-password");
      assert.equal(res.status, 403);
      assert.equal(errorText(res.body), `That password is wrong. ${left} left before a 60-second wait.`);
      assert.ok(!res.body.includes("secret plans"));
    }
    const locked = await unlock(code, "wrong-password");
    assert.equal(locked.status, 429);
    assert.equal(locked.headers.get("retry-after"), "60");
    assert.equal(errorText(locked.body), "Too many wrong passwords. Try again in 60 seconds.");
    const right = await unlock(code, PASSWORD);
    assert.equal(right.status, 429);
    assert.ok(!right.body.includes("secret plans"));
    assert.deepEqual(noteRow(code), { views: 0, failures: 0, locked: 1 });

    tuck.sql(`UPDATE notes SET locked_until = unixepoch() - 1 WHERE code = '${code}'`);
    assert.equal((await unlock(code, PASSWORD)).status, 200);
    assert.deepEqual(noteRow(code), { views: 1, failures: 0, locked: 0 });
  });

  test("markdown is rendered safely", async () => {
    const code = await createNote(
      "<script>alert(1)</script>\n\n[a](javascript:alert(1)) [d](data:text/html,x) " +
        '<img src=x onerror=alert(1)> ![i](https://e.com/i.png) [ok](https://e.com/)',
    );
    const res = await unlock(code, PASSWORD);
    assert.equal(res.status, 200);
    assert.ok(res.body.includes(
      "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>\n" +
        "<p>[a](javascript:alert(1)) [d](data:text/html,x) &lt;img src=x onerror=alert(1)&gt; " +
        '!<a href="https://e.com/i.png">i</a> <a href="https://e.com/">ok</a></p>',
    ));
    assert.doesNotMatch(res.body, /<script>alert|onerror=alert\(1\)>|href="(javascript|data):/);
  });

  test("validation: size, password length, alias rules", async () => {
    const cases = [
      [{ body: "x".repeat(20_001) }, 422, "Keep the note to 20,000 characters or fewer."],
      [{ password: "1234567" }, 422, "Use a password of at least 8 characters."],
      [{ body: "  " }, 422, "Write something in the note."],
      [{ alias: "notes" }, 409, "That alias is reserved. Try another."],
    ];
    for (const [change, status, message] of cases) {
      const res = await form("/notes", { body: "kept", password: "hunter2-secret", alias: "", ...change });
      assert.equal(res.status, status, JSON.stringify(change).slice(0, 60));
      assert.equal(errorText(res.body), message);
      assert.ok(!res.body.includes("hunter2-secret"));
    }
    // The limits themselves are accepted (createNote asserts the 303).
    await createNote("x".repeat(20_000), "", "12345678");
  });

  test("the list shows a note's short link, the word Note and its views, never its content", async () => {
    const code = await createNote("list-secret-body", "listed-note");
    await unlock(code, PASSWORD);
    const page = await c.request("/");
    const row = page.body.match(/<tr id="note-\d+"[\s\S]*?<\/tr>/g).find((r) => r.includes("/listed-note<"));
    assert.ok(row, "the note has a row");
    assert.match(row, /data-kind="note"/);
    assert.match(row, /<span class="link-url" title="Note">Note<\/span>/);
    assert.match(row, /<span data-count>1<\/span>/);
    assert.ok(!page.body.includes("list-secret-body"));
  });

  test("links and notes share one namespace in both directions", async () => {
    assert.equal(await createNote("n", "shared-one"), "shared-one");
    const link = await c.post({ url: "https://example.com/", alias: "shared-one" });
    assert.equal(link.status, 409);
    await c.create("https://example.com/", "shared-two");
    const note = await form("/notes", { body: "n", password: PASSWORD, alias: "shared-two" });
    assert.equal(note.status, 409);
    assert.equal(errorText(note.body), "That alias is taken. Try another.");
    const redirect = await c.request("/shared-two");
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get("location"), "https://example.com/");
  });

  test("POST to a link code is still 405; GET on a note never counts", async () => {
    const code = await c.create("https://example.com/");
    const res = await form(`/${code}`, { password: PASSWORD });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "GET, HEAD");
    const noteCode = await createNote("n");
    await c.request(`/${noteCode}`);
    await c.request(`/${noteCode}`);
    assert.equal(noteRow(noteCode).views, 0);
  });

  test("preview renders a fragment, stores nothing and enforces the limit", async () => {
    const before = tuck.sql("SELECT count(*) AS n FROM notes")[0].n;
    const res = await form("/notes/preview", { body: "*hi* <b>x</b>" });
    assert.equal(res.status, 200);
    assert.equal(res.body, '<div id="note-preview" class="note-body">\n<p><em>hi</em> &lt;b&gt;x&lt;/b&gt;</p>\n</div>\n');
    const big = await form("/notes/preview", { body: "x".repeat(20_001) });
    assert.equal(big.status, 422);
    assert.ok(big.body.includes("Keep the note to 20,000 characters or fewer."));
    assert.equal(tuck.sql("SELECT count(*) AS n FROM notes")[0].n, before);
  });

  test("cross-site POSTs are refused on every note route", async () => {
    const code = await createNote("n");
    for (const [path, fields] of [
      ["/notes", { body: "x", password: PASSWORD, alias: "cross-made" }],
      ["/notes/preview", { body: "x" }],
      [`/${code}`, { password: "wrong-password" }],
    ]) {
      for (const extra of [{ origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }]) {
        const res = await form(path, fields, extra);
        assert.equal(res.status, 403, `${path} ${JSON.stringify(extra)}`);
      }
    }
    assert.equal(tuck.sql("SELECT count(*) AS n FROM notes WHERE code = 'cross-made'")[0].n, 0);
    assert.equal(noteRow(code).failures, 0);
  });
});
