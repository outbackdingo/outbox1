/* Run: node --experimental-strip-types --test src/worker/lib/request-log.test.ts */
import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      try { return nextResolve(`${specifier}.ts`, context); } catch { /* fall through */ }
    }
    return nextResolve(specifier, context);
  },
});

const { summarizeBody, LOG_BODY_MAX } = await import("./request-log");

test("redacts secrets and drops attachment content", () => {
  const s = JSON.parse(
    summarizeBody(
      JSON.stringify({ to: "a@example.com", token: "ob_secret", api_key: "x", signing_secret: "y", attachments: [{ filename: "a.pdf", content: "QUJD", content_type: "application/pdf" }] }),
      "application/json",
    )!,
  );
  assert.equal(s.to, "a@example.com");
  assert.equal(s.token, "[redacted]");
  assert.equal(s.api_key, "[redacted]");
  assert.equal(s.signing_secret, "[redacted]");
  assert.deepEqual(s.attachments, [{ filename: "a.pdf", content_type: "application/pdf", content: "[omitted]" }]);
});

test("long strings and big bodies are truncated to the cap", () => {
  const s = summarizeBody(JSON.stringify({ html: "x".repeat(10_000) }), "application/json")!;
  assert.ok(s.length < 500);
  const many = summarizeBody(JSON.stringify({ a: Array.from({ length: 5000 }, (_, i) => ({ ["k" + i]: "v".repeat(40) })) }), "application/json")!;
  assert.ok(many.length <= LOG_BODY_MAX);
});

test("non-JSON bodies keep only their size; empty is null", () => {
  assert.equal(summarizeBody("a,b\n1,2", "text/csv"), "[7 chars, text/csv]");
  assert.equal(summarizeBody("", "application/json"), null);
});
