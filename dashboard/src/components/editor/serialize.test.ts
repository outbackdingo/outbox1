/* Serializer + parser tests. Run from the repo root:
     node --experimental-strip-types --test dashboard/src/components/editor/serialize.test.ts
   (Node >= 22.6; Node 23.6+ strips types by default.) The hook below lets Node resolve the extensionless
   relative imports that Vite and tsc use. */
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

const { emailHtmlFromDoc } = await import("./serialize");
const { docFromHtml } = await import("./parse");
const { parseEmailDoc, emptyDoc, safeHref, safeSrc, mergeTag, isDocEmpty } = await import("./doc");
const { DEFAULT_STYLES, UNDERLINE } = await import("./styles");
const { STARTERS } = await import("./starters");
const { TAG_RE, parseMergeTags, renderMergeTags } = await import("../broadcast/content");

type N = { type: string; attrs?: Record<string, unknown>; content?: N[]; marks?: { type: string; attrs?: Record<string, unknown> }[]; text?: string };
const t = (text: string, marks?: N["marks"]): N => (marks ? { type: "text", text, marks } : { type: "text", text });
const p = (...content: N[]): N => ({ type: "paragraph", content });
const doc = (content: N[], styles = {}) => ({ version: 1 as const, styles: { ...DEFAULT_STYLES, ...styles }, content: { type: "doc", content } });

const ALL: N[] = [
  { type: "heading", attrs: { level: 1 }, content: [t("Heading one")] },
  { type: "heading", attrs: { level: 2, textAlign: "center" }, content: [t("Heading two")] },
  { type: "heading", attrs: { level: 3 }, content: [t("Heading three")] },
  {
    type: "paragraph", attrs: { textAlign: "right" }, content: [
      t("Hi "), { type: "variable", attrs: { key: "first_name", fallback: "there" } }, t(", "),
      t("bold", [{ type: "bold" }]), t(" "), t("italic", [{ type: "italic" }]), t(" "), t("under", [{ type: UNDERLINE }]), t(" "),
      t("strike", [{ type: "strike" }]), t(" "), t("code", [{ type: "code" }]), t(" "), t("red", [{ type: "textStyle", attrs: { color: "#b42318" } }]), t(" "),
      t("a ", [{ type: "link", attrs: { href: "https://example.com/a" } }]), t("link", [{ type: "link", attrs: { href: "https://example.com/a" } }, { type: "bold" }]),
      { type: "hardBreak" }, t("next line"),
    ],
  },
  { type: "bulletList", content: [{ type: "listItem", content: [p(t("One"))] }, { type: "listItem", content: [p(t("Two")), { type: "bulletList", content: [{ type: "listItem", content: [p(t("Nested"))] }] }] }] },
  { type: "orderedList", attrs: { start: 3 }, content: [{ type: "listItem", content: [p(t("Three"))] }, { type: "listItem", content: [p(t("Four"))] }] },
  { type: "blockquote", content: [p(t("Quoted"))] },
  { type: "codeBlock", content: [t("const a = 1 < 2;\nreturn a;")] },
  { type: "button", attrs: { href: "https://example.com/go", align: "center", bg: null, color: null, fullWidth: false }, content: [t("Get started")] },
  { type: "button", attrs: { href: "https://example.com/full", align: "left", bg: "#027a48", color: "#ffffff", fullWidth: true }, content: [t("Full width")] },
  { type: "image", attrs: { src: "https://example.com/a.png", alt: "Alt text", width: 50, widthUnit: "%", align: "center", href: "" } },
  { type: "image", attrs: { src: "https://example.com/b.png", alt: "Linked", width: 200, widthUnit: "px", align: "right", href: "https://example.com/b" } },
  { type: "horizontalRule" },
  { type: "spacer", attrs: { height: 32 } },
  {
    type: "columns", attrs: { ratio: "33/67" }, content: [
      { type: "column", content: [{ type: "image", attrs: { src: "https://example.com/c.png", alt: "Col", width: 100, widthUnit: "%", align: "center", href: "" } }] },
      { type: "column", content: [{ type: "heading", attrs: { level: 3 }, content: [t("Column title")] }, p(t("Column text"))] },
    ],
  },
  { type: "htmlBlock", attrs: { html: '<table><tr><td style="color:#123456">Raw &amp; verbatim</td></tr></table>' } },
  { type: "unsubscribe", attrs: { linkText: "Unsubscribe" }, content: [t("You signed up at example.com.")] },
];

test("document chrome: doctype, metas, MSO wrapper, mobile query, widths", () => {
  const html = emailHtmlFromDoc(doc([p(t("x"))], { width: 640, background: "#eeeeee", paper: "#fafafa", padding: 32 }));
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /<meta charset="utf-8">/);
  assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=1">/);
  assert.match(html, /<meta name="color-scheme" content="light">/);
  assert.match(html, /<meta name="supported-color-schemes" content="light">/);
  assert.match(html, /<!--\[if mso\]><table role="presentation" width="640"/);
  assert.match(html, /@media only screen and \(max-width:680px\)\{\.ox-paper\{width:100%!important\}/);
  assert.match(html, /<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#eeeeee"/);
  assert.match(html, /class="ox-paper" width="640" align="center"[^>]*bgcolor="#fafafa" style="width:640px;max-width:640px;background-color:#fafafa;"/);
  assert.match(html, /class="ox-pad" style="padding:32px;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;/);
});

test("every block renders with inline styles", () => {
  const html = emailHtmlFromDoc(doc(ALL));
  assert.match(html, /<h1 style="margin:0px 0 12px;[^"]*font-size:28px;[^"]*">Heading one<\/h1>/);
  assert.match(html, /<h2 style="[^"]*text-align:center;">Heading two<\/h2>/);
  assert.match(html, /<h3 style="[^"]*">Heading three<\/h3>/);
  assert.match(html, /<p style="[^"]*text-align:right;">Hi \{\{\{contact\.first_name\|there\}\}\}, /);
  assert.match(html, /<strong>bold<\/strong> <em>italic<\/em> <u>under<\/u> <s>strike<\/s> <code style="font-family:SFMono-Regular[^"]*">code<\/code> <span style="color:#b42318;">red<\/span>/);
  // adjacent nodes with the same link share one <a>
  assert.match(html, new RegExp(`<a href="https://example\\.com/a" target="_blank" style="color:#1c1c1f;text-decoration:${UNDERLINE};">a <strong>link</strong></a><br>next line`));
  assert.match(html, /<ul style="[^"]*padding:0 0 0 26px;[^"]*">\n<li style="margin:0 0 4px;">One<\/li>\n<li style="margin:0 0 0px;">Two<ul style="margin:4px 0 0;/);
  assert.match(html, /<ol start="3" style=/);
  assert.match(html, /<blockquote style="[^"]*border-left:3px solid #[0-9a-f]{6};">\n<p [^>]*>Quoted<\/p>\n<\/blockquote>/);
  assert.match(html, /<pre style="[^"]*">const a = 1 &lt; 2;\nreturn a;<\/pre>/);
  // bulletproof button: VML for Outlook + table/td bgcolor for everyone else
  assert.match(html, /<table role="presentation" width="100%" [^>]*class="ox-btn"[^>]*><tr><td align="center">/);
  assert.match(html, /<!--\[if mso\]><v:roundrect [^>]*href="https:\/\/example\.com\/go" [^>]*fillcolor="#1c1c1f"><w:anchorlock\/><center [^>]*>Get started<\/center><\/v:roundrect><!\[endif\]-->/);
  assert.match(html, /<td align="center" bgcolor="#1c1c1f" style="background-color:#1c1c1f;border-radius:6px;"><a href="https:\/\/example\.com\/go" target="_blank" style="display:inline-block;padding:12px 22px;[^"]*color:#ffffff;text-decoration:none;/);
  assert.match(html, /v-text-anchor:middle;width:520px;/); // full-width VML spans the content width
  assert.match(html, /bgcolor="#027a48"[^>]*><a [^>]*style="display:block;/);
  // images: width attribute, display:block, max-width, alt always present
  assert.match(html, /<img src="https:\/\/example\.com\/a\.png" alt="Alt text" width="260" style="display:block;width:100%;max-width:260px;height:auto;border:0;[^"]*margin:0 auto;">/);
  assert.match(html, /<td align="right"><a href="https:\/\/example\.com\/b" target="_blank" style="text-decoration:none;"><img src="https:\/\/example\.com\/b\.png" alt="Linked" width="200"/);
  assert.match(html, /class="ox-divider" style="margin:8px 0 24px;"><tr><td style="border-top:1px solid #[0-9a-f]{6};/);
  assert.match(html, /class="ox-spacer"><tr><td height="32" style="height:32px;line-height:32px;font-size:1px;mso-line-height-rule:exactly;">&nbsp;<\/td>/);
  // columns: (520 - 24) split 1:2 → 165 / 331, gutter cell stacks on mobile
  assert.match(html, /<td class="ox-col" width="165" valign="top" style="width:165px;vertical-align:top;">\n<table [^>]*class="ox-img"[^>]*><tr><td align="center"><img [^>]*width="165"/);
  assert.match(html, /<td class="ox-gut" width="24"/);
  assert.match(html, /<td class="ox-col" width="331" valign="top"/);
  assert.match(html, /\.ox-col\{display:block!important;width:100%!important\}/);
  assert.ok(html.includes('<div class="ox-html"><table><tr><td style="color:#123456">Raw &amp; verbatim</td></tr></table></div>'), "HTML block is verbatim");
  assert.match(html, new RegExp(`<p class="ox-unsub" style="margin:32px 0 0px;[^"]*text-align:center;">You signed up at example\\.com\\. <a href="\\{\\{\\{RESEND_UNSUBSCRIBE_URL\\}\\}\\}" target="_blank" style="color:#[0-9a-f]{6};text-decoration:${UNDERLINE};">Unsubscribe</a></p>`));
});

test("escapes text and attributes; only the HTML block is verbatim", () => {
  const html = emailHtmlFromDoc(doc([
    p(t(`<script>alert("x")</script> & 'q'`)),
    { type: "image", attrs: { src: 'https://example.com/i.png?a=1&b="2"', alt: `He said "hi" <b>`, width: 100, widthUnit: "%", align: "left", href: "" } },
    { type: "button", attrs: { href: "https://example.com/?a=1&b=2", align: "left" }, content: [t("<Go & see>")] },
  ]));
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes(`&lt;script&gt;alert("x")&lt;/script&gt; &amp; 'q'`));
  assert.ok(html.includes(`alt="He said &quot;hi&quot; &lt;b&gt;"`));
  assert.ok(html.includes(`src="https://example.com/i.png?a=1&amp;b=&quot;2&quot;"`));
  assert.ok(html.includes(`href="https://example.com/?a=1&amp;b=2"`));
  assert.ok(html.includes(`&lt;Go &amp; see&gt;</center>`));
  assert.ok(html.includes(`&lt;Go &amp; see&gt;</a>`));
});

test("unsafe hrefs become # and unsafe image sources are dropped", () => {
  for (const bad of ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "java\nscript:alert(1)", "data:text/html,<b>x</b>", "vbscript:x", "/relative/path", ""]) {
    assert.equal(safeHref(bad), "#", bad);
  }
  assert.equal(safeHref("mailto:hi@example.com"), "mailto:hi@example.com");
  assert.equal(safeHref("tel:+13128471928"), "tel:+13128471928");
  assert.equal(safeHref("#top"), "#top");
  assert.equal(safeHref("example.com/pricing"), "https://example.com/pricing");
  assert.equal(safeHref("{{{RESEND_UNSUBSCRIBE_URL}}}"), "{{{RESEND_UNSUBSCRIBE_URL}}}");
  const html = emailHtmlFromDoc(doc([
    p(t("x", [{ type: "link", attrs: { href: "javascript:alert(1)" } }])),
    { type: "button", attrs: { href: "javascript:alert(2)" }, content: [t("B")] },
    { type: "image", attrs: { src: "javascript:alert(3)", alt: "" } },
    { type: "image", attrs: { src: "https://example.com/ok.png", alt: "", href: "javascript:alert(4)" } },
  ]));
  assert.ok(!/javascript/i.test(html));
  assert.ok(html.includes(`<a href="#" target="_blank"`));
  assert.ok(html.includes(`src="https://example.com/ok.png"`));
});

test("merge tags survive serialization and match the worker's TAG_RE", () => {
  assert.equal(mergeTag("first_name", "there"), "{{{contact.first_name|there}}}");
  assert.equal(mergeTag("contact.company"), "{{{contact.company}}}");
  assert.equal(mergeTag("plan", `Pro "}<b>`), "{{{contact.plan|Pro b}}}");
  assert.equal(mergeTag("bad key!"), "{{{contact.badkey}}}");
  const html = emailHtmlFromDoc(doc([
    p(t("Literal {{{contact.company|your team}}} stays")),
    p({ type: "variable", attrs: { key: "first_name", fallback: 'fr"iend}' } }, t(" / "), { type: "variable", attrs: { key: "email", fallback: "" } }),
    { type: "button", attrs: { href: "{{{contact.portal_url}}}" }, content: [t("Hi "), { type: "variable", attrs: { key: "first_name", fallback: "there" } }] },
  ]));
  assert.ok(html.includes("Literal {{{contact.company|your team}}} stays"));
  assert.ok(html.includes("{{{contact.first_name|friend}}} / {{{contact.email}}}"));
  assert.ok(html.includes('href="{{{contact.portal_url}}}"'));
  assert.ok(html.includes(">Hi {{{contact.first_name|there}}}</a>"));
  const tags = parseMergeTags(html).map((m) => `${m.key}|${m.fallback ?? ""}`);
  assert.deepEqual([...new Set(tags)], ["contact.company|your team", "contact.first_name|friend", "contact.email|", "contact.portal_url|", "contact.first_name|there"]);
  assert.ok(TAG_RE().test("{{{contact.first_name|there}}}"));
});

test("deterministic: same doc, cloned doc and starters always give the same string", () => {
  const d = doc(ALL);
  const a = emailHtmlFromDoc(d);
  assert.equal(emailHtmlFromDoc(d), a);
  assert.equal(emailHtmlFromDoc(JSON.parse(JSON.stringify(d))), a);
  for (const s of STARTERS) assert.equal(emailHtmlFromDoc(s.build()), emailHtmlFromDoc(s.build()), s.id);
});

test("trailing empty paragraphs are dropped; an empty doc renders an empty paper", () => {
  const a = emailHtmlFromDoc(doc([p(t("x")), { type: "paragraph" }, { type: "paragraph" }]));
  assert.equal((a.match(/<p /g) ?? []).length, 1);
  assert.match(a, /<p style="margin:0px 0 0px;/);
  const e = emailHtmlFromDoc(emptyDoc());
  assert.ok(!/<p /.test(e));
  assert.ok(isDocEmpty(emptyDoc()));
});

test("output stays lean (Gmail clips at 102 KB)", () => {
  for (const s of STARTERS) {
    const bytes = Buffer.byteLength(emailHtmlFromDoc(s.build()));
    assert.ok(bytes < 16_000, `${s.id}: ${bytes} bytes`);
  }
});

test("docFromHtml imports simple HTML", () => {
  const d = docFromHtml(`
    <html><head><style>p{color:red}</style><title>x</title></head><body>
    <div style="display:none">preheader</div>
    <h1 style="text-align:center">Welcome &amp; hello</h1>
    <p>Hi {{{contact.first_name|there}}}, <b>bold</b> and <a href="https://example.com/x">a link</a>.<br>Second line</p>
    <ul><li>One</li><li>Two <i>it</i></li></ul>
    <ol><li>First</li></ol>
    <blockquote><p>Quote</p></blockquote>
    <pre>a  b
c</pre>
    <img src="https://example.com/i.png" alt="Pic" width="200">
    <hr>
    <table><tr><td align="center" bgcolor="#111111"><a href="https://example.com/go" style="padding:12px 20px;color:#ffffff;display:inline-block">Go now</a></td></tr></table>
    <h5>Small</h5>
    <p>Bye. <a href="{{{RESEND_UNSUBSCRIBE_URL}}}">Unsubscribe</a></p>
    </body></html>`);
  const types = d.content.content!.map((n) => n.type);
  assert.deepEqual(types, ["heading", "paragraph", "bulletList", "orderedList", "blockquote", "codeBlock", "image", "horizontalRule", "button", "heading", "unsubscribe"]);
  const [h1, para, , , , pre, img, , btn, h5, unsub] = d.content.content!;
  assert.deepEqual(h1!.attrs, { level: 1, textAlign: "center" });
  assert.equal(h1!.content![0]!.text, "Welcome & hello");
  assert.deepEqual(para!.content!.map((n) => n.type), ["text", "variable", "text", "text", "text", "text", "text", "hardBreak", "text"]);
  assert.deepEqual(para!.content![1]!.attrs, { key: "first_name", fallback: "there" });
  assert.deepEqual(para!.content![2]!.text, ", ");
  assert.deepEqual(para!.content![3]!.marks, [{ type: "bold" }]);
  assert.deepEqual(para!.content![5]!.marks, [{ type: "link", attrs: { href: "https://example.com/x" } }]);
  assert.equal(pre!.content![0]!.text, "a  b\nc");
  assert.deepEqual(img!.attrs, { src: "https://example.com/i.png", alt: "Pic", width: 200, widthUnit: "px", align: "left", href: "" });
  assert.equal(btn!.attrs!.href, "https://example.com/go");
  assert.equal(d.styles.buttonBg, "#111111"); // the first button sets the global button colour…
  assert.equal(btn!.attrs!.bg, null); // …so the block inherits it
  assert.equal(btn!.content![0]!.text, "Go now");
  assert.equal(h5!.attrs!.level, 3);
  assert.deepEqual(unsub!.attrs, { linkText: "Unsubscribe" });
  assert.equal(unsub!.content![0]!.text, "Bye.");
});

test("emailHtmlFromDoc → docFromHtml → emailHtmlFromDoc is stable", () => {
  const styled = doc(ALL, { width: 640, padding: 32, paper: "#fffdf8", background: "#efece6", text: "#222222", font: "serif", buttonBg: "#0b3d2e", radius: 10, link: "#0b3d2e" });
  const first = emailHtmlFromDoc(styled);
  const back = docFromHtml(first);
  assert.deepEqual(back.styles, styled.styles);
  assert.equal(emailHtmlFromDoc(back), first);
  for (const s of STARTERS) {
    const built = s.build();
    const html = emailHtmlFromDoc(built);
    assert.equal(emailHtmlFromDoc(docFromHtml(html)), html, s.id);
  }
});

test("docFromHtml never throws on junk", () => {
  for (const junk of ["", "plain text only", "<p>unclosed <b>bold", "<<<>>>", "<table><td>x", "<!-- only a comment -->", "<script>alert(1)</script>"]) {
    const d = docFromHtml(junk);
    assert.equal(d.version, 1);
    assert.ok(Array.isArray(d.content.content));
  }
  assert.equal(docFromHtml("plain text only").content.content![0]!.content![0]!.text, "plain text only");
  assert.equal(docFromHtml("<script>alert(1)</script>").content.content!.length, 1);
});

test("parseEmailDoc validates and normalises", () => {
  assert.equal(parseEmailDoc(null), null);
  assert.equal(parseEmailDoc("not json"), null);
  assert.equal(parseEmailDoc({ version: 2, styles: {}, content: { type: "doc" } }), null);
  assert.equal(parseEmailDoc({ version: 1, styles: {}, content: { type: "paragraph" } }), null);
  assert.equal(parseEmailDoc({ version: 1, content: { type: "doc", content: [{ type: 3 }] } }), null);
  // a node or mark the schema doesn't know makes the whole doc unusable (Tiptap would open it empty)
  assert.equal(parseEmailDoc({ version: 1, content: { type: "doc", content: [p(t("x")), { type: "callout", content: [t("y")] }] } }), null);
  assert.equal(parseEmailDoc({ version: 1, content: { type: "doc", content: [p(t("x", [{ type: "highlight" }]))] } }), null);
  const ok = parseEmailDoc(JSON.stringify({ version: 1, styles: { width: 9999, text: "#ABC", font: "comic" }, content: { type: "doc", content: [p(t("x"))] } }));
  assert.ok(ok);
  assert.equal(ok.styles.width, 720);
  assert.equal(ok.styles.text, "#aabbcc");
  assert.equal(ok.styles.font, "sans");
  assert.equal(ok.styles.paper, DEFAULT_STYLES.paper);
  const empty = parseEmailDoc({ version: 1, styles: {}, content: { type: "doc", content: [] } });
  assert.deepEqual(empty!.content.content, [{ type: "paragraph" }]);
});

test("merge-tag hrefs: only a whole tag (or tag + path) with a safe fallback is allowed", () => {
  for (const ok of ["{{{contact.url}}}", "{{{ contact.url | https://example.com }}}", "{{{contact.site}}}/pricing?a=1", "{{contact.url}}", "{{{contact.x|#}}}", "{{{contact.mail|mailto:a@example.com}}}"]) {
    assert.equal(safeHref(ok), ok, ok);
  }
  for (const bad of ["{{{contact.promo|javascript:alert(document.cookie)}}}", "{{{contact.x}}}javascript:alert(1)", "{{{contact.x}}} javascript:alert(1)", "{{{contact.x|data:text/html,hi}}}", '{{{contact.x|"https://a.example"}}}']) {
    assert.equal(safeHref(bad), "#", bad);
  }
  assert.equal(safeSrc("{{{contact.avatar|https://example.com/a.png}}}"), "{{{contact.avatar|https://example.com/a.png}}}");
  assert.equal(safeSrc("{{{contact.avatar|javascript:x}}}"), "");
  assert.equal(safeSrc("data:image/png;base64,AAAA"), "");
  assert.equal(safeSrc("cid:logo"), "");
  assert.equal(safeSrc("/img/logo.png"), "");
});

test("a merge-tag fallback inside an href is not escaped twice", () => {
  const href = "{{{contact.url|https://example.com/?a=1&b=2}}}";
  const html = emailHtmlFromDoc(doc([
    p(t("go", [{ type: "link", attrs: { href } }])),
    { type: "button", attrs: { href }, content: [t("Open")] },
    { type: "button", attrs: { href: "https://example.com/?a=1&b=2" }, content: [t("Plain")] },
  ]));
  assert.ok(html.includes(`<a href="${href}" target="_blank"`), "link keeps the raw tag");
  assert.ok(!html.includes("&amp;b=2}}}"), "no escaped fallback");
  assert.ok(html.includes('href="https://example.com/?a=1&amp;b=2"'), "plain URLs are still escaped");
  // and the dashboard merge renderer (same rules as the worker) yields a single-escaped URL
  const merged = renderMergeTags(html, { email: "a@example.com", unsubscribe_url: "https://example.com/u" }, { html: true });
  assert.ok(merged.includes('href="https://example.com/?a=1&amp;b=2"'));
  assert.ok(!merged.includes("&amp;amp;"));
});

test("Outlook VML button width leaves room for the label and variables", () => {
  const html = emailHtmlFromDoc(doc([{ type: "button", attrs: { href: "https://example.com" }, content: [t("Hi "), { type: "variable", attrs: { key: "first_name", fallback: "friend" } }, t(" go")] }]));
  const w = Number(/v:roundrect[^>]*width:(\d+)px/.exec(html)![1]);
  assert.ok(w >= 200, `width ${w}`);
});

test("docFromHtml keeps a paragraph with other links as a paragraph", () => {
  const d = docFromHtml('<p>Click <a href="{{{RESEND_UNSUBSCRIBE_URL}}}">here</a> to unsubscribe, or <a href="https://example.com/prefs">manage preferences</a>.</p>');
  const block = d.content.content![0]!;
  assert.equal(block.type, "paragraph");
  const text = (block.content ?? []).map((n) => n.text ?? "").join("");
  assert.equal(text, "Click here to unsubscribe, or manage preferences.");
  assert.ok((block.content ?? []).some((n) => n.marks?.some((m) => m.type === "link" && m.attrs?.href === "https://example.com/prefs")));
  const footer = docFromHtml('<p>You signed up. <a href="{{{RESEND_UNSUBSCRIBE_URL}}}">Unsubscribe</a></p>').content.content![0]!;
  assert.equal(footer.type, "unsubscribe");
});
