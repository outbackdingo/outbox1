// RFC 4180 CSV parser (FEATURE_PLAN §4.7): quoted fields, "" escapes, CRLF/LF/CR line ends,
// a trailing newline is not an extra row, a UTF-8 BOM is stripped. Blank lines are not records.
// Row indexes count records only (0 = header), so data row N is record N.

export class CsvError extends Error {
  constructor(
    message: string,
    public row: number,
  ) {
    super(message);
  }
}

/**
 * Walk the records of `text`, calling `onRecord(record, index)` for each. Returning `false` from
 * the callback stops early. Throws `CsvError` on an unclosed quote. Returns the number of records seen.
 */
function walk(text: string, onRecord: (rec: string[], index: number) => boolean | void): number {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const n = text.length;
  let index = 0;
  while (i < n) {
    const rec: string[] = [];
    let field = "";
    let startLine = true;
    let ended = false;
    while (i < n && !ended) {
      const ch = text[i]!;
      if (ch === '"' && field === "") {
        // quoted field
        i++;
        let closed = false;
        while (i < n) {
          const q = text[i]!;
          if (q === '"') {
            if (text[i + 1] === '"') {
              field += '"';
              i += 2;
              continue;
            }
            i++;
            closed = true;
            break;
          }
          field += q;
          i++;
        }
        if (!closed) throw new CsvError(`Unclosed quote on row ${index}`, index);
        startLine = false;
        // tolerate stray characters after the closing quote up to the delimiter (lenient)
        while (i < n && text[i] !== "," && text[i] !== "\n" && text[i] !== "\r") field += text[i++];
        continue;
      }
      if (ch === ",") {
        rec.push(field);
        field = "";
        startLine = false;
        i++;
        continue;
      }
      if (ch === "\n" || ch === "\r") {
        i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
        ended = true;
        continue;
      }
      field += ch;
      startLine = false;
      i++;
    }
    rec.push(field);
    // A blank line (one empty unquoted field) is not a record.
    if (startLine && rec.length === 1 && rec[0] === "") continue;
    if (onRecord(rec, index) === false) return index + 1;
    index++;
  }
  return index;
}

/** Parse the whole CSV into records (the header row included as record 0). */
export function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  walk(text, (rec) => {
    out.push(rec);
  });
  return out;
}

/**
 * Chunked parse for imports: records `[fromRow, fromRow + count)` where row indexes count every record
 * (0 = header). `next` is the index to resume at; `done` is true when the end of the text was reached.
 */
export function parseRows(text: string, fromRow: number, count: number): { rows: string[][]; next: number; done: boolean } {
  const rows: string[][] = [];
  const end = fromRow + Math.max(0, count);
  let reachedEnd = true;
  walk(text, (rec, index) => {
    if (index >= end) {
      reachedEnd = false;
      return false;
    }
    if (index >= fromRow) rows.push(rec);
  });
  return { rows, next: fromRow + rows.length, done: reachedEnd };
}

/** Number of records (header included). Throws `CsvError` on malformed input. */
export function countRecords(text: string): number {
  return walk(text, () => {});
}

/** Quote a value for CSV output. */
export function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
