import { ApiError } from "../errors";

/** Resend-style list envelope. */
export interface ListPage<T> {
  object: "list";
  has_more: boolean;
  data: T[];
}

export interface ListParams {
  /** null = not given (caller decides: default limit, or everything when `defaultAll`). */
  limit: number | null;
  after: string | null;
  before: string | null;
}

/**
 * Parse `?limit&after&before` the way Resend does: limit is 1-100, after and before are exclusive.
 * Throws `422 validation_error` on bad input.
 */
export function parseListParams(query: (key: string) => string | undefined): ListParams {
  const rawLimit = query("limit");
  let limit: number | null = null;
  if (rawLimit !== undefined && rawLimit !== "") {
    const n = Number(rawLimit);
    if (!Number.isInteger(n) || n < 1 || n > 100)
      throw new ApiError(422, "validation_error", "The `limit` parameter must be an integer between 1 and 100");
    limit = n;
  }
  const after = query("after") || null;
  const before = query("before") || null;
  if (after && before)
    throw new ApiError(422, "validation_error", "You can only use one of `after` or `before`, not both");
  return { limit, after, before };
}

export interface ListOptions extends Partial<ListParams> {
  /** Extra WHERE fragments, ANDed together. Use `?` placeholders and pass values in `args`. */
  where?: string[];
  args?: unknown[];
  /** Resend returns everything when no limit is given for broadcasts, segments, audiences, api-keys and domains. */
  defaultAll?: boolean;
  /** Page size when no limit is given and `defaultAll` is false. Default 20. */
  defaultLimit?: number;
  /** Columns to select. Default `*` (or `alias.*` when `alias` is set). */
  select?: string;
  /**
   * FROM expression. Defaults to `table`. Use it for joins, e.g.
   * `contacts c JOIN contact_segments cs ON cs.contact_id = c.id`, together with `alias: "c"`.
   */
  from?: string;
  /** Alias of `table` inside `from`, used to qualify the cursor columns `created_at` and `id`. */
  alias?: string;
}

/**
 * Cursor pagination over `(created_at, id)`, newest first, as in `routes/emails.ts`.
 * `after` = rows older than that id, `before` = rows newer than that id (still returned newest first).
 * An unknown cursor id yields an empty page.
 */
export async function listPage<T = Record<string, unknown>>(
  db: D1Database,
  table: string,
  opts: ListOptions = {},
): Promise<ListPage<T>> {
  const col = (c: string) => (opts.alias ? `${opts.alias}.${c}` : c);
  const where = [...(opts.where ?? [])];
  const args = [...(opts.args ?? [])];
  const { after, before } = opts;

  if (after) {
    where.push(`(${col("created_at")}, ${col("id")}) < (SELECT created_at, id FROM ${table} WHERE id = ?)`);
    args.push(after);
  } else if (before) {
    where.push(`(${col("created_at")}, ${col("id")}) > (SELECT created_at, id FROM ${table} WHERE id = ?)`);
    args.push(before);
  }

  const limit = opts.limit ?? (opts.defaultAll ? null : (opts.defaultLimit ?? 20));
  const dir = before ? "ASC" : "DESC";
  const select = opts.select ?? (opts.alias ? `${opts.alias}.*` : "*");
  const sql = `SELECT ${select} FROM ${opts.from ?? table}${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
    ORDER BY ${col("created_at")} ${dir}, ${col("id")} ${dir}${limit !== null ? " LIMIT ?" : ""}`;
  if (limit !== null) args.push(limit + 1);

  const { results } = await db.prepare(sql).bind(...args).all<T>();
  const has_more = limit !== null && results.length > limit;
  const data = limit !== null ? results.slice(0, limit) : results;
  if (before) data.reverse();
  return { object: "list", has_more, data };
}

/** Map the rows of a page, keeping the envelope. */
export const mapPage = <T, U>(page: ListPage<T>, fn: (row: T) => U): ListPage<U> => ({
  object: "list",
  has_more: page.has_more,
  data: page.data.map(fn),
});
