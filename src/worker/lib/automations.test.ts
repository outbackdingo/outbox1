import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateCondition,
  formatDuration,
  interpolateAutomationText,
  parseDurationMs,
  validateAutomationGraph,
  validateEventName,
  validateEventPayload,
  type EvaluationContext,
} from "./automations-graph.ts";

test("parseDurationMs handles Resend human-readable durations and rejects invalid values", () => {
  assert.equal(parseDurationMs("30 seconds"), 30_000);
  assert.equal(parseDurationMs("15 minutes"), 15 * 60_000);
  assert.equal(parseDurationMs("2h"), 2 * 3_600_000);
  assert.equal(parseDurationMs("1 day"), 86_400_000);
  assert.equal(parseDurationMs("3 days"), 3 * 86_400_000);
  assert.equal(parseDurationMs("1 week"), 7 * 86_400_000);
  assert.equal(parseDurationMs("0 days"), null);
  assert.equal(parseDurationMs("-5 minutes"), null);
  assert.equal(parseDurationMs("forever"), null);
  assert.equal(parseDurationMs("999 days"), null);
  assert.equal(formatDuration(86_400_000), "1 day");
  assert.equal(formatDuration(2 * 3_600_000), "2 hours");
});

test("validateEventName enforces clean syntax and blocks reserved prefixes for custom events", () => {
  assert.equal(validateEventName("user.created", { allowCustom: true }), "user.created");
  assert.equal(validateEventName("checkout:abandoned_v2", { allowCustom: true }), "checkout:abandoned_v2");
  assert.throws(() => validateEventName("resend:system", { allowCustom: true }), /reserved/i);
  assert.throws(() => validateEventName("orangepost:internal", { allowCustom: true }), /reserved/i);
  assert.equal(validateEventName("email.delivered"), "email.delivered");
  assert.throws(() => validateEventName("email.delivered", { allowCustom: true }), /reserved/i);
  assert.throws(() => validateEventName("bad event name!"), /Event name/);
});

test("validateEventPayload checks typed schema fields", () => {
  const schema = { plan: "string", seats: "number", paid: "boolean", trial_ends: "date" } as const;
  assert.doesNotThrow(() =>
    validateEventPayload({ ...schema }, { plan: "pro", seats: 5, paid: true, trial_ends: "2026-12-31T00:00:00Z" }),
  );
  assert.throws(() => validateEventPayload({ ...schema }, { seats: "five" }), /must be a number/);
  assert.throws(() => validateEventPayload({ ...schema }, { paid: "yes" }), /must be a boolean/);
  assert.throws(() => validateEventPayload({ ...schema }, { trial_ends: "not-a-date" }), /ISO date/);
});

test("validateAutomationGraph validates Resend-compatible branching DAGs and catches errors", () => {
  const valid = validateAutomationGraph(
    [
      { key: "start", type: "trigger", config: { eventName: "user.created" } },
      { key: "wait_verify", type: "wait_for_event", config: { eventName: "email.verified", timeout: "1 day" } },
      { key: "check_plan", type: "condition", config: { type: "rule", field: "event.plan", operator: "eq", value: "pro" } },
      { key: "vip_seg", type: "add_to_segment", config: { segmentId: "seg_vip" } },
      { key: "nudge", type: "send_email", config: { from: "hi@example.com", subject: "Verify your email", html: "<p>Hi</p>" } },
    ],
    [
      { from: "start", to: "wait_verify" },
      { from: "wait_verify", to: "check_plan", type: "event_received" },
      { from: "wait_verify", to: "nudge", type: "timeout" },
      { from: "check_plan", to: "vip_seg", type: "condition_met" },
    ],
  );
  assert.equal(valid.triggerEvent, "user.created");
  assert.equal(valid.steps.length, 5);
  assert.equal(valid.connections[0]!.type, "default");

  // Reject missing trigger
  assert.throws(
    () => validateAutomationGraph([{ key: "d", type: "delay", config: { duration: "1 day" } }], []),
    /trigger/,
  );
  // Reject cycle
  assert.throws(
    () =>
      validateAutomationGraph(
        [
          { key: "start", type: "trigger", config: { eventName: "x" } },
          { key: "a", type: "delay", config: { duration: "1 hour" } },
          { key: "b", type: "delay", config: { duration: "1 hour" } },
        ],
        [
          { from: "start", to: "a" },
          { from: "a", to: "b" },
          { from: "b", to: "a" },
        ],
      ),
    /cycle/i,
  );
  // Reject wrong branch type on condition
  assert.throws(
    () =>
      validateAutomationGraph(
        [
          { key: "start", type: "trigger", config: { eventName: "x" } },
          { key: "c", type: "condition", config: { type: "rule", field: "event.a", operator: "exists" } },
          { key: "d", type: "delay", config: { duration: "1 hour" } },
        ],
        [
          { from: "start", to: "c" },
          { from: "c", to: "d", type: "default" },
        ],
      ),
    /condition_met/,
  );
  // Reject duplicate slot
  assert.throws(
    () =>
      validateAutomationGraph(
        [
          { key: "start", type: "trigger", config: { eventName: "x" } },
          { key: "a", type: "delay", config: { duration: "1 hour" } },
          { key: "b", type: "delay", config: { duration: "2 hours" } },
        ],
        [
          { from: "start", to: "a" },
          { from: "start", to: "b" },
        ],
      ),
    /already has/,
  );
});

test("evaluateCondition supports rules, nested and/or, numeric ops, and segment membership", () => {
  const ctx: EvaluationContext = {
    event: { plan: "Pro", subtotal: 149, link: "https://orangepost.xyz/pricing" },
    contact: {
      id: "c_1",
      email: "alex@acme.io",
      first_name: "Alex",
      unsubscribed: false,
      properties: { role: "founder", seats: 12 },
      segment_ids: ["seg_beta", "seg_founders"],
    },
  };

  assert.equal(evaluateCondition({ type: "rule", field: "event.plan", operator: "eq", value: "pro" }, ctx), true);
  assert.equal(evaluateCondition({ type: "rule", field: "event.subtotal", operator: "gte", value: 100 }, ctx), true);
  assert.equal(evaluateCondition({ type: "rule", field: "event.link", operator: "contains", value: "/pricing" }, ctx), true);
  assert.equal(evaluateCondition({ type: "rule", field: "contact.role", operator: "eq", value: "founder" }, ctx), true);
  assert.equal(evaluateCondition({ type: "rule", field: "contact.in_segment", operator: "contains", value: "seg_beta" }, ctx), true);
  assert.equal(evaluateCondition({ type: "rule", field: "contact.in_segment", operator: "contains", value: "seg_other" }, ctx), false);
  assert.equal(
    evaluateCondition(
      {
        type: "and",
        rules: [
          { type: "rule", field: "contact.email", operator: "ends_with", value: "@acme.io" },
          {
            type: "or",
            rules: [
              { type: "rule", field: "event.plan", operator: "eq", value: "enterprise" },
              { type: "rule", field: "contact.seats", operator: "gt", value: 10 },
            ],
          },
        ],
      },
      ctx,
    ),
    true,
  );
});

test("interpolateAutomationText merges event, contact, fallbacks and escapes HTML", () => {
  const ctx: EvaluationContext = {
    event: { plan: "Pro <2026>" },
    contact: { email: "alex@acme.io", first_name: "Alex", properties: { company: "Acme" } },
  };
  assert.equal(
    interpolateAutomationText("Hi {{{contact.first_name|there}}} from {{contact.company}}, welcome to {{{event.plan}}}!", ctx),
    "Hi Alex from Acme, welcome to Pro <2026>!",
  );
  assert.equal(
    interpolateAutomationText("<p>{{{event.plan}}}</p>", ctx, { html: true }),
    "<p>Pro &lt;2026&gt;</p>",
  );
  assert.equal(
    interpolateAutomationText("Hi {{{contact.missing|friend}}} — {{{unsubscribe_url}}}", ctx, { unsubscribeUrl: "https://x.test/u/1" }),
    "Hi friend — https://x.test/u/1",
  );
});
