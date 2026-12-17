import { base64ToBytes, bytesToBase64, hmac } from "./util";

/** Svix-compatible signing, so Resend/Svix webhook verification libraries work unchanged. */
export const newWebhookSecret = () => `whsec_${bytesToBase64(crypto.getRandomValues(new Uint8Array(24)))}`;

export async function signWebhook(secret: string, msgId: string, timestamp: number, body: string): Promise<string> {
  const key = base64ToBytes(secret.replace(/^whsec_/, ""));
  const sig = await hmac(key, `${msgId}.${timestamp}.${body}`);
  return `v1,${bytesToBase64(sig)}`;
}

