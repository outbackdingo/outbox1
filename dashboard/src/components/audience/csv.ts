/* RFC 4180 parser for the import preview (quotes, escaped quotes, CRLF, UTF-8 BOM). No dependency.
   The worker re-parses the file; this only drives the mapping and review screens. */

export class CsvParseError extends Error {
  row: number;
  constructor(message: string, row: number) {
    super(message);
    this.row = row;
  }
}

/** Parse the whole text into rows. Throws CsvParseError on an unclosed quote (1-based row). */
export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let quoteStartRow = 0;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === "") { quoted = true; quoteStartRow = rows.length + 1; i++; continue; }
    if (ch === ",") { row.push(field); field = ""; i++; continue; }
    if (ch === "\r" || ch === "\n") {
      row.push(field); field = "";
      rows.push(row); row = [];
      if (ch === "\r" && text[i + 1] === "\n") i++;
      i++; continue;
    }
    field += ch; i++;
  }
  if (quoted) throw new CsvParseError(`Unclosed quote on row ${quoteStartRow}`, quoteStartRow);
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  // drop fully empty trailing lines
  while (rows.length && rows[rows.length - 1]!.every((c) => c.trim() === "")) rows.pop();
  return rows;
}

/** Decode bytes as strict UTF-8; returns null when the bytes are not valid UTF-8. */
export function decodeUtf8(buf: ArrayBuffer): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

/** Build a CSV string from rows (quotes when needed). */
export function toCsv(header: string[], rows: (string | number | null | undefined)[][]): string {
  const esc = (v: string | number | null | undefined) => {
    const s = v == null ? "" : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
}

export function downloadText(filename: string, text: string, type = "text/csv;charset=utf-8") {
  const blob = new Blob([text], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
