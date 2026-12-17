/* URL validators (pure). Run: node --experimental-strip-types --test src/worker/lib/url-safety.test.ts */
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkFetchableUrl, checkWebhookEndpoint } from "./url-safety.ts";

const okFetch = (u: string) => assert.equal(checkFetchableUrl(u).ok, true, `expected ok: ${u}`);
const badFetch = (u: string) => assert.equal(checkFetchableUrl(u).ok, false, `expected blocked: ${u}`);

test("fetch: allows public https URLs", () => {
  for (const u of ["https://example.com/a.pdf", "https://cdn.example.co.uk:8443/x?y=1", "https://8.8.8.8/x", "https://[2606:4700::1111]/x", "https://172.32.0.1/x", "https://100.128.0.1/x"]) okFetch(u);
});

test("fetch: refuses non-https and credentials", () => {
  for (const u of ["http://example.com/a", "ftp://example.com/a", "file:///etc/passwd", "data:text/plain,hi", "https://user:pw@example.com/a", "https://user@example.com/a", "not a url", ""]) badFetch(u);
});

test("fetch: refuses localhost and dotless hosts", () => {
  for (const u of ["https://localhost/x", "https://LOCALHOST/x", "https://localhost./x", "https://a.localhost/x", "https://intranet/x", "https://metadata/x", "https://printer.local/x", "https://db.internal/x"]) badFetch(u);
});

test("fetch: refuses private, loopback, link-local and CGNAT IPv4", () => {
  for (const ip of ["127.0.0.1", "127.255.255.254", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "100.127.255.255", "0.0.0.0", "224.0.0.1", "255.255.255.255", "192.0.0.1", "198.18.0.1"]) badFetch(`https://${ip}/x`);
});

test("fetch: refuses decimal, octal and hex IPv4 tricks", () => {
  for (const h of ["2130706433", "0x7f000001", "0x7f.0.0.1", "0177.0.0.1", "127.1", "017700000001", "3232235777", "2852039166", "0xa9fea9fe"]) badFetch(`https://${h}/x`);
});

test("fetch: refuses private and loopback IPv6, including mapped forms", () => {
  for (const ip of ["::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "febf::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "64:ff9b::7f00:1", "2002:7f00:1::1", "2001:db8::1", "0:0:0:0:0:0:0:1"]) badFetch(`https://[${ip}]/x`);
});

test("fetch: returns the parsed URL", () => {
  const r = checkFetchableUrl("https://example.com/a%20b.pdf");
  assert.ok(r.ok && r.url.pathname === "/a%20b.pdf");
});

const okHook = (u: string) => assert.equal(checkWebhookEndpoint(u).ok, true, `expected ok: ${u}`);
const badHook = (u: string) => assert.equal(checkWebhookEndpoint(u).ok, false, `expected rejected: ${u}`);

test("webhook: https is fine, credentials are not", () => {
  okHook("https://example.com/hooks");
  okHook("https://example.com:8443/hooks?x=1");
  badHook("https://user:pass@example.com/hooks");
  badHook("https://user@example.com/hooks");
});

test("webhook: http only for exact localhost, 127.0.0.1, [::1]", () => {
  okHook("http://localhost:3000/hook");
  okHook("http://localhost/hook");
  okHook("http://127.0.0.1:8080/hook");
  okHook("http://[::1]:8080/hook");
  badHook("http://localhost.evil.com/hook");
  badHook("http://localhost@evil.com/hook");
  badHook("http://localhost:80@evil.com/hook");
  badHook("http://user:pw@localhost/hook");
  badHook("http://127.0.0.1.evil.com/hook");
  badHook("http://127.0.0.2/hook");
  badHook("http://evil.com/hook");
  badHook("http://example.com");
  badHook("ftp://example.com");
  badHook("javascript:alert(1)");
  badHook("nope");
});
