/* Pure URL validators: attachment fetches (SSRF guard) and webhook endpoints. No imports, no I/O. */

const parseV4 = (host: string): number[] | null => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.every((n) => n <= 255) ? o : null;
};

/** True for IPv4 addresses that must never be fetched: private, loopback, link-local, CGNAT, reserved, multicast. */
export function isBlockedIPv4(o: number[]): boolean {
  const [a, b, c] = o as [number, number, number, number];
  return (
    a === 0 || // "this" network
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64/10
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // 192.0.0/24, TEST-NET-1
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224 // multicast, reserved, broadcast
  );
}

/** Expand an IPv6 literal (no brackets, no zone) to 8 16-bit groups, or null if malformed. */
function parseV6(host: string): number[] | null {
  if (!/^[0-9a-f:.]+$/i.test(host) || host.includes(":::")) return null;
  let h = host;
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(h);
  if (tail) {
    const v4 = parseV4(tail[1]!);
    if (!v4) return null;
    h = h.slice(0, -tail[1]!.length) + ((v4[0]! << 8) | v4[1]!).toString(16) + ":" + ((v4[2]! << 8) | v4[3]!).toString(16);
  }
  const halves = h.split("::");
  if (halves.length > 2) return null;
  const toGroups = (s: string) => (s === "" ? [] : s.split(":"));
  const head = toGroups(halves[0]!);
  const rest = halves.length === 2 ? toGroups(halves[1]!) : [];
  const fill = 8 - head.length - rest.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const all = [...head, ...(halves.length === 2 ? Array(fill).fill("0") : []), ...rest];
  if (all.length !== 8 || !all.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}

export function isBlockedIPv6(g: number[]): boolean {
  const v4 = (hi: number, lo: number) => isBlockedIPv4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return v4(g[6]!, g[7]!); // ::ffff:a.b.c.d, ::a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return v4(g[6]!, g[7]!); // NAT64
  if (g[0] === 0x2002) return v4(g[1]!, g[2]!); // 6to4
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0]! & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
  if ((g[0]! & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  return false;
}

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

/**
 * A URL the Worker may fetch on a caller's behalf: https only, no credentials, a public DNS name or public IP
 * literal. Hostnames are normalised by the WHATWG parser first, so decimal/octal/hex IPv4 forms
 * (`2130706433`, `0177.1`, `0x7f.1`) arrive as dotted quads and are caught by the range checks.
 * Caveat: a public DNS name that resolves to a private address cannot be seen here; Workers cannot reach
 * private networks, so that is not exploitable on Cloudflare.
 */
export function checkFetchableUrl(input: string): UrlCheck {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return { ok: false, reason: "is not a valid URL" };
  }
  if (u.protocol !== "https:") return { ok: false, reason: "must use https" };
  if (u.username || u.password) return { ok: false, reason: "must not contain credentials" };
  let host = u.hostname.toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) {
    const g = parseV6(host.slice(1, -1));
    if (!g) return { ok: false, reason: "has an invalid IPv6 host" };
    if (isBlockedIPv6(g)) return { ok: false, reason: "points at a private or reserved address" };
    return { ok: true, url: u };
  }
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (!host) return { ok: false, reason: "has no host" };
  const v4 = parseV4(host);
  if (v4) return isBlockedIPv4(v4) ? { ok: false, reason: "points at a private or reserved address" } : { ok: true, url: u };
  if (/^[0-9.x]+$/i.test(host) || /^\d/.test(host.split(".").pop() ?? "")) return { ok: false, reason: "has an invalid IP host" };
  if (host === "localhost" || host.endsWith(".localhost")) return { ok: false, reason: "points at localhost" };
  if (!host.includes(".")) return { ok: false, reason: "host must be a public domain name" };
  if (/\.(local|internal|localdomain|lan|home|corp|intranet|arpa)$/.test(host)) return { ok: false, reason: "host must be a public domain name" };
  return { ok: true, url: u };
}

/**
 * Webhook endpoint rule: https with no credentials, or http only for exactly localhost / 127.0.0.1 / [::1]
 * (local development) with no credentials.
 */
export function checkWebhookEndpoint(input: string): UrlCheck {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return { ok: false, reason: "endpoint is not a valid URL" };
  }
  if (u.username || u.password) return { ok: false, reason: "endpoint must not contain credentials" };
  if (u.protocol === "https:") return { ok: true, url: u };
  if (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return { ok: true, url: u };
  return { ok: false, reason: "endpoint must use https (http is allowed only for localhost)" };
}
