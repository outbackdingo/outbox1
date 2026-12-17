/* Tracking link signing (pure paths). Run: node --experimental-strip-types --test src/worker/lib/tracking.test.ts */
import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

registerHooks({
  resolve(specifier, context, nextResolve) {
    // unsubscribe.ts pulls in contacts/events (D1 code); signing needs neither, so stub them.
    if ((specifier === "./contacts" || specifier === "./events") && context.parentURL?.endsWith("/unsubscribe.ts")) {
      const src = specifier === "./contacts" ? "export const contactSegments = async () => [];" : "export {};";
      return { url: `data:text/javascript,${encodeURIComponent(src)}`, shortCircuit: true };
    }
    if (specifier === "../errors") {
      const src = "export class ApiError extends Error { constructor(status, name, message) { super(message); this.status = status; this.name = name; } } export const invalid = (m) => new ApiError(422, 'validation_error', m); export const notFound = (m) => new ApiError(404, 'not_found', m);";
      return { url: `data:text/javascript,${encodeURIComponent(src)}`, shortCircuit: true };
    }
    if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      try { return nextResolve(`${specifier}.ts`, context); } catch { /* fall through */ }
    }
    return nextResolve(specifier, context);
  },
});

const { signLink, verifyLink } = await import("./tracking");
const { hmac, base64Url } = await import("./util");

// A fake D1 that keeps settings in memory: just enough for unsubKeys().
function fakeEnv(adminToken: string, unsubSecret?: string) {
  const store = new Map<string, string>();
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    all: async () => ({ results: [...store].filter(([k]) => k === "unsub_secret" || k === "unsub_legacy_key").map(([key, value]) => ({ key, value })) }),
    __run: () => {
      if (sql.includes("INSERT INTO settings")) {
        const key = /VALUES \('([a-z_]+)'/.exec(sql)![1]!;
        if (!store.has(key)) store.set(key, args[0] as string);
      }
    },
  });
  return {
    ADMIN_TOKEN: adminToken,
    UNSUB_SECRET: unsubSecret,
    DB: { prepare: (sql: string) => stmt(sql), batch: async (s: { __run: () => void }[]) => { s.forEach((x) => x.__run()); return []; } },
  } as never;
}

test("a string key source signs and verifies with the legacy admin-token key", async () => {
  const sig = await signLink("tok", "e1", "https://example.com/");
  assert.equal(await verifyLink("tok", "e1", "https://example.com/", sig), true);
  assert.equal(await verifyLink("tok", "e1", "https://example.com/x", sig), false);
  assert.equal(await verifyLink("other", "e1", "https://example.com/", sig), false);
});

test("independent secret: rotating ADMIN_TOKEN keeps new links valid and old links verify via the legacy key", async () => {
  const env = fakeEnv("admin-1", "s3cret-value");
  const sig = await signLink(env, "e1", "https://example.com/");
  const legacyKey = await hmac("admin-1", "outbox-tracking-v1");
  const oldSig = base64Url(await hmac(legacyKey, "e1\nhttps://example.com/")).slice(0, 22);
  assert.notEqual(sig, oldSig);
  assert.equal(await verifyLink(env, "e1", "https://example.com/", oldSig), true); // already-sent link
  const rotated = fakeEnv("admin-2-rotated", "s3cret-value");
  assert.equal(await verifyLink(rotated, "e1", "https://example.com/", sig), true); // new link survives rotation
  assert.equal(await verifyLink(rotated, "e1", "https://example.com/", oldSig), false); // old link needs the old token
  assert.equal(await verifyLink(rotated, "e2", "https://example.com/", sig), false);
  assert.equal(await verifyLink(rotated, "e1", "https://example.com/", "x".repeat(22)), false);
});
