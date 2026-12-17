/* Run: node --experimental-strip-types --test src/worker/lib/inbound.test.ts */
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

const { parseInbound } = await import("./inbound");

const RAW = [
  "From: Sender Person <sender@example.com>",
  "To: inbox@example.com",
  "Cc: copy@example.com",
  "Subject: Hello there",
  "Message-ID: <abc123@example.com>",
  "Date: Fri, 11 Dec 2026 10:00:00 +0000",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="b1"',
  "",
  "--b1",
  'Content-Type: multipart/alternative; boundary="b2"',
  "",
  "--b2",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "Plain body",
  "--b2",
  "Content-Type: text/html; charset=utf-8",
  "",
  "<p>Html body</p>",
  "--b2--",
  "--b1",
  'Content-Type: application/pdf; name="a.pdf"',
  'Content-Disposition: attachment; filename="a.pdf"',
  "Content-Transfer-Encoding: base64",
  "",
  "QUJDREVGRw==",
  "--b1--",
  "",
].join("\r\n");

test("parses addresses, bodies, message id and attachment metadata", async () => {
  const p = await parseInbound(RAW, { from: "env@example.com", to: "env-to@example.com" });
  assert.equal(p.from, "Sender Person <sender@example.com>");
  assert.deepEqual(p.to, ["inbox@example.com"]);
  assert.deepEqual(p.cc, ["copy@example.com"]);
  assert.equal(p.subject, "Hello there");
  assert.equal(p.text?.trim(), "Plain body");
  assert.equal(p.html?.trim(), "<p>Html body</p>");
  assert.equal(p.message_id, "abc123@example.com");
  assert.equal(p.headers.subject, "Hello there");
  assert.equal(p.attachments.length, 1);
  assert.deepEqual({ ...p.attachments[0] }, { id: "0", filename: "a.pdf", content_type: "application/pdf", content_disposition: "attachment", content_id: null, size: 7 });
  assert.ok(!JSON.stringify(p).includes("QUJD"));
});

test("falls back to the envelope when headers lack From and To", async () => {
  const p = await parseInbound("Subject: x\r\n\r\nbody", { from: "env@example.com", to: "env-to@example.com" });
  assert.equal(p.from, "env@example.com");
  assert.deepEqual(p.to, ["env-to@example.com"]);
});

test("caps html and text", async () => {
  const big = "a".repeat(600_000);
  const p = await parseInbound("Content-Type: text/html\r\nSubject: s\r\n\r\n" + big, {});
  assert.ok((p.html ?? "").length < 410_000);
});
