/* Run: node --experimental-strip-types --test src/worker/lib/digest.test.ts */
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

const { buildDigest } = await import("./digest-text");
const base = { day: "2026-12-10", sent: 120, delivered: 115, bounced: 2, complained: 0, failed: 0, running: 1, paused: 0, failedWebhooks: 0, health: "healthy" };

test("quiet day", () => {
  const d = buildDigest(base, "https://x.example/#/");
  assert.equal(d.subject, "Orangepost digest: 120 sent on 2026-12-10");
  assert.match(d.text, /Sent 120\n/);
  assert.match(d.text, /1 sending, 0 paused/);
  assert.match(d.text, /No failures\./);
});

test("problems are listed and flagged", () => {
  const d = buildDigest({ ...base, failed: 3, failedWebhooks: 1, paused: 1, health: null });
  assert.match(d.subject, /needs a look/);
  assert.match(d.text, /3 emails failed to send; 1 webhook delivery failed/);
  assert.match(d.text, /no data yet/);
});
