export interface EmailAddress {
  email: string;
  name: string;
}

export interface CfAttachment {
  content: string | ArrayBuffer | ArrayBufferView;
  filename: string;
  type: string;
  disposition: "attachment" | "inline";
  contentId?: string;
}

export interface CfEmailMessage {
  to?: string | EmailAddress | (string | EmailAddress)[];
  cc?: string | EmailAddress | (string | EmailAddress)[];
  bcc?: string | EmailAddress | (string | EmailAddress)[];
  from: string | EmailAddress;
  subject: string;
  html?: string;
  text?: string;
  replyTo?: string | EmailAddress;
  attachments?: CfAttachment[];
  headers?: Record<string, string>;
}

/** Cloudflare Email Service `send_email` binding (structured builder API). */
export interface SendEmailBinding {
  send(message: CfEmailMessage): Promise<{ messageId: string }>;
}

export interface Env {
  DB: D1Database;
  EMAIL: SendEmailBinding;
  WEBHOOK_QUEUE: Queue<WebhookJob>;
  /** Declared only so outbox-events gets created on deploy; Orangepost never produces to it. */
  EVENTS_QUEUE?: Queue;
  ASSETS: Fetcher;
  MEDIA?: R2Bucket;
  ADMIN_TOKEN: string;
  /** Optional: signs unsubscribe links. Default: a random secret generated once and stored in settings. Never rotate it. */
  UNSUB_SECRET?: string;
  PUBLIC_URL?: string;
  TRACK_OPENS?: string;
  TRACK_CLICKS?: string;
  /** Pause alerts (and P2 daily digest) go here; settings['admin_email'] overrides it. */
  ADMIN_EMAIL?: string;
  /** Optional second List-Unsubscribe value (mailto). Leave empty unless that mailbox is actually processed. */
  UNSUBSCRIBE_MAILTO?: string;
  /** "true": a suspended health level blocks transactional sends too, not only broadcast launches. */
  HARD_SUSPEND?: string;
  /** Optional secret. A Cloudflare API token that lets the dashboard onboard sending domains. Wins over a token saved in Settings. */
  CF_API_TOKEN?: string;
  /** Optional. OpenAI "Sign in with ChatGPT" OAuth client id (oaiapp_…) and optional secret. */
  OPENAI_OAUTH_CLIENT_ID?: string;
  OPENAI_OAUTH_CLIENT_SECRET?: string;
  /** Optional OpenAI API key for in-product ChatGPT apps. */
  OPENAI_API_KEY?: string;
}

export interface WebhookJob {
  deliveryId: string;
}

export type Permission = "full_access" | "sending_access";

export interface AuthContext {
  apiKeyId: string | null; // null for the admin token
  permission: Permission;
  /** sending_access keys can be scoped to one domain (api_keys.domain_id); null = any domain. */
  domainId?: string | null;
}

export type AppEnv = { Bindings: Env; Variables: { auth: AuthContext } };
