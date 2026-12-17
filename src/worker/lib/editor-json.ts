import { ApiError } from "../errors";

// Visual editor document stored next to a broadcast's or template's html (migration 0009).
// The worker never renders it: it validates the envelope, stores the JSON string and returns it parsed.

/** Stored JSON must stay under 1 MB (UTF-8 bytes). */
export const EDITOR_JSON_MAX_BYTES = 1_000_000;

const enc = new TextEncoder();

/**
 * Validate an `editor_json` input and return the column value: `null` clears it, otherwise it must be a
 * JSON object with `version: 1` whose serialized form is under 1 MB.
 */
export function editorJsonColumn(value: unknown, name = "editor_json"): string | null {
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new ApiError(422, "validation_error", `${name} must be an object or null`);
  if ((value as { version?: unknown }).version !== 1) throw new ApiError(422, "validation_error", `${name}.version must be 1`);
  const content = (value as { content?: unknown }).content;
  if (!content || typeof content !== "object" || Array.isArray(content) || (content as { type?: unknown }).type !== "doc")
    throw new ApiError(422, "validation_error", `${name}.content must be a document object ({"type":"doc",...})`);
  const raw = JSON.stringify(value);
  if (enc.encode(raw).length >= EDITOR_JSON_MAX_BYTES) throw new ApiError(422, "validation_error", `${name} must be smaller than 1 MB`);
  return raw;
}

/** Column value → API value (`null` when empty or unparseable). */
export function editorJsonOut(raw: string | null | undefined): unknown | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}
