/* Footer tests (pure). Run: node --experimental-strip-types --test src/worker/lib/footer.test.ts
   Same resolve hook as ramp.test.ts (extensionless imports, ../errors stub). */
import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "../errors") {
      const src = "export class ApiError extends Error { constructor(status, name, message) { super(message); this.status = status; this.name = name; } }";
      return { url: `data:text/javascript,${encodeURIComponent(src)}`, shortCircuit: true };
    }
    if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      try { return nextResolve(`${specifier}.ts`, context); } catch { /* fall through */ }
    }
    return nextResolve(specifier, context);
  },
});

const { composeMessage, appendAddressOnly, containsPostalAddress } = await import("./footer");

const ADDRESS = "Acme Inc\n1 Main St\nSpringfield";
const vars = { email: "a@example.com", unsubscribe_url: "https://x.example/u/abc.def" };
const compose = (html: string, text: string | undefined, opts: { postalAddress?: string | null; noFooter?: boolean } = {}) =>
  composeMessage({ html, text, subject: "s" }, { vars, publicUrl: "https://x.example", postalAddress: ADDRESS, ...opts });

test("no unsubscribe tag: the full footer (unsubscribe link + address) is appended", () => {
  const m = compose("<p>Hi</p>", undefined);
  assert.match(m.html, /Unsubscribe<\/a>/);
  assert.match(m.html, /Acme Inc<br>1 Main St<br>Springfield/);
  assert.equal(m.footer_appended, true);
});

test("own unsubscribe tag + postal address set: an address-only line is appended, no second unsubscribe link", () => {
  const m = compose("<p>Hi</p><a href=\"{{{unsubscribe_url}}}\">Opt out</a>", "Hi\n{{{unsubscribe_url}}}");
  assert.match(m.html, /Acme Inc<br>1 Main St<br>Springfield/);
  assert.equal((m.html.match(/<a /g) ?? []).length, 1);
  assert.match(m.text ?? "", /Springfield/);
  assert.equal(m.footer_appended, true);
});

test("own unsubscribe link that already carries the address: nothing is added", () => {
  const html = "<p>Hi</p><a href=\"{{{unsubscribe_url}}}\">Opt out</a><p>Acme   Inc 1 Main St Springfield</p>";
  const m = compose(html, undefined);
  assert.equal(m.html.includes("data-outbox-footer"), false);
  assert.equal(m.footer_appended, false);
});

test("own unsubscribe link, no postal address set: unchanged", () => {
  const m = compose("<p>Hi</p><a href=\"{{{unsubscribe_url}}}\">Opt out</a>", undefined, { postalAddress: "" });
  assert.equal(m.html.includes("data-outbox-footer"), false);
});

test("noFooter (transactional) never gets an address line", () => {
  const m = compose("<p>Hi</p><a href=\"{{{unsubscribe_url}}}\">Opt out</a>", undefined, { noFooter: true });
  assert.equal(m.html.includes("Springfield"), false);
});

test("appendAddressOnly: goes before </body>, escapes HTML, and containsPostalAddress ignores markup and case", () => {
  const out = appendAddressOnly("<html><body><p>x</p></body></html>", null, "A & B <Co>\n2 Road");
  assert.match(out.html, /A &amp; B &lt;Co&gt;<br>2 Road<\/div><\/body>/);
  assert.equal(containsPostalAddress("<p>ACME <b>INC</b></p><p>1 main st</p>", "Acme Inc\n1 Main St"), true);
  assert.equal(containsPostalAddress("<p>nothing</p>", "Acme Inc"), false);
  assert.equal(containsPostalAddress("<p>nothing</p>", ""), true);
});
