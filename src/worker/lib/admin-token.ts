/** Rules for ADMIN_TOKEN, shared by auth and the setup checklist. */

export const MIN_ADMIN_TOKEN_LENGTH = 32;

/** Example values shipped in this repo (.dev.vars.example, older docs). Never valid on a public host. */
export const PLACEHOLDER_ADMIN_TOKENS = ["change-me-to-a-long-random-string", "replace-with-openssl-rand-hex-32"];

export const NEW_TOKEN_COMMAND = "openssl rand -hex 32 | npx wrangler secret put ADMIN_TOKEN";

/** Why this token is unsafe, or null when it is fine. */
export function adminTokenProblem(token: string | undefined | null): string | null {
  if (!token) return "ADMIN_TOKEN is not set.";
  if (PLACEHOLDER_ADMIN_TOKENS.includes(token)) return "ADMIN_TOKEN is still the example value from this repo.";
  if (token.length < MIN_ADMIN_TOKEN_LENGTH) return `ADMIN_TOKEN is only ${token.length} characters; use ${MIN_ADMIN_TOKEN_LENGTH} or more.`;
  return null;
}

/** Local development hosts, where the example token is allowed so `wrangler dev` works out of the box. */
export function isLocalRequest(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1" || h.endsWith(".localhost");
  } catch {
    return false;
  }
}
