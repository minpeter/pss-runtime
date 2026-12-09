export type EnvironmentName = "development" | "production";

const WEBHOOK_SECRET_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;
const DURABLE_OBJECT_NAME_PREFIX = "tg-v1-";
const BASE64_PADDING_PATTERN = /=+$/u;

export class WorkerAgentConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerAgentConfigError";
  }
}

export interface Env {
  readonly AGENT_DO: DurableObjectNamespace;
  readonly AI_API_KEY: string;
  readonly AI_BASE_URL?: string;
  readonly AI_MODEL?: string;
  /** Present when the Cloudflare `version_metadata` binding is configured. */
  readonly CF_VERSION_METADATA?: WorkerVersionMetadata;
  readonly ENVIRONMENT: EnvironmentName;
  /**
   * Optional loopback override for the Telegram Bot API base URL (local
   * validation only, e.g. a request recorder during ingress dry-runs). Never
   * set in production; unset means the adapter default (api.telegram.org).
   */
  readonly TELEGRAM_API_BASE_URL?: string;
  readonly TELEGRAM_BOT_TOKEN: string;
  readonly TELEGRAM_BOT_USERNAME?: string;
  /**
   * When `"1"` / `"true"`, Layer 1 ingress reassembly runs but Layer 2 agent
   * delivery is skipped (local verification of telegram fragment coalesce).
   */
  readonly TELEGRAM_INGRESS_DRY_RUN?: string;
  readonly TELEGRAM_WEBHOOK_SECRET_TOKEN: string;
  readonly WORKER_AGENT_TUI_TOKEN?: string;
}

export function isDevelopment(env: {
  readonly ENVIRONMENT: EnvironmentName;
}): boolean {
  return env.ENVIRONMENT === "development";
}

/** Layer 1 only: no DO /turn, no model — for verifying ingress reassembly. */
export function isTelegramIngressDryRun(env: {
  readonly TELEGRAM_INGRESS_DRY_RUN?: string;
}): boolean {
  const value = env.TELEGRAM_INGRESS_DRY_RUN?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

/** Development-only credential-free HTTP(S) loopback override. */
export function readTelegramApiBaseUrl(env: {
  readonly ENVIRONMENT: EnvironmentName;
  readonly TELEGRAM_API_BASE_URL?: string;
}): string | undefined {
  const value = env.TELEGRAM_API_BASE_URL?.trim();
  if (!value) {
    return;
  }
  if (env.ENVIRONMENT !== "development") {
    throw new WorkerAgentConfigError(
      "TELEGRAM_API_BASE_URL is only allowed in development."
    );
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new WorkerAgentConfigError(
      "TELEGRAM_API_BASE_URL must be a credential-free HTTP(S) loopback URL."
    );
  }
  if (
    !(url.protocol === "http:" || url.protocol === "https:") ||
    url.username ||
    url.password ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  ) {
    throw new WorkerAgentConfigError(
      "TELEGRAM_API_BASE_URL must be a credential-free HTTP(S) loopback URL."
    );
  }
  return value;
}

export function durableObjectName(channelId: string): string {
  return `${DURABLE_OBJECT_NAME_PREFIX}${base64UrlEncode(channelId)}`;
}

function base64UrlEncode(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(BASE64_PADDING_PATTERN, "");
}

export function assertWebhookSecretToken(secret: string): void {
  if (WEBHOOK_SECRET_PATTERN.test(secret)) {
    return;
  }

  throw new WorkerAgentConfigError(
    "TELEGRAM_WEBHOOK_SECRET_TOKEN must be 1-256 chars and only use A-Z, a-z, 0-9, _ or -."
  );
}

export function readWebhookSecretToken(env: {
  readonly TELEGRAM_WEBHOOK_SECRET_TOKEN?: string;
}): string {
  const secret = env.TELEGRAM_WEBHOOK_SECRET_TOKEN?.trim();
  if (!secret) {
    throw new WorkerAgentConfigError(
      "TELEGRAM_WEBHOOK_SECRET_TOKEN is required."
    );
  }

  assertWebhookSecretToken(secret);
  return secret;
}
