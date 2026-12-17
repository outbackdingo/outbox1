import type { CfAttachment } from "../env";
import { ApiError } from "../errors";
import type { AttachmentInput } from "./schema";
import { checkFetchableUrl } from "./url-safety";
import { bytesToBase64 } from "./util";

const MIME: Record<string, string> = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", svg: "image/svg+xml", txt: "text/plain", csv: "text/csv", html: "text/html",
  json: "application/json", zip: "application/zip", ics: "text/calendar",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

const guessType = (filename: string) => MIME[filename.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

/** Resend's limit: 40 MB per email after Base64 encoding. */
export const MAX_TOTAL_ENCODED_BYTES = 40 * 1024 * 1024;
/** One fetched attachment, raw bytes. */
export const MAX_FETCHED_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

const encodedSize = (rawBytes: number) => Math.ceil(rawBytes / 3) * 4;
const tooBig = () => new ApiError(422, "validation_error", "Attachments exceed the 40MB total limit (after encoding)");

/**
 * Fetch an attachment URL with SSRF guards: https and public hosts only, every redirect hop re-validated (max 3),
 * a 10s timeout over headers and body, and a byte cap enforced from content-length and again while streaming.
 * `maxBytes` is the raw-byte budget left for this attachment.
 */
async function fetchAttachment(path: string, maxBytes: number): Promise<Uint8Array> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    let target = path;
    for (let hop = 0; ; hop++) {
      const check = checkFetchableUrl(target);
      if (!check.ok) throw new ApiError(422, "validation_error", `Attachment path ${check.reason}`);
      const res = await fetch(check.url.toString(), { redirect: "manual", signal: ctl.signal });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        await res.body?.cancel().catch(() => {});
        if (hop >= MAX_REDIRECTS) throw new ApiError(422, "validation_error", "Attachment path redirected too many times");
        target = new URL(res.headers.get("location")!, check.url).toString();
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new ApiError(422, "validation_error", `Could not fetch attachment ${path} (${res.status})`);
      }
      const limit = Math.min(maxBytes, MAX_FETCHED_ATTACHMENT_BYTES);
      const declared = Number(res.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > limit) {
        await res.body?.cancel().catch(() => {});
        throw tooBig();
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = res.body?.getReader();
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
          await reader.cancel().catch(() => {});
          throw tooBig();
        }
        chunks.push(value);
      }
      const out = new Uint8Array(size);
      let off = 0;
      for (const ch of chunks) {
        out.set(ch, off);
        off += ch.byteLength;
      }
      return out;
    }
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (ctl.signal.aborted) throw new ApiError(422, "validation_error", `Fetching attachment ${path} timed out after 10s`);
    throw new ApiError(422, "validation_error", `Could not fetch attachment ${path}`);
  } finally {
    clearTimeout(timer);
  }
}

export interface AttachmentMeta {
  filename: string;
  content_type: string;
  size: number;
  inline: boolean;
}

export async function resolveAttachments(
  input: AttachmentInput[] | undefined,
): Promise<{ attachments: CfAttachment[]; meta: AttachmentMeta[] }> {
  const attachments: CfAttachment[] = [];
  const meta: AttachmentMeta[] = [];
  let encoded = 0;
  for (const a of input ?? []) {
    let content: string;
    let filename = a.filename;
    if (a.content !== undefined) {
      content = typeof a.content === "string" ? a.content : bytesToBase64(new Uint8Array(a.content.data));
    } else {
      const left = Math.floor(((MAX_TOTAL_ENCODED_BYTES - encoded) * 3) / 4);
      content = bytesToBase64(await fetchAttachment(a.path!, left));
      filename ??= decodeURIComponent(new URL(a.path!).pathname.split("/").pop() || "attachment");
    }
    if (!filename) throw new ApiError(422, "validation_error", "attachment `filename` is required");
    encoded += content.length;
    if (encoded > MAX_TOTAL_ENCODED_BYTES) throw tooBig();
    const type = a.content_type ?? a.contentType ?? guessType(filename);
    const contentId = a.content_id ?? a.contentId ?? a.inline_content_id;
    attachments.push({
      content,
      filename,
      type,
      disposition: contentId ? "inline" : "attachment",
      ...(contentId ? { contentId } : {}),
    });
    meta.push({ filename, content_type: type, size: Math.floor((content.length * 3) / 4), inline: !!contentId });
  }
  return { attachments, meta };
}
