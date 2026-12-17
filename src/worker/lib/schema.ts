import { z } from "zod";
import { checkFetchableUrl } from "./url-safety";

const addressList = z.union([z.string().min(3), z.array(z.string().min(3)).min(1)]);

const attachment = z
  .object({
    filename: z.string().min(1).optional(),
    // Base64 string, or a Node Buffer serialized as JSON ({ type: "Buffer", data: [...] }).
    content: z.union([z.string(), z.object({ type: z.literal("Buffer"), data: z.array(z.number()) })]).optional(),
    path: z
      .string()
      .url()
      .superRefine((u, ctx) => {
        const r = checkFetchableUrl(u);
        if (!r.ok) ctx.addIssue({ code: "custom", message: `attachment path ${r.reason}` });
      })
      .optional(),
    content_type: z.string().optional(),
    contentType: z.string().optional(),
    content_id: z.string().optional(),
    contentId: z.string().optional(),
    inline_content_id: z.string().optional(),
  })
  .refine((a) => a.content !== undefined || a.path !== undefined, "attachment needs `content` or `path`");

/** Request body for POST /emails. Mirrors Resend's API (snake_case and camelCase both accepted). */
export const sendEmailSchema = z
  .object({
    from: z.string().min(3),
    to: addressList,
    subject: z.string().min(1),
    cc: addressList.optional(),
    bcc: addressList.optional(),
    reply_to: addressList.optional(),
    replyTo: addressList.optional(),
    html: z.string().optional(),
    text: z.string().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    attachments: z.array(attachment).max(32).optional(),
    tags: z
      .array(z.object({ name: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/), value: z.string().max(256) }))
      .optional(),
    scheduled_at: z.string().optional(),
    scheduledAt: z.string().optional(),
  })
  .refine((b) => b.html !== undefined || b.text !== undefined, {
    message: "Either `html` or `text` must be provided",
  });

export type SendEmailInput = z.infer<typeof sendEmailSchema>;
export type AttachmentInput = z.infer<typeof attachment>;

/** Accepts ISO 8601 or "in 10 minutes" / "in 2 hours" / "in 1 day". Returns ISO or null if invalid. */
export function parseSchedule(input: string, from = Date.now()): string | null {
  const rel = input.trim().match(/^in\s+(\d+)\s*(min(?:ute)?s?|hours?|hrs?|days?)$/i);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2]!.toLowerCase();
    const ms = unit.startsWith("min") ? 60_000 : unit.startsWith("h") ? 3_600_000 : 86_400_000;
    return new Date(from + n * ms).toISOString();
  }
  const t = Date.parse(input);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}
