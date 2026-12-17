/** Parse API timestamps; SQLite style "YYYY-MM-DD HH:MM:SS" is treated as UTC. */
export function parseTime(v?: string | null): Date | null {
  if (!v) return null;
  const s = /^\d{4}-\d\d-\d\d \d\d:\d\d/.test(v) ? v.replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? "" : "Z") : v;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}
export function abs(v?: string | null): string {
  const d = parseTime(v);
  if (!d) return "";
  // One format everywhere: "Dec 9, 2026 · 21:53:01" (24h, viewer's local zone), matching the trace stamps.
  const date = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return `${date} · ${time}`;
}
export function rel(v?: string | null): string {
  const d = parseTime(v);
  if (!d) return "never";
  const diff = d.getTime() - Date.now();
  const a = Math.abs(diff);
  const units: [number, string][] = [[86400e3 * 30, "mo"], [86400e3, "d"], [3600e3, "h"], [60e3, "m"]];
  let out = "now";
  if (a >= 45e3) {
    for (const [ms, label] of units) {
      if (a >= ms || label === "m") { out = Math.max(1, Math.round(a / ms)) + label; break; }
    }
  } else return "just now";
  return diff < 0 ? `${out} ago` : `in ${out}`;
}
export const num = (n?: number | null) => (n ?? 0).toLocaleString();
export function pct(n: number, d: number): string {
  if (!d) return "—";
  const v = (n / d) * 100;
  return (v >= 10 || v === 0 ? v.toFixed(1) : v.toFixed(2)) + "%";
}
export function bytes(n?: number) {
  if (n == null) return "";
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
  return (n / 1048576).toFixed(1) + " MB";
}
export function recipients(to: string[] | undefined) {
  const list = to ?? [];
  return { first: list[0] ?? "—", more: Math.max(0, list.length - 1) };
}
export function toLocalInput(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
