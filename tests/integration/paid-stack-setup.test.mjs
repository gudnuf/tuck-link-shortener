// The live paid suites name the setup step that failed, and their error
// text never carries a Cashu token.
import assert from "node:assert/strict";
import { test } from "node:test";
import { redact, step } from "../support/paid-stack.mjs";

test("a failing setup step is named and its message is redacted", async () => {
  const token = "cashuBo2FteBtodHRwczovL3Rlc3RudXQuY2FzaHUuc3BhY2U";
  const quiet = console.error;
  console.error = () => {};
  try {
    await assert.rejects(
      step("payer funding", () => {
        throw new Error(`quote not paid; last token ${token}`);
      }),
      (e) => {
        assert.equal(e.message, 'paid stack setup failed at "payer funding": quote not paid; last token <token>');
        return true;
      },
    );
  } finally {
    console.error = quiet;
  }
  assert.equal(await step("wallet start", () => 7), 7);
  assert.equal(redact(`a ${token}A b cashuAeyJ0 c`), "a <token> b <token> c");
});
